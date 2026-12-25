// Fails when a file git would publish holds personal content.
//
// Scans tracked and untracked-not-ignored files. Under docs/ it also applies the project-docs leak predicate (lib/project-docs/project.ts privateRefs, the one drift.ts uses): a public doc citing the private corpus docs/.agent/ is a hit, and so is any path under docs/.agent itself (file or gitlink).
// --history scans every blob of every commit reachable from REV (default HEAD): a value removed in a later commit is still published with the history a clone gets.
// Generic patterns only. Personal words live in the private docs/.agent/.public-denylist (one JavaScript regex per line, flags `giu`, `#` comments; --denylist FILE replaces the path), absent in a clone and in CI: the summary line says whether it was read.
// stdout: one `<file>:<line>: <kind>: <match>` per hit (line 0 = the file name; --history puts the commit first), then the verdict; exit 1 on any hit.
// Reads: git ls-files (working tree) or git rev-list/diff-tree/cat-file (--history); docs/.agent/.public-denylist. Tests: plugins/agent-pm-kit/tests/test_lint_public.mjs.
// Default: read-only
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { DOCS_TABLE } from "../plugins/agent-pm-kit/lib/paths.ts";
import { isPrivate, privateRefs, sectionIds, walkTree } from "../plugins/agent-pm-kit/lib/project-docs/project.ts";
import { isMain, usageError } from "./repo_cli.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const DENYLIST = `docs/${DOCS_TABLE.DENYLIST}`;

const W = "\\p{L}\\p{N}_"; // letters of any script: JS \w and \b know ASCII only, so a CJK letter before a value would count as a word edge
const EDGE = `(?:(?<=[${W}])(?![${W}])|(?<![${W}])(?=[${W}]))`; // \b over W
const PATTERNS: Record<string, RegExp> = {
  "home path": new RegExp(`(?:${EDGE}[a-z]:[\\\\/]{1,4}users|(?<![${W}.])/(?:home|users))[\\\\/]{1,4}(?!public${EDGE}|runner)[a-z0-9_][${W}.\\-]*`, "giu"),
  "email": new RegExp(`${EDGE}[${W}.+\\-]+@(?!example\\.)[a-z0-9\\-]+(?:\\.[a-z0-9\\-]+)*\\.[a-z]{2,}${EDGE}`, "giu"),
  "uuid": new RegExp(`${EDGE}[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}${EDGE}`, "giu"),
  "account hash": new RegExp(`(?<![${W}\\-])(?=[0-9a-f]*[a-f])(?=[0-9a-f]*[0-9])[0-9a-f]{12}(?![${W}\\-])`, "gu"),
  "token": new RegExp(`${EDGE}(?:sk-ant-|ghp_|github_pat_|xox[bp]-)[${W}\\-]{10,}`, "gu"),
};
// synthetic values of the tests, exact
const ALLOWED = new Set([
  "7bc0261905eb",
  "aaaa00000001",
  "aaaa00000006",
  "bbbb00000002",
  "cccc00000003",
  "dddd00000004",
  "eeee00000005",
  "0e69b4ff-1111-4222-8333-444455556666",
  "11111111-1111-4111-8111-111111111111",
  "22222222-2222-4222-8222-222222222222",
  "33333333-3333-4333-8333-333333333333",
  "44444444-4444-4444-8444-444444444444",
  "55555555-5555-4555-8555-555555555555",
  "66666666-6666-4666-8666-666666666666",
]);

type Patterns = [kind: string, pattern: RegExp][];
type Found = { kind: string; match: string };
type Find = (line: string) => Found[];
/** line 0 = the file name. */
type Hit = Found & { line: number };
type Result = { hits: string[]; scanned: number; summary: string };

/** stdout as bytes, no size limit: the blobs of a whole history come through here. Throws on any git error. */
function git(root: string, args: readonly string[], input?: string): Buffer {
  const r = spawnSync("git", args, { cwd: root, input, maxBuffer: Infinity, windowsHide: true });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(`git ${args[0]}: ${r.stderr.toString().trim()}`);
  return r.stdout;
}
const fields = (out: Buffer): string[] => out.toString().split("\0").filter(Boolean);
const lines = (text: string): string[] => text.split(/\r\n|\r|\n/);

/** null: no such file. */
function denied(file: string): Patterns | null {
  if (!fs.existsSync(file)) return null;
  return lines(fs.readFileSync(file, "utf8")).flatMap((line, i): Patterns => {
    if (!line.trim() || line.startsWith("#")) return [];
    try {
      return [[`denylist line ${i + 1}`, new RegExp(line.trim(), "giu")]];
    } catch {
      throw new Error(`denylist line ${i + 1}: not a JavaScript regex`); // engine's message quotes the private line
    }
  });
}

/** Line -> its hits. Each distinct line is matched once: the blobs of a history repeat most of their lines. */
function matcher(patterns: Patterns): Find {
  const seen = new Map<string, Found[]>();
  return (line) => {
    let found = seen.get(line);
    if (!found) seen.set(line, (found = patterns.flatMap(([kind, pattern]) => (line.match(pattern) ?? []).filter((match) => !ALLOWED.has(match)).map((match) => ({ kind, match })))));
    return found;
  };
}
const scan = (name: string, text: string, find: Find): Hit[] => [name, ...lines(text)].flatMap((l, line) => find(l).map((f) => ({ line, ...f })));

const isPublicDoc = (file: string): boolean => file.startsWith("docs/") && !isPrivate(file.slice("docs/".length));

/** Section ids defined in the local private corpus and in none of the public texts; empty in a clone (no docs/.agent). */
function privateIds(root: string, publicTexts: Iterable<string>): Set<string> {
  const ids = new Set(walkTree(path.join(root, "docs", DOCS_TABLE.PRIVATE), [".md"]).files.flatMap((f) => [...sectionIds(fs.readFileSync(f, "utf8"))]));
  for (const text of publicTexts) for (const id of sectionIds(text)) ids.delete(id);
  return ids;
}

/** Private references of a docs/ path; one under docs/.agent is itself the leak. text null = a gitlink. */
function leaks(file: string, text: string | null, ids: ReadonlySet<string>): Hit[] {
  if (!file.startsWith("docs/")) return [];
  const rel = file.slice("docs/".length);
  if (isPrivate(rel)) return [{ line: 0, kind: text === null ? "private gitlink" : "private path", match: file }];
  return text !== null && file.endsWith(".md") ? privateRefs(text, rel, ids).map(({ line, target }) => ({ line, kind: "private ref", match: target })) : [];
}

/** Every hit of one file, as printed; at = its name, after the commit in a history scan. */
const report = (at: string, file: string, text: string | null, find: Find, ids: ReadonlySet<string>): string[] => [...(text === null ? [] : scan(file, text, find)), ...leaks(file, text, ids)].map((h) => `${at}:${h.line}: ${h.kind}: ${h.match}`);

function worktree(root: string, find: Find): Result {
  const texts = new Map<string, string | null>(); // null = a directory git lists as one entry (gitlink, or a nested repo it would add as one)
  for (const name of fields(git(root, ["ls-files", "-z", "--cached", "--others", "--exclude-standard"]))) {
    const file = name.replace(/\/+$/, ""),
      stat = fs.statSync(path.join(root, file), { throwIfNoEntry: false }); // no stat: deleted, not yet staged
    if (stat?.isDirectory()) texts.set(file, null);
    else if (stat?.isFile()) texts.set(file, fs.readFileSync(path.join(root, file), "utf8"));
  }
  const ids = privateIds(
    root,
    [...texts].flatMap(([file, text]) => (text !== null && isPublicDoc(file) ? [text] : [])),
  );
  const files = [...texts.values()].filter((t) => t !== null).length;
  return { hits: [...texts].flatMap(([file, text]) => report(file, file, text, find, ids)), scanned: files, summary: `${files} files` };
}

/** sha -> content, one git process for all of them. */
function blobs(root: string, shas: readonly string[]): Map<string, string> {
  const out = git(root, ["cat-file", "--batch"], shas.map((s) => `${s}\n`).join(""));
  let at = 0;
  return new Map(
    shas.map((sha) => {
      const start = out.indexOf("\n", at) + 1; // header: <sha> blob <size>
      const end = start + Number(out.toString("latin1", at, start).split(" ")[2]);
      at = end + 1;
      return [sha, out.toString("utf8", start, end)];
    }),
  );
}

/** Every (path, blob) of every commit up to rev; each hit is reported once, at the oldest commit holding that blob at that path. */
function history(root: string, rev: string, find: Find): Result {
  const commits = git(root, ["rev-list", "--reverse", rev, "--"]).toString(); // oldest first
  const first = new Map<string, { commit: string; file: string; sha: string | null }>(); // sha null = gitlink: its content is another repo; its path alone may be the leak
  let commit = "",
    entry: string[] | null = null;
  // What each commit changes against its first parent is enough: an unchanged entry was seen at that parent, one a merge brings in at the branch it came from.
  for (const field of fields(git(root, ["diff-tree", "--stdin", "--root", "-r", "-z", "--no-renames", "--ignore-submodules=none", "--diff-merges=first-parent"], commits))) {
    if (entry) {
      const [, mode, , sha] = entry,
        link = mode === "160000",
        key = link ? field : `${field}\0${sha}`;
      if (mode !== "000000" && !first.has(key)) first.set(key, { commit, file: field, sha: link ? null : sha! }); // 000000: deleted
      entry = null;
    } else if (field.startsWith(":"))
      entry = field.split(" "); // :<old mode> <mode> <old sha> <sha> <status>, then the path
    else commit = field;
  }
  const found = [...first.values()],
    text = blobs(root, [...new Set(found.flatMap(({ sha }) => sha ?? []))]);
  const ids = privateIds(
    root,
    found.flatMap(({ file, sha }) => (sha !== null && isPublicDoc(file) ? [text.get(sha)!] : [])),
  );
  const hits = found.flatMap(({ commit: c, file, sha }) => report(`${c.slice(0, 7)} ${file}`, file, sha === null ? null : text.get(sha)!, find, ids));
  const count = commits.split("\n").length - 1;
  return { hits, scanned: count, summary: `${count} commits, ${text.size} blobs` };
}

const USAGE = "usage: lint_public.ts [-h] [--history [REV]] [--denylist FILE]";
const HELP = `${USAGE}

Fails when a file git would publish holds personal content.

options:
  --history [REV]  scan every commit reachable from REV (default HEAD) instead of the working tree
  --denylist FILE  personal patterns (default ${DENYLIST})
`;

export function main(argv: readonly string[], root = ROOT, print: (line: string) => void = console.log): number {
  // parseArgs has no option with an optional value: a bare --history gets its default here
  const args = argv.flatMap((a, i) => (a === "--history" && (argv[i + 1] ?? "-").startsWith("-") ? ["--history=HEAD"] : [a]));
  let values;
  try {
    ({ values } = parseArgs({ args, options: { history: { type: "string" }, denylist: { type: "string" }, help: { type: "boolean", short: "h" } } }));
  } catch (e) {
    return usageError(USAGE, (e as Error).message);
  }
  if (values.help) {
    print(HELP.trimEnd());
    return 0;
  }
  const words = denied(values.denylist ?? path.join(root, DENYLIST)),
    find = matcher([...Object.entries(PATTERNS), ...(words ?? [])]);
  const { hits, scanned, summary } = values.history === undefined ? worktree(root, find) : history(root, values.history, find);
  for (const hit of hits) print(hit);
  const failed = hits.length > 0;
  print(`lint_public${values.history === undefined ? "" : ` --history ${values.history}`}: ${failed ? "FAIL" : "PASS"} ${hits.length} hits, ${summary}, denylist ${words ? "read" : "absent"}`);
  return failed || !scanned ? 1 : 0;
}

if (isMain(import.meta.url)) process.exitCode = main(process.argv.slice(2));
