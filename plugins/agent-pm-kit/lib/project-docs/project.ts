// SPDX-License-Identifier: MIT
// What every docs tool agrees on beyond lib/paths.ts (roots, layout table, notes keys): the corpus and its grammar, the module mirror, the ledger, and git run where the files live.
// root = the project root (paths.ts projectRoot); rel = docs-relative posix path.
import { spawn } from "node:child_process";
import type { ChildProcessByStdio } from "node:child_process";
import fs from "node:fs";
import type { Socket } from "node:net";
import path from "node:path";
import type { Readable, Writable } from "node:stream";
import { NODES_SEP } from "../brief.ts";
import { locked, writeFileAtomic } from "../lockfile.ts";
import { AGENTS_MD, codeRootEntry, DOCS_TABLE, docsPaths, findRoot, isPrivateRepo, layoutOn, mainCheckout, optInLines, projectRoot, projectStateRoot, realPath, RULES_DIR, stateOn } from "../paths.ts";
import { SESSION_ENVS } from "../platform/types.ts";

const { PRIVATE, ARCHIVE, LEGACY, REFERENCE } = DOCS_TABLE;

/** A tool stops on purpose: its entry prints the message and exits 1, no stack. */
export class Refusal extends Error {}

const isFile = (p: string): boolean => {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
};
const isDir = (p: string): boolean => {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
};
/** File text, "" when it cannot be read. */
const textOf = (file: string): string => {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return "";
  }
};
/** [before, after] the first sep; after = null when s holds none. */
const cut = (s: string, sep: string): [string, string | null] => {
  const i = s.indexOf(sep);
  return i < 0 ? [s, null] : [s.slice(0, i), s.slice(i + sep.length)];
};
const escaped = (s: string): string => s.replace(/[\\^$.*+?()[\]{}|/-]/g, "\\$&");

/** Path order of every listing: component by component, case ignored on Windows, so `a/b` stands before `a-b` on every host. */
export const sorted = (files: Iterable<string>): string[] =>
  [...files]
    .map((f) => [(process.platform === "win32" ? f.toLowerCase() : f).replaceAll(path.sep, "\0"), f] as const)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([, f]) => f);

export const relPosix = (file: string, dir: string): string => path.relative(dir, file).split(path.sep).join("/");

// --- project roots ---

/** The linked worktree (or submodule) cwd sits in: the nearest checkout when its .git is a file, else null. */
export function linkedWorktree(cwd: string = process.cwd()): string | null {
  const git = findRoot(realPath(cwd), [".git"]);
  return git !== null && isFile(path.join(git, ".git")) ? git : null;
}

/** projectRoot(cwd) for a tool: refuses where there is none, and a docs/.agent in a linked worktree that is no worktree of the main corpus's repo (a hook only skips that one): its contents belong in the main corpus. */
export function requireRoot(cwd: string = process.cwd()): string {
  const root = projectRoot(cwd);
  const worktree = linkedWorktree(cwd);
  const main = worktree === null ? null : mainCheckout(worktree);
  if (main !== null && main !== worktree && !isPrivateRepo(main)) {
    const own = findRoot(realPath(cwd), [`docs/${PRIVATE}`], worktree);
    if (own !== null && own !== root) {
      throw new Refusal(`${path.join(own, "docs", PRIVATE)} is in a linked worktree and is no worktree of the repo of ${path.join(main, path.relative(worktree!, own), "docs", PRIVATE)}: the corpus belongs to the repo and is read from the main checkout. Move what it holds there, then delete it.`);
    }
  }
  if (root === null) {
    throw new Refusal(`no project root above the working directory: looked for ${DOCS_TABLE.ROOT_MARKERS.join(", ")}\n\`mkdir -p docs/${PRIVATE}\` at the project root marks it as one (a git repo needs nothing); then \`docs_state.mjs init\` starts project-docs there.`);
  }
  return root;
}

/** The code checkout the docs cite: flag (--code-root, relative to cwd: `.` in a worktree = that worktree), else docs/.agent/.code-root (relative to the project), else the project. */
export function codeRoot(root: string, flag?: string): string {
  if (flag !== undefined) return realPath(flag);
  const entry = codeRootEntry(root);
  return entry === null ? root : realPath(path.resolve(root, entry));
}

/** Nearest dir at or above dir holding .git, the corpus's own repo included; null outside git. No process: a batch then asks git once per repo. */
export function repoTop(dir: string): string | null {
  for (let d = path.resolve(dir); ; d = path.dirname(d)) {
    if (fs.existsSync(path.join(d, ".git"))) return d;
    if (path.dirname(d) === d) return null;
  }
}

// --- instruction files ---
const INSTRUCTION_FILES: readonly string[] = ["CLAUDE.md", "AGENTS.md", AGENTS_MD];

/** An editable project instruction file, repo-relative posix; the generated .claude/CLAUDE.md is none. */
export const isInstructionFile = (rel: string): boolean => INSTRUCTION_FILES.includes(rel) || (rel.endsWith(".md") && path.posix.dirname(rel) === RULES_DIR);

/** The existing ones under root, from disk: .agents is a repo of its own, invisible to `git ls-files`. */
export function instructionFiles(root: string): string[] {
  const rules = path.join(root, RULES_DIR);
  const names = isDir(rules) ? fs.readdirSync(rules).filter((n) => n.endsWith(".md")) : [];
  return [...INSTRUCTION_FILES.map((n) => path.join(root, n)), ...sorted(names.map((n) => path.join(rules, n)))].filter(isFile);
}

// --- kind and retirement: location first ---
// Retired = under ARCHIVE, nothing else (no `kind: archive`, no `status: stale`): archiving is a prefix added to the live path.
export const ONE_LINE_MAX_WORDS = 15; // one_line of a doc (frontmatter) and of a tool (docstring first line): the same listing-row budget
export const LIVE_TOPS: readonly string[] = ["report", "plan", "papers", "reference"]; // live top-level dirs ARCHIVE may mirror
export const KINDS = [
  "plan", // a proposed or in-progress change
  "evidence", // numbers from an actual run
  "state", // the current mainline; changes as work advances
  "unscheduled-finding", // identified, deliberately not planned; derived under report/
  "paper-study", // notes on an external paper; derived for papers/<p>/README.md
  "reference", // how a code module works now; derived under reference/ outside evidence/
  "index", // lists other documents; derived for a README with the index markers at .agent/ or directly under a live top dir
] as const;
export type Kind = (typeof KINDS)[number];
export const STATUSES = ["live", "superseded", "unknown"] as const; // superseded needs superseded_by; retired = ARCHIVE, not a status
export const INDEX_BEGIN = "<!-- index:begin -->"; // the index table between them is generated
export const INDEX_END = "<!-- index:end -->";
export const EVIDENCE_DIR = "evidence";
const README = "README.md";

export const DATE = "20\\d{2}-\\d{2}-\\d{2}";
export const ISO_DATE = new RegExp(`(?<![\\p{L}\\p{N}_])${DATE}(?![\\p{L}\\p{N}_])`, "gu");
/** A live doc under evidence/ says in `measured` when its numbers were taken. */
export const needsMeasured = (rel: string): boolean => !isArchived(rel) && rel.split("/").slice(0, -1).includes(EVIDENCE_DIR);
export const isPrivate = (rel: string): boolean => cut(rel, "/")[0] === PRIVATE;
const atOrUnder = (rel: string, dir: string): boolean => rel === dir || rel.startsWith(`${dir}/`);
export const isArchived = (rel: string): boolean => atOrUnder(rel, ARCHIVE);
/** Machine output and the hidden-notes tree: under docs/, no document. */
export const isUnmanaged = (rel: string): boolean => DOCS_TABLE.UNMANAGED.some((u) => atOrUnder(rel, u));

/** The kind the path (or the index markers) already states; null = working set or public doc, where `kind` is written. An archived doc keeps the kind of the live path it mirrors.
 * Index markers count only at the .agent/ root or directly under a live top dir: a deeper README is a working-set doc. */
export function locationKind(rel: string, text = ""): Kind | null {
  if (atOrUnder(rel, LEGACY)) return null;
  const parts = (isArchived(rel) ? `${PRIVATE}${rel.slice(ARCHIVE.length)}` : rel).split("/");
  if (parts[0] !== PRIVATE) return null;
  const [, top, ...rest] = parts;
  const home = parts.length === 2 || (parts.length === 3 && LIVE_TOPS.includes(top!));
  if (home && parts.at(-1) === README && text.includes(INDEX_BEGIN) && text.includes(INDEX_END)) return "index";
  if (!rest.length) return null;
  if (top === "report") return "unscheduled-finding";
  if (top === "reference" && !rest.slice(0, -1).includes(EVIDENCE_DIR)) return "reference";
  return top === "papers" && rest.length === 2 && rest[1] === README ? "paper-study" : null;
}

/** Effective kind: the location's, else the frontmatter's as written (any word). */
export const docKind = (rel: string, text: string, written: string | null | undefined): string | null => locationKind(rel, text) ?? (written || null);

// --- the corpus on disk ---

/** Entries of docs/.agent/.external-roots as written: one directory per line, relative to the project root or absolute. A `#` comments a whole line only (a path may hold one). */
export const externalRootEntries = (root: string): string[] =>
  textOf(path.join(root, "docs", DOCS_TABLE.EXTERNAL_ROOTS))
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#"));

/** Directories outside the corpus a name may resolve under: the declared entries, then extra (--external-root flags). Declared, not derived: the names are in the text, the places are not. */
export const externalRoots = (root: string, extra: readonly string[] = []): { entry: string; dir: string }[] => [...externalRootEntries(root), ...extra].map((entry) => ({ entry, dir: path.resolve(root, entry) }));

/** Docs-relative prefixes of the project's own, human-maintained docs: external roots inside docs/ but outside docs/.agent ("" = every public doc). Read-only for every tool: not walked, judged, moved or rewritten.
 * Dispatch-only (state on, `layout: off`) implies [""]: the user's docs are never ours. */
export function ownRoots(root: string): string[] {
  if (stateOn(root) && !layoutOn(root)) return [""];
  const docs = realPath(path.join(root, "docs"));
  return externalRoots(root)
    .map(({ dir }) => relPosix(realPath(dir), docs))
    .filter((rel) => rel !== ".." && !rel.startsWith("../") && !path.isAbsolute(rel) && !isPrivate(rel));
}
export const isOwn = (rel: string, roots: readonly string[]): boolean => !isPrivate(rel) && roots.some((r) => r === "" || atOrUnder(rel, r));

const NOT_WALKED = new Set([".venv", ".uv-cache", ".git"]); // .git: docs/.agent's own repo

/** Files (with one of suffixes; none given: all) and directories below dir, in path order; links to directories are listed, not entered; an unreadable directory is empty. */
export function walkTree(dir: string, suffixes?: readonly string[]): { files: string[]; dirs: string[] } {
  const files: string[] = [],
    dirs: string[] = [];
  const walk = (here: string): void => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(here, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const p = path.join(here, e.name);
      if (e.isDirectory() || (e.isSymbolicLink() && isDir(p))) {
        if (NOT_WALKED.has(e.name)) continue;
        dirs.push(p);
        if (e.isDirectory()) walk(p);
      } else if (!suffixes || suffixes.some((s) => e.name.endsWith(s))) files.push(p);
    }
  };
  walk(dir);
  return { files: sorted(files), dirs: sorted(dirs) };
}

const PAPER_SOURCE_RE = new RegExp(
  `^${DOCS_TABLE.PAPER_SOURCE.split("/")
    .map((s) => (s === "**" ? "[^]+" : s === "*" ? "[^/]+" : escaped(s)))
    .join("/")}$`,
);
/** A file of a fetched e-print (papers/<paper>/source/): the authors' text verbatim, not ours. */
export const isPaperSource = (rel: string): boolean => PAPER_SOURCE_RE.test(rel);

/** The managed markdown of the corpus, absolute, in path order: no paper sources, none of the project's own docs. */
export function corpusDocs(root: string): string[] {
  const docs = path.join(root, "docs"),
    own = ownRoots(root);
  return walkTree(docs, [".md"]).files.filter((f) => {
    const rel = relPosix(f, docs);
    return !isPaperSource(rel) && !isOwn(rel, own);
  });
}

// Entries never legal in public docs/: one there = a 0.1.x layout. `memory`: a retired dir name.
const PRIVATE_ONLY: readonly string[] = ["memory", "report", "plan", "papers", "archive", "HANDOFF.md", "hidden-note", ".project-docs"];
// State the hooks and tools rewrite: never committed. `*` covers the hook prefix (.codex-drift-state). The ledger is tracked: its rows are the only home of manager requests.
const PRIVATE_IGNORE: readonly string[] = [".*drift-state", "hidden-note/.notes-index.json", ".*notes-stop-state", ".ledger.lock", ".hook-log*"];

/** PRIVATE_ONLY entries in public docs/ that hold a file at any depth, the project's own docs excepted. */
export function misplacedPrivate(root: string): string[] {
  const own = ownRoots(root);
  return PRIVATE_ONLY.filter((name) => {
    const p = path.join(root, "docs", name);
    return !isOwn(name, own) && (isFile(p) || walkTree(p).files.length > 0);
  });
}

/** docs/.agent/.gitignore holds every PRIVATE_IGNORE line (its own lines and endings kept); then a first commit of everything, or a commit into the existing repo. -> what it did. */
export async function initPrivateRepo(root: string, message: string): Promise<string> {
  const { privateDir } = docsPaths(root),
    ignore = path.join(privateDir, ".gitignore");
  const { text, newline } = isFile(ignore) ? readDoc(ignore) : { text: "", newline: "\n" as const };
  const have = new Set(text.split("\n").map((l) => l.trim()));
  const missing = PRIVATE_IGNORE.filter((l) => !have.has(l));
  if (missing.length) writeDoc(ignore, `${text}${text && !text.endsWith("\n") ? "\n" : ""}${missing.join("\n")}\n`, newline);
  const existed = fs.existsSync(path.join(privateDir, ".git"));
  if (!existed) {
    await corpusGit(privateDir, ["init", "-q"]);
    await corpusGit(privateDir, ["config", "core.autocrlf", "false"]); // a host `true` warns on every commit and restores CRLF, while the tools write LF
  }
  await corpusGit(privateDir, ["add", "-A"]);
  if (existed && !(await corpusGit(privateDir, ["status", "--porcelain"])).trim()) return `docs/${PRIVATE} repo: nothing to commit`;
  await corpusGit(privateDir, ["commit", "-q", "-m", message]);
  return `docs/${PRIVATE} repo: ${existed ? "committed" : "created, baseline committed"}`;
}

/** Checks out the paper sources at or under each rel (`.agent/papers/<p>`, a file in it, `.agent`) that a sparse corpus worktree leaves out (lib/worktree-set.ts SPARSE_MEMBER). -> the papers with a left-out file; write false: only named.
 * Absent sources read as "no paper" and stay behind a move (`git rm` keeps skip-worktree entries), so both callers run this first. */
export async function materialize(root: string, rels: readonly string[], { write = true } = {}): Promise<string[]> {
  const member = docsPaths(root).privateDir;
  const specs = rels.filter((r) => atOrUnder(r, PRIVATE)).map((r) => r.slice(PRIVATE.length + 1) || ".");
  if (!specs.length || !fs.existsSync(path.join(member, ".git"))) return []; // a plain dir: git would answer for the outer repo
  if ((await exec(["git", "-C", member, "config", "--bool", "core.sparseCheckout"])).stdout.toString().trim() !== "true") return [];
  const listed = await corpusGit(member, ["--literal-pathspecs", "ls-files", "-t", "-z", "--", ...specs]);
  const leftOut = listed.split("\0").filter((l) => l.startsWith("S ") && isPaperSource(`${PRIVATE}/${l.slice(2)}`)); // S = skip-worktree
  const papers = [...new Set(leftOut.map((l) => l.slice(2).split("/")[1]!))].sort();
  if (papers.length && write) {
    const pattern = DOCS_TABLE.PAPER_SOURCE.slice(PRIVATE.length); // member-relative; the paper's name literal in gitignore syntax
    await corpusGit(member, ["sparse-checkout", "add", "--stdin"], papers.map((p) => `${pattern.replace("*", () => p.replace(/[\\*?[\]!#]/g, "\\$&"))}\n`).join(""));
  }
  return papers;
}

// --- read and write a document ---
export type Newline = "\n" | "\r\n";
const UTF8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }); // ignoreBOM: a BOM stays in the text, so a rewrite keeps it

/** The text with \n line ends, and the file's own line end (mixed: the majority) for writeDoc. Throws on a file that cannot be read or is not UTF-8: a rewrite would destroy it. */
export function readDoc(file: string): { text: string; newline: Newline } {
  const bytes = fs.readFileSync(file);
  let raw: string;
  try {
    raw = UTF8.decode(bytes);
  } catch {
    throw new Error(`${file}: not UTF-8`);
  }
  const text = raw.replaceAll("\r\n", "\n");
  const crlf = raw.length - text.length,
    all = raw.split("\n").length - 1;
  return { text, newline: crlf && crlf * 2 >= all ? "\r\n" : "\n" };
}

/** Writes text with newline as its line end, atomically; missing parent directories are made. */
export function writeDoc(file: string, text: string, newline: Newline = "\n"): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  writeFileAtomic(file, text.replace(/\r?\n/g, newline));
}

// --- git runs where the files live ---
// Windows git on a WSL share (\\wsl.localhost\<d>\..., \\wsl$\<d>\...) reads every object over 9P (`status` 2.2-3.7 s against 0.14-0.6 s), cannot read WSL symlinks and applies the host's core.autocrlf, so it calls clean worktrees dirty.
// There git runs inside the distro. Tier = probe, once per distro and process: the path names the distro and `git --version` answers in it; never an env var. Probe failed -> host git, the reason in gitRunner.
// One shell per distro carries all calls: a wsl.exe launch costs ~0.2 s and launches serialize host-wide, git in the VM costs milliseconds.
export type Ran = { rc: number; stdout: Buffer; stderr: Buffer };

/** Runs argv to its end; rejects when it cannot start. */
const exec = (argv: readonly string[], input?: string): Promise<Ran> =>
  new Promise((resolve, reject) => {
    const child = spawn(argv[0]!, argv.slice(1), { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    const out: Buffer[] = [],
      err: Buffer[] = [];
    child.stdout.on("data", (b: Buffer) => out.push(b));
    child.stderr.on("data", (b: Buffer) => err.push(b));
    child.on("error", reject);
    child.on("close", (rc) => resolve({ rc: rc ?? -1, stdout: Buffer.concat(out), stderr: Buffer.concat(err) }));
    child.stdin.on("error", () => {}); // it ended without reading its input: rc tells
    child.stdin.end(input);
  });

/** Host git in the corpus repo, which lives where the agent runs; throws when it fails. */
async function corpusGit(dir: string, args: readonly string[], input?: string): Promise<string> {
  const r = await exec(["git", "-C", dir, ...args], input);
  if (r.rc !== 0) throw new Refusal(`git ${args.join(" ")} (in ${dir}): ${(r.stderr.toString() || r.stdout.toString()).trim()}`);
  return r.stdout.toString();
}

const WSL_SHARE = /^([\\/])\1wsl(?:\.localhost|\$)\1([^\\/]+)/i; // 1 = the slash, 2 = the distro
/** The path git sees for a root: POSIX inside its distro, else unchanged. For `-C` only. */
const toRunner = (p: string): string => {
  const m = WSL_SHARE.exec(p);
  return m ? p.slice(m[0].length).replaceAll("\\", "/") || "/" : p;
};

/** A path git printed for root, seen from this host: POSIX under a WSL root -> its share, in root's spelling (both runners print POSIX there); any other unchanged. */
export function toHost(root: string, printed: string): string {
  const m = WSL_SHARE.exec(root);
  return m && printed.startsWith("/") && !printed.startsWith("//") ? m[0] + printed.replaceAll("/", m[1]!) : printed;
}

// Request: `<n>\n` + n lines of sh-quoted command (`read` is the one exact reader every sh has). Reply: `<rc> <stdout bytes> <stderr bytes>\n` + both, through files first since git output holds NUL.
// The command runs in a subshell, so `exit` or `cd` in it cannot end or move the loop. EOF on stdin (this process ends) ends the loop and its temp dir.
const COPROCESS_LOOP = String.raw`t=$(mktemp -d) || exit 1
trap 'rm -rf "$t"' EXIT
trap 'exit 1' HUP INT TERM
while IFS= read -r n; do
  s=
  while [ "$n" -gt 0 ] && IFS= read -r l; do s="$s$l
"; n=$((n - 1)); done
  (eval "$s") >"$t/o" 2>"$t/e" </dev/null
  rc=$?
  printf '%s %s %s\n' "$rc" $(wc -c <"$t/o") $(wc -c <"$t/e")
  cat "$t/o" "$t/e"
done`;
const FRAME_MS = 10_000; // half the session-start hook's budget (lib/project-state.ts TOOL_TIMEOUT_MS), the other half for the rerun; one git call in the VM measured <= 0.6 s
const CLOSED = "output closed";
const quoted = (s: string): string => `'${s.replaceAll("'", "'\\''")}'`;

class CoprocessDead extends Error {}

/** A shell running COPROCESS_LOOP, one call at a time. Once it stops answering it stays dead: that call rejects with CoprocessDead, later ones give null, and the caller starts one process per call. */
export class Coprocess {
  dead: string | null = null;
  readonly #child: ChildProcessByStdio<Writable, Readable, null>;
  readonly #deadlineMs: number;
  readonly #exit: Promise<number>;
  #got: Buffer = Buffer.alloc(0); // header-sized until a frame's length is known
  #body: Buffer[] = []; // what came after #got
  #size = 0; // bytes in both
  #ended: string | null = null;
  #wake = (): void => {};
  #last: Promise<unknown> = Promise.resolve();

  /** shell: the argv that starts a POSIX sh, `-c <loop>` appended. */
  constructor(shell: readonly string[], deadlineMs = FRAME_MS) {
    this.#deadlineMs = deadlineMs;
    const child = (this.#child = spawn(shell[0]!, [...shell.slice(1), "-c", COPROCESS_LOOP], { stdio: ["pipe", "pipe", "ignore"], windowsHide: true }));
    child.on("error", (e) => this.#end(`did not start (${e.message})`));
    child.stdin.on("error", (e) => this.#end(`pipe failed (${e.message})`));
    child.stdout.on("data", (b: Buffer) => {
      this.#body.push(b);
      this.#size += b.length;
      this.#wake();
    });
    this.#exit = new Promise((resolve) => {
      child.on("close", (rc) => {
        this.#end(CLOSED);
        resolve(rc ?? -1);
      });
    });
    for (const h of [child, child.stdin as Socket, child.stdout as Socket]) h.unref?.(); // idle, it never keeps this process alive; a running call holds it by its timer; Bun pipes lack unref
  }

  run(argv: readonly string[], input?: string): Promise<Ran | null> {
    const call = this.#last.then(() => this.#call(argv, input));
    this.#last = call.catch(() => {});
    return call;
  }

  /** Ends the loop; -> its exit code. */
  close(): Promise<number> {
    this.#child.stdin.end();
    for (const h of [this.#child, this.#child.stdin as Socket, this.#child.stdout as Socket]) h.ref?.(); // the pipes too: `close` follows them, and the child can be gone first
    return this.#exit;
  }

  /** Everything it printed that was no frame, once it has ended (wsl.exe gives its reasons in UTF-16 on stdout). */
  async lastWords(): Promise<{ rc: number; text: string }> {
    const rc = await this.close();
    const said = this.#join();
    return { rc, text: said.toString(said.includes(0) ? "utf16le" : "utf8").trim() };
  }

  #end(why: string): void {
    this.#ended ??= why;
    this.#wake();
  }

  #join(): Buffer {
    if (this.#body.length) [this.#got, this.#body] = [Buffer.concat([this.#got, ...this.#body]), []];
    return this.#got;
  }

  async #until(ready: () => boolean): Promise<void> {
    while (!ready()) {
      if (this.#ended !== null) throw new Error(this.#ended);
      await new Promise<void>((resolve) => {
        this.#wake = resolve;
      });
    }
  }

  async #call(argv: readonly string[], input?: string): Promise<Ran | null> {
    if (this.dead !== null) return null;
    const command = `${input === undefined ? "" : `printf %s ${quoted(input)} | `}${argv.map(quoted).join(" ")}`; // a pipeline's rc = its last command's
    const timer = setTimeout(() => {
      this.#end(`no frame in ${this.#deadlineMs / 1000} s`);
    }, this.#deadlineMs);
    try {
      this.#child.stdin.write(`${command.split("\n").length}\n${command}\n`);
      await this.#until(() => this.#join().includes(10));
      const start = this.#got.indexOf(10) + 1,
        head = this.#got.toString("latin1", 0, start);
      const m = /^(\d+) +(\d+) +(\d+)\n$/.exec(head);
      if (!m) throw new Error(`bad header ${JSON.stringify(head.slice(0, 40))}`);
      const [rc, out, err] = m.slice(1).map(Number) as [number, number, number];
      await this.#until(() => this.#size >= start + out + err).catch((e: Error) => {
        throw e.message === CLOSED ? new Error(`short frame (${this.#size - start} of ${out + err} bytes)`) : e;
      });
      const frame = this.#join().subarray(start);
      this.#got = frame.subarray(out + err);
      this.#size = this.#got.length;
      return { rc, stdout: frame.subarray(0, out), stderr: frame.subarray(out, out + err) };
    } catch (e) {
      this.dead = (e as Error).message;
      this.#child.kill();
      throw new CoprocessDead(this.dead);
    } finally {
      clearTimeout(timer);
    }
  }
}

export type Runner = { name: string; fallback: string | null }; // name: host | wsl:<distro>; fallback: why a WSL root got host git
type Tier = { shell: Coprocess } | { why: string };

/** The git transport. wsl: argv prefix that runs a command inside a distro (test seam). */
export function openGit(wsl: (distro: string) => string[] = (distro) => ["wsl.exe", "-d", distro, "--exec"]) {
  const tiers = new Map<string, Promise<Tier>>();
  const inDistro = (root: string, args: readonly string[]): string[] => ["git", "-C", toRunner(root), "--no-optional-locks", ...args]; // the distro user owns the checkout: no safe.directory

  async function probe(distro: string): Promise<Tier> {
    const shell = new Coprocess([...wsl(distro), "sh"]);
    try {
      const r = await shell.run(["git", "--version"]);
      if (r!.rc === 0 && r!.stdout.toString().startsWith("git version")) return { shell };
      await shell.close();
      return { why: `rc ${r!.rc}: ${(r!.stderr.toString() || r!.stdout.toString()).trim().slice(0, 120)}` };
    } catch (e) {
      const { rc, text } = await shell.lastWords();
      return { why: `rc ${rc}: ${text.slice(0, 120) || (e as Error).message}` };
    }
  }
  /** null: root is no WSL share. */
  function tierOf(root: string): Promise<{ distro: string; tier: Tier }> | null {
    const distro = WSL_SHARE.exec(root)?.[2];
    if (distro === undefined) return null;
    let tier = tiers.get(distro);
    if (!tier) tiers.set(distro, (tier = probe(distro)));
    return tier.then((t) => ({ distro, tier: t }));
  }
  async function runner(root: string): Promise<Runner> {
    const at = await tierOf(root);
    if (!at) return { name: "host", fallback: null };
    return "why" in at.tier ? { name: "host", fallback: at.tier.why } : { name: `wsl:${at.distro}`, fallback: null };
  }
  /** argv of `git ARGS` in root as one process of its own. safe.directory for this call only: Windows git refuses a checkout another user owns, a WSL share included. No optional locks: a read never refreshes an index. */
  async function argv(root: string, args: readonly string[]): Promise<string[]> {
    const at = await tierOf(root);
    return at && "shell" in at.tier ? [...wsl(at.distro), ...inDistro(root, args)] : ["git", "-C", root, "-c", `safe.directory=${root}`, "--no-optional-locks", ...args];
  }
  /** `git ARGS` in root; rejects when git cannot start. */
  async function run(root: string, args: readonly string[], input?: string): Promise<Ran> {
    const at = await tierOf(root);
    if (at && "shell" in at.tier) {
      try {
        const r = await at.tier.shell.run(inDistro(root, args), input);
        if (r) return r;
      } catch (e) {
        if (!(e instanceof CoprocessDead)) throw e;
        process.stderr.write(`git shell in wsl:${at.distro} stopped (${e.message}); later git calls start one wsl.exe each\n`);
      }
    }
    return exec(await argv(root, args), input);
  }
  return { runner, argv, run };
}

const transport = openGit();
export const gitRunner = transport.runner;
export const gitArgv = transport.argv;
export const gitRun = transport.run;

const PLAIN = ["-c", "core.quotePath=false", "--literal-pathspecs"]; // names raw, not C-quoted; a pathspec is a path
const lf = (b: Buffer): string => b.toString("utf8").replace(/\r\n?/g, "\n");
const records = (b: Buffer): string[] => b.toString("utf8").split("\0").filter(Boolean);

/** stdout of `git ARGS` in root; null when git is absent, root is no work tree or the command fails: a probe's answer. A listing a tool depends on goes through gitCheckout. */
export async function git(root: string, args: readonly string[], input?: string): Promise<string | null> {
  const r = await gitRun(root, [...PLAIN, ...args], input).catch(() => null);
  return r?.rc === 0 ? lf(r.stdout) : null;
}

/** The records of a `-z` answer; null as git(). */
export async function gitRecords(root: string, args: readonly string[]): Promise<string[] | null> {
  const r = await gitRun(root, [...PLAIN, ...args]).catch(() => null);
  return r?.rc === 0 ? records(r.stdout) : null;
}

/** stdout a tool depends on. null only without a .git in root: a checkout git cannot read is refused, since a walk would sweep what git excludes and an empty answer would hide what git lists. */
async function required(root: string, args: readonly string[]): Promise<Buffer | null> {
  const r = await gitRun(root, [...PLAIN, ...args]).catch((e: Error) => e);
  if (!(r instanceof Error) && r.rc === 0) return r.stdout;
  if (fs.existsSync(path.join(root, ".git"))) throw new Refusal(`git cannot read the checkout ${root}: ${r instanceof Error ? r.message : lf(r.stderr).trim()}`);
  return null;
}

/** git() for an answer a tool depends on: see required. */
export async function gitCheckout(root: string, args: readonly string[]): Promise<string | null> {
  const out = await required(root, args);
  return out && lf(out);
}

// --- the project's files ---
// No tree is special: naming `src/` here made the agent tooling invisible to every sweep. In a checkout: what git tracks or would track, plus every ignored tree whose own path has a kept dot-dir
// (`.agents/` is a private repo the code repo ignores, yet must be swept). Outside git: the walk. Both under the name rules: dot-dirs by allow-list, since what to exclude is project-specific and huge
// (one repo: 28,546 .py, 15,516 of them in .venv); docs/ out, since the notes tree in it mirrors the code.
const DOT_DIRS_KEPT = new Set([".agents"]);
const PRUNED = new Set(["__pycache__", "docs"]);
const keptDir = (name: string): boolean => !PRUNED.has(name) && (!name.startsWith(".") || DOT_DIRS_KEPT.has(name));

function namedFiles(dir: string): string[] {
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  } // a dangling junction or unreadable dir is no source
  return names.flatMap((n) => {
    const p = path.join(dir, n);
    return !isDir(p) ? [p] : keptDir(n) ? namedFiles(p) : [];
  });
}

/** Every file the project holds, absolute, in path order. */
export async function projectFiles(repo: string): Promise<string[]> {
  const listed = await required(repo, ["ls-files", "-z", "--cached", "--others", "--exclude-standard"]);
  const ignored = listed && (await required(repo, ["ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--directory"]));
  const found = !listed
    ? namedFiles(repo)
    : [
        ...records(listed).map((p) => path.join(repo, p)),
        ...records(ignored!)
          .filter((p) => p.endsWith("/") && p.split("/").some((d) => DOT_DIRS_KEPT.has(d)))
          .flatMap((p) => namedFiles(path.join(repo, p))),
      ];
  return sorted(new Set(found)).filter((p) => relPosix(p, repo).split("/").slice(0, -1).every(keptDir) && isFile(p)); // isFile: --cached lists a file deleted in the work tree
}

/** projectFiles with one of suffixes: the one rule of which sources count. */
export const codeFiles = async (repo: string, suffixes: readonly string[]): Promise<string[]> => (await projectFiles(repo)).filter((p) => suffixes.includes(path.extname(p)));

// --- module mirror: reference/<code path>/ mirrors the code tree; the doc's path is the binding, no field ---
// reference/<a>/<b>/README.md covers <a>/<b>/ and its subtree; reference/<a>/<b>/<stem>.md the files directly in <a>/<b>/ whose stem is <stem> or starts <stem>_.
export type Module = { dir: string; stem: string | null }; // dir: code-root-relative posix, "" = the root; stem null = the dir's README

/** `dir/` or `dir/stem*`; `./` for the root's README. */
export const moduleLabel = ({ dir, stem }: Module): string => (stem === null ? `${dir || "."}/` : `${dir && `${dir}/`}${stem}*`);
/** The module's doc, docs-relative. */
export const moduleDoc = ({ dir, stem }: Module): string => [REFERENCE, dir, stem === null ? README : `${stem}.md`].filter(Boolean).join("/");

/** The module a doc's path binds; null outside reference/, under an evidence/ dir, or not markdown. */
export function moduleOfDoc(rel: string): Module | null {
  if (!rel.startsWith(`${REFERENCE}/`) || !rel.endsWith(".md")) return null;
  const dirs = rel.slice(REFERENCE.length + 1).split("/"),
    name = dirs.pop()!;
  return dirs.includes(EVIDENCE_DIR) ? null : { dir: dirs.join("/"), stem: name === README ? null : name.slice(0, -3) };
}

/** Name up to its first dot: `a.test.mjs` -> `a`; a dotfile -> "". */
export const fileStem = (name: string): string => cut(name, ".")[0];
/** The stem a file joins a stem group by; "" for markdown: it counts for its dir's README only. */
export const groupStem = (name: string): string => (name.toLowerCase().endsWith(".md") ? "" : fileStem(name));
export const inStemGroup = (name: string, stem: string): boolean => {
  const s = groupStem(name);
  return s !== "" && (s === stem || s.startsWith(`${stem}_`));
};

/** Does m cover the code file at rel (code-root-relative posix)? */
export function covers(m: Module, rel: string): boolean {
  const slash = rel.lastIndexOf("/"),
    dir = rel.slice(0, Math.max(slash, 0));
  return m.stem === null ? !m.dir || atOrUnder(dir, m.dir) : dir === m.dir && inStemGroup(rel.slice(slash + 1), m.stem);
}

// The code side of the module-size bound counts what a maintainer writes. Left out, by convention, never by repo path: tests (runner discovery names), vendored (GitHub Linguist's dir names), generated (header mark).
// The git attributes linguist-vendored / linguist-generated override both ways; `module-exclude: <glob>` lines of .project-docs name the rest.
const TEST_DIRS = new Set(["test", "tests", "__tests__", "testdata"]);
const TEST_FILE = /^(?:test_.*|.*_test\..*|.*\.(?:test|spec)\..*|conftest\.py)$/;
const VENDOR_DIRS = new Set(["vendor", "vendored", "third_party", "third-party", "node_modules"]);
const GENERATED_MARK = /@generated\b|DO NOT EDIT/;
const GENERATED_HEAD = 5; // lines
const LINGUIST = { "linguist-vendored": "vendored", "linguist-generated": "generated" } as const;

/** Values of the `<key>: <value>` lines of .project-docs, as written. */
const settings = (root: string, key: string, value = "\\S+"): string[] => optInLines(textOf(docsPaths(root).optIn)).flatMap((l) => new RegExp(`^${key}:\\s*(${value})$`, "i").exec(l)?.[1] ?? []);
/** `module-stem-min: <chars>`: a stem group below it gets no module of its own; the last line wins, 0 = unset. */
export const moduleStemMin = (root: string): number => Number(settings(root, "module-stem-min", "\\d+").at(-1) ?? 0);

/** `migration-drain: on`: the state names the module to migrate next while an incremental migration runs. As written, lower case; null = no line. */
export const drainMode = (root: string): string | null => settings(root, "migration-drain")[0]?.toLowerCase() ?? null;

/** Shell glob over a whole path: `*` and `?` cross `/`, `[abc]`, `[!abc]`. */
function globMatch(glob: string, s: string): boolean {
  const re = glob.replace(/\[(!?)(\][^\]]*|[^\]]+)\]|[^]/g, (c, not: string | undefined, set: string | undefined) => (set !== undefined ? `[${not ? "^" : ""}${set.replace(/[\\[\]^]/g, "\\$&")}]` : c === "*" ? "[^]*" : c === "?" ? "[^]" : escaped(c)));
  return new RegExp(`^${re}$`).test(s);
}

/** Why the file at rel (code-root-relative posix) is not counted; null = counted. head: its first lines; attrs: its linguist attributes; globs: the module-exclude lines (`dir/` = that subtree). */
export function moduleExclusion(rel: string, head: string, attrs: Readonly<Record<string, string>>, globs: readonly string[]): string | null {
  const glob = globs.find((g) => (g.endsWith("/") ? rel.startsWith(g) : globMatch(g, rel)));
  if (glob !== undefined) return `setting ${glob}`;
  const dirs = rel.split("/"),
    name = dirs.pop()!;
  if (dirs.some((d) => TEST_DIRS.has(d)) || TEST_FILE.test(name)) return "test";
  for (const [attr, why] of Object.entries(LINGUIST)) {
    if (attrs[attr] !== undefined) return ["set", "true"].includes(attrs[attr]) ? why : null; // null: explicitly counted, over the rules below
  }
  if (dirs.some((d) => VENDOR_DIRS.has(d))) return "vendored";
  return GENERATED_MARK.test(head) ? "generated" : null;
}

/** rel -> its linguist attributes that a .gitattributes sets; one call for all. */
async function linguistAttributes(code: string, rels: readonly string[]): Promise<Map<string, Record<string, string>>> {
  const found = new Map<string, Record<string, string>>();
  if (!rels.length || !fs.existsSync(path.join(code, ".git"))) return found;
  const fields = ((await git(code, ["check-attr", "-z", "--stdin", ...Object.keys(LINGUIST)], `${rels.join("\0")}\0`)) ?? "").split("\0");
  for (let i = 0; i + 2 < fields.length; i += 3) {
    const [rel, attr, value] = fields.slice(i, i + 3) as [string, string, string];
    if (value !== "unspecified") found.set(rel, { ...found.get(rel), [attr]: value });
  }
  return found;
}

export type CodeFile = { rel: string; chars: number; excluded: string | null }; // rel: code-root-relative posix; chars: code points, line ends as one
const codeOf = new Map<string, Promise<CodeFile[]>>();

/** Every text file of the code root with its size and why it is not counted; a file that is not UTF-8 or holds a NUL is binary. Read once per process: two readers ask in one `show`, 1.4 s each on a loaded host. */
export function moduleCode(code: string, root: string): Promise<CodeFile[]> {
  const key = `${code}\0${root}`;
  let files = codeOf.get(key);
  if (!files) codeOf.set(key, (files = readModuleCode(code, root)));
  return files;
}

async function readModuleCode(code: string, root: string): Promise<CodeFile[]> {
  const files = (await projectFiles(code)).flatMap((p) => {
    try {
      const text = UTF8.decode(fs.readFileSync(p)).replaceAll("\r\n", "\n");
      return text.includes("\0") ? [] : [{ rel: relPosix(p, code), chars: text.length - (text.match(/[\ud800-\udbff]/g)?.length ?? 0), head: text.split("\n", GENERATED_HEAD).join("\n") }];
    } catch {
      return [];
    }
  });
  const attrs = await linguistAttributes(
    code,
    files.map((f) => f.rel),
  );
  const globs = settings(root, "module-exclude");
  return files.map(({ rel, chars, head }) => ({ rel, chars, excluded: moduleExclusion(rel, head, attrs.get(rel) ?? {}, globs) }));
}

/** Characters of the counted files m covers: the code side of the module-size bound. */
export const moduleChars = (m: Module, files: readonly CodeFile[]): number => files.reduce((n, f) => (f.excluded === null && covers(m, f.rel) ? n + f.chars : n), 0);

// --- the ledger ---
export type LedgerRow = { [key: string]: any }; // t = its type; each writer owns the fields of its rows

/** Rows of the ledger in file order; absent file: none; a torn or non-object line is skipped. */
export function readLedger(file: string): LedgerRow[] {
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw e;
  }
  return text.split("\n").flatMap((l) => ledgerRow(l) ?? []);
}

function ledgerRow(line: string): LedgerRow | null {
  try {
    const row: unknown = JSON.parse(line);
    return row !== null && typeof row === "object" && !Array.isArray(row) ? row : null;
  } catch {
    return null;
  }
}

const LEDGER_LOCK_WAIT_MS = 30_000; // a holder does one append + a few file replaces (milliseconds); 30 s is slow-disk headroom

/** body under the ledger lock every writer takes, the dispatch hook included. */
export const withLedgerLock = <T>(root: string, body: () => T): T => locked(docsPaths(root).ledgerLock, body, LEDGER_LOCK_WAIT_MS);

/** Dispatch rows with no report row (any status): the workers still running. A repeated id keeps its place and its last row. */
export function runningDispatches(rows: readonly LedgerRow[]): LedgerRow[] {
  const reported = new Set(rows.filter((r) => r.t === "report").map((r) => r.id));
  return [...new Map(rows.filter((r) => r.t === "dispatch" && !reported.has(r.id)).map((r) => [r.id, r])).values()];
}

/** Node ids of a dispatch row, split as a brief's `Nodes:` line: old rows hold `a#V8b,`. */
export const dispatchNodes = (row: LedgerRow): string[] => (Array.isArray(row.nodes) ? row.nodes : []).flatMap((n: unknown) => (typeof n === "string" ? n.split(NODES_SEP).filter(Boolean) : []));

/** (`docs/...` path, anchor or "") -> the path after a move or split, the same path when untouched. */
export type Relocate = (file: string, anchor: string) => string;

/** A node id after the change, in the form it was written: docs-relative (`.agent/report/R27.md`), bare (`report/R27.md`) or `docs/`-prefixed. Bare and moved out of .agent/: docs-relative. */
function relocated(node: string, after: Relocate): string {
  const [file, anchor] = cut(node, "#");
  for (const prefix of ["", `${PRIVATE}/`, "docs/"]) {
    const from = prefix === "docs/" ? file : `docs/${prefix}${file}`;
    const to = from.startsWith("docs/") ? after(from, anchor ?? "") : from;
    if (to === from) continue;
    const rel = prefix === "docs/" ? to : to.slice("docs/".length);
    return `${prefix === `${PRIVATE}/` && rel.startsWith(prefix) ? rel.slice(prefix.length) : rel}${anchor === null ? "" : `#${anchor}`}`;
  }
  return node;
}

/** The ledger's node fields (`node`, `at`, `nodes`) after a doc or section moved; -> fields changed. Rewritten in place, no `moved` row: the ledger cites docs, and no reader replays a mapping. Lines without a change stay byte for byte.
 * write false: counted only. Refused from a linked worktree: the ledger is the main checkout's, where the move has not landed. */
export function rewriteLedgerNodes(root: string, after: Relocate, { write }: { write: boolean }): number {
  const { ledger } = docsPaths(root);
  if (!isFile(ledger)) return 0;
  const pass = (): { changed: number; text: string } => {
    let changed = 0;
    const map = (v: unknown): unknown => {
      const to = typeof v === "string" ? relocated(v, after) : v;
      if (to !== v) changed++;
      return to;
    };
    const lines = fs
      .readFileSync(ledger, "utf8")
      .split("\n")
      .map((line) => {
        const row = ledgerRow(line),
          before = changed;
        for (const key of ["node", "at"]) if (row && key in row) row[key] = map(row[key]);
        if (Array.isArray(row?.nodes)) row.nodes = row.nodes.map(map);
        return changed === before ? line : JSON.stringify(row);
      });
    return { changed, text: lines.join("\n") };
  };
  const { changed } = pass();
  if (changed && projectStateRoot(root) !== root) {
    throw new Refusal(`${changed} ledger node field(s) cite what this moves, and the ledger is the main checkout's: not from a worktree. Land this branch first, then move in the main checkout.`);
  }
  if (!write || !changed) return changed;
  return withLedgerLock(root, () => {
    const now = pass(); // read again: a writer may have appended
    writeFileAtomic(ledger, now.text);
    return now.changed;
  });
}

export const SEAT_UNKNOWN = `seat: unknown (no ${SESSION_ENVS.join(", ")})`; // `rec` says so on stderr: its rows then keep the message keys' 8-char prefix

// --- corpus grammar ---
// g patterns are for matchAll and replace; .test and .exec on them keep a position between calls.
const WORD = "\\p{L}\\p{N}_"; // a letter or digit of any script: a CJK word before a path or an id joins it

// A section id is the durable anchor: `R20`, `D6-1`, whole compounds (`O3-medium` and `O3-arena` are two ids, `G1-1b` is no `G1`), a trailing letter for a split entry (`R18b`). The hyphen is tight: `O4 - batch` is the id O4.
export const SECTION_ID_BODY = "[A-Z]\\d+[a-z]?(?:-[A-Za-z0-9]+)*";
const SECTION_ID_END = "(?![A-Za-z0-9])";
/** A heading line with an id. lead: all before the id (hashes and decoration); hashes: the level. */
export const SECTION_HEAD = new RegExp(`^(?<lead>(?<hashes>#{2,3})\\s+[*_\`~ ]*)(?<id>${SECTION_ID_BODY})${SECTION_ID_END}`);
/** Ids a document defines. */
export const sectionIds = (text: string): Set<string> => new Set(text.split("\n").flatMap((l) => SECTION_HEAD.exec(l)?.groups!.id ?? []));

/** `req:<n>` in text, 1 = n. Callers blank fenced blocks first (prose with spans false): inline code counts, docs write ids in backticks. */
export const REQ_ID = /(?<![A-Za-z0-9_])req:(\d+)(?![A-Za-z0-9_])/g;

// Item state: keyword -> what its argument must match, null = it takes none.
const STATE_VALUES = new Map<string, RegExp | null>([
  ["queued", null],
  ["held", /^\S.*$/], // <blocker>
  ["ask", /^\S.*$/], // <question; options at X>
  ["manager", /^\S.*$/], // <action owed by the manager>
  ["dropped", /^\d{4}-\d{2}-\d{2} \S.*$/], // <date> <why>
]);

/** Why value is no item state; null when it is one. */
export function stateProblem(value: string): string | null {
  const [keyword, rest] = cut(value, " "),
    arg = rest?.trim() ?? "";
  const pattern = STATE_VALUES.get(keyword);
  if (pattern === undefined) return `unknown state \`${keyword}\`; known: ${[...STATE_VALUES.keys()].join(", ")}`;
  if (pattern === null) return arg ? `\`${keyword}\` takes no argument` : null;
  return pattern.test(arg) ? null : `\`${keyword}\` argument must match \`${pattern.source.slice(1, -1)}\``;
}

export const MD_HREF = /\]\(([A-Za-z0-9_./-]+\.md)(?:#[^)]*)?\)/g; // a path: must resolve from the citing file
export const MD_MENTION = /`([A-Za-z0-9_./-]+\.md)`/g; // often conversational ("see `PLAN.md`")

const joined = (dir: string, name: string): string => path.posix.normalize(name.startsWith("/") ? name : path.posix.join(dir, name)).replace(/(?<=.)\/$/, "");

/** The first repo-relative target exists accepts for name: beside the citing file (rel), under docs/, from the project root; null = it names nothing here. */
export function resolveRef(citingDir: string, name: string, exists: (target: string) => boolean): { form: "rel" | "docs" | "root"; target: string } | null {
  for (const [form, dir] of [
    ["rel", citingDir],
    ["docs", "docs"],
    ["root", ""],
  ] as const) {
    const target = joined(dir, name);
    if (target !== ".." && !target.startsWith("../") && exists(target)) return { form, target };
  }
  return null;
}

/** The doc among known that name, written in the doc at rel, names; null = none. */
export function resolveDoc(rel: string, name: string, known: ReadonlySet<string>): string | null {
  const hit = resolveRef(path.posix.dirname(`docs/${rel}`), name, (t) => t.startsWith("docs/") && known.has(t.slice(5)));
  return hit?.target.slice(5) ?? null;
}

/** The block at the top of a \n text, 1 = its lines. */
export const FRONTMATTER = /^---\n([^]*?)\n---\n/;
export const RELATION_TYPE = /^[a-z][a-z0-9_-]*$/; // a `relations:` type is a free lowercase word
export const FIELD_RELATIONS: readonly string[] = ["superseded_by", "derived_from"]; // scalars that name a doc are edges themselves
export const RELATION_RESERVED: ReadonlySet<string> = new Set([...FIELD_RELATIONS, "parent", "link", "mention", "cites"]); // so never a relation type
export type FrontItem = string | Record<string, string>; // string: an item it could not read, as written
export type Front = Record<string, string | FrontItem[]>;

/** Flat `key: value` lines, and lists of `- {type: a, to: b}` or `- type: a` + indented `to: b`. Tolerant: an unreadable line is skipped, an unreadable item kept as its text for the caller to judge. */
export function frontmatter(text: string): Front {
  const out: Front = {};
  let list: FrontItem[] | null = null;
  const pair = (s: string): [string, string] | null => {
    const [k, v] = cut(s, ":");
    return v === null ? null : [k.trim(), v.trim()];
  };
  for (const line of FRONTMATTER.exec(text.replaceAll("\r\n", "\n"))?.[1]!.split("\n") ?? []) {
    const s = line.trim();
    if (!s || s.startsWith("#")) continue;
    if (list && /^[ \t-]/.test(line)) {
      const last = list.at(-1);
      if (s.startsWith("- ")) {
        const item = s.slice(2).trim(),
          flow = /^\{(.*)\}$/.exec(item),
          one = pair(item);
        list.push(
          flow
            ? Object.fromEntries(
                flow[1]!.split(",").flatMap((p) => {
                  const kv = pair(p);
                  return kv ? [kv] : [];
                }),
              )
            : one
              ? Object.fromEntries([one])
              : item,
        );
      } else if (typeof last === "object") {
        const more = pair(s);
        if (more) last[more[0]] = more[1];
      }
      continue;
    }
    const kv = pair(line);
    if (!kv) continue;
    list = null;
    out[kv[0]] = kv[1] || (list = []);
  }
  return out;
}

// --- leaks: public -> private ---
// A link or backtick that resolves under docs/.agent/ spells the segment, so the literal is the whole test, and it catches prose too.
const PRIVATE_PATH = new RegExp(`(?<![${WORD}.\\-])((?:[${WORD}.\\-]+/)*${escaped(PRIVATE)}/[${WORD}./\\-]*)`, "gu");
const SECTION_CITE = new RegExp(`(?<![${WORD}.\\-])(${SECTION_ID_BODY})${SECTION_ID_END}`, "gu");

/** References from the public doc at rel into the private corpus, line 1-based; [] for a private doc. target: docs-relative when the path is relative to the doc, else as written.
 * privateIds: ids only private docs define; a reader of a clone cannot follow a citation of one. */
export function privateRefs(text: string, rel: string, privateIds: ReadonlySet<string> = new Set()): { line: number; target: string }[] {
  if (isPrivate(rel)) return [];
  return text.split("\n").flatMap((l, i) =>
    [
      ...[...l.matchAll(PRIVATE_PATH)].map(([, name]) => {
        const local = joined(path.posix.dirname(rel), name!);
        return isPrivate(local) ? local : name!;
      }),
      ...[...l.matchAll(SECTION_CITE)].map((m) => m[1]!).filter((id) => privateIds.has(id)),
    ].map((target) => ({ line: i + 1, target })),
  );
}

// --- code citations: doc -> code ---
// A link `[label](path#Symbol)` is declared: path code-root-relative posix, fragment = a qualified name in the file. A line fragment (`path#12`) is refused: one inserted line shifts every later one.
// A backticked path with a `/` (`src/a.c:12`, `src/a.c#Sym`, `src/kb.c/.h` = both files) is a mention: a guess, silent when no such file ever was. Markdown, URLs, `..` and absolute paths are never citations.
const FENCE = /^( {0,3})(`{3,}|~{3,})[^]*?^\1\2[`~]*[ \t]*$/gm;
const CODE_SPAN = /(`+)(?!`)[^]+?(?<!`)\1/g;
const CITE_LINK = /(?<!!)\[([^\]\n]+)\]\(/g; // up to the destination: destinationEnd reads that
const LINE_FRAGMENT = /^[1-9]\d*(?:-[1-9]\d*)?$/;
// A symbol in any language's spelling: `K.g`, `run(int,String)`, `Type<Trait>.name`, `f[cfg(unix)]`, a Rust self type `&T`, `*constT`, `(A,B)`, `[T;4]`. Never a digit first (`#12` is a line) or `<` (`#<name>` is a placeholder).
const CITE_MENTION = /`(?:\.\/)?([A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)+)(?:#((?:[\p{L}\p{Nl}\p{No}_]|[$&*([])[^\s`]*)|:[^`]*)?`/gu;
const SIBLINGS = /^(.+?)(\.[A-Za-z0-9]+)((?:\/\.[A-Za-z0-9]+)+)$/;

export type Citation = { path: string; symbol: string | null; form: "link" | "mention"; line: number; refused: boolean }; // symbol null = the whole file; line 1-based; refused: a line fragment

const citable = (p: string): boolean => !/[\\:]/.test(p) && !p.endsWith(".md") && p.split("/").every((s) => s !== "" && s !== "." && s !== "..");

/** End of the link destination at start: the `)` closing the link, inner parentheses paired as in CommonMark (`#run(int)`); null: empty, or a space first. */
function destinationEnd(text: string, start: number): number | null {
  let depth = 0;
  for (let i = start; i < text.length; i++) {
    const c = text[i]!;
    if (/\s/.test(c)) return null;
    if (c === "(") depth++;
    else if (c === ")" && depth-- === 0) return i > start ? i : null;
  }
  return null;
}

/** text with fenced blocks and (spans) code spans blanked: same length and line breaks, so offsets and line numbers hold. */
export function prose(text: string, { spans = true } = {}): string {
  const blank = (s: string): string => s.replace(/[^\n]/g, " ");
  const unfenced = text.replace(FENCE, blank);
  return spans ? unfenced.replace(CODE_SPAN, blank) : unfenced;
}

/** Every code citation of a doc, the first per path, symbol and form. isDoc: the link target is a corpus file beside the doc, so no code. */
export function codeCitations(text: string, isDoc: (target: string) => boolean = () => false): Citation[] {
  const out = new Map<string, Citation>();
  const plain = prose(text);
  let at = 0,
    line = 1; // matches come in order: count on from the last one
  const add = (offset: number, c: Omit<Citation, "line">): void => {
    if (offset < at) [at, line] = [0, 1];
    for (; at < offset; at++) if (text[at] === "\n") line++;
    const key = [c.path, c.symbol ?? "", c.form].join("\0");
    if (!out.has(key)) out.set(key, { ...c, line });
  };
  for (const m of plain.matchAll(CITE_LINK)) {
    const start = m.index + m[0].length,
      end = destinationEnd(plain, start);
    if (end === null) continue;
    const url = text.slice(start, end);
    if (url.includes("://") || url.startsWith("#")) continue;
    const [target, fragment] = cut(url, "#");
    if (citable(target) && !isDoc(target)) add(m.index, { path: target, symbol: fragment || null, form: "link", refused: LINE_FRAGMENT.test(fragment ?? "") });
  }
  for (const m of text.matchAll(CITE_MENTION)) {
    const [, name, symbol] = m,
      both = SIBLINGS.exec(name!);
    for (const p of both ? [both[2]!, ...both[3]!.split("/").slice(1)].map((ext) => both[1]! + ext) : [name!]) {
      if (citable(p)) add(m.index, { path: p, symbol: symbol ?? null, form: "mention", refused: false });
    }
  }
  return [...out.values()];
}
