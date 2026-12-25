import {
  GATE_BEGIN,
  GATE_BLOCK,
  GATE_CHAINED,
  GATE_END,
  classify,
  isOldShim
} from "./chunk-RCDI3C3A.mjs";
import {
  exitCode,
  say
} from "./chunk-5RCVHQXE.mjs";
import {
  Refusal,
  gitCheckout,
  gitRun,
  requireRoot,
  toHost
} from "./chunk-2RD2VYHF.mjs";
import {
  PLUGIN_ROOT
} from "./chunk-5IZVCS4I.mjs";
import {
  DOCS_TABLE,
  nodeRun
} from "./chunk-2PWBDHSI.mjs";

// plugins/agent-pm-kit/lib/project-docs/git-hooks.ts
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
var HELP = `usage: git_hooks.mjs [--init | --uninstall | --check]

Install, verify and remove the project-docs pre-commit gate. Without an option: report its state.

  --init        add the gate block to pre-commit (created if absent) and keep docs/.agent/ out of git through info/exclude.
                Another shell hook keeps its body; the block goes after it, above a trailing exit
  --uninstall   remove the gate block and nothing else; a file left with only its shebang is deleted
  --check       exit 1 unless the gate is installed

The hook directory is the one git reads, core.hooksPath included.
A pre-commit that is no shell script (the pre-commit framework's Python hook) cannot take the block: --init refuses and says what to wire by hand.

Default: read-only
`;
var TOOL = path.join(PLUGIN_ROOT, "skills", "project-docs", "tools", "git_hooks.mjs");
var CORPUS = `docs/${DOCS_TABLE.PRIVATE}`;
var RUNS = "node ~/.agent-pm-kit/launch.mjs pre-commit";
var SHELL = /^#!\s*(?:\S*\/)?(?:env\s+(?:-\S+\s+)*)?(?:sh|bash|dash|zsh|ksh)(?:\s|$)/;
var BLANK = /^[ \t\r\n\f\v]*$/;
var read = (file) => fs.statSync(file, { throwIfNoEntry: false })?.isFile() ? fs.readFileSync(file, "latin1") : null;
var write = (file, text) => fs.writeFileSync(file, text, "latin1");
async function gitPath(repo, ...args) {
  const out = (await gitCheckout(repo, ["rev-parse", ...args]))?.replace(/\n$/, "");
  if (!out) throw new Refusal(`${repo} is no git checkout: no pre-commit hook to gate`);
  return path.resolve(repo, toHost(repo, out));
}
async function hooksOf(repo) {
  const dir = await gitPath(repo, "--git-path", "hooks");
  return { target: path.join(dir, "pre-commit"), chained: path.join(dir, GATE_CHAINED) };
}
async function corpusIgnored(repo) {
  const r = await gitRun(repo, ["check-ignore", "-q", `${CORPUS}/x`]).catch(() => null);
  return r?.rc === 0;
}
var excludeFile = async (repo) => path.join(await gitPath(repo, "--git-common-dir"), "info", "exclude");
async function ignoreCorpus(repo) {
  if (await corpusIgnored(repo)) return null;
  const file = await excludeFile(repo);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const had = read(file) ?? "";
  write(file, `${had}${had && !had.endsWith("\n") ? "\n" : ""}# Private project-docs corpus (agent-facing): never shipped.
/${CORPUS}/
`);
  return `added \`/${CORPUS}/\` to ${file.replaceAll(path.sep, "/")}`;
}
function span(text) {
  const exact = text.indexOf(GATE_BLOCK);
  if (exact >= 0) return [exact, exact + GATE_BLOCK.length];
  const begin = text.indexOf(GATE_BEGIN);
  if (begin < 0) return null;
  const end = text.indexOf(GATE_END, begin);
  if (end < 0) throw new Refusal(`\`${GATE_BEGIN}\` has no \`${GATE_END}\` after it: delete both marker lines and what lies between them by hand, then re-run --init`);
  const nl = text.indexOf("\n", end);
  return [begin, nl < 0 ? text.length : nl + 1];
}
function insertAt(text) {
  let start = text.length + 1;
  for (const line of text.split("\n").reverse()) {
    start -= line.length + 1;
    if (!BLANK.test(line) && !/^\s*#/.test(line)) return /^exit(\s|;|$)/.test(line) ? start : text.length;
  }
  return text.length;
}
function compose(target, pre, folded) {
  const shim = pre !== null && isOldShim(pre);
  if (folded !== null && pre !== null && !shim) throw new Refusal(`${GATE_CHAINED} and pre-commit both hold a hook: merge them by hand, then delete ${GATE_CHAINED}`);
  const base = folded ?? (shim ? "" : pre ?? "");
  const notes = [...shim ? [`old shim in ${target} replaced by the block`] : [], ...folded !== null ? [`${GATE_CHAINED} folded in above the block; it runs first`] : []];
  if (BLANK.test(base)) return { text: `#!/bin/sh
${GATE_BLOCK}`, notes: notes.length ? notes : [`created ${target}`] };
  const first = base.split("\n", 1)[0];
  if (first.startsWith("#!") && !SHELL.test(first)) {
    throw new Refusal(`${target} is not a shell script (${first}), so the gate cannot be added to it: have that tool run \`${RUNS}\` itself, or leave the gate out of this repository`);
  }
  const found = span(base);
  if (!found) {
    const at = insertAt(base);
    return { text: `${base.slice(0, at)}
${GATE_BLOCK}${base.slice(at)}`, notes: [...notes, `block added to ${target}${at < base.length ? " above its trailing exit" : ""}`] };
  }
  const text = base.slice(0, found[0]) + GATE_BLOCK + base.slice(found[1]);
  return { text, notes: [...notes, `${target}: block ${text === base ? "already current" : "rewritten"}`] };
}
var planned = ({ target, chained }) => compose(target, read(target), read(chained)).notes;
function install({ target, chained }) {
  const pre = read(target), folded = read(chained);
  const { text, notes } = compose(target, pre, folded);
  if (text === pre && folded === null) return notes;
  try {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    write(target, text);
    fs.chmodSync(target, fs.statSync(target).mode | 73);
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
function remove({ target, chained }) {
  const text = read(target);
  if (text === null) return `no pre-commit in ${path.dirname(target)}: nothing to remove`;
  if (fs.existsSync(chained)) throw new Refusal(`${GATE_CHAINED} is left over from the old layout: run --init first (it folds that hook into pre-commit), then --uninstall`);
  const found = span(text);
  if (!found) {
    if (!isOldShim(text)) throw new Refusal(`${target} has no project-docs block: not installed by this tool, nothing removed`);
    fs.rmSync(target);
    return `removed ${target} (old whole-file shim)`;
  }
  const head = text.slice(0, found[0]), tail = text.slice(found[1]), bare = head.replace(/\n$/, "");
  const rest = (tail === "" || bare === "" || bare.endsWith("\n") ? bare : head) + tail;
  const lines = rest.split("\n").filter((l) => !BLANK.test(l));
  if (!lines.length || lines.length === 1 && lines[0].startsWith("#!")) {
    fs.rmSync(target);
    return `removed ${target}: nothing else was in it`;
  }
  write(target, rest);
  return `removed the project-docs block from ${target}`;
}
async function state(repo, { target, chained }) {
  const status = classify(read(target), fs.existsSync(chained));
  if (status === "ok" && !await corpusIgnored(repo)) return { status: "leaky", detail: `the gate is installed but ${CORPUS}/ is not gitignored` };
  const detail = {
    ok: `${target} -> ${RUNS}`,
    missing: `no pre-commit in ${path.dirname(target)}`,
    foreign: `${target} has no project-docs block (--init adds one)`,
    stale: `${target} holds an older gate (old shim, other block text or leftover ${GATE_CHAINED}); re-run --init`
  }[status];
  return { status, detail };
}
var main = (argv) => exitCode(async () => {
  const flag = { type: "boolean" };
  let flags;
  try {
    flags = parseArgs({ args: argv, options: { init: flag, uninstall: flag, check: flag, help: { ...flag, short: "h" } } }).values;
  } catch (e) {
    process.stderr.write(`${e.message}
`);
    return 2;
  }
  if (flags.help) {
    process.stdout.write(HELP);
    return 0;
  }
  const repo = requireRoot(), hooks = await hooksOf(repo);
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

export {
  hooksOf,
  corpusIgnored,
  excludeFile,
  ignoreCorpus,
  planned,
  install,
  main
};
//# sourceMappingURL=chunk-NG2HXF57.mjs.map
