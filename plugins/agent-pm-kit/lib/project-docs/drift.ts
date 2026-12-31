// SPDX-License-Identifier: MIT
// What the docs claim against what is true (entry: skills/project-docs/tools/docs_drift.mjs; the Stop and dispatch hooks call driftFindings and legacyAmong in a worker thread).
// Nothing is inferred: a check compares two things the files say, or a claim against the filesystem or git. Where judgement is needed it reports and stops.
import fs from "node:fs";
import path from "node:path";
import { DOCS_TABLE, migrationMode, realPath } from "../paths.ts";
import { runCli, say, UsageError } from "./cli.ts";
import { DATA_TABLE_SHARE, numericShare, regenerate as regenerateData, tables } from "./data.ts";
import { build, lfText, linesOf, splitId, type Graph } from "./graph.ts";
import { loadState, planCandidates, type State } from "./items.ts";
import { CANDIDATE, Head, kindProblems, Layout, mirrorProblem } from "./layout.ts";
import {
  codeRoot,
  corpusDocs,
  DATE,
  docKind,
  EVIDENCE_DIR,
  externalRoots,
  FRONTMATTER,
  frontmatter,
  gitCheckout,
  INDEX_BEGIN,
  instructionFiles,
  isArchived,
  ISO_DATE,
  isOwn,
  isPrivate,
  isUnmanaged,
  materialize,
  MD_HREF,
  MD_MENTION,
  moduleChars,
  moduleCode,
  moduleLabel,
  moduleOfDoc,
  moduleStemMin,
  needsMeasured,
  ONE_LINE_MAX_WORDS,
  ownRoots,
  privateRefs,
  Refusal,
  relPosix,
  requireRoot,
  resolveDoc,
  SECTION_HEAD,
  sectionIds,
  walkTree,
  type Front,
  type Module,
} from "./project.ts";
import { regenerate as regenerateIndex } from "./readme.ts";

const { PAPERS, PLAN, PRIVATE, PUBLIC_KINDS } = DOCS_TABLE;
const README = "README.md";
const HEADER_DATE = new RegExp(`^(?:Updated|Written|Measured|Opened|Decided|Read):\\s*(${DATE})`, "m");
const NAMED_DOC = /(?:\]\(|`)([A-Za-z0-9_./-]+\.md)(?:\)|`)/g;
const NAMED_DIR = /(?:\]\(|`)([A-Za-z0-9_./-]+\/)(?:\)|`)/g; // how an index is named: `plan/paging/`, never its README.md

type Doc = { file: string; rel: string; text: string; front: Front };
type Options = { staged?: boolean; external?: readonly string[]; texts?: ReadonlyMap<string, string> };

const isFile = (p: string): boolean => fs.statSync(p, { throwIfNoEntry: false })?.isFile() ?? false;
const isDir = (p: string): boolean => fs.statSync(p, { throwIfNoEntry: false })?.isDirectory() ?? false;
const dirOf = (rel: string): string => rel.slice(0, Math.max(rel.lastIndexOf("/"), 0));
const namesIn = (text: string, pattern: RegExp): string[] => [...new Set([...text.matchAll(pattern)].map((m) => m[1]!))].sort();
const count = (n: number): string => n.toLocaleString("en-US");
const byRel = (a: { rel: string }, b: { rel: string }): number => (a.rel < b.rel ? -1 : 1);

/** One run's view of the corpus. What several checks share, or only some need, is read once, by the first that asks. */
class Corpus {
  readonly #once = new Map<string, unknown>();
  readonly root: string;
  readonly docs: string;
  readonly code: string;
  readonly staged: boolean;
  readonly external: readonly { entry: string; dir: string }[];
  readonly all: readonly Doc[];
  /** texts: the corpus as a graph of this root holds it, rel -> \n text; none given: read from disk. */
  constructor(root: string, { staged = false, external = [], texts }: Options) {
    [this.root, this.docs, this.code, this.staged, this.external] = [root, path.join(root, "docs"), codeRoot(root), staged, externalRoots(root, external)];
    const read = texts ?? new Map(corpusDocs(root).map((file) => [relPosix(file, this.docs), lfText(file)]));
    this.all = [...read].map(([rel, text]) => ({ file: path.join(this.docs, rel), rel, text, front: frontmatter(text) }));
  }
  #lazy<T>(key: string, make: () => T): T {
    if (!this.#once.has(key)) this.#once.set(key, make());
    return this.#once.get(key) as T;
  }
  /** Not archived: history is not judged. */
  get current(): readonly Doc[] {
    return this.#lazy("current", () => this.all.filter((d) => !isArchived(d.rel)));
  }
  /** The private docs whose layout is ours. */
  get live(): readonly Doc[] {
    return this.#lazy("live", () => this.current.filter((d) => isPrivate(d.rel) && !isUnmanaged(d.rel)));
  }
  get modules(): readonly (Doc & { module: Module })[] {
    return this.#lazy("modules", () =>
      this.live.flatMap((d) => {
        const module = moduleOfDoc(d.rel);
        return module ? [{ ...d, module }] : [];
      }),
    );
  }
  get names(): ReadonlySet<string> {
    return this.#lazy("names", () => new Set(this.all.map((d) => d.rel)));
  }
  get instructions(): readonly { file: string; text: string }[] {
    return this.#lazy("instructions", () => instructionFiles(this.root).map((file) => ({ file, text: lfText(file) })));
  }
  get graph(): Graph {
    return this.#lazy("graph", () => build(this.root));
  }
  get head(): Promise<Head | null> {
    return this.#lazy("head", () => Head.read(this.code));
  }
  /** The public docs judged: staged ones as the index holds them, else every one on disk. */
  get published(): Promise<{ rel: string; text: string }[]> {
    return this.#lazy("published", async () => (await (this.staged ? this.#index() : this.all.filter((d) => !isPrivate(d.rel)))).filter((d) => !isUnmanaged(d.rel)).sort(byRel));
  }

  async #index(): Promise<{ rel: string; text: string }[]> {
    const names = (await gitCheckout(this.root, ["diff", "--cached", "--name-only", "-z", "--diff-filter=ACMR", "--", "docs"])) ?? "";
    const files = names.split("\0").filter((n) => n.endsWith(".md") && !isPrivate(n.slice("docs/".length)));
    return Promise.all(files.map(async (n) => ({ rel: n.slice("docs/".length), text: (await gitCheckout(this.root, ["show", `:${n}`])) ?? "" })));
  }
}

// --- names and links ---

/** A header date is written once and forgotten while the body grows. */
const staleDate = (c: Corpus): string[] =>
  c.all.flatMap(({ rel, text }) => {
    const header = HEADER_DATE.exec(text),
      last =
        header &&
        text
          .slice(header.index + header[0].length)
          .match(ISO_DATE)
          ?.sort()
          .at(-1);
    return last && last > header[1]! ? [`docs/${rel}: header says ${header[1]}, body has ${last}`] : [];
  });

/** A link is a path and resolves from where it is written; a mention without a `/` only names a file that exists somewhere. */
function dangling(c: Corpus): string[] {
  const out: string[] = [],
    roots: string[] = [],
    own = ownRoots(c.root),
    files = new Set([...c.names].map((n) => path.posix.basename(n)));
  const inside = (file: string, dir: string): boolean => {
    const rel = relPosix(file, dir);
    return rel !== ".." && !rel.startsWith("../") && !path.isAbsolute(rel);
  };
  for (const { entry, dir } of c.external) {
    if (!isDir(dir)) out.push(`external root \`${entry}\` is not a directory -- names that resolve only under it are dangling`);
    else if (inside(realPath(dir), realPath(path.join(c.docs, PRIVATE)))) out.push(`external root \`${entry}\` is inside docs/${PRIVATE} -- the corpus is never its own external root; drop the line`);
    else roots.push(dir);
  }
  /** Root-relative under an external root (never searched for: a basename search matches any file of that name), or a link to one of the project's own docs. */
  const outside = (name: string, here: string): boolean => {
    if (roots.some((dir) => isFile(path.join(dir, name)))) return true;
    const at = path.posix.join(path.posix.dirname(here), name);
    return isOwn(at, own) && isFile(path.join(c.docs, at));
  };
  for (const { file, rel, text } of [...c.current, ...c.instructions.map((f) => ({ ...f, rel: "" }))]) {
    const label = rel || relPosix(file, c.root),
      known = (name: string): boolean => resolveDoc(rel, name, c.names) !== null || outside(name, rel);
    for (const name of namesIn(text, MD_HREF)) {
      const beside = path.resolve(path.dirname(file), name);
      if (!known(name) && !fs.existsSync(path.resolve(c.root, name)) && !(inside(beside, c.root) && isFile(beside))) out.push(`${label}: links to \`${name}\`, which does not exist`);
    }
    for (const name of namesIn(text, MD_MENTION)) {
      if (fs.existsSync(path.resolve(c.root, name))) continue;
      if (name.includes("/")) {
        if (!known(name)) out.push(`${label}: names \`${name}\`, which does not exist`);
      } else if (!files.has(name) && !outside(name, "")) out.push(`${label}: names \`${name}\`, and no file of that name in the corpus or a declared root`);
    }
  }
  return out;
}

// --- orphan ---

/** Code spans, link targets and quoted strings: where a glob is meant as one. */
const QUOTED = /`([^`\n]+)`|\]\(([^)\n]+)\)|"([^"\n]+)"|'([^'\n]+)'/g;
const BRACED = /(?<![\p{L}\p{N}_.*/-])[\p{L}\p{N}_.*/-]*\{[^{}\n]*,[^{}\n]*\}[\p{L}\p{N}_.*{},/-]*/gu; // from a run's start: else quadratic in its length
const GLOB = /(?<![\p{L}\p{N}_.{}/-])[\p{L}\p{N}_.{}/-]*\*[\p{L}\p{N}_.*{}/-]*/gu;
const GLOB_MIN = 2; // letters or digits a glob's segment needs besides its suffix: `*.json` names no file

const braces = (s: string): string[] => {
  const m = /\{([^{}]*)\}/.exec(s);
  return m ? m[1]!.split(",").flatMap((alt) => braces(s.slice(0, m.index) + alt.trim() + s.slice(m.index + m[0].length))) : [s];
};
const escaped = (s: string): string => s.replace(/[$()*+.?[\\\]^{|}]/g, "\\$&");

type Text = { from: string; text: string }; // from: the doc's rel, "" for a script or instruction file

/** Whether a text outside `child` names its entry `name`. Lenient on purpose: a missed orphan costs less than a false one.
 * One search for all the wanted names: `show` runs this at every session start, and splitting every text into paths cost a second. */
function mentioned(texts: readonly Text[], wanted: readonly string[]): (child: string, name: string, isFolder: boolean) => boolean {
  const hits = new Map<string, { from: string; folder: boolean }[]>(),
    globs: { from: string; match: RegExp }[] = [];
  const longestFirst = [...new Set(wanted)].sort((a, b) => b.length - a.length),
    any = new RegExp(`(?<![\\p{L}\\p{N}_.-])(?:${longestFirst.map(escaped).join("|")})(?![\\p{L}\\p{N}_-]|\\.[\\p{L}\\p{N}])`, "gu");
  for (const { from, text } of texts) {
    let all = text.replace(/\\/g, "/");
    // `x-{a,b}.csv` is searched as the names it stands for
    for (const [braced] of all.matchAll(BRACED)) all += `\n${braces(braced).join(" ")}`;
    if (all.includes("*")) {
      for (const m of all.matchAll(QUOTED)) {
        for (const [token] of (m[1] ?? m[2] ?? m[3] ?? m[4])!.matchAll(GLOB)) {
          for (const part of braces(token).flatMap((x) => x.split("/"))) {
            if (!part.includes("*") || (part.replace(/\.[A-Za-z0-9]+$/, "").match(/[\p{L}\p{N}]/gu)?.length ?? 0) < GLOB_MIN) continue;
            globs.push({ from, match: new RegExp(`^${part.split(/\*+/).map(escaped).join(".*")}$`, "u") });
          }
        }
      }
    }
    if (!longestFirst.length) continue;
    for (const m of all.matchAll(any)) {
      const before = all.slice(Math.max(m.index - EVIDENCE_DIR.length - 1, 0), m.index),
        after = all[m.index + m[0].length] ?? "";
      // a folder's bare name is a word like any other: a path or a span of its own
      const folder = after === "/" || before === `${EVIDENCE_DIR}/` || (/[`(]$/.test(before) && /[`)]/.test(after));
      const list = hits.get(m[0]) ?? [];
      if (!list.length) hits.set(m[0], list);
      list.push({ from, folder });
    }
  }
  return (child, name, isFolder) => {
    const outside = ({ from }: { from: string }): boolean => from !== child && !from.startsWith(`${child}/`);
    return Boolean(hits.get(name)?.some((h) => outside(h) && (!isFolder || h.folder))) || globs.some((g) => outside(g) && g.match.test(name));
  };
}

/** The direct children of live evidence/ directories that hold data: folders, and files that are no doc. */
function evidenceData(c: Corpus, texts: readonly Text[]): string[] {
  const found = walkTree(c.docs).dirs.flatMap((dir) => {
    const rel = relPosix(dir, c.docs);
    if (rel.split("/").indexOf(EVIDENCE_DIR) !== rel.split("/").length - 1 || isArchived(rel) || isUnmanaged(rel) || rel.startsWith(`${PAPERS}/`)) return [];
    const entries = fs.readdirSync(dir, { withFileTypes: true }).filter((e) => !e.name.startsWith(".") && e.name !== "__pycache__" && !e.name.endsWith(".md"));
    return [{ dir, rel, names: entries.map((e) => e.name).sort() }];
  });
  const named = mentioned(
      texts,
      found.flatMap((f) => f.names),
    ),
    out: string[] = [];
  const stem = (name: string): string => name.slice(0, name.length - path.posix.extname(name).length);
  for (const { dir, rel, names } of found) {
    const folders = new Set(names.filter((n) => isDir(path.join(dir, n)))),
      reaches = (name: string): boolean => named(`${rel}/${name}`, name, folders.has(name));
    for (const name of names) {
      // an empty folder holds nothing; `<stem>.cmd` goes with its data file
      if (folders.has(name) ? !walkTree(path.join(dir, name)).files.length : name.endsWith(".cmd") && names.some((n) => n !== name && !folders.has(n) && stem(n) === stem(name) && reaches(n))) continue;
      if (!reaches(name)) out.push(`${rel}/${name}${folders.has(name) ? "/" : ""}`);
    }
  }
  return out;
}

/** Scripts and manifests cite too: evidence only a gate reads is no orphan. A README is reached through its directory, named outright or by a doc in it. */
function orphans(c: Corpus): string[] {
  const reached = new Set<string>(),
    dirs = new Set(["", PRIVATE]),
    known = new Set(walkTree(c.docs).dirs.map((d) => relPosix(d, c.docs))),
    texts: Text[] = [];
  const scripts = path.join(c.root, "scripts"),
    sources = (isFile(scripts) ? [scripts] : walkTree(scripts).files).flatMap((file) => {
      try {
        return [lfText(file)];
      } catch {
        return [];
      }
    });
  const directories = (here: string, text: string): void => {
    for (const name of namesIn(text, NAMED_DIR)) {
      const dir = resolveDoc(here, name.replace(/\/+$/, ""), known);
      if (dir !== null) dirs.add(dir);
    }
  };
  for (const { rel, text } of c.all) {
    for (const name of namesIn(text, NAMED_DOC)) {
      const to = resolveDoc(rel, name, c.names);
      if (to === null || to === rel) continue; // a doc naming itself reaches nothing
      reached.add(to);
      texts.push({ from: rel, text: to }); // a bare name resolved: the folders it lies in are named too
    }
    directories(rel, text);
    texts.push({ from: rel, text });
  }
  for (const text of [...sources, ...c.instructions.map((f) => f.text)]) {
    for (const name of namesIn(text, NAMED_DOC)) if (c.names.has(name)) reached.add(name);
    directories("", text);
    texts.push({ from: "", text });
  }
  for (const rel of reached) dirs.add(dirOf(rel));
  const docs = c.current.filter(({ rel }) => !reached.has(rel) && !isUnmanaged(rel) && !(path.posix.basename(rel) === README && dirs.has(dirOf(rel)))).map(({ rel }) => rel);
  const listed = new Set(docs),
    data = evidenceData(c, texts).filter((e) => !(e.endsWith("/") && listed.has(`${e}${README}`))); // one finding per folder
  return [...docs, ...data].map((rel) => `${rel}: nothing in docs, scripts or CLAUDE.md names it`);
}

/** Per directory: one index naming every document is what a hand-kept index cannot do. Evidence is found through the doc that cites it. */
const uncovered = (c: Corpus): string[] =>
  c.current.flatMap(({ file, rel }) => {
    const name = path.basename(file),
      readme = path.join(path.dirname(file), README);
    if (name === README || isUnmanaged(rel) || rel.split("/").slice(0, -1).includes("evidence")) return [];
    if (!fs.existsSync(readme)) return [`${rel}: no README.md in its directory to list it`];
    return lfText(readme).includes(name) ? [] : [`${rel}: its directory's README does not name it`];
  });

/** Notes on a paper are re-checkable only while the source they were taken from is there. */
async function paperSource(c: Corpus): Promise<string[]> {
  const studies = c.current.filter(({ rel, text, front }) => docKind(rel, text, typeof front.kind === "string" ? front.kind : null) === "paper-study");
  const leftOut = new Set(studies.length ? await materialize(c.root, [PAPERS], { write: false }) : []); // tracked, only not checked out in this worktree
  return studies
    .filter(({ file, rel }) => {
      const dir = path.dirname(file),
        readme = path.join(dir, README);
      if (path.posix.dirname(dirOf(rel)) === PAPERS && leftOut.has(path.basename(dir))) return false;
      return !walkTree(path.join(dir, "source"), [".tex"]).files.length && !walkTree(dir, [".pdf"]).files.length && !(isFile(readme) && lfText(readme).includes("no-source:"));
    })
    .map(({ rel }) => `${rel}: paper-study with no source/*.tex and no PDF -- run \`paper.mjs fetch\`, or record why in a \`no-source:\` line in the directory README`);
}

const duplicateId = (c: Corpus): string[] =>
  c.current.flatMap(({ rel, text }) => {
    const seen = new Map<string, number>();
    return linesOf(text).flatMap((line, i) => {
      const id = SECTION_HEAD.exec(line)?.groups!.id;
      if (id === undefined) return [];
      const before = seen.get(id);
      seen.set(id, i + 1);
      return before === undefined ? [] : [`${rel}: section id \`${id}\` used at line ${before} and again at ${i + 1}`];
    });
  });

// --- the private half ---

async function leak(c: Corpus): Promise<string[]> {
  const ids = (docs: readonly Doc[]): Set<string> => new Set(docs.flatMap((d) => [...sectionIds(d.text)])),
    published = ids(c.all.filter((d) => !isPrivate(d.rel)));
  const only = new Set([...ids(c.all.filter((d) => isPrivate(d.rel)))].filter((id) => !published.has(id)));
  return (await c.published).flatMap(({ rel, text }) => privateRefs(text, rel, only).map(({ line, target }) => `${rel}:${line}: cites private \`${target}\``));
}

async function visibility(c: Corpus): Promise<string[]> {
  const corpus = `docs/${PRIVATE}`,
    list = async (...args: string[]): Promise<string[]> => ((await gitCheckout(c.root, ["ls-files", "-z", ...args, "--", corpus])) ?? "").split("\0").filter(Boolean);
  const loose = fs.existsSync(path.join(c.root, corpus)) ? (await list("--others", "--exclude-standard")).length : 0;
  const tracked = (await list("-s")).map((line) => {
    const [meta, name] = line.split("\t") as [string, string];
    return `${name}: ${meta.startsWith("160000 ") ? "staged or tracked as a gitlink (its own repo added with -f)" : "private file is tracked"} -- \`git rm --cached ${name}\``;
  });
  const kinds = (await c.published).flatMap(({ rel, text }) => {
    const kind = /^kind:\s*(\S+)/m.exec(FRONTMATTER.exec(text)?.[1] ?? "")?.[1];
    return kind === undefined || (PUBLIC_KINDS as readonly string[]).includes(kind) ? [] : [`${rel}: kind \`${kind}\` outside ${PRIVATE}/ -- public kinds: ${PUBLIC_KINDS.join(", ")}`];
  });
  return [...(loose ? [`${corpus}/: not gitignored, \`git add -A\` would add ${loose} entr${loose === 1 ? "y" : "ies"} -- ignore \`/${corpus}/\``] : []), ...tracked, ...kinds];
}

// --- fields, tables, generated blocks ---

const undatedEvidence = ({ rel, front }: Doc): string[] => (needsMeasured(rel) && !JSON.stringify(front.measured ?? "").match(ISO_DATE) ? [`${rel}: evidence doc with no ISO date in \`measured:\``] : []);

const oneLine = (c: Corpus): string[] =>
  c.current.flatMap(({ rel, front }) => {
    const words = typeof front.one_line === "string" ? front.one_line.split(/\s+/).filter(Boolean).length : 0;
    return words > ONE_LINE_MAX_WORDS ? [`${rel}: one_line is ${words} words, over ${ONE_LINE_MAX_WORDS}`] : [];
  });

const dataTable = (docs: readonly Doc[]): string[] =>
  docs.flatMap(({ rel, text }) =>
    tables(text).flatMap(({ line, body }) => {
      const share = numericShare(body);
      return share >= DATA_TABLE_SHARE ? [`${rel}:${line}: table ${Math.round(share * 100)}% numeric, no \`data:\` marker -- generate it from a data file (docs_data.mjs)`] : [];
    }),
  );

async function generatedStale(c: Corpus): Promise<string[]> {
  const indexes = c.current.filter((d) => path.basename(d.file) === README && d.text.includes(INDEX_BEGIN)).map((d) => d.file);
  const stale = new Set((await regenerateIndex(c.root, indexes, () => c.graph)).filter((l) => l.text !== null && l.next !== l.text).map((l) => l.readme));
  return c.current.flatMap(({ file, rel, text }) => {
    const out = stale.has(file) ? [`${rel}: index block stale -- run docs_readme.mjs --write`] : [];
    if (!text.includes("<!-- data:begin")) return out;
    const { next, refused } = regenerateData(c.root, rel, text);
    return [...out, ...refused.map((line) => `${line} -- data block refused (docs_data.mjs)`), ...(next === text ? [] : [`${rel}: data block stale -- run docs_data.mjs --write`])];
  });
}

// --- the module mirror ---

async function moduleSize(c: Corpus): Promise<string[]> {
  const files = c.modules.length && isDir(c.code) ? await moduleCode(c.code, c.root) : [],
    floor = moduleStemMin(c.root);
  return c.modules.flatMap(({ rel, text, module }) => {
    const code = moduleChars(module, files),
      size = [...text].length,
      label = moduleLabel(module);
    if (!code) return []; // module-path's to judge
    if (module.stem !== null && code < floor) return [`${rel}: stem group \`${label}\` ${count(code)} chars < module-stem-min ${count(floor)} -- its dir README covers it; fold the doc in there`];
    return size > code ? [`${rel}: ${count(size)} chars > ${count(code)} chars of its code \`${label}\` (tests, vendored, generated excluded)`] : [];
  });
}

const moduleData = (c: Corpus): string[] => [
  ...c.modules.flatMap(({ rel, text, front }) => [...(text.includes("<!-- data:begin") ? [`${rel}: \`data:\` marker -- data lives in evidence/, the module doc cites it`] : []), ...(front.measured?.length ? [`${rel}: \`measured:\` field -- measurements live in evidence/`] : [])]),
  ...dataTable(c.modules).map((line) => `${line} (module doc)`),
];

async function modulePath(c: Corpus): Promise<string[]> {
  const head = await c.head,
    out: string[] = [];
  for (const { rel, module } of c.modules) {
    const why = await head?.moduleProblem(rel, module);
    if (why) out.push(`${rel}: ${why}`);
  }
  return out;
}

const plans = (c: Corpus): readonly Doc[] => c.live.filter((d) => d.rel.startsWith(`${PLAN}/`));

async function planPath(c: Corpus): Promise<string[]> {
  const head = await c.head;
  return plans(c).flatMap(({ rel }) => {
    const why = head?.planProblem(rel);
    return why ? [`${rel}: ${why}`] : [];
  });
}

const closedPlans = (c: Corpus, g: Graph, state: State): string[] => {
  const live = new Set(plans(c).map((d) => d.rel));
  return planCandidates(g, state).filter((rel) => live.has(rel));
};

const planClosed = async (c: Corpus): Promise<string[]> => (plans(c).length ? closedPlans(c, c.graph, await loadState(c.graph)).map((rel) => `${rel}: ${CANDIDATE}`) : []);

/** How many findings `orphan` and `plan-closed` hold, for a caller that has the graph and state already. */
export function backlog(g: Graph, state: State): { unnamed: number; candidates: number } {
  const c = new Corpus(g.root, { texts: g.texts });
  return { unnamed: orphans(c).length, candidates: closedPlans(c, g, state).length };
}

// --- the checks ---

type Check = { about: string; run: (c: Corpus) => string[] | Promise<string[]> };
/** In the order they print; about: the --help line. */
const CHECKS = {
  "stale-date": { about: "a header date older than the newest date in the body", run: staleDate },
  dangling: { about: "a linked or backticked doc name that resolves to nothing, project instruction files included; a bad external root", run: dangling },
  orphan: { about: "a doc, or a data file or folder directly in a live evidence/, that no doc, script or instruction file names", run: orphans },
  uncovered: { about: "a doc its directory's README does not name; evidence/ exempt", run: uncovered },
  "paper-source": { about: "a paper study with neither the paper's source nor a `no-source:` line", run: paperSource },
  "duplicate-id": { about: "a section id used twice in one doc", run: duplicateId },
  leak: { about: "a public doc citing docs/.agent/ by path, or a section id only private docs define", run: leak },
  visibility: { about: "docs/.agent/ not ignored by git, tracked or a gitlink; a public doc of a private kind", run: visibility },
  graph: { about: "a bad `relations:` or `parent:`, a link to a missing section, an unknown `req:<n>`, a parent cycle", run: (c) => c.graph.findings },
  kind: { about: "a `kind` or `status` that the vocabulary or the doc's path refuses; an evidence/ doc with no dated `measured:`", run: (c) => c.live.flatMap((d) => [...kindProblems(d.rel, d.text).map((why) => `${d.rel}: ${why}`), ...undatedEvidence(d)]) },
  "one-line": { about: `a \`one_line\` over ${ONE_LINE_MAX_WORDS} words`, run: oneLine },
  "archive-mirror": {
    about: "an archived doc outside legacy/ that mirrors no live directory",
    run: (c) =>
      c.all
        .filter((d) => isArchived(d.rel))
        .flatMap((d) => {
          const why = mirrorProblem(d.rel);
          return why ? [`${d.rel}: ${why}`] : [];
        }),
  },
  "data-table": { about: "a mostly numeric table written by hand instead of generated from a data file", run: (c) => dataTable(c.current) },
  "generated-stale": { about: "an `index:` or `data:` block that differs from what its tool renders, or that the tool refuses", run: generatedStale },
  "module-size": { about: "a module doc longer than its code, or one for a stem group under `module-stem-min`", run: moduleSize },
  "module-data": { about: "a module doc holding data: a `data:` block, a numeric table, a `measured:` field", run: moduleData },
  "module-path": { about: "a module doc whose code is not at HEAD: moved (with the docs_move call), deleted or never there", run: modulePath },
  "plan-closed": { about: "a live plan with nothing open, anchored or running: an archive candidate", run: planClosed },
  "plan-path": { about: "a plan whose directory is no code path at HEAD", run: planPath },
} satisfies Record<string, Check>;
export type CheckName = keyof typeof CHECKS;
const NAMES = Object.keys(CHECKS) as CheckName[];

const HELP = `usage: docs_drift.mjs [--only CHECK]... [--quiet] [--external-root DIR]... [--staged] | --legacy [NODE ...]

What the docs claim, against what is true. A finding is one line, \`<doc>: <what>\`; what to do about it is the reader's decision.

Checks; an archived doc is history, judged by stale-date, archive-mirror and graph (its frontmatter) only:
${NAMES.map((n) => `  ${n.padEnd(15)} ${CHECKS[n].about}`).join("\n")}

Reads: docs/, the project instruction files, scripts/, the code root and its git history, the ledger
Default: read-only

  --only CHECK         run only this check; repeatable
  --quiet              counts only
  --external-root DIR  a directory outside the corpus that a name may resolve under, root-relative (\`project-docs/SKILL.md\`); repeatable, added to docs/${DOCS_TABLE.EXTERNAL_ROOTS}; relative to the project root
  --staged             leak and visibility judge the staged public docs as the index holds them; exit 1 on any finding (the commit gate)
  --legacy NODE...     instead of the checks: \`<node> <reason>\` for each node whose doc is in an older layout while \`migration: incremental\` is on; no line when none is
`;

/** Findings per check, in the order of names. */
async function drift(root: string, names: readonly CheckName[], options: Options = {}): Promise<{ docs: number; found: [CheckName, string[]][] }> {
  const corpus = new Corpus(root, options);
  return { docs: corpus.all.length, found: await Promise.all(names.map(async (n): Promise<[CheckName, string[]]> => [n, await CHECKS[n].run(corpus)])) };
}

/** The findings of some checks, for a caller in another thread: a refusal is a value there, since an Error arrives as its stack. */
export async function driftFindings(cwd: string, names: readonly CheckName[]): Promise<{ report: string } | { refused: string }> {
  try {
    return { report: (await drift(requireRoot(cwd), names)).found.flatMap(([, lines]) => lines).join("\n") };
  } catch (e) {
    if (e instanceof Refusal) return { refused: e.message };
    throw e;
  }
}

/** The ids (a brief's `Nodes:` words: `plan/x.md#S1`, `.agent/plan/x.md`, `docs/.agent/plan/x.md`) whose doc is in an older layout -> the reason; {} unless `migration: incremental` is on. A code path or `req:<n>` names no doc. */
export async function legacyAmong(cwd: string, ids: readonly string[]): Promise<Record<string, string>> {
  const root = requireRoot(cwd);
  if (!ids.length || migrationMode(root) !== "incremental") return {};
  const named = [...new Set(ids)].map((id) => {
    const doc = splitId(id)[0].replace(/^docs\//, "");
    return { id, docs: [doc, `${PRIVATE}/${doc}`] };
  });
  const legacy = await new Layout(build(root)).legacy(named.flatMap((n) => n.docs));
  return Object.fromEntries(
    named.flatMap(({ id, docs }) => {
      const hit = docs.find((d) => legacy.has(d));
      return hit === undefined ? [] : [[id, legacy.get(hit)!]];
    }),
  );
}

export const main = (argv: readonly string[]): Promise<number> =>
  runCli(
    HELP,
    {
      only: { type: "string", multiple: true },
      quiet: { type: "boolean" },
      "external-root": { type: "string", multiple: true },
      staged: { type: "boolean" },
      legacy: { type: "boolean" },
    },
    argv,
    async ({ values, positionals }) => {
      if (values.legacy) {
        for (const [id, why] of Object.entries(await legacyAmong(process.cwd(), positionals))) say(`${id} ${why}`);
        return 0;
      }
      if (positionals.length) throw new UsageError(`${positionals.join(" ")}: a check is named by --only, a node by --legacy`);
      const names = (values.only as CheckName[] | undefined) ?? NAMES,
        unknown = names.filter((n) => !NAMES.includes(n));
      if (unknown.length) throw new UsageError(`unknown check(s): ${unknown.join(", ")}; known: ${NAMES.join(", ")}`);
      const { docs, found } = await drift(requireRoot(), names, { staged: values.staged === true, external: values["external-root"] as string[] | undefined });
      for (const [name, lines] of found) say([`\n=== ${name}: ${lines.length} ===`, ...(values.quiet ? [] : lines.map((l) => `  ${l}`))].join("\n"));
      const total = found.reduce((n, [, lines]) => n + lines.length, 0);
      say(`\n${docs} documents, ${total} findings. Read-only: nothing was changed.`);
      return values.staged && total ? 1 : 0;
    },
  );
