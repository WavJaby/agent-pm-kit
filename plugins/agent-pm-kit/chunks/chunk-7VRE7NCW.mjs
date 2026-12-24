var __defProp = Object.defineProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};

// plugins/agent-pm-kit/lib/node-guard.ts
var NODE_MIN = 22;
var major = Number(process.versions.node.split(".")[0]);
if (major < NODE_MIN) {
  process.stderr.write(`agent-pm-kit: Node ${NODE_MIN} or newer is required (found v${process.versions.node}); hooks are off until Node is updated: https://nodejs.org
`);
  process.exit(1);
}

// plugins/agent-pm-kit/lib/paths.ts
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
var NAME = "agent-pm-kit";
var home = () => os.homedir();
var stateRoot = () => path.join(home(), "." + NAME);
var accountsFile = () => path.join(stateRoot(), "accounts.json");
var usageLog = () => path.join(stateRoot(), "usage-log.jsonl");
var hookErrorLog = () => path.join(stateRoot(), "hook-errors.log");
var hookErrorMark = () => path.join(stateRoot(), "cache", "hook-errors.mark");
var projectKey = (root) => path.resolve(root).replace(/[^A-Za-z0-9]/g, "-");
var stateNotesDir = (state) => path.join(state || stateRoot(), "state-notes");
var BAD_TASK = /[\s\\/<>:"|?*]/;
function stateNotePath(root, task, state) {
  if (task === "" || task === "." || task === ".." || BAD_TASK.test(task)) {
    throw new Error(`task ${JSON.stringify(task)}: want one token usable as a file name`);
  }
  return path.join(stateNotesDir(state), projectKey(root), `${task}.md`);
}
function pluginTools(root) {
  const at = (...parts) => path.join(root, ...parts).split(path.sep).join("/");
  return {
    docsStatePy: at("skills", "project-docs", "tools", "docs_state.py"),
    docsGraphPy: at("skills", "project-docs", "tools", "docs_graph.py"),
    docsDriftPy: at("skills", "project-docs", "tools", "docs_drift.py"),
    docsMovePy: at("skills", "project-docs", "tools", "docs_move.py"),
    contextUsagePy: at("skills", "delegation-orchestrator", "scripts", "context_usage.py"),
    routePy: at("skills", "delegation-orchestrator", "scripts", "route.py"),
    quotaStatusPy: at("skills", "delegation-orchestrator", "scripts", "quota_status.py"),
    configPy: at("tools", "config.py"),
    personalPy: at("tools", "personal.py"),
    worktreeSetMjs: at("tools", "worktree_set.mjs"),
    projectRulesMjs: at("tools", "project_rules.mjs"),
    projectStateMjs: at("hooks", "project-state.mjs")
  };
}
var uvRun = (script, args = "") => args ? `uv run --no-project --quiet "${script}" ${args}` : `uv run --no-project --quiet "${script}"`;
var nodeRun = (script, args = "") => args ? `node "${script}" ${args}` : `node "${script}"`;
function codexHomes(env = process.env) {
  const fold = (s) => process.platform === "win32" ? s.toLowerCase() : s;
  const is = (p, kind) => {
    try {
      return statSync(p)[kind]();
    } catch {
      return false;
    }
  };
  let names = [];
  try {
    names = readdirSync(home());
  } catch {
  }
  const siblings = names.filter((n) => fold(n).startsWith(".codex-")).map((n) => path.join(home(), n)).filter((d) => ["config.toml", "auth.json"].some((f) => is(path.join(d, f), "isFile"))).sort();
  const out = /* @__PURE__ */ new Map();
  for (const d of [env.CODEX_HOME, path.join(home(), ".codex"), ...siblings]) {
    if (!d || !is(d, "isDirectory")) continue;
    const key = fold(realPath(d));
    if (!out.has(key)) out.set(key, d);
  }
  return [...out.values()];
}
function t3AntigravityInstances() {
  const base = path.join(home(), ".t3", "userdata", "providers", "antigravity");
  try {
    return readdirSync(base, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => ({ id: d.name, dir: path.join(base, d.name) })).sort((a, b) => a.id.localeCompare(b.id));
  } catch {
    return [];
  }
}
function antigravityHomes() {
  const global = path.join(home(), ".gemini");
  const hasDir = (p) => {
    try {
      return statSync(p).isDirectory();
    } catch {
      return false;
    }
  };
  return [...hasDir(global) ? [global] : [], ...t3AntigravityInstances().map((i) => i.dir)];
}
var PRIVATE = ".agent";
var NOTES = `${PRIVATE}/hidden-note`;
var DOCS_TABLE = Object.freeze({
  PRIVATE,
  PUBLIC_KINDS: ["index", "reference"],
  PLAN: `${PRIVATE}/plan`,
  NOTES,
  NOTES_INDEX: `${NOTES}/.notes-index.json`,
  NOTES_HASHES: `${NOTES}/.notes-hashes.json`,
  PAPERS: `${PRIVATE}/papers`,
  PAPER_SOURCE: `${PRIVATE}/papers/*/source/**`,
  // fetched e-prints verbatim: not corpus (_project.is_paper_source); a worktree set's corpus member leaves them out (worktree-set.ts create)
  OPT_IN: `${PRIVATE}/.project-docs`,
  DRIFT_STATE: `${PRIVATE}/.drift-state`,
  INDEX: `${PRIVATE}/.index.json`,
  EXTERNAL_ROOTS: `${PRIVATE}/.external-roots`,
  DENYLIST: `${PRIVATE}/.public-denylist`,
  LEDGER: `${PRIVATE}/.ledger.jsonl`,
  // append-only JSONL of machine-written state rows (dispatch, report, ...); tracked by the docs/.agent repo, the only home of manager requests
  LEDGER_LOCK: `${PRIVATE}/.ledger.lock`,
  // lib/lockfile.ts lock of every ledger writer, = _paths.locked's protocol; ignored by the docs/.agent repo
  CODE_ROOT: `${PRIVATE}/.code-root`,
  // the code checkout this corpus cites when it is not the project root; read by codeKey
  UNMANAGED: ["reports", NOTES],
  ROOT_MARKERS: [`docs/${PRIVATE}`, ".git", "pyproject.toml"]
  // [corpus, repo, project]: the repo bounds the corpus search; project applies only with no repo above cwd
});
var SOURCE_SUFFIXES = Object.freeze([".py", ".java", ".rs", ".c", ".h", ".js", ".mjs", ".cjs", ".ts", ".mts", ".cts", ".tsx"]);
var isPrivateRepo = (dir) => path.basename(dir) === PRIVATE && path.basename(path.dirname(dir)) === "docs";
function findRoot(cwd, markers, bound = null) {
  const chain = [];
  for (let dir = path.resolve(cwd); ; dir = path.dirname(dir)) {
    chain.push(dir);
    if (path.dirname(dir) === dir) break;
  }
  const dirs = chain.slice(chain.findLastIndex(isPrivateRepo) + 1);
  const scope = dirs.slice(0, bound ? dirs.indexOf(bound) + 1 : dirs.length);
  return scope.find((dir) => markers.some((m) => existsSync(path.join(dir, m)))) ?? null;
}
function projectRoot(cwd) {
  const [corpus, repo, project] = DOCS_TABLE.ROOT_MARKERS;
  cwd = realPath(cwd);
  let git = findRoot(cwd, [repo]);
  let start = cwd;
  const main = git === null ? null : mainCheckout(git);
  if (main !== null && main !== git) {
    if (isPrivateRepo(main)) return projectRoot(main);
    const own = findRoot(cwd, [corpus], git);
    if (own !== null && sameRepo(path.join(own, corpus), path.join(main, path.relative(git, own), corpus))) return own;
    [start, git] = [path.join(main, path.relative(git, cwd)), main];
  }
  return findRoot(start, [corpus], git) ?? git ?? findRoot(cwd, [project]);
}
function projectStateRoot(root) {
  const real = realPath(root);
  const git = findRoot(real, [DOCS_TABLE.ROOT_MARKERS[1]]);
  if (git === null) return root;
  const main = mainCheckout(git);
  return main === git ? root : path.join(main, path.relative(git, real));
}
function sameRepo(a, b) {
  const common = commonDir(canonPath(a));
  return common !== null && common === commonDir(canonPath(b));
}
var realPath = (p) => {
  try {
    return realpathSync.native(p);
  } catch {
    return path.resolve(p);
  }
};
function mainCheckout(checkout) {
  const dotgit = path.join(checkout, ".git");
  if (!existsSync(dotgit) || isDir(dotgit)) return checkout;
  const common = commonDir(canonPath(checkout));
  return common !== null && common.endsWith("/.git") ? path.resolve(parentDir(common)) : checkout;
}
var KEYED_LINE = /^[A-Za-z][\w-]*:/;
var MIGRATION_LINE = /^migration:\s*(\S+)$/i;
var optInLines = (text) => text.split(/\r?\n/).map((l) => l.replace(/#.*/, "").trim()).filter(Boolean);
var LAYOUT_LINE = /^layout:\s*(\S+)$/i;
function stateOn(root) {
  try {
    return statSync(docsPaths(root).optIn).isFile();
  } catch {
    return false;
  }
}
function optInAt(rows) {
  return rows.findLast((r) => r.t === "optin" && typeof r.ts === "string")?.ts ?? null;
}
function layoutOn(root) {
  if (!stateOn(root)) return false;
  let text;
  try {
    text = readFileSync(docsPaths(root).optIn, "utf8");
  } catch {
    return false;
  }
  return !optInLines(text).some((l) => LAYOUT_LINE.exec(l)?.[1].toLowerCase() === "off");
}
function migrationMode(root) {
  let text;
  try {
    text = readFileSync(docsPaths(root).optIn, "utf8");
  } catch {
    return null;
  }
  for (const l of optInLines(text)) {
    const m = MIGRATION_LINE.exec(l);
    if (m) return m[1].toLowerCase();
  }
  return null;
}
var LOCK_STALE_MS = 6e4;
function docsPaths(root, prefix = "") {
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
    get ledger() {
      return path.join(projectStateRoot(root), "docs", DOCS_TABLE.LEDGER);
    },
    get ledgerLock() {
      return path.join(projectStateRoot(root), "docs", DOCS_TABLE.LEDGER_LOCK);
    },
    driftState: path.join(docs, PRIVATE, `.${prefix}drift-state`),
    hookLog: path.join(docs, PRIVATE, ".hook-log")
    // notes-context rows; rotated to .hook-log.1
  };
}
function canonPath(p) {
  const s = String(p).replace(/\\/g, "/");
  if (s.startsWith("//")) {
    const [host = "", share, ...rest] = s.slice(2).split("/");
    const wsl = /^wsl(\.localhost|\$)$/i.test(host);
    const head = `//${wsl ? "wsl.localhost" : host.toLowerCase()}` + (share ? `/${wsl ? share.toLowerCase() : share}` : "");
    const out = normSegs(rest, true);
    return out.length ? `${head}/${out.join("/")}` : head;
  }
  if (/^[A-Za-z]:(\/|$)/.test(s)) return `${s[0].toUpperCase()}:/${normSegs(s.slice(2).split("/"), true).join("/")}`;
  if (s.startsWith("/")) return `/${normSegs(s.slice(1).split("/"), true).join("/")}`;
  return normSegs(s.split("/"), false).join("/");
}
function normSegs(parts, rooted) {
  const out = [];
  for (const x of parts) {
    if (x === "" || x === ".") continue;
    if (x !== "..") out.push(x);
    else if (out.length && out.at(-1) !== "..") out.pop();
    else if (!rooted) out.push("..");
  }
  return out;
}
var isAbs = (p) => /^([A-Za-z]:)?[\\/]/.test(p);
var absolute = (base, p) => isAbs(p) ? p : `${base}/${p}`;
var child = (dir, name) => dir.endsWith("/") ? `${dir}${name}` : `${dir}/${name}`;
var under = (f, d) => f === d || f.startsWith(d.endsWith("/") ? d : `${d}/`);
var isDir = (p) => {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
};
var isRoot = (c) => c === "/" || /^[A-Z]:\/$/.test(c) || /^\/\/[^/]+(\/[^/]+)?$/.test(c);
function parentDir(c) {
  if (isRoot(c)) return null;
  const p = c.slice(0, c.lastIndexOf("/"));
  if (p === "") return "/";
  return /^[A-Z]:$/.test(p) ? `${p}/` : p;
}
function gitdirTarget(raw, dir) {
  const s = raw.replace(/\\/g, "/");
  if (s.startsWith("//") || /^[A-Za-z]:\//.test(s)) return canonPath(s);
  if (s.startsWith("/")) {
    const distro = /^\/\/wsl\.localhost\/[^/]+/.exec(dir);
    if (distro) return canonPath(distro[0] + s);
    return dir.startsWith("/") && !dir.startsWith("//") ? canonPath(s) : null;
  }
  return canonPath(`${dir}/${s}`);
}
function commonDir(dir) {
  const dotgit = child(dir, ".git");
  if (isDir(dotgit)) return canonPath(realpathSync.native(dotgit));
  let text;
  try {
    text = readFileSync(dotgit, "utf8");
  } catch {
    return null;
  }
  const m = /^gitdir:[ \t]*(.*?)[ \t\r]*$/m.exec(text);
  let target = m?.[1] ? gitdirTarget(m[1], dir) : null;
  if (target === null || !isDir(target)) return null;
  target = canonPath(realpathSync.native(target));
  const up = parentDir(target);
  return up !== null && up.slice(up.lastIndexOf("/") + 1) === "worktrees" ? parentDir(up) : target;
}
function nearestCheckout(file, bound = null) {
  for (let dir = parentDir(file); dir !== null; dir = parentDir(dir)) {
    if (existsSync(child(dir, ".git"))) return dir;
    if (dir === bound) break;
  }
  return null;
}
function codeRootEntry(root) {
  const f = `${root}/docs/${DOCS_TABLE.CODE_ROOT}`;
  if (!existsSync(f)) return null;
  return readFileSync(f, "utf8").split("\n").map((l) => l.trim()).find((l) => l && !l.startsWith("#")) ?? null;
}
function codeRootOf(base) {
  const entry = codeRootEntry(base);
  if (entry === null) return existsSync(child(base, ".git")) ? base : null;
  return canonPath(absolute(base, entry));
}
var relOf = (f, d) => f.slice(d.endsWith("/") ? d.length : d.length + 1);
var CODE_KEY = "@code/";
function placeOf(base, root, f) {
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
function codeKey(project, file) {
  if (!SOURCE_SUFFIXES.some((x) => String(file).endsWith(x))) return "not-a-source";
  if (project == null) return "no-code-root";
  const base = canonPath(project);
  const root = codeRootOf(base);
  if (root === null) return "no-code-root";
  const f = canonPath(absolute(base, String(file)));
  const p = placeOf(base, root, f);
  if (typeof p === "string") return p;
  if (p.role === "project") return "foreign";
  return { checkout: p.checkout, rel: relOf(f, p.checkout) };
}
function indexKey(project, file) {
  if (!SOURCE_SUFFIXES.some((x) => String(file).endsWith(x))) return "not-a-source";
  if (project == null) return "unmapped";
  const base = canonPath(project);
  const f = canonPath(absolute(base, String(file)));
  const root = codeRootOf(base);
  const p = root === null ? "foreign" : placeOf(base, root, f);
  if (p === "unreadable-gitdir") return p;
  if (typeof p === "object") return { key: p.role === "code" && root !== base ? `${CODE_KEY}${relOf(f, p.checkout)}` : relOf(f, p.checkout), checkout: p.checkout };
  return under(f, base) ? { key: relOf(f, base), checkout: base } : "unmapped";
}
function keyPath(project, key) {
  const base = canonPath(project);
  if (!key.startsWith(CODE_KEY)) return path.join(base, key);
  const root = codeRootOf(base);
  return root === null ? null : path.join(root, key.slice(CODE_KEY.length));
}
var hasCorpus = (root) => stateOn(root);
function codeCommonDir(root) {
  const code = codeRootOf(canonPath(root));
  return code === null ? null : commonDir(code);
}
function corpusOf(dir) {
  const found = projectRoot(dir);
  if (found === null) return { root: null, unreadable: false };
  const root = canonPath(found);
  if (hasCorpus(root)) return { root, unreadable: false };
  const dotgit = child(root, ".git");
  return { root: null, unreadable: existsSync(dotgit) && !isDir(dotgit) && commonDir(root) === null };
}
function notesProject(file, cwd) {
  const own = corpusOf(path.dirname(file));
  if (own.root !== null) return { project: own.root, cwdProject: null, unreadable: false };
  const cwdProject = cwd ? corpusOf(cwd).root : null;
  if (cwdProject === null) return { project: null, cwdProject: null, unreadable: own.unreadable };
  const ck = codeKey(cwdProject, file);
  if (typeof ck === "object" || under(canonPath(path.resolve(file)), cwdProject)) return { project: cwdProject, cwdProject, unreadable: false };
  return { project: null, cwdProject, unreadable: own.unreadable || ck === "unreadable-gitdir" };
}

// plugins/agent-pm-kit/lib/hook-errors.ts
import { appendFileSync, mkdirSync, readFileSync as readFileSync2, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
var KEEP = 200;
var MSG_MAX = 300;
var FRAME_MAX = 200;
var PLUGIN_JSON = resolve(dirname(fileURLToPath(import.meta.url)), "..", ".claude-plugin", "plugin.json");
function hookError(hook, e) {
  let msg = "";
  let logged = false;
  try {
    msg = oneLine(e?.message ?? e).slice(0, MSG_MAX);
    append(hookErrorLog(), `${JSON.stringify({ t: (/* @__PURE__ */ new Date()).toISOString(), hook, msg, frame: frameOf(e).slice(0, FRAME_MAX), version: pluginVersion() })}
`);
    logged = true;
  } catch {
  }
  try {
    process.stderr.write(`${hook} hook: ${msg} (ignored${logged ? `; logged to ${hookErrorLog()}` : "; log not written"})
`);
  } catch {
  }
}
function unreportedHookErrors() {
  const mark = readMark();
  const fresh = parseRows(readLog()).filter((r) => r.t > mark);
  if (!fresh.length) return void 0;
  return { rows: fresh, newest: fresh.reduce((m, r) => r.t > m ? r.t : m, ""), floor: fresh.length >= KEEP };
}
function markHookErrorsReported(t) {
  mkdirSync(dirname(hookErrorMark()), { recursive: true });
  writeFileSync(hookErrorMark(), `${t}
`);
}
function append(file, line) {
  mkdirSync(dirname(file), { recursive: true });
  appendFileSync(file, line);
  try {
    const rows = readFileSync2(file, "utf8").split("\n").filter(Boolean);
    if (rows.length > KEEP) writeFileSync(file, `${rows.slice(-KEEP).join("\n")}
`);
  } catch {
  }
}
function readMark() {
  try {
    return readFileSync2(hookErrorMark(), "utf8").trim();
  } catch {
    return "";
  }
}
function readLog() {
  try {
    return readFileSync2(hookErrorLog(), "utf8");
  } catch (e) {
    if (e.code === "ENOENT") return "";
    throw e;
  }
}
function parseRows(text) {
  const out = [];
  for (const l of text.split("\n")) {
    if (!l) continue;
    try {
      const o = JSON.parse(l);
      if (typeof o?.t === "string") out.push(o);
    } catch {
    }
  }
  return out;
}
function pluginVersion() {
  try {
    return JSON.parse(readFileSync2(PLUGIN_JSON, "utf8")).version ?? "";
  } catch {
    return "";
  }
}
function frameOf(e) {
  return String(e?.stack ?? "").split("\n").find((l) => /^\s+at /.test(l))?.trim() ?? "";
}
var oneLine = (s) => String(s).replace(/\s+/g, " ").trim();

export {
  __export,
  NODE_MIN,
  NAME,
  home,
  stateRoot,
  accountsFile,
  usageLog,
  hookErrorLog,
  projectKey,
  stateNotePath,
  pluginTools,
  uvRun,
  nodeRun,
  codexHomes,
  t3AntigravityInstances,
  antigravityHomes,
  DOCS_TABLE,
  SOURCE_SUFFIXES,
  isPrivateRepo,
  findRoot,
  projectRoot,
  projectStateRoot,
  mainCheckout,
  KEYED_LINE,
  optInLines,
  stateOn,
  optInAt,
  layoutOn,
  migrationMode,
  LOCK_STALE_MS,
  docsPaths,
  canonPath,
  gitdirTarget,
  CODE_KEY,
  indexKey,
  keyPath,
  codeCommonDir,
  notesProject,
  hookError,
  unreportedHookErrors,
  markHookErrorsReported
};
//# sourceMappingURL=chunk-7VRE7NCW.mjs.map
