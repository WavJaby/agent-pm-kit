// SPDX-License-Identifier: MIT
// Personal store tool (tools/personal.mjs): validates entries, generates INDEX.md, imports an entry, reports the bound. Store layout, index head and the empty store are setup-rules.ts's; the Codex override is codex-setup.ts's.
// The one writer of INDEX.md once the store exists.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { owed, refuseOld } from "./legacy-state.ts";
import { setup as codex } from "./platform/codex-setup.ts";
import { Refusal, byText, isFile, message, present, readText, withRecordLock, writeIfChanged, type Json } from "./setup-files.ts";
import { syncPlatform } from "./setup-platform.ts";
import { INDEX_HEAD, personalIndex, personalStore, recordedModules, sharedDelivered } from "./setup-rules.ts";

const TYPES = ["user", "feedback", "tool", "reference"];
const NEEDS_WHY = ["feedback", "tool"]; // the rule: these say why and how to apply
const KEYS = ["name", "description", "type", "metadata"];
const MAX_ENTRIES = 100; // ~25 tokens a line -> ~3k tokens per session
const MAX_BYTES = 12_000; // half of Antigravity's 24,000 B per-file cap: the index loads through a rule file there
const SLUG = /^[a-z0-9][a-z0-9-]*$/;
const CONTINUATION = "<continuation line>"; // no real key: a value wrapped over lines

const HELP = `usage: personal.mjs {check,sync,bound,import} [FILE --type T [--slug S]]

Personal memory store: validate entries, generate the index, import an entry, report the bound.

Store: <state>/personal/ (rule personal-memory.md): entries/<slug>.md, one fact each, frontmatter name (= slug = file name), description (one line), type (${TYPES.join(" | ")}); feedback and tool bodies hold \`Why:\` and \`How to apply:\`.
index/INDEX.md is generated only here: one line per entry \`<slug> [type] -- description\`, sorted by slug; never edited by hand.

  check   validates every entry -> JSON {entries, problems: [{file, problem}]}; exit 1 on a problem. Read-only
  sync    check, then the bound (at most ${MAX_ENTRIES} entries, INDEX.md at most ${MAX_BYTES} B), then writes INDEX.md when changed and regenerates each Codex AGENTS.override.md that setup wrote; a problem or a bound breach -> exit 1, nothing written. A store that is a git repo gets one commit of its changes
  import FILE --type T [--slug S]
          writes FILE (a Claude auto-memory file or any markdown with frontmatter) as entries/<slug>.md with type T, then syncs. Slug: --slug, else FILE's name field, else its stem. An existing entry is never overwritten, an invalid one never written (exit 1)
  bound   JSON {entries, bytes, max_entries, max_bytes, over}; read-only

Reads: <state>/personal/entries/*.md, <state>/setup.json (Codex rule set), every Codex home's AGENTS.md + AGENTS.override.md, <state>/rules
Default: mutating
`;

class UsageError extends Error {}
type Row = { slug: string; type: string; description: string };
type Problem = { file: string; problem: string };

const entriesDir = (): string => path.join(personalStore(), "entries");
const quote = (v: string | undefined): string => (v === undefined ? "None" : `'${v}'`);

// ---- one entry

/** YAML quoted scalar -> its text (Claude auto-memory writes `description: "..."`); plain -> as is. */
function unquote(v: string): string {
  if (v.length >= 2 && v.startsWith('"') && v.endsWith('"')) {
    try {
      return JSON.parse(v) as string;
    } catch {
      return v.slice(1, -1);
    } // the double-quoted escapes used here (\" \\ \n) = JSON's
  }
  return v.length >= 2 && v.startsWith("'") && v.endsWith("'") ? v.slice(1, -1).replaceAll("''", "'") : v;
}

/** Flat `key: value` lines, the first of a key counts; an indented `type:` under `metadata:` (Claude auto-memory) counts as type. No frontmatter -> no keys, all body. */
function frontmatter(raw: string): { fm: Map<string, string>; body: string } {
  const text = raw.replace(/\r\n?/g, "\n"),
    m = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(text),
    fm = new Map<string, string>();
  if (!m) return { fm, body: text };
  const add = (k: string, v: string): void => {
    if (!fm.has(k)) fm.set(k, v);
  };
  for (const line of m[1]!.split("\n")) {
    const indented = /^\s/.test(line),
      kv = /^([^:]*):(.*)$/s.exec(line.trim());
    if (kv && (!indented || kv[1] === "type")) add(kv[1]!.trim(), unquote(kv[2]!.trim()));
    else if (!kv) add(CONTINUATION, line);
  }
  return { fm, body: m[2]! };
}

/** What is wrong with text as entries/<stem>.md; [] = valid. */
function problemsOf(stem: string, text: string): string[] {
  const { fm, body } = frontmatter(text),
    type = fm.get("type"),
    stray = [...fm.keys()].filter((k) => !KEYS.includes(k)).sort(byText);
  return [
    !SLUG.test(stem) && `file name ${quote(stem)} is no slug (a-z, 0-9, -)`,
    fm.get("name") !== stem && `name ${quote(fm.get("name"))} != file name ${quote(stem)}`,
    !fm.get("description") && "description missing or empty",
    !TYPES.includes(type ?? "") && `type ${quote(type)} not in ${TYPES.join("/")}`,
    stray.length > 0 && `unknown frontmatter keys [${stray.map(quote).join(", ")}] (a description over two lines?)`,
    !body.trim() && "empty body",
    NEEDS_WHY.includes(type ?? "") && !(body.includes("Why:") && body.includes("How to apply:")) && `type ${type} needs Why: and How to apply: lines`,
  ].filter((p) => p !== false);
}

// ---- the store

function load(): { rows: Row[]; problems: Problem[] } {
  const dir = entriesDir(),
    rows: Row[] = [],
    problems: Problem[] = [];
  for (const n of present(dir)
    ? fs
        .readdirSync(dir)
        .filter((f) => f.endsWith(".md"))
        .sort(byText)
    : []) {
    const file = path.join(dir, n),
      slug = n.slice(0, -3);
    let text: string;
    try {
      text = readText(file);
    } catch (e) {
      problems.push({ file, problem: `unreadable: ${message(e)}` });
      continue;
    }
    const bad = problemsOf(slug, text);
    problems.push(...bad.map((problem) => ({ file, problem })));
    if (bad.length) continue;
    const { fm } = frontmatter(text);
    rows.push({ slug, type: fm.get("type")!, description: fm.get("description")! });
  }
  return { rows, problems };
}

const indexText = (rows: readonly Row[]): string => INDEX_HEAD + rows.map((r) => `${r.slug} [${r.type}] -- ${r.description}\n`).join("");
function bound(rows: readonly Row[]): Json {
  const bytes = Buffer.byteLength(indexText(rows));
  return { entries: rows.length, bytes, max_entries: MAX_ENTRIES, max_bytes: MAX_BYTES, over: rows.length > MAX_ENTRIES || bytes > MAX_BYTES };
}

/** A store that is a git repo gets one commit of every change; a plain dir none. -> committed. */
function commit(subject: string): boolean {
  const store = personalStore();
  if (!present(path.join(store, ".git"))) return false;
  const git = (...args: string[]): number => {
    const r = spawnSync("git", ["-C", store, ...args], { encoding: "utf8", windowsHide: true });
    if (r.status === 0 || (r.status === 1 && args[0] === "diff")) return r.status; // diff --quiet: 1 = differences
    throw new Refusal(`git ${args.includes("commit") ? "commit" : args[0]} in ${store} failed: ${r.error?.message ?? r.stderr.trim()}`);
  };
  git("add", "-A");
  if (git("diff", "--cached", "--quiet") === 0) return false;
  git("-c", "user.name=personal.mjs", "-c", "user.email=personal@localhost", "commit", "-q", "-m", subject);
  return true;
}

type Report = { ok: boolean; out: Json };

/** Everything is checked before the first write: a refusal leaves the index and the overrides as they were. */
function sync(subject = "sync"): Report {
  return withRecordLock(() => {
    const { rows, problems } = load(),
      b = bound(rows),
      out = { problems, bound: b, written: [] as string[] };
    if (problems.length || b.over) return { ok: false, out };
    if (writeIfChanged(personalIndex(), indexText(rows))) out.written.push(personalIndex());
    out.written.push(...syncPlatform(codex, sharedDelivered(recordedModules()))); // Codex has no import syntax: its override carries a copy of the index
    return { ok: true, out: { ...out, committed: commit(subject) } };
  });
}

function importEntry(src: string, type: string, slugArg: string | undefined): Report {
  if (!isFile(src)) throw new Refusal(`${src}: no such file`);
  const { fm, body } = frontmatter(readText(src)),
    slug = slugArg || fm.get("name") || path.parse(src).name,
    dst = path.join(entriesDir(), `${slug}.md`);
  if (present(dst)) return { ok: false, out: { error: `${dst} exists: never overwritten; update it by hand, then sync` } };
  const text = `---\nname: ${slug}\ndescription: ${fm.get("description") ?? ""}\ntype: ${type}\n---\n\n${body.trim()}\n`,
    problems = problemsOf(slug, text); // slug, not the file's stem: one with a path in it is no slug
  if (problems.length) return { ok: false, out: { error: `invalid entry ${slug}, not written`, problems } };
  writeIfChanged(dst, text);
  const { ok, out } = sync(`import ${slug}`);
  if (ok) return { ok, out: { imported: dst, ...out } };
  fs.unlinkSync(dst);
  return { ok, out: { error: "sync refused, entry removed again", ...out } };
}

// ---- command line

/** Before a write: sync regenerates the Codex override from <state>/rules, which an old 0.1.x layout holds in another shape. */
function refuseOldLayout(): void {
  const why = refuseOld(owed(null, { scope: "global" }), null);
  if (why) throw new Refusal(why);
}

function check(): Report {
  const { rows, problems } = load();
  return { ok: !problems.length, out: { entries: rows.length, problems } };
}

function run(argv: string[]): number {
  let parsed;
  try {
    parsed = parseArgs({ args: argv, options: { type: { type: "string" }, slug: { type: "string" }, help: { type: "boolean", short: "h" } }, allowPositionals: true });
  } catch (e) {
    throw new UsageError(message(e));
  }
  const {
    values: v,
    positionals: [cmd, file, ...more],
  } = parsed;
  if (v.help || cmd === undefined) {
    process.stdout.write(HELP);
    return v.help ? 0 : 2;
  }
  let done: Report;
  if (cmd === "import") {
    if (file === undefined || more.length) throw new UsageError("import takes one FILE");
    if (!v.type || !TYPES.includes(v.type)) throw new UsageError(`import needs --type ${TYPES.join(" | ")}`);
    refuseOldLayout();
    done = importEntry(file, v.type, v.slug);
  } else {
    if (file !== undefined || v.type !== undefined || v.slug !== undefined) throw new UsageError(`${cmd} takes no arguments`);
    switch (cmd) {
      case "check":
        done = check();
        break;
      case "bound":
        done = { ok: true, out: bound(load().rows) };
        break;
      case "sync":
        refuseOldLayout();
        done = sync();
        break;
      default:
        throw new UsageError(`unknown command ${cmd}`);
    }
  }
  process.stdout.write(`${JSON.stringify(done.out, null, 1)}\n`);
  return done.ok ? 0 : 1;
}

/** CLI: argv after the script name -> exit code (1 = refused or a problem, 2 = usage). */
export function main(argv: string[]): number {
  try {
    return run(argv);
  } catch (e) {
    if (e instanceof UsageError) {
      process.stderr.write(`usage: personal.mjs {check,sync,bound,import}\npersonal.mjs: error: ${e.message}\n`);
      return 2;
    }
    if (!(e instanceof Refusal)) throw e;
    process.stderr.write(`personal.mjs: ${e.message}\n`);
    return 1;
  }
}
