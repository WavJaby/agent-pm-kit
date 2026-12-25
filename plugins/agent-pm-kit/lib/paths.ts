// Paths shared by every node entry point. NAME, the state root and the Codex homes exist a second time in scripts/_paths.py; tests/test_parity.py holds them equal.
// The docs table (DOCS_TABLE, projectRoot, docsPaths) exists a second time in skills/project-docs/tools/_project.py; the same test holds it equal.
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";

export const NAME = "agent-pm-kit";
export const home = (): string => os.homedir();
// Per OS user, not per config dir: log, account policy and registrations describe all accounts together, and plugin data would be deleted on uninstall.
export const stateRoot = (): string => path.join(home(), "." + NAME);
export const accountsFile = (): string => path.join(stateRoot(), "accounts.json");
// Same name as _paths.LOG (written by the usage-sample task); pace's silent-without-log gate depends on it.
export const usageLog = (): string => path.join(stateRoot(), "usage-log.jsonl");
// Hook failure rows (lib/hook-errors.ts) and the mark of the last SessionStart report; per OS user, like the log.
export const hookErrorLog = (): string => path.join(stateRoot(), "hook-errors.log");
export const hookErrorMark = (): string => path.join(stateRoot(), "cache", "hook-errors.mark");

/** One dir name per project: every char but [A-Za-z0-9] of the absolute root -> "-" (Claude Code's <config>/projects/ naming; = _paths.dir_key). */
export const projectKey = (root: string): string => path.resolve(root).replace(/[^A-Za-z0-9]/g, "-");

/** -> <state>/state-notes: worker state notes, outside every checkout (= _paths.state_notes_dir). */
export const stateNotesDir = (state?: string): string => path.join(state || stateRoot(), "state-notes");

const BAD_TASK = /[\s\\/<>:"|?*]/;

/** -> <state>/state-notes/<projectKey(root)>/<task>.md (= _paths.state_note_path). root = the project root (linked worktree = its main checkout via projectStateRoot). Throws when task is not a single filename token. */
export function stateNotePath(root: string, task: string, state?: string): string {
  if (task === "" || task === "." || task === ".." || BAD_TASK.test(task)) {
    throw new Error(`task ${JSON.stringify(task)}: want one token usable as a file name`);
  }
  return path.join(stateNotesDir(state), projectKey(root), `${task}.md`);
}

// Plugin tool scripts under a resolved plugin root, forward-slashed so one command string works in PowerShell, Git Bash and POSIX shells.
export function pluginTools(root: string) {
  const at = (...parts: string[]): string => path.join(root, ...parts).split(path.sep).join("/");
  return {
    docsStateMjs: at("skills", "project-docs", "tools", "docs_state.mjs"),
    docsGraphMjs: at("skills", "project-docs", "tools", "docs_graph.mjs"),
    docsDriftMjs: at("skills", "project-docs", "tools", "docs_drift.mjs"),
    docsMoveMjs: at("skills", "project-docs", "tools", "docs_move.mjs"),
    contextUsageMjs: at("skills", "delegation-orchestrator", "scripts", "context_usage.mjs"),
    routeMjs: at("skills", "delegation-orchestrator", "scripts", "route.mjs"),
    quotaStatusMjs: at("skills", "delegation-orchestrator", "scripts", "quota_status.mjs"),
    configMjs: at("tools", "config.mjs"),
    personalMjs: at("tools", "personal.mjs"),
    setupMjs: at("tools", "setup.mjs"),
    worktreeSetMjs: at("tools", "worktree_set.mjs"),
    projectRulesMjs: at("tools", "project_rules.mjs"),
  };
}

/** Runnable `uv run --no-project --quiet "<script>" [args]` command string for hook text shown to an agent on any platform (`--no-project` skips any project pyproject.toml). */
export const uvRun = (script: string, args = ""): string => (args ? `uv run --no-project --quiet "${script}" ${args}` : `uv run --no-project --quiet "${script}"`);

/** Runnable `node "<script>" [args]` command string for hook text shown to an agent on any platform. */
export const nodeRun = (script: string, args = ""): string => (args ? `node "${script}" ${args}` : `node "${script}"`);

// Codex homes of this OS user: CODEX_HOME, ~/.codex, each ~/.codex-* dir holding config.toml or auth.json (another tool's dir on the prefix is no home);
// existing dirs only, deduplicated. Twin: _paths.codex_homes; tests/test_parity.py holds them equal. Name match and dedup ignore case on Windows, as Python's glob / normcase do.
export function codexHomes(env: NodeJS.ProcessEnv = process.env): string[] {
  const fold = (s: string): string => (process.platform === "win32" ? s.toLowerCase() : s);
  const is = (p: string, kind: "isFile" | "isDirectory"): boolean => { try { return statSync(p)[kind](); } catch { return false; } };
  let names: string[] = [];
  try { names = readdirSync(home()); } catch { }
  const siblings = names.filter((n) => fold(n).startsWith(".codex-")).map((n) => path.join(home(), n))
    .filter((d) => ["config.toml", "auth.json"].some((f) => is(path.join(d, f), "isFile"))).sort();
  const out = new Map<string, string>();
  for (const d of [env.CODEX_HOME, path.join(home(), ".codex"), ...siblings]) {
    if (!d || !is(d, "isDirectory")) continue;
    const key = fold(realPath(d));
    if (!out.has(key)) out.set(key, d);
  }
  return [...out.values()];
}

/** T3 Code Antigravity provider instances (~/.t3/userdata/providers/antigravity/<id>), sorted by id. */
export function t3AntigravityInstances(): { id: string; dir: string }[] {
  const base = path.join(home(), ".t3", "userdata", "providers", "antigravity");
  try {
    return readdirSync(base, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => ({ id: d.name, dir: path.join(base, d.name) })).sort((a, b) => a.id.localeCompare(b.id));
  } catch {
    return [];
  }
}

/** Antigravity homes that carry config/hooks.json: ~/.gemini (when present) plus each T3 Code Antigravity instance. */
export function antigravityHomes(): string[] {
  const global = path.join(home(), ".gemini");
  const hasDir = (p: string): boolean => { try { return statSync(p).isDirectory(); } catch { return false; } };
  return [...(hasDir(global) ? [global] : []), ...t3AntigravityInstances().map((i) => i.dir)];
}

// Docs layout, the JS half of _project.py's table. Values are docs-relative posix paths: docs/ is the corpus root, docs/.agent/ the private half (its own local git repo).
// test_parity.py compares the whole object: a key added here needs its Python name in _project.py. PUBLIC_KINDS is sorted for that comparison.
const PRIVATE = ".agent";
const NOTES = `${PRIVATE}/hidden-note`;
const ARCHIVE = `${PRIVATE}/archive`;
export const DOCS_TABLE = Object.freeze({
  PRIVATE,
  PUBLIC_KINDS: ["index", "reference"],
  PLAN: `${PRIVATE}/plan`,
  NOTES,
  NOTES_INDEX: `${NOTES}/.notes-index.json`,
  NOTES_HASHES: `${NOTES}/.notes-hashes.json`,
  PAPERS: `${PRIVATE}/papers`,
  PAPER_SOURCE: `${PRIVATE}/papers/*/source/**`, // fetched e-prints verbatim: not corpus (_project.is_paper_source); a worktree set's corpus member leaves them out (worktree-set.ts create)
  OPT_IN: `${PRIVATE}/.project-docs`,
  DRIFT_STATE: `${PRIVATE}/.drift-state`,
  EXTERNAL_ROOTS: `${PRIVATE}/.external-roots`,
  DENYLIST: `${PRIVATE}/.public-denylist`,
  LEDGER: `${PRIVATE}/.ledger.jsonl`, // append-only JSONL of machine-written state rows (dispatch, report, ...); tracked by the docs/.agent repo, the only home of manager requests
  LEDGER_LOCK: `${PRIVATE}/.ledger.lock`, // lib/lockfile.ts lock of every ledger writer, = _paths.locked's protocol; ignored by the docs/.agent repo
  CODE_ROOT: `${PRIVATE}/.code-root`, // the code checkout this corpus cites when it is not the project root; read by codeKey
  UNMANAGED: ["reports", NOTES],
  REFERENCE: `${PRIVATE}/reference`, // the module mirror (lib/project-docs/project.ts moduleOfDoc)
  ARCHIVE, // retired docs: the live path under it
  LEGACY: `${ARCHIVE}/legacy`, // from older layouts, mirrors nothing
  ROOT_MARKERS: [`docs/${PRIVATE}`, ".git", "pyproject.toml"], // [corpus, repo, project]: the repo bounds the corpus search; project applies only with no repo above cwd
} as const);

// Private project-rules repo of a checkout, root-relative (= _project.AGENTS_*).
export const AGENTS_MD = ".agents/AGENTS.md";
export const RULES_DIR = ".agents/rules";
export const SKILLS_DIR = ".agents/skills";

// Suffixes of every language backend (tools/_lang.py). The hooks cannot import Python: this is their mirror of _lang.source_suffixes().
// Not a DOCS_TABLE key: that table mirrors _project.py key for key.
export const SOURCE_SUFFIXES = Object.freeze([".py", ".java", ".rs", ".c", ".h", ".js", ".mjs", ".cjs", ".ts", ".mts", ".cts", ".tsx"]);

// The candidate docs/.agent holds the private corpus's own .git: it never marks a project root. Nor does anything at or below docs/.agent.
export const isPrivateRepo = (dir: string): boolean => path.basename(dir) === PRIVATE && path.basename(path.dirname(dir)) === "docs";

// Nearest dir at or above cwd holding one of markers (names relative to that dir); null when none. Dirs at or below the topmost docs/.agent on the chain are the corpus:
// never candidates. bound: the search stops after that dir (inclusive); null = the whole chain.
export function findRoot(cwd: string, markers: readonly string[], bound: string | null = null): string | null {
  const chain = [];
  for (let dir = path.resolve(cwd); ; dir = path.dirname(dir)) {
    chain.push(dir);
    if (path.dirname(dir) === dir) break;
  }
  const dirs = chain.slice(chain.findLastIndex(isPrivateRepo) + 1);
  const scope = dirs.slice(0, bound ? dirs.indexOf(bound) + 1 : dirs.length);
  return scope.find((dir) => markers.some((m) => existsSync(path.join(dir, m)))) ?? null;
}

// One key for every tool, [corpus, repo, project] = ROOT_MARKERS. The nearest .git that is not the corpus's own is the repo; it bounds the corpus search:
// the nearest docs/.agent inside it, else the repo. No repo above cwd: the nearest docs/.agent, else the nearest pyproject.toml. Mirror of _project.repo_root.
// The corpus belongs to the repo, not the checkout: a linked worktree resolves in its main checkout, cwd mapped to the same relative dir there. Except a worktree
// whose docs/.agent is a worktree of the main docs/.agent's repo: own content, so the worktree is the root (state: projectStateRoot). Any other docs/.agent in
// a linked worktree is never read (_project.repo_root refuses it; a hook only skips it, it never blocks a session on layout). A linked worktree of the corpus repo
// itself at any path (e.g. <proj>/.worktrees/<x>-docs): its main checkout is <proj>/docs/.agent, so the project is the one owning that corpus.
export function projectRoot(cwd: string): string | null {
  const [corpus, repo, project] = DOCS_TABLE.ROOT_MARKERS;
  cwd = realPath(cwd); // the form git reports: 8.3 names expanded (RUNNER~1), symlinks followed (/var -> /private/var); = Path.resolve() in _project
  let git = findRoot(cwd, [repo]);
  let start = cwd;
  const main = git === null ? null : mainCheckout(git);
  if (main !== null && main !== git) {
    if (isPrivateRepo(main)) return projectRoot(main); // main is excluded from its own walk -> no loop
    const own = findRoot(cwd, [corpus], git);
    if (own !== null && sameRepo(path.join(own, corpus), path.join(main, path.relative(git as string, own), corpus))) return own;
    [start, git] = [path.join(main, path.relative(git as string, cwd)), main];
  }
  return findRoot(start, [corpus], git) ?? git ?? findRoot(cwd, [project]);
}

/** Where the PM state of the project at root (ledger, per-project identity) lives: the same dir in the main checkout; root itself outside a linked worktree. Twin: _project.project_state_root. */
export function projectStateRoot(root: string): string {
  const real = realPath(root);
  const git = findRoot(real, [DOCS_TABLE.ROOT_MARKERS[1]]);
  if (git === null) return root;
  const main = mainCheckout(git);
  return main === git ? root : path.join(main, path.relative(git, real));
}

// Both checkouts have one git common dir; false when either has none. Twin: _project.same_repo.
export function sameRepo(a: string, b: string): boolean {
  const common = commonDir(canonPath(a));
  return common !== null && common === commonDir(canonPath(b));
}

/** Absolute, symlinks and 8.3 names resolved; of a missing path its existing prefix (= Python Path.resolve()). */
export function realPath(p: string): string {
  const abs = path.resolve(p);
  try {
    return realpathSync.native(abs);
  } catch {
    const up = path.dirname(abs);
    return up === abs ? abs : path.join(realPath(up), path.basename(abs));
  }
}

// The main worktree of the linked worktree at checkout (its .git file names <main>/.git/worktrees/<n>), native separators; else checkout itself.
// Itself: a main checkout, a submodule, a worktree of a bare repo or of a submodule (no main checkout above the common dir), an unreadable gitdir. Twin: _project.main_checkout.
export function mainCheckout(checkout: string): string {
  const dotgit = path.join(checkout, ".git");
  if (!existsSync(dotgit) || isDir(dotgit)) return checkout;
  const common = commonDir(canonPath(checkout));
  return common !== null && common.endsWith("/.git") ? path.resolve(parentDir(common)!) : checkout;
}

// docs/.agent/.project-docs lines, `#` comments stripped: a keyed line `<key>: <value>` is a setting (owner, migration), every other line an area `<prefix> <owner>`.
export const KEYED_LINE = /^[A-Za-z][\w-]*:/;
export const MIGRATION_LINE = /^migration:\s*(\S+)$/i; // = _project.MIGRATION_LINE (test_parity.py); `incremental` = L11 incremental docs migration
export const optInLines = (text: string): string[] => text.split(/\r?\n/).map((l) => l.replace(/#.*/, "").trim()).filter(Boolean);

export const LAYOUT_LINE = /^layout:\s*(\S+)$/i; // = _project.LAYOUT_LINE (test_parity.py); `off` = dispatch-only, absent = on

/** PM state store on (ledger, requests, Stop gate): the .project-docs marker exists (= _project.state_on). The one state gate; a bare docs/.agent dir gates nothing. */
export function stateOn(root: string): boolean {
  try { return statSync(docsPaths(root).optIn).isFile(); } catch { return false; }
}

/** Opt-in instant: ts of the last `optin` row of the ledger rows (= _project.opted_in_at): where the Stop gate starts checking manager messages; null = no row (a pre-0.1.22 project). */
export function optInAt(rows: readonly { t?: unknown; ts?: unknown }[]): string | null {
  return rows.findLast((r): r is { t?: unknown; ts: string } => r.t === "optin" && typeof r.ts === "string")?.ts ?? null;
}

/** Docs layout on (corpus, drift, hidden notes): stateOn and no `layout: off` line (= _project.layout_on). */
export function layoutOn(root: string): boolean {
  if (!stateOn(root)) return false;
  let text;
  try { text = readFileSync(docsPaths(root).optIn, "utf8"); } catch { return false; }
  return !optInLines(text).some((l) => LAYOUT_LINE.exec(l)?.[1]!.toLowerCase() === "off");
}

/** Value of the `migration:` line of the project's .project-docs, lower-cased (= _project.migration_mode); null = none or no file. */
export function migrationMode(root: string): string | null {
  let text;
  try { text = readFileSync(docsPaths(root).optIn, "utf8"); } catch { return null; }
  for (const l of optInLines(text)) {
    const m = MIGRATION_LINE.exec(l);
    if (m) return m[1]!.toLowerCase();
  }
  return null;
}

// A lock this old outlived its holder. = _paths.LOCK_STALE_S (seconds) in skills/delegation-orchestrator/scripts/_paths.py; test_parity holds them equal.
export const LOCK_STALE_MS = 60_000;

/** Absolute paths of the docs-layout files of the project at root. prefix "codex-" -> .codex-drift-state. */
export function docsPaths(root: string, prefix = "") {
  const docs = path.join(root, "docs");
  const notes = path.join(docs, DOCS_TABLE.NOTES);
  return {
    docs,
    privateDir: path.join(docs, PRIVATE),
    notes,
    notesIndex: path.join(docs, DOCS_TABLE.NOTES_INDEX),
    notesHashes: path.join(docs, DOCS_TABLE.NOTES_HASHES),
    optIn: path.join(docs, DOCS_TABLE.OPT_IN),
    // main checkout's, never a worktree's tracked copy (= _project.ledger_path); getters: only a ledger user pays the .git walk
    get ledger(): string { return path.join(projectStateRoot(root), "docs", DOCS_TABLE.LEDGER); },
    get ledgerLock(): string { return path.join(projectStateRoot(root), "docs", DOCS_TABLE.LEDGER_LOCK); },
    driftState: path.join(docs, PRIVATE, `.${prefix}drift-state`),
    hookLog: path.join(docs, PRIVATE, ".hook-log"), // notes-context rows; rotated to .hook-log.1
  };
}

// --- code root (S3) and notes key (S5b, S5c): which checkout a source file belongs to, and the key its notes sit under ---
// placeOf(base, root, f) (S5c): the one resolver. {role: "code" | "project", checkout} | "unreadable-gitdir" | "foreign". root = canonical code root, may be missing.
// Nearest checkout C, walk bounded at the project. None: "unreadable-gitdir" iff f is under root and root's gitdir is unreadable, else "foreign" (no gitdir read).
// C = project: role "code" iff root is the project itself, else role "project" with no read of root's gitdir (a project file never fails on the code root).
// C other: gitdir unreadable -> "unreadable-gitdir"; common dir = root's -> "code"; = project's -> "project"; else "foreign" (root unreadable -> "unreadable-gitdir").
// codeKey(project, file) -> {checkout, rel} for role "code" (a file in the code root or a worktree of it); else "not-a-source" | "no-code-root" | "unreadable-gitdir" | "foreign".
// Python twin: _project._place, code_key, index_key; test_parity.py holds both equal. The code root is the checkout .code-root names, else the project itself, and must be a checkout (.git dir or file).
// canonPath: forward slashes, no `.`/`..`/empty segments, no trailing slash.
// UNC host lower-cased, wsl$ = wsl.localhost, WSL distro lower-cased (measured: //wsl.localhost/debian resolves like /Debian), rest case-sensitive; drive letter upper-cased.
// Split by hand: node's path.posix.normalize collapses a leading //, so UNC cannot go through it.
export function canonPath(p: unknown): string {
  const s = String(p).replace(/\\/g, "/");
  if (s.startsWith("//")) {
    const [host = "", share, ...rest] = s.slice(2).split("/");
    const wsl = /^wsl(\.localhost|\$)$/i.test(host);
    const head = `//${wsl ? "wsl.localhost" : host.toLowerCase()}` + (share ? `/${wsl ? share.toLowerCase() : share}` : "");
    const out = normSegs(rest, true);
    return out.length ? `${head}/${out.join("/")}` : head;
  }
  if (/^[A-Za-z]:(\/|$)/.test(s)) return `${s[0]!.toUpperCase()}:/${normSegs(s.slice(2).split("/"), true).join("/")}`;
  if (s.startsWith("/")) return `/${normSegs(s.slice(1).split("/"), true).join("/")}`;
  return normSegs(s.split("/"), false).join("/");
}

// `..` climbs only inside the path: a rooted path (drive, UNC share, /) stops at its root; a relative one keeps leading `..`.
function normSegs(parts: string[], rooted: boolean): string[] {
  const out = [];
  for (const x of parts) {
    if (x === "" || x === ".") continue;
    if (x !== "..") out.push(x);
    else if (out.length && out.at(-1) !== "..") out.pop();
    else if (!rooted) out.push("..");
  }
  return out;
}

const isAbs = (p: string): boolean => /^([A-Za-z]:)?[\\/]/.test(p);
const absolute = (base: string, p: string): string => (isAbs(p) ? p : `${base}/${p}`);
const child = (dir: string, name: string): string => (dir.endsWith("/") ? `${dir}${name}` : `${dir}/${name}`);
const under = (f: string, d: string): boolean => f === d || f.startsWith(d.endsWith("/") ? d : `${d}/`); // canonical: f is d or below it
const isDir = (p: string): boolean => {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
};
// Root of a canonical path: "/", "X:/", "//host/share" (or "//host"). Parent of a canonical dir; null at its root.
const isRoot = (c: string): boolean => c === "/" || /^[A-Z]:\/$/.test(c) || /^\/\/[^/]+(\/[^/]+)?$/.test(c);
function parentDir(c: string): string | null {
  if (isRoot(c)) return null;
  const p = c.slice(0, c.lastIndexOf("/"));
  if (p === "") return "/";
  return /^[A-Z]:$/.test(p) ? `${p}/` : p;
}

// The gitdir a .git file names, canonical, from its checkout dir (canonical). A POSIX gitdir is git's own path in a native checkout, and maps under the distro in a WSL checkout
// (//wsl.localhost/<distro>/...); under a drive or other UNC checkout it cannot be mapped: null.
export function gitdirTarget(raw: string, dir: string): string | null {
  const s = raw.replace(/\\/g, "/");
  if (s.startsWith("//") || /^[A-Za-z]:\//.test(s)) return canonPath(s);
  if (s.startsWith("/")) {
    const distro = /^\/\/wsl\.localhost\/[^/]+/.exec(dir);
    if (distro) return canonPath(distro[0] + s);
    return dir.startsWith("/") && !dir.startsWith("//") ? canonPath(s) : null;
  }
  return canonPath(`${dir}/${s}`);
}

// Canonical git common dir of the checkout at dir: its .git dir, or for a .git file the gitdir it names, reduced to the common dir above worktrees/<name>.
// Realpath'd: the repo's identity, whatever alias dir or the gitdir line uses (8.3 RUNNER~1, /var -> /private/var; git writes its own realpath).
// null: .git missing, unreadable, no gitdir line, or the gitdir is not a dir. A submodule's gitdir (.git/modules/x) is its own common dir.
function commonDir(dir: string): string | null {
  const dotgit = child(dir, ".git");
  if (isDir(dotgit)) return canonPath(realPath(dotgit));
  let text;
  try {
    text = readFileSync(dotgit, "utf8");
  } catch {
    return null;
  }
  const m = /^gitdir:[ \t]*(.*?)[ \t\r]*$/m.exec(text);
  let target = m?.[1] ? gitdirTarget(m[1], dir) : null;
  if (target === null || !isDir(target)) return null;
  target = canonPath(realPath(target));
  const up = parentDir(target);
  return up !== null && up.slice(up.lastIndexOf("/") + 1) === "worktrees" ? parentDir(up) : target;
}

// Nearest dir at or above the file's dir that holds .git (dir or file); null when none. bound: the walk stops after it (inclusive).
// The first .git found is the answer, readable or not: an unreadable .git is never a reason to look higher.
function nearestCheckout(file: string, bound: string | null = null): string | null {
  for (let dir = parentDir(file); dir !== null; dir = parentDir(dir)) {
    if (existsSync(child(dir, ".git"))) return dir;
    if (dir === bound) break;
  }
  return null;
}

// First non-comment line of docs/.agent/.code-root; null when the file is absent or holds no entry.
export function codeRootEntry(root: string): string | null {
  const f = `${root}/docs/${DOCS_TABLE.CODE_ROOT}`;
  if (!existsSync(f)) return null;
  return readFileSync(f, "utf8").split("\n").map((l) => l.trim()).find((l) => l && !l.startsWith("#")) ?? null;
}

// Canonical code root of the project at base: the checkout .code-root names, else base. null: none declared and base holds no .git.
function codeRootOf(base: string): string | null {
  const entry = codeRootEntry(base);
  if (entry === null) return existsSync(child(base, ".git")) ? base : null;
  return canonPath(absolute(base, entry));
}

const relOf = (f: string, d: string): string => f.slice(d.endsWith("/") ? d.length : d.length + 1); // canonical f below canonical dir d
export const CODE_KEY = "@code/"; // notes-key prefix of a file in the code root (Python: _project.CODE_PREFIX without the slash)

type Place = { role: "code" | "project"; checkout: string } | "unreadable-gitdir" | "foreign";

function placeOf(base: string, root: string, f: string): Place {
  const checkout = nearestCheckout(f, under(f, base) ? base : null);
  if (checkout === null) return under(f, root) && commonDir(root) === null ? "unreadable-gitdir" : "foreign";
  if (checkout === base) {
    if (root !== base) return { role: "project", checkout };
    return commonDir(base) === null ? "unreadable-gitdir" : { role: "code", checkout };
  }
  const common = commonDir(checkout);
  if (common === null) return "unreadable-gitdir";
  const rootCommon = commonDir(root);
  if (rootCommon !== null && rootCommon === common) return { role: "code", checkout };
  if (common === commonDir(base)) return { role: "project", checkout };
  return rootCommon === null ? "unreadable-gitdir" : "foreign";
}

export function codeKey(project: string | null | undefined, file: unknown): "not-a-source" | "no-code-root" | "unreadable-gitdir" | "foreign" | { checkout: string; rel: string } {
  if (!SOURCE_SUFFIXES.some((x) => String(file).endsWith(x))) return "not-a-source";
  if (project == null) return "no-code-root";
  const base = canonPath(project);
  const root = codeRootOf(base);
  if (root === null) return "no-code-root";
  const f = canonPath(absolute(base, String(file)));
  const p = placeOf(base, root, f);
  if (typeof p === "string") return p;
  if (p.role === "project") return "foreign"; // the project's own checkout is not the code root's, even when both share one repo (S5c)
  return { checkout: p.checkout, rel: relOf(f, p.checkout) };
}

// Notes key of a source file (S5b): {key, checkout}, else "unreadable-gitdir" | "unmapped" | "not-a-source". Python twin: _project.index_key; test_parity.py holds both equal.
// key = `@code/<rel>` iff the project declares a code root other than itself and the file's checkout is that root or a worktree of it.
// Else project-relative: rel to the file's checkout when that is a checkout of the project's own repo (primary or worktree, nested or not); else rel to the project, for a file in its tree.
export function indexKey(project: string | null | undefined, file: unknown): "not-a-source" | "unmapped" | "unreadable-gitdir" | { key: string; checkout: string } {
  if (!SOURCE_SUFFIXES.some((x) => String(file).endsWith(x))) return "not-a-source";
  if (project == null) return "unmapped";
  const base = canonPath(project);
  const f = canonPath(absolute(base, String(file)));
  const root = codeRootOf(base);
  const p = root === null ? "foreign" : placeOf(base, root, f); // no code root declared, no .git: no checkout can be the project's
  if (p === "unreadable-gitdir") return p;
  if (typeof p === "object") return { key: p.role === "code" && root !== base ? `${CODE_KEY}${relOf(f, p.checkout)}` : relOf(f, p.checkout), checkout: p.checkout };
  return under(f, base) ? { key: relOf(f, base), checkout: base } : "unmapped";
}

// Inverse of indexKey: the path a notes key names (`@code/<rel>` under the code root, else under the project). null: a code key with no code root.
// For the hooks: the notes tool resolves a key through its walks, which this must agree with.
export function keyPath(project: string, key: string): string | null {
  const base = canonPath(project);
  if (!key.startsWith(CODE_KEY)) return path.join(base, key);
  const root = codeRootOf(base);
  return root === null ? null : path.join(root, key.slice(CODE_KEY.length));
}

// --- which project's notes a source file gets (the hook's pick) ---
const hasCorpus = (root: string): boolean => stateOn(root); // the corpus is the project with the state marker: a bare docs/.agent gates nothing

// Canonical git common dir of the project's code root (docs/.agent/.code-root, else the project itself); null: no readable repo.
export function codeCommonDir(root: string): string | null {
  const code = codeRootOf(canonPath(root));
  return code === null ? null : commonDir(code);
}

// Corpus covering dir: projectRoot(dir) (a worktree already resolved in its main checkout) when it holds docs/.agent. Canonical root; null: none.
// unreadable: no corpus, and the root is a checkout whose .git file names an unreadable gitdir, so it could not be placed.
function corpusOf(dir: string): { root: string | null; unreadable: boolean } {
  const found = projectRoot(dir);
  if (found === null) return { root: null, unreadable: false };
  const root = canonPath(found);
  if (hasCorpus(root)) return { root, unreadable: false };
  const dotgit = child(root, ".git");
  return { root: null, unreadable: existsSync(dotgit) && !isDir(dotgit) && commonDir(root) === null };
}

// {project, cwdProject, unreadable}. (a) the file's own corpus; (b) else the cwd's corpus when its codeKey holds the file or the file is in its tree; (c) else project null.
// cwdProject: where an unmapped or error row goes. unreadable: a gitdir the decision needed is unreadable, so the row is error:gitdir, not unmapped.
export function notesProject(file: string, cwd: string | null | undefined): { project: string | null; cwdProject: string | null; unreadable: boolean } {
  const own = corpusOf(path.dirname(file));
  if (own.root !== null) return { project: own.root, cwdProject: null, unreadable: false };
  const cwdProject = cwd ? corpusOf(cwd).root : null;
  if (cwdProject === null) return { project: null, cwdProject: null, unreadable: own.unreadable };
  const ck = codeKey(cwdProject, file);
  if (typeof ck === "object" || under(canonPath(path.resolve(file)), cwdProject)) return { project: cwdProject, cwdProject, unreadable: false };
  return { project: null, cwdProject, unreadable: own.unreadable || ck === "unreadable-gitdir" };
}
