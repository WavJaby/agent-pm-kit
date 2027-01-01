import {
  locked,
  writeFileAtomic
} from "./chunk-ENPIDIIG.mjs";
import {
  NODES_SEP,
  SESSION_ENVS
} from "./chunk-NZAMWIVQ.mjs";
import {
  AGENTS_MD,
  DOCS_TABLE,
  RULES_DIR,
  codeRootEntry,
  docsPaths,
  findRoot,
  isPrivateRepo,
  layoutOn,
  mainCheckout,
  optInLines,
  projectRoot,
  projectStateRoot,
  realPath,
  stateOn
} from "./chunk-2PWBDHSI.mjs";

// plugins/agent-pm-kit/lib/project-docs/project.ts
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
var { PRIVATE, ARCHIVE, LEGACY, REFERENCE } = DOCS_TABLE;
var Refusal = class extends Error {
};
var isFile = (p) => {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
};
var isDir = (p) => {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
};
var textOf = (file) => {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return "";
  }
};
var cut = (s, sep) => {
  const i = s.indexOf(sep);
  return i < 0 ? [s, null] : [s.slice(0, i), s.slice(i + sep.length)];
};
var escaped = (s) => s.replace(/[\\^$.*+?()[\]{}|/-]/g, "\\$&");
var sorted = (files) => [...files].map((f) => [(process.platform === "win32" ? f.toLowerCase() : f).replaceAll(path.sep, "\0"), f]).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([, f]) => f);
var relPosix = (file, dir) => path.relative(dir, file).split(path.sep).join("/");
function linkedWorktree(cwd = process.cwd()) {
  const git2 = findRoot(realPath(cwd), [".git"]);
  return git2 !== null && isFile(path.join(git2, ".git")) ? git2 : null;
}
function requireRoot(cwd = process.cwd()) {
  const root = projectRoot(cwd);
  const worktree = linkedWorktree(cwd);
  const main = worktree === null ? null : mainCheckout(worktree);
  if (main !== null && main !== worktree && !isPrivateRepo(main)) {
    const own = findRoot(realPath(cwd), [`docs/${PRIVATE}`], worktree);
    if (own !== null && own !== root) {
      throw new Refusal(`${path.join(own, "docs", PRIVATE)} is in a linked worktree and is no worktree of the repo of ${path.join(main, path.relative(worktree, own), "docs", PRIVATE)}: the corpus belongs to the repo and is read from the main checkout. Move what it holds there, then delete it.`);
    }
  }
  if (root === null) {
    throw new Refusal(`no project root above the working directory: looked for ${DOCS_TABLE.ROOT_MARKERS.join(", ")}
\`mkdir -p docs/${PRIVATE}\` at the project root marks it as one (a git repo needs nothing); then \`docs_state.mjs init\` starts project-docs there.`);
  }
  return root;
}
function codeRoot(root, flag) {
  if (flag !== void 0) return realPath(flag);
  const entry = codeRootEntry(root);
  return entry === null ? root : realPath(path.resolve(root, entry));
}
function repoTop(dir) {
  for (let d = path.resolve(dir); ; d = path.dirname(d)) {
    if (fs.existsSync(path.join(d, ".git"))) return d;
    if (path.dirname(d) === d) return null;
  }
}
var INSTRUCTION_FILES = ["CLAUDE.md", "AGENTS.md", AGENTS_MD];
var isInstructionFile = (rel) => INSTRUCTION_FILES.includes(rel) || rel.endsWith(".md") && path.posix.dirname(rel) === RULES_DIR;
function instructionFiles(root) {
  const rules = path.join(root, RULES_DIR);
  const names = isDir(rules) ? fs.readdirSync(rules).filter((n) => n.endsWith(".md")) : [];
  return [...INSTRUCTION_FILES.map((n) => path.join(root, n)), ...sorted(names.map((n) => path.join(rules, n)))].filter(isFile);
}
var ONE_LINE_MAX_WORDS = 15;
var LIVE_TOPS = ["report", "plan", "papers", "reference"];
var KINDS = [
  "plan",
  // a proposed or in-progress change
  "evidence",
  // numbers from an actual run
  "state",
  // the current mainline; changes as work advances
  "unscheduled-finding",
  // identified, deliberately not planned; derived under report/
  "paper-study",
  // notes on an external paper; derived for papers/<p>/README.md
  "reference",
  // how a code module works now; derived under reference/ outside evidence/
  "index"
  // lists other documents; derived for a README with the index markers at .agent/ or directly under a live top dir
];
var STATUSES = ["live", "superseded", "unknown"];
var INDEX_BEGIN = "<!-- index:begin -->";
var INDEX_END = "<!-- index:end -->";
var EVIDENCE_DIR = "evidence";
var README = "README.md";
var DATE = "20\\d{2}-\\d{2}-\\d{2}";
var ISO_DATE = new RegExp(`(?<![\\p{L}\\p{N}_])${DATE}(?![\\p{L}\\p{N}_])`, "gu");
var needsMeasured = (rel) => !isArchived(rel) && rel.split("/").slice(0, -1).includes(EVIDENCE_DIR);
var isPrivate = (rel) => cut(rel, "/")[0] === PRIVATE;
var atOrUnder = (rel, dir) => rel === dir || rel.startsWith(`${dir}/`);
var isArchived = (rel) => atOrUnder(rel, ARCHIVE);
var isUnmanaged = (rel) => DOCS_TABLE.UNMANAGED.some((u) => atOrUnder(rel, u));
function locationKind(rel, text = "") {
  if (atOrUnder(rel, LEGACY)) return null;
  const parts = (isArchived(rel) ? `${PRIVATE}${rel.slice(ARCHIVE.length)}` : rel).split("/");
  if (parts[0] !== PRIVATE) return null;
  const [, top, ...rest] = parts;
  const home = parts.length === 2 || parts.length === 3 && LIVE_TOPS.includes(top);
  if (home && parts.at(-1) === README && text.includes(INDEX_BEGIN) && text.includes(INDEX_END)) return "index";
  if (!rest.length) return null;
  if (top === "report") return "unscheduled-finding";
  if (top === "reference" && !rest.slice(0, -1).includes(EVIDENCE_DIR)) return "reference";
  return top === "papers" && rest.length === 2 && rest[1] === README ? "paper-study" : null;
}
var docKind = (rel, text, written) => locationKind(rel, text) ?? (written || null);
var externalRootEntries = (root) => textOf(path.join(root, "docs", DOCS_TABLE.EXTERNAL_ROOTS)).split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));
var externalRoots = (root, extra = []) => [...externalRootEntries(root), ...extra].map((entry) => ({ entry, dir: path.resolve(root, entry) }));
function ownRoots(root) {
  if (stateOn(root) && !layoutOn(root)) return [""];
  const docs = realPath(path.join(root, "docs"));
  return externalRoots(root).map(({ dir }) => relPosix(realPath(dir), docs)).filter((rel) => rel !== ".." && !rel.startsWith("../") && !path.isAbsolute(rel) && !isPrivate(rel));
}
var isOwn = (rel, roots) => !isPrivate(rel) && roots.some((r) => r === "" || atOrUnder(rel, r));
var NOT_WALKED = /* @__PURE__ */ new Set([".venv", ".uv-cache", ".git"]);
function walkTree(dir, suffixes) {
  const files = [], dirs = [];
  const walk = (here) => {
    let entries;
    try {
      entries = fs.readdirSync(here, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const p = path.join(here, e.name);
      if (e.isDirectory() || e.isSymbolicLink() && isDir(p)) {
        if (NOT_WALKED.has(e.name)) continue;
        dirs.push(p);
        if (e.isDirectory()) walk(p);
      } else if (!suffixes || suffixes.some((s) => e.name.endsWith(s))) files.push(p);
    }
  };
  walk(dir);
  return { files: sorted(files), dirs: sorted(dirs) };
}
var PAPER_SOURCE_RE = new RegExp(
  `^${DOCS_TABLE.PAPER_SOURCE.split("/").map((s) => s === "**" ? "[^]+" : s === "*" ? "[^/]+" : escaped(s)).join("/")}$`
);
var isPaperSource = (rel) => PAPER_SOURCE_RE.test(rel);
function corpusDocs(root) {
  const docs = path.join(root, "docs"), own = ownRoots(root);
  return walkTree(docs, [".md"]).files.filter((f) => {
    const rel = relPosix(f, docs);
    return !isPaperSource(rel) && !isOwn(rel, own);
  });
}
var PRIVATE_ONLY = ["memory", "report", "plan", "papers", "archive", "HANDOFF.md", "hidden-note", ".project-docs"];
var PRIVATE_IGNORE = [".*drift-state", "hidden-note/.notes-index.json", ".*notes-stop-state", ".ledger.lock", ".hook-log*"];
function misplacedPrivate(root) {
  const own = ownRoots(root);
  return PRIVATE_ONLY.filter((name) => {
    const p = path.join(root, "docs", name);
    return !isOwn(name, own) && (isFile(p) || walkTree(p).files.length > 0);
  });
}
async function initPrivateRepo(root, message) {
  const { privateDir } = docsPaths(root), ignore = path.join(privateDir, ".gitignore");
  const { text, newline } = isFile(ignore) ? readDoc(ignore) : { text: "", newline: "\n" };
  const have = new Set(text.split("\n").map((l) => l.trim()));
  const missing = PRIVATE_IGNORE.filter((l) => !have.has(l));
  if (missing.length) writeDoc(ignore, `${text}${text && !text.endsWith("\n") ? "\n" : ""}${missing.join("\n")}
`, newline);
  const existed = fs.existsSync(path.join(privateDir, ".git"));
  if (!existed) {
    await corpusGit(privateDir, ["init", "-q"]);
    await corpusGit(privateDir, ["config", "core.autocrlf", "false"]);
  }
  await corpusGit(privateDir, ["add", "-A"]);
  if (existed && !(await corpusGit(privateDir, ["status", "--porcelain"])).trim()) return `docs/${PRIVATE} repo: nothing to commit`;
  await corpusGit(privateDir, ["commit", "-q", "-m", message]);
  return `docs/${PRIVATE} repo: ${existed ? "committed" : "created, baseline committed"}`;
}
async function materialize(root, rels, { write = true } = {}) {
  const member = docsPaths(root).privateDir;
  const specs = rels.filter((r) => atOrUnder(r, PRIVATE)).map((r) => r.slice(PRIVATE.length + 1) || ".");
  if (!specs.length || !fs.existsSync(path.join(member, ".git"))) return [];
  if ((await exec(["git", "-C", member, "config", "--bool", "core.sparseCheckout"])).stdout.toString().trim() !== "true") return [];
  const listed = await corpusGit(member, ["--literal-pathspecs", "ls-files", "-t", "-z", "--", ...specs]);
  const leftOut = listed.split("\0").filter((l) => l.startsWith("S ") && isPaperSource(`${PRIVATE}/${l.slice(2)}`));
  const papers = [...new Set(leftOut.map((l) => l.slice(2).split("/")[1]))].sort();
  if (papers.length && write) {
    const pattern = DOCS_TABLE.PAPER_SOURCE.slice(PRIVATE.length);
    await corpusGit(member, ["sparse-checkout", "add", "--stdin"], papers.map((p) => `${pattern.replace("*", () => p.replace(/[\\*?[\]!#]/g, "\\$&"))}
`).join(""));
  }
  return papers;
}
var UTF8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
function readDoc(file) {
  const bytes = fs.readFileSync(file);
  let raw;
  try {
    raw = UTF8.decode(bytes);
  } catch {
    throw new Error(`${file}: not UTF-8`);
  }
  const text = raw.replaceAll("\r\n", "\n");
  const crlf = raw.length - text.length, all = raw.split("\n").length - 1;
  return { text, newline: crlf && crlf * 2 >= all ? "\r\n" : "\n" };
}
function writeDoc(file, text, newline = "\n") {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  writeFileAtomic(file, text.replace(/\r?\n/g, newline));
}
var exec = (argv, input) => new Promise((resolve, reject) => {
  const child = spawn(argv[0], argv.slice(1), { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
  const out = [], err = [];
  child.stdout.on("data", (b) => out.push(b));
  child.stderr.on("data", (b) => err.push(b));
  child.on("error", reject);
  child.on("close", (rc) => resolve({ rc: rc ?? -1, stdout: Buffer.concat(out), stderr: Buffer.concat(err) }));
  child.stdin.on("error", () => {
  });
  child.stdin.end(input);
});
async function corpusGit(dir, args, input) {
  const r = await exec(["git", "-C", dir, ...args], input);
  if (r.rc !== 0) throw new Refusal(`git ${args.join(" ")} (in ${dir}): ${(r.stderr.toString() || r.stdout.toString()).trim()}`);
  return r.stdout.toString();
}
var WSL_SHARE = /^([\\/])\1wsl(?:\.localhost|\$)\1([^\\/]+)/i;
var toRunner = (p) => {
  const m = WSL_SHARE.exec(p);
  return m ? p.slice(m[0].length).replaceAll("\\", "/") || "/" : p;
};
function toHost(root, printed) {
  const m = WSL_SHARE.exec(root);
  return m && printed.startsWith("/") && !printed.startsWith("//") ? m[0] + printed.replaceAll("/", m[1]) : printed;
}
var COPROCESS_LOOP = String.raw`t=$(mktemp -d) || exit 1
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
var FRAME_MS = 1e4;
var CLOSED = "output closed";
var quoted = (s) => `'${s.replaceAll("'", "'\\''")}'`;
var CoprocessDead = class extends Error {
};
var Coprocess = class {
  dead = null;
  #child;
  #deadlineMs;
  #exit;
  #got = Buffer.alloc(0);
  // header-sized until a frame's length is known
  #body = [];
  // what came after #got
  #size = 0;
  // bytes in both
  #ended = null;
  #wake = () => {
  };
  #last = Promise.resolve();
  /** shell: the argv that starts a POSIX sh, `-c <loop>` appended. */
  constructor(shell, deadlineMs = FRAME_MS) {
    this.#deadlineMs = deadlineMs;
    const child = this.#child = spawn(shell[0], [...shell.slice(1), "-c", COPROCESS_LOOP], { stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
    child.on("error", (e) => this.#end(`did not start (${e.message})`));
    child.stdin.on("error", (e) => this.#end(`pipe failed (${e.message})`));
    child.stdout.on("data", (b) => {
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
    for (const h of [child, child.stdin, child.stdout]) h.unref?.();
  }
  run(argv, input) {
    const call = this.#last.then(() => this.#call(argv, input));
    this.#last = call.catch(() => {
    });
    return call;
  }
  /** Ends the loop; -> its exit code. */
  close() {
    this.#child.stdin.end();
    for (const h of [this.#child, this.#child.stdin, this.#child.stdout]) h.ref?.();
    return this.#exit;
  }
  /** Everything it printed that was no frame, once it has ended (wsl.exe gives its reasons in UTF-16 on stdout). */
  async lastWords() {
    const rc = await this.close();
    const said = this.#join();
    return { rc, text: said.toString(said.includes(0) ? "utf16le" : "utf8").trim() };
  }
  #end(why) {
    this.#ended ??= why;
    this.#wake();
  }
  #join() {
    if (this.#body.length) [this.#got, this.#body] = [Buffer.concat([this.#got, ...this.#body]), []];
    return this.#got;
  }
  async #until(ready) {
    while (!ready()) {
      if (this.#ended !== null) throw new Error(this.#ended);
      await new Promise((resolve) => {
        this.#wake = resolve;
      });
    }
  }
  async #call(argv, input) {
    if (this.dead !== null) return null;
    const command = `${input === void 0 ? "" : `printf %s ${quoted(input)} | `}${argv.map(quoted).join(" ")}`;
    const timer = setTimeout(() => {
      this.#end(`no frame in ${this.#deadlineMs / 1e3} s`);
    }, this.#deadlineMs);
    try {
      this.#child.stdin.write(`${command.split("\n").length}
${command}
`);
      await this.#until(() => this.#join().includes(10));
      const start = this.#got.indexOf(10) + 1, head = this.#got.toString("latin1", 0, start);
      const m = /^(\d+) +(\d+) +(\d+)\n$/.exec(head);
      if (!m) throw new Error(`bad header ${JSON.stringify(head.slice(0, 40))}`);
      const [rc, out, err] = m.slice(1).map(Number);
      await this.#until(() => this.#size >= start + out + err).catch((e) => {
        throw e.message === CLOSED ? new Error(`short frame (${this.#size - start} of ${out + err} bytes)`) : e;
      });
      const frame = this.#join().subarray(start);
      this.#got = frame.subarray(out + err);
      this.#size = this.#got.length;
      return { rc, stdout: frame.subarray(0, out), stderr: frame.subarray(out, out + err) };
    } catch (e) {
      this.dead = e.message;
      this.#child.kill();
      throw new CoprocessDead(this.dead);
    } finally {
      clearTimeout(timer);
    }
  }
};
function openGit(wsl = (distro) => ["wsl.exe", "-d", distro, "--exec"]) {
  const tiers = /* @__PURE__ */ new Map();
  const inDistro = (root, args) => ["git", "-C", toRunner(root), "--no-optional-locks", ...args];
  async function probe(distro) {
    const shell = new Coprocess([...wsl(distro), "sh"]);
    try {
      const r = await shell.run(["git", "--version"]);
      if (r.rc === 0 && r.stdout.toString().startsWith("git version")) return { shell };
      await shell.close();
      return { why: `rc ${r.rc}: ${(r.stderr.toString() || r.stdout.toString()).trim().slice(0, 120)}` };
    } catch (e) {
      const { rc, text } = await shell.lastWords();
      return { why: `rc ${rc}: ${text.slice(0, 120) || e.message}` };
    }
  }
  function tierOf(root) {
    const distro = WSL_SHARE.exec(root)?.[2];
    if (distro === void 0) return null;
    let tier = tiers.get(distro);
    if (!tier) tiers.set(distro, tier = probe(distro));
    return tier.then((t) => ({ distro, tier: t }));
  }
  async function runner(root) {
    const at = await tierOf(root);
    if (!at) return { name: "host", fallback: null };
    return "why" in at.tier ? { name: "host", fallback: at.tier.why } : { name: `wsl:${at.distro}`, fallback: null };
  }
  async function argv(root, args) {
    const at = await tierOf(root);
    return at && "shell" in at.tier ? [...wsl(at.distro), ...inDistro(root, args)] : ["git", "-C", root, "-c", `safe.directory=${root}`, "--no-optional-locks", ...args];
  }
  async function run(root, args, input) {
    const at = await tierOf(root);
    if (at && "shell" in at.tier) {
      try {
        const r = await at.tier.shell.run(inDistro(root, args), input);
        if (r) return r;
      } catch (e) {
        if (!(e instanceof CoprocessDead)) throw e;
        process.stderr.write(`git shell in wsl:${at.distro} stopped (${e.message}); later git calls start one wsl.exe each
`);
      }
    }
    return exec(await argv(root, args), input);
  }
  return { runner, argv, run };
}
var transport = openGit();
var gitRunner = transport.runner;
var gitArgv = transport.argv;
var gitRun = transport.run;
var PLAIN = ["-c", "core.quotePath=false", "--literal-pathspecs"];
var lf = (b) => b.toString("utf8").replace(/\r\n?/g, "\n");
var records = (b) => b.toString("utf8").split("\0").filter(Boolean);
async function git(root, args, input) {
  const r = await gitRun(root, [...PLAIN, ...args], input).catch(() => null);
  return r?.rc === 0 ? lf(r.stdout) : null;
}
async function gitRecords(root, args) {
  const r = await gitRun(root, [...PLAIN, ...args]).catch(() => null);
  return r?.rc === 0 ? records(r.stdout) : null;
}
async function required(root, args) {
  const r = await gitRun(root, [...PLAIN, ...args]).catch((e) => e);
  if (!(r instanceof Error) && r.rc === 0) return r.stdout;
  if (fs.existsSync(path.join(root, ".git"))) throw new Refusal(`git cannot read the checkout ${root}: ${r instanceof Error ? r.message : lf(r.stderr).trim()}`);
  return null;
}
async function gitCheckout(root, args) {
  const out = await required(root, args);
  return out && lf(out);
}
var DOT_DIRS_KEPT = /* @__PURE__ */ new Set([".agents"]);
var PRUNED = /* @__PURE__ */ new Set(["__pycache__", "docs"]);
var keptDir = (name) => !PRUNED.has(name) && (!name.startsWith(".") || DOT_DIRS_KEPT.has(name));
function namedFiles(dir) {
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  return names.flatMap((n) => {
    const p = path.join(dir, n);
    return !isDir(p) ? [p] : keptDir(n) ? namedFiles(p) : [];
  });
}
async function projectFiles(repo) {
  const listed = await required(repo, ["ls-files", "-z", "--cached", "--others", "--exclude-standard"]);
  const ignored = listed && await required(repo, ["ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--directory"]);
  const found = !listed ? namedFiles(repo) : [
    ...records(listed).map((p) => path.join(repo, p)),
    ...records(ignored).filter((p) => p.endsWith("/") && p.split("/").some((d) => DOT_DIRS_KEPT.has(d))).flatMap((p) => namedFiles(path.join(repo, p)))
  ];
  return sorted(new Set(found)).filter((p) => relPosix(p, repo).split("/").slice(0, -1).every(keptDir) && isFile(p));
}
var codeFiles = async (repo, suffixes) => (await projectFiles(repo)).filter((p) => suffixes.includes(path.extname(p)));
var moduleLabel = ({ dir, stem }) => stem === null ? `${dir || "."}/` : `${dir && `${dir}/`}${stem}*`;
var moduleDoc = ({ dir, stem }) => [REFERENCE, dir, stem === null ? README : `${stem}.md`].filter(Boolean).join("/");
function moduleOfDoc(rel) {
  if (!rel.startsWith(`${REFERENCE}/`) || !rel.endsWith(".md")) return null;
  const dirs = rel.slice(REFERENCE.length + 1).split("/"), name = dirs.pop();
  return dirs.includes(EVIDENCE_DIR) ? null : { dir: dirs.join("/"), stem: name === README ? null : name.slice(0, -3) };
}
var fileStem = (name) => cut(name, ".")[0];
var groupStem = (name) => name.toLowerCase().endsWith(".md") ? "" : fileStem(name);
var inStemGroup = (name, stem) => {
  const s = groupStem(name);
  return s !== "" && (s === stem || s.startsWith(`${stem}_`));
};
function covers(m, rel) {
  const slash = rel.lastIndexOf("/"), dir = rel.slice(0, Math.max(slash, 0));
  return m.stem === null ? !m.dir || atOrUnder(dir, m.dir) : dir === m.dir && inStemGroup(rel.slice(slash + 1), m.stem);
}
var TEST_DIRS = /* @__PURE__ */ new Set(["test", "tests", "__tests__", "testdata"]);
var TEST_FILE = /^(?:test_.*|.*_test\..*|.*\.(?:test|spec)\..*|conftest\.py)$/;
var VENDOR_DIRS = /* @__PURE__ */ new Set(["vendor", "vendored", "third_party", "third-party", "node_modules"]);
var GENERATED_MARK = /@generated\b|DO NOT EDIT/;
var GENERATED_HEAD = 5;
var LINGUIST = { "linguist-vendored": "vendored", "linguist-generated": "generated" };
var settings = (root, key, value = "\\S+") => optInLines(textOf(docsPaths(root).optIn)).flatMap((l) => new RegExp(`^${key}:\\s*(${value})$`, "i").exec(l)?.[1] ?? []);
var moduleStemMin = (root) => Number(settings(root, "module-stem-min", "\\d+").at(-1) ?? 0);
var drainMode = (root) => settings(root, "migration-drain")[0]?.toLowerCase() ?? null;
function globMatch(glob, s) {
  const re = glob.replace(/\[(!?)(\][^\]]*|[^\]]+)\]|[^]/g, (c, not, set) => set !== void 0 ? `[${not ? "^" : ""}${set.replace(/[\\[\]^]/g, "\\$&")}]` : c === "*" ? "[^]*" : c === "?" ? "[^]" : escaped(c));
  return new RegExp(`^${re}$`).test(s);
}
function moduleExclusion(rel, head, attrs, globs) {
  const glob = globs.find((g) => g.endsWith("/") ? rel.startsWith(g) : globMatch(g, rel));
  if (glob !== void 0) return `setting ${glob}`;
  const dirs = rel.split("/"), name = dirs.pop();
  if (dirs.some((d) => TEST_DIRS.has(d)) || TEST_FILE.test(name)) return "test";
  for (const [attr, why] of Object.entries(LINGUIST)) {
    if (attrs[attr] !== void 0) return ["set", "true"].includes(attrs[attr]) ? why : null;
  }
  if (dirs.some((d) => VENDOR_DIRS.has(d))) return "vendored";
  return GENERATED_MARK.test(head) ? "generated" : null;
}
async function linguistAttributes(code, rels) {
  const found = /* @__PURE__ */ new Map();
  if (!rels.length || !fs.existsSync(path.join(code, ".git"))) return found;
  const fields = (await git(code, ["check-attr", "-z", "--stdin", ...Object.keys(LINGUIST)], `${rels.join("\0")}\0`) ?? "").split("\0");
  for (let i = 0; i + 2 < fields.length; i += 3) {
    const [rel, attr, value] = fields.slice(i, i + 3);
    if (value !== "unspecified") found.set(rel, { ...found.get(rel), [attr]: value });
  }
  return found;
}
var codeOf = /* @__PURE__ */ new Map();
function moduleCode(code, root) {
  const key = `${code}\0${root}`;
  let files = codeOf.get(key);
  if (!files) codeOf.set(key, files = readModuleCode(code, root));
  return files;
}
async function readModuleCode(code, root) {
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
    files.map((f) => f.rel)
  );
  const globs = settings(root, "module-exclude");
  return files.map(({ rel, chars, head }) => ({ rel, chars, excluded: moduleExclusion(rel, head, attrs.get(rel) ?? {}, globs) }));
}
var moduleChars = (m, files) => files.reduce((n, f) => f.excluded === null && covers(m, f.rel) ? n + f.chars : n, 0);
function readLedger(file) {
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (e) {
    if (e.code === "ENOENT") return [];
    throw e;
  }
  return text.split("\n").flatMap((l) => ledgerRow(l) ?? []);
}
function ledgerRow(line) {
  try {
    const row = JSON.parse(line);
    return row !== null && typeof row === "object" && !Array.isArray(row) ? row : null;
  } catch {
    return null;
  }
}
var LEDGER_LOCK_WAIT_MS = 3e4;
var withLedgerLock = (root, body) => locked(docsPaths(root).ledgerLock, body, LEDGER_LOCK_WAIT_MS);
function runningDispatches(rows) {
  const reported = new Set(rows.filter((r) => r.t === "report").map((r) => r.id));
  return [...new Map(rows.filter((r) => r.t === "dispatch" && !reported.has(r.id)).map((r) => [r.id, r])).values()];
}
var dispatchNodes = (row) => (Array.isArray(row.nodes) ? row.nodes : []).flatMap((n) => typeof n === "string" ? n.split(NODES_SEP).filter(Boolean) : []);
function relocated(node, after) {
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
function rewriteLedgerNodes(root, after, { write }) {
  const { ledger } = docsPaths(root);
  if (!isFile(ledger)) return 0;
  const pass = () => {
    let changed2 = 0;
    const map = (v) => {
      const to = typeof v === "string" ? relocated(v, after) : v;
      if (to !== v) changed2++;
      return to;
    };
    const lines = fs.readFileSync(ledger, "utf8").split("\n").map((line) => {
      const row = ledgerRow(line), before = changed2;
      for (const key of ["node", "at"]) if (row && key in row) row[key] = map(row[key]);
      if (Array.isArray(row?.nodes)) row.nodes = row.nodes.map(map);
      return changed2 === before ? line : JSON.stringify(row);
    });
    return { changed: changed2, text: lines.join("\n") };
  };
  const { changed } = pass();
  if (changed && projectStateRoot(root) !== root) {
    throw new Refusal(`${changed} ledger node field(s) cite what this moves, and the ledger is the main checkout's: not from a worktree. Land this branch first, then move in the main checkout.`);
  }
  if (!write || !changed) return changed;
  return withLedgerLock(root, () => {
    const now = pass();
    writeFileAtomic(ledger, now.text);
    return now.changed;
  });
}
var SEAT_UNKNOWN = `seat: unknown (no ${SESSION_ENVS.join(", ")})`;
var WORD = "\\p{L}\\p{N}_";
var SECTION_ID_BODY = "[A-Z]\\d+[a-z]?(?:-[A-Za-z0-9]+)*";
var SECTION_ID_END = "(?![A-Za-z0-9])";
var SECTION_HEAD = new RegExp(`^(?<lead>(?<hashes>#{2,3})\\s+[*_\`~ ]*)(?<id>${SECTION_ID_BODY})${SECTION_ID_END}`);
var sectionIds = (text) => new Set(text.split("\n").flatMap((l) => SECTION_HEAD.exec(l)?.groups.id ?? []));
var REQ_ID = /(?<![A-Za-z0-9_])req:(\d+)(?![A-Za-z0-9_])/g;
var STATE_VALUES = /* @__PURE__ */ new Map([
  ["queued", null],
  ["held", /^\S.*$/],
  // <blocker>
  ["ask", /^\S.*$/],
  // <question; options at X>
  ["manager", /^\S.*$/],
  // <action owed by the manager>
  ["dropped", /^\d{4}-\d{2}-\d{2} \S.*$/]
  // <date> <why>
]);
function stateProblem(value) {
  const [keyword, rest] = cut(value, " "), arg = rest?.trim() ?? "";
  const pattern = STATE_VALUES.get(keyword);
  if (pattern === void 0) return `unknown state \`${keyword}\`; known: ${[...STATE_VALUES.keys()].join(", ")}`;
  if (pattern === null) return arg ? `\`${keyword}\` takes no argument` : null;
  return pattern.test(arg) ? null : `\`${keyword}\` argument must match \`${pattern.source.slice(1, -1)}\``;
}
var MD_HREF = /\]\(([A-Za-z0-9_./-]+\.md)(?:#[^)]*)?\)/g;
var MD_MENTION = /`([A-Za-z0-9_./-]+\.md)`/g;
var joined = (dir, name) => path.posix.normalize(name.startsWith("/") ? name : path.posix.join(dir, name)).replace(/(?<=.)\/$/, "");
function resolveRef(citingDir, name, exists) {
  for (const [form, dir] of [
    ["rel", citingDir],
    ["docs", "docs"],
    ["root", ""]
  ]) {
    const target = joined(dir, name);
    if (target !== ".." && !target.startsWith("../") && exists(target)) return { form, target };
  }
  return null;
}
function resolveDoc(rel, name, known) {
  const hit = resolveRef(path.posix.dirname(`docs/${rel}`), name, (t) => t.startsWith("docs/") && known.has(t.slice(5)));
  return hit?.target.slice(5) ?? null;
}
var FRONTMATTER = /^---\n([^]*?)\n---\n/;
var RELATION_TYPE = /^[a-z][a-z0-9_-]*$/;
var FIELD_RELATIONS = ["superseded_by", "derived_from"];
var RELATION_RESERVED = /* @__PURE__ */ new Set([...FIELD_RELATIONS, "parent", "link", "mention", "cites"]);
function frontmatter(text) {
  const out = {};
  let list = null;
  const pair = (s) => {
    const [k, v] = cut(s, ":");
    return v === null ? null : [k.trim(), v.trim()];
  };
  for (const line of FRONTMATTER.exec(text.replaceAll("\r\n", "\n"))?.[1].split("\n") ?? []) {
    const s = line.trim();
    if (!s || s.startsWith("#")) continue;
    if (list && /^[ \t-]/.test(line)) {
      const last = list.at(-1);
      if (s.startsWith("- ")) {
        const item = s.slice(2).trim(), flow = /^\{(.*)\}$/.exec(item), one = pair(item);
        list.push(
          flow ? Object.fromEntries(
            flow[1].split(",").flatMap((p) => {
              const kv2 = pair(p);
              return kv2 ? [kv2] : [];
            })
          ) : one ? Object.fromEntries([one]) : item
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
var PRIVATE_PATH = new RegExp(`(?<![${WORD}.\\-])((?:[${WORD}.\\-]+/)*${escaped(PRIVATE)}/[${WORD}./\\-]*)`, "gu");
var SECTION_CITE = new RegExp(`(?<![${WORD}.\\-])(${SECTION_ID_BODY})${SECTION_ID_END}`, "gu");
function privateRefs(text, rel, privateIds = /* @__PURE__ */ new Set()) {
  if (isPrivate(rel)) return [];
  return text.split("\n").flatMap(
    (l, i) => [
      ...[...l.matchAll(PRIVATE_PATH)].map(([, name]) => {
        const local = joined(path.posix.dirname(rel), name);
        return isPrivate(local) ? local : name;
      }),
      ...[...l.matchAll(SECTION_CITE)].map((m) => m[1]).filter((id) => privateIds.has(id))
    ].map((target) => ({ line: i + 1, target }))
  );
}
var FENCE = /^( {0,3})(`{3,}|~{3,})[^]*?^\1\2[`~]*[ \t]*$/gm;
var CODE_SPAN = /(`+)(?!`)[^]+?(?<!`)\1/g;
var CITE_LINK = /(?<!!)\[([^\]\n]+)\]\(/g;
var LINE_FRAGMENT = /^[1-9]\d*(?:-[1-9]\d*)?$/;
var CITE_MENTION = /`(?:\.\/)?([A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)+)(?:#((?:[\p{L}\p{Nl}\p{No}_]|[$&*([])[^\s`]*)|:[^`]*)?`/gu;
var SIBLINGS = /^(.+?)(\.[A-Za-z0-9]+)((?:\/\.[A-Za-z0-9]+)+)$/;
var citable = (p) => !/[\\:]/.test(p) && !p.endsWith(".md") && p.split("/").every((s) => s !== "" && s !== "." && s !== "..");
function destinationEnd(text, start) {
  let depth = 0;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (/\s/.test(c)) return null;
    if (c === "(") depth++;
    else if (c === ")" && depth-- === 0) return i > start ? i : null;
  }
  return null;
}
function prose(text, { spans = true } = {}) {
  const blank = (s) => s.replace(/[^\n]/g, " ");
  const unfenced = text.replace(FENCE, blank);
  return spans ? unfenced.replace(CODE_SPAN, blank) : unfenced;
}
function codeCitations(text, isDoc = () => false) {
  const out = /* @__PURE__ */ new Map();
  const plain = prose(text);
  let at = 0, line = 1;
  const add = (offset, c) => {
    if (offset < at) [at, line] = [0, 1];
    for (; at < offset; at++) if (text[at] === "\n") line++;
    const key = [c.path, c.symbol ?? "", c.form].join("\0");
    if (!out.has(key)) out.set(key, { ...c, line });
  };
  for (const m of plain.matchAll(CITE_LINK)) {
    const start = m.index + m[0].length, end = destinationEnd(plain, start);
    if (end === null) continue;
    const url = text.slice(start, end);
    if (url.includes("://") || url.startsWith("#")) continue;
    const [target, fragment] = cut(url, "#");
    if (citable(target) && !isDoc(target)) add(m.index, { path: target, symbol: fragment || null, form: "link", refused: LINE_FRAGMENT.test(fragment ?? "") });
  }
  for (const m of text.matchAll(CITE_MENTION)) {
    const [, name, symbol] = m, both = SIBLINGS.exec(name);
    for (const p of both ? [both[2], ...both[3].split("/").slice(1)].map((ext) => both[1] + ext) : [name]) {
      if (citable(p)) add(m.index, { path: p, symbol: symbol ?? null, form: "mention", refused: false });
    }
  }
  return [...out.values()];
}

export {
  Refusal,
  sorted,
  relPosix,
  linkedWorktree,
  requireRoot,
  codeRoot,
  repoTop,
  isInstructionFile,
  instructionFiles,
  ONE_LINE_MAX_WORDS,
  LIVE_TOPS,
  KINDS,
  STATUSES,
  INDEX_BEGIN,
  INDEX_END,
  EVIDENCE_DIR,
  DATE,
  ISO_DATE,
  needsMeasured,
  isPrivate,
  isArchived,
  isUnmanaged,
  locationKind,
  docKind,
  externalRoots,
  ownRoots,
  isOwn,
  walkTree,
  corpusDocs,
  misplacedPrivate,
  initPrivateRepo,
  materialize,
  readDoc,
  writeDoc,
  toHost,
  gitRunner,
  gitRun,
  git,
  gitRecords,
  gitCheckout,
  codeFiles,
  moduleLabel,
  moduleDoc,
  moduleOfDoc,
  fileStem,
  groupStem,
  inStemGroup,
  covers,
  moduleStemMin,
  drainMode,
  moduleCode,
  moduleChars,
  readLedger,
  withLedgerLock,
  runningDispatches,
  dispatchNodes,
  rewriteLedgerNodes,
  SEAT_UNKNOWN,
  SECTION_ID_BODY,
  SECTION_HEAD,
  sectionIds,
  REQ_ID,
  stateProblem,
  MD_HREF,
  MD_MENTION,
  resolveRef,
  resolveDoc,
  FRONTMATTER,
  RELATION_TYPE,
  FIELD_RELATIONS,
  RELATION_RESERVED,
  frontmatter,
  privateRefs,
  prose,
  codeCitations
};
//# sourceMappingURL=chunk-CPVQB5ZM.mjs.map
