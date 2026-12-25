// SPDX-License-Identifier: MIT
// Installs, verifies and removes the commit gate (entry: skills/project-docs/tools/git_hooks.mjs); its text and the test for it: gate-block.ts.
// Hooks are per clone and never committed, so a fresh clone has no gate and git says nothing: the state is checkable here, and the Stop hook checks it.
//
// The gate is a marked block, not a file of its own: pre-commit is one file per repository, shared with other tools (husky, code-review-graph). The rest of the file stays byte for byte.
// The block calls the launcher, which runs the plugin root the last session start recorded, so it survives an upgrade. A copy would age; a symlink needs privileges Windows does not reliably grant.
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { DOCS_TABLE, nodeRun } from "../paths.ts";
import { PLUGIN_ROOT } from "../plugin-root.ts";
import { exitCode, say } from "./cli.ts";
import { classify, GATE_BEGIN, GATE_BLOCK, GATE_CHAINED, GATE_END, isOldShim, type GateStatus } from "./gate-block.ts";
import { gitCheckout, gitRun, Refusal, requireRoot, toHost } from "./project.ts";

const HELP = `usage: git_hooks.mjs [--init | --uninstall | --check]

Install, verify and remove the project-docs pre-commit gate. Without an option: report its state.

  --init        add the gate block to pre-commit (created if absent) and keep docs/.agent/ out of git through info/exclude.
                Another shell hook keeps its body; the block goes after it, above a trailing exit
  --uninstall   remove the gate block and nothing else; a file left with only its shebang is deleted
  --check       exit 1 unless the gate is installed

The hook directory is the one git reads, core.hooksPath included.
A pre-commit that is no shell script (the pre-commit framework's Python hook) cannot take the block: --init refuses and says what to wire by hand.

Default: read-only
`;

const TOOL = path.join(PLUGIN_ROOT, "skills", "project-docs", "tools", "git_hooks.mjs");
const CORPUS = `docs/${DOCS_TABLE.PRIVATE}`;
const RUNS = "node ~/.agent-pm-kit/launch.mjs pre-commit";
const SHELL = /^#!\s*(?:\S*\/)?(?:env\s+(?:-\S+\s+)*)?(?:sh|bash|dash|zsh|ksh)(?:\s|$)/;
const BLANK = /^[ \t\r\n\f\v]*$/; // no \s: in latin1 text it also takes the byte A0

/** Bytes as text, see gate-block.ts; null: no file. */
const read = (file: string): string | null => (fs.statSync(file, { throwIfNoEntry: false })?.isFile() ? fs.readFileSync(file, "latin1") : null);
/** In place: a rename would drop the execute bit and replace a symlinked hook. */
const write = (file: string, text: string): void => fs.writeFileSync(file, text, "latin1");

/** A path `git rev-parse` prints for repo. Refuses without an answer: a guessed hook directory would look installed and never run. */
async function gitPath(repo: string, ...args: string[]): Promise<string> {
  const out = (await gitCheckout(repo, ["rev-parse", ...args]))?.replace(/\n$/, "");
  if (!out) throw new Refusal(`${repo} is no git checkout: no pre-commit hook to gate`);
  return path.resolve(repo, toHost(repo, out));
}

type Hooks = { target: string; chained: string };
export async function hooksOf(repo: string): Promise<Hooks> {
  const dir = await gitPath(repo, "--git-path", "hooks"); // resolves core.hooksPath of any config scope, and worktrees
  return { target: path.join(dir, "pre-commit"), chained: path.join(dir, GATE_CHAINED) };
}

/** Is the corpus kept out of git? A committed notes tree is the leak the gate exists for. Probes a file under it: a rule for a subdirectory does not cover it. */
export async function corpusIgnored(repo: string): Promise<boolean> {
  const r = await gitRun(repo, ["check-ignore", "-q", `${CORPUS}/x`]).catch(() => null); // not git(): check-ignore refuses its --literal-pathspecs
  return r?.rc === 0;
}

/** The ignore file every worktree of repo shares. */
export const excludeFile = async (repo: string): Promise<string> => path.join(await gitPath(repo, "--git-common-dir"), "info", "exclude");

/** Adds the corpus to info/exclude unless a rule already covers it -> what changed. Not .gitignore: no tracked file changes, and every worktree shares it. */
export async function ignoreCorpus(repo: string): Promise<string | null> {
  if (await corpusIgnored(repo)) return null;
  const file = await excludeFile(repo);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const had = read(file) ?? "";
  write(file, `${had}${had && !had.endsWith("\n") ? "\n" : ""}# Private project-docs corpus (agent-facing): never shipped.\n/${CORPUS}/\n`);
  return `added \`/${CORPUS}/\` to ${file.replaceAll(path.sep, "/")}`;
}

/** [start, end) of the gate in text: the exact block, else an older or edited one from its first to its last marker line. */
function span(text: string): [number, number] | null {
  const exact = text.indexOf(GATE_BLOCK);
  if (exact >= 0) return [exact, exact + GATE_BLOCK.length];
  const begin = text.indexOf(GATE_BEGIN);
  if (begin < 0) return null;
  const end = text.indexOf(GATE_END, begin);
  if (end < 0) throw new Refusal(`\`${GATE_BEGIN}\` has no \`${GATE_END}\` after it: delete both marker lines and what lies between them by hand, then re-run --init`);
  const nl = text.indexOf("\n", end);
  return [begin, nl < 0 ? text.length : nl + 1];
}

/** Where the block goes: above a top-level `exit` that ends the hook (only blank or comment lines after it), since below it the gate would never run; else the end. */
function insertAt(text: string): number {
  let start = text.length + 1;
  for (const line of text.split("\n").reverse()) {
    start -= line.length + 1;
    if (!BLANK.test(line) && !/^\s*#/.test(line)) return /^exit(\s|;|$)/.test(line) ? start : text.length;
  }
  return text.length;
}

/** The text pre-commit must hold and what changes; writes nothing. folded: the chained hook of the old layout, which ran first; the old shim itself is all ours and goes. */
function compose(target: string, pre: string | null, folded: string | null): { text: string; notes: string[] } {
  const shim = pre !== null && isOldShim(pre);
  if (folded !== null && pre !== null && !shim) throw new Refusal(`${GATE_CHAINED} and pre-commit both hold a hook: merge them by hand, then delete ${GATE_CHAINED}`);
  const base = folded ?? (shim ? "" : (pre ?? ""));
  const notes = [...(shim ? [`old shim in ${target} replaced by the block`] : []), ...(folded !== null ? [`${GATE_CHAINED} folded in above the block; it runs first`] : [])];
  if (BLANK.test(base)) return { text: `#!/bin/sh\n${GATE_BLOCK}`, notes: notes.length ? notes : [`created ${target}`] };
  const first = base.split("\n", 1)[0]!;
  if (first.startsWith("#!") && !SHELL.test(first)) {
    throw new Refusal(`${target} is not a shell script (${first}), so the gate cannot be added to it: have that tool run \`${RUNS}\` itself, or leave the gate out of this repository`);
  }
  const found = span(base);
  if (!found) {
    const at = insertAt(base);
    return { text: `${base.slice(0, at)}\n${GATE_BLOCK}${base.slice(at)}`, notes: [...notes, `block added to ${target}${at < base.length ? " above its trailing exit" : ""}`] };
  }
  const text = base.slice(0, found[0]) + GATE_BLOCK + base.slice(found[1]);
  return { text, notes: [...notes, `${target}: block ${text === base ? "already current" : "rewritten"}`] };
}

/** What install would change; throws its refusal. */
export const planned = ({ target, chained }: Hooks): string[] => compose(target, read(target), read(chained)).notes;

/** Adds or updates the gate -> what changed. A failed write or check is undone. */
export function install({ target, chained }: Hooks): string[] {
  const pre = read(target),
    folded = read(chained);
  const { text, notes } = compose(target, pre, folded);
  if (text === pre && folded === null) return notes;
  try {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    write(target, text);
    fs.chmodSync(target, fs.statSync(target).mode | 0o111); // POSIX git skips a hook without the execute bit
    if (folded !== null) fs.rmSync(chained);
    const status = classify(read(target), fs.existsSync(chained));
    if (status !== "ok") throw new Refusal(`verify failed: ${target} reads back as ${status}`);
  } catch (e) {
    if (pre === null) fs.rmSync(target, { force: true });
    else write(target, pre);
    if (folded !== null) write(chained, folded);
    throw e;
  }
  return [...notes, `installed ${target} -> ${RUNS}`];
}

/** Removes the block and nothing else -> what changed. */
function remove({ target, chained }: Hooks): string {
  const text = read(target);
  if (text === null) return `no pre-commit in ${path.dirname(target)}: nothing to remove`;
  if (fs.existsSync(chained)) throw new Refusal(`${GATE_CHAINED} is left over from the old layout: run --init first (it folds that hook into pre-commit), then --uninstall`);
  const found = span(text);
  if (!found) {
    if (!isOldShim(text)) throw new Refusal(`${target} has no project-docs block: not installed by this tool, nothing removed`);
    fs.rmSync(target);
    return `removed ${target} (old whole-file shim)`;
  }
  const head = text.slice(0, found[0]),
    tail = text.slice(found[1]),
    bare = head.replace(/\n$/, "");
  // --init put a newline in front of the block: it goes too, unless it now ends the line above text another tool appended later.
  const rest = (tail === "" || bare === "" || bare.endsWith("\n") ? bare : head) + tail;
  const lines = rest.split("\n").filter((l) => !BLANK.test(l));
  if (!lines.length || (lines.length === 1 && lines[0]!.startsWith("#!"))) {
    fs.rmSync(target);
    return `removed ${target}: nothing else was in it`;
  }
  write(target, rest);
  return `removed the project-docs block from ${target}`;
}

async function state(repo: string, { target, chained }: Hooks): Promise<{ status: GateStatus | "leaky"; detail: string }> {
  const status = classify(read(target), fs.existsSync(chained));
  if (status === "ok" && !(await corpusIgnored(repo))) return { status: "leaky", detail: `the gate is installed but ${CORPUS}/ is not gitignored` };
  const detail = {
    ok: `${target} -> ${RUNS}`,
    missing: `no pre-commit in ${path.dirname(target)}`,
    foreign: `${target} has no project-docs block (--init adds one)`,
    stale: `${target} holds an older gate (old shim, other block text or leftover ${GATE_CHAINED}); re-run --init`,
  }[status];
  return { status, detail };
}

export const main = (argv: string[]): Promise<number> =>
  exitCode(async () => {
    const flag = { type: "boolean" } as const;
    let flags;
    try {
      flags = parseArgs({ args: argv, options: { init: flag, uninstall: flag, check: flag, help: { ...flag, short: "h" } } }).values;
    } catch (e) {
      process.stderr.write(`${(e as Error).message}\n`);
      return 2;
    }
    if (flags.help) {
      process.stdout.write(HELP);
      return 0;
    }
    const repo = requireRoot(),
      hooks = await hooksOf(repo);
    try {
      if (flags.init) {
        install(hooks).forEach(say);
        const added = await ignoreCorpus(repo);
        if (added !== null) say(added);
        return 0;
      }
      if (flags.uninstall) {
        say(remove(hooks));
        return 0;
      }
    } catch (e) {
      if (!(e instanceof Refusal)) throw e;
      say(`refusing: ${e.message}`);
      return 1;
    }
    const { status, detail } = await state(repo, hooks);
    say(`pre-commit gate: ${status} -- ${detail}`);
    if (status !== "ok") say(`  install it: ${nodeRun(TOOL, "--init")}`);
    return flags.check && status !== "ok" ? 1 : 0;
  });
