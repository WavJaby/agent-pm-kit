// SPDX-License-Identifier: MIT
// `docs_graph modules`: the module tree the code proposes, which section maps to which module, and what a migration to it would leave to do.
import fs from "node:fs";
import path from "node:path";
import { DOCS_TABLE } from "../paths.ts";
import { DATA_TABLE_SHARE, numericShare, tables } from "./data.ts";
import { short, splitId, type Graph, type Node } from "./graph.ts";
import { items, loadState, planCandidates } from "./items.ts";
import { History, repositories, termsOf, type Ranked } from "./landed.ts";
import { covers, frontmatter, groupStem, INDEX_BEGIN, INDEX_END, inStemGroup, isArchived, isPrivate, moduleChars, moduleCode, moduleDoc, moduleLabel, moduleOfDoc, git, moduleStemMin, writeDoc, type CodeFile, type Module } from "./project.ts";
import { refresh } from "./readme.ts";

const { PLAN, REFERENCE } = DOCS_TABLE;

type Entry = { module: Module; chars: number; files: number };
export type Tree = Map<string, Entry>; // by moduleLabel
const dirModule = (dir: string): Module => ({ dir, stem: null });
const dirOf = (rel: string): string => rel.slice(0, Math.max(rel.lastIndexOf("/"), 0));
const count = (n: number): string => n.toLocaleString("en-US");

/** Modules of the counted files. A README for the root and for every dir that holds a counted file or two child dirs that do: a dir that only passes through has nothing to say.
 * Files of a dir join the shortest stem theirs equals or extends by `_`; a dir with two groups or more gets a module per group of at least stemMin characters. */
function moduleTree(files: readonly CodeFile[], stemMin: number): Tree {
  const counted = files.filter((f) => f.excluded === null),
    direct = new Map<string, CodeFile[]>(),
    children = new Map<string, Set<string>>([["", new Set()]]);
  for (const f of counted) {
    let dir = dirOf(f.rel);
    direct.set(dir, [...(direct.get(dir) ?? []), f]);
    for (; dir; dir = dirOf(dir)) children.set(dirOf(dir), (children.get(dirOf(dir)) ?? new Set()).add(dir));
  }
  const tree: Tree = new Map(),
    add = (module: Module, chars: number, n: number): void => {
      tree.set(moduleLabel(module), { module, chars, files: n });
    };
  for (const dir of [...new Set([...direct.keys(), ...children.keys()])].sort()) {
    const here = direct.get(dir) ?? [],
      module = dirModule(dir),
      stemOf = (f: CodeFile): string => groupStem(path.posix.basename(f.rel));
    if (!dir || here.length || (children.get(dir)?.size ?? 0) > 1) add(module, moduleChars(module, counted), counted.filter((f) => covers(module, f.rel)).length);
    const stems = [...new Set(here.map(stemOf))].filter((s) => s && s !== "README").sort((a, b) => a.length - b.length || (a < b ? -1 : 1)); // README is the dir's own doc
    const groups = new Map<string, CodeFile[]>();
    for (const f of here) {
      const stem = stems.find((s) => stemOf(f) === s || stemOf(f).startsWith(`${s}_`));
      if (stem !== undefined) groups.set(stem, [...(groups.get(stem) ?? []), f]);
    }
    if (groups.size < 2) continue;
    for (const [stem, group] of [...groups].sort(([a], [b]) => (a < b ? -1 : 1))) {
      const chars = group.reduce((sum, f) => sum + f.chars, 0);
      if (chars >= stemMin) add({ dir, stem }, chars, group.length);
    }
  }
  return tree;
}

/** The most specific module over a code path, built or not: its stem group, else the nearest dir. null: its top dir holds no counted file (`docs/`, `.github/`); the root README is no fallback for those. */
function moduleFor(file: string, tree: Tree): Module | null {
  const dir = dirOf(file),
    top = file.split("/")[0]!,
    name = path.posix.basename(file),
    modules = [...tree.values()].map((e) => e.module);
  const stem = modules.find((m) => m.stem !== null && m.dir === dir && inStemGroup(name, m.stem));
  if (stem) return stem;
  if (file.includes("/") && !modules.some((m) => m.dir === top || m.dir.startsWith(`${top}/`))) return null;
  let at = tree.has(moduleLabel(dirModule(file))) ? file : dir;
  while (at && !tree.has(moduleLabel(dirModule(at)))) at = dirOf(at);
  return dirModule(at);
}

/** The dir module at or above every one of modules. */
function commonModule(modules: readonly Module[], tree: Tree): Module {
  const [first = [], ...rest] = modules.map((m) => m.dir.split("/")),
    end = first.findIndex((part, i) => rest.some((dirs) => dirs[i] !== part));
  const common = first.slice(0, end < 0 ? first.length : end).join("/");
  return (common && moduleFor(common, tree)) || dirModule("");
}

/** Unit -> the code it cites. Unit = an id'd section with the citations it is innermost for; a doc's citations outside every section, and a doc without sections, are the unit `<doc>`. A section that only holds sections is none. */
function units(g: Graph, docs: readonly string[]): Map<string, string[]> {
  const out = new Map<string, string[]>(),
    sections = new Map(docs.map((d) => [d, [] as Node[]]));
  for (const n of g.ofType("section")) sections.get(n.doc!)?.push(n);
  for (const [doc, mine] of sections) {
    for (const s of mine) if (!mine.some((o) => o !== s && s.line! < o.line! && o.line! <= s.end!)) out.set(s.id, []);
    if (!mine.length) out.set(doc, []);
  }
  for (const e of g.edges) {
    const mine = e.type === "cites" && g.is(e.to, "code") ? sections.get(e.from) : undefined;
    if (!mine) continue;
    const unit = mine.filter((s) => s.line! < e.line! && e.line! <= s.end!).reduce<Node | null>((last, s) => (last && last.line! >= s.line! ? last : s), null)?.id ?? e.from;
    out.set(unit, [...(out.get(unit) ?? []), splitId(e.to)[0]]);
  }
  return out;
}

type Mapped = { unit: string; modules: Map<string, Module> }; // by moduleLabel
/** Each unit of docs with the modules its citations fall in. */
const mapUnits = (g: Graph, docs: readonly string[], tree: Tree): Mapped[] =>
  [...units(g, docs)].map(([unit, cites]) => ({
    unit,
    modules: new Map(
      cites.flatMap((p) => {
        const m = moduleFor(p, tree);
        return m ? [[moduleLabel(m), m] as const] : [];
      }),
    ),
  }));
const liveDocs = (g: Graph): string[] =>
  g
    .ofType("doc")
    .map((n) => n.id)
    .filter((d) => isPrivate(d) && !isArchived(d))
    .sort();

const docOf = (g: Graph, unit: string): string => g.nodes.get(unit)!.doc ?? unit;
function unitText(g: Graph, unit: string): string {
  const n = g.nodes.get(unit)!,
    lines = g.texts.get(docOf(g, unit))!.split("\n");
  return (n.type === "section" ? lines.slice(n.line! - 1, n.end) : lines).join("\n");
}

const DATE = /(?<![\p{L}\p{N}_])20\d{2}-\d{2}-\d{2}(?![\p{L}\p{N}_])/gu;
/** The best landing candidate of an open item, searched from the earliest date its section names, else the first one its doc's `measured:` names. */
async function landedCandidate(g: Graph, item: string, repos: readonly History[]): Promise<string> {
  const text = unitText(g, item),
    measured = frontmatter(g.texts.get(docOf(g, item))!).measured;
  const since = text.match(DATE)?.sort()[0] ?? (typeof measured === "string" ? measured.match(DATE)?.[0] : undefined);
  if (since === undefined) return " (docs_landed: no date in the item, not searched)";
  let best: Ranked | undefined;
  for (const repo of repos) {
    const {
      ranked: [first],
    } = await repo.rank(since, termsOf(text, splitId(item)[1], repo.branches));
    if (first && (!best || first.score > best.score)) best = first;
  }
  return best ? ` ?landed ${best.commit.sha.slice(0, 7)} ${best.commit.date} ${best.commit.subject} (docs_landed score ${best.score.toFixed(1)}; a candidate, judge it)` : "";
}

/** The preview, read-only: a summary, then one block per kind of line. dirs: cut the tree to these code-root-relative dirs, [] = all; search: look for the commits of open items. */
export async function preview(g: Graph, dirs: readonly string[], { search }: { search: boolean }): Promise<{ lines: string[]; tree: Tree }> {
  const files = await moduleCode(g.code, g.root),
    full = moduleTree(files, moduleStemMin(g.root)),
    cut = dirs.map((d) => d.replace(/^\/+|\/+$/g, ""));
  const keep = (m: Module): boolean => !cut.length || (!m.dir && m.stem === null) || cut.some((d) => m.dir === d || m.dir.startsWith(`${d}/`));
  const tree: Tree = new Map([...full].filter(([, e]) => keep(e.module)));
  const s = (id: string): string => short(g, id),
    lines = (label: string, all: readonly string[]): string[] => all.map((l) => `${label} ${l}`);

  const live = liveDocs(g);
  const mapped = mapUnits(g, live, full).map(({ unit, modules: to }) => {
    const found = [...to.values()];
    return { unit, labels: [...to.keys()].sort(), module: found.length > 1 ? commonModule(found, full) : (found[0] ?? null), isReference: docOf(g, unit).startsWith(`${REFERENCE}/`) };
  });
  const inView = mapped.filter((u) => !u.module || keep(u.module)).sort((a, b) => (a.unit < b.unit ? -1 : 1));
  const [unmapped, single, mixed] = [inView.filter((u) => !u.labels.length), inView.filter((u) => u.labels.length === 1), inView.filter((u) => u.labels.length > 1)];

  const state = await loadState(g),
    plans = new Set(live.filter((d) => d.startsWith(`${PLAN}/`)));
  const planItems = [...items(g, state)].filter(([id]) => plans.has(docOf(g, id))).sort(([a], [b]) => (a < b ? -1 : 1)),
    closed = planCandidates(g, state);
  const repos = search ? await Promise.all((await repositories(g.root, g.code)).map((r) => History.open(r))) : null;
  const itemLines: string[] = [];
  for (const [id, is] of planItems) itemLines.push(`${s(id)} ${is}${is === "open" && repos ? await landedCandidate(g, id, repos) : ""}`);

  const sizes = new Map<string, number>(),
    data: string[] = [];
  for (const { unit, module, isReference } of mapped) {
    if (!isReference || !module || !keep(module)) continue;
    const text = unitText(g, unit),
      label = moduleLabel(module);
    sizes.set(label, (sizes.get(label) ?? 0) + text.length);
    if (text.includes("<!-- data:begin") || /^measured:[ \t]*\S/m.test(text) || tables(text).some((t) => numericShare(t.body) >= DATA_TABLE_SHARE)) data.push(`${s(unit)} -> ${label}`);
  }
  const over = [...sizes]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([label, chars]) => ({ label, chars, code: full.get(label)?.chars ?? 0 }))
    .filter((o) => o.chars > o.code);

  const tally = (pairs: Iterable<readonly [string, number]>): string => {
    const sums = new Map<string, number>();
    for (const [k, n] of pairs) sums.set(k, (sums.get(k) ?? 0) + n);
    return (
      [...sums]
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([k, n]) => `${k} ${count(n)}`)
        .join(", ") || "none"
    );
  };
  const alone = new Set(mapped.filter((u) => u.labels.length === 1).map((u) => u.unit)),
    openAlone = planItems.filter(([id, is]) => is === "open" && alone.has(id)).length;
  const older = live.filter((d) => {
    const m = moduleOfDoc(d);
    return m && !files.some((f) => covers(m, f.rel));
  }).length;
  const targets = new Set(single.filter((u) => u.isReference).map((u) => u.labels[0])).size,
    stems = [...tree.values()].filter((e) => e.module.stem !== null).length;
  return {
    tree,
    lines: [
      `modules: ${tree.size - stems} dir + ${stems} stem group(s), ${count(full.get(moduleLabel(dirModule("")))!.chars)} code chars counted; excluded: ${tally(files.flatMap((f) => (f.excluded ? [[f.excluded.split(" ")[0]!, f.chars] as const] : [])))}`,
      `sections: ${single.length} mapped, ${mixed.length} mixed (lowest common ancestor), ${unmapped.length} unmapped, of ${live.length} live private doc(s)`,
      `plan items: ${tally(planItems.map(([, is]) => [is, 1]))}; ${closed.length} plan doc(s) closed`,
      `after migration: ${over.length} size overrun(s), ${data.length} data in reference, ${closed.length} closed plan(s)`,
      `estimate: mechanical ${openAlone + closed.length + older} (open items to one module ${openAlone}, closed plans ${closed.length}, legacy reference docs ${older}); ` +
        `judgment ${targets + mixed.length + unmapped.length} (module docs ${targets}, mixed ${mixed.length}, unmapped ${unmapped.length}); per-item cost unknown until the pilot (S4) measures it: rounds, $ and 7 d quota % not estimated`,
      "",
      ...lines(
        "module",
        [...tree.values()].sort(({ module: a }, { module: b }) => (a.dir === b.dir ? ((a.stem ?? "") < (b.stem ?? "") ? -1 : 1) : a.dir < b.dir ? -1 : 1)).map((e) => `${moduleLabel(e.module)} ${count(e.chars)} chars ${e.files} file(s)${fs.existsSync(path.join(g.docs, moduleDoc(e.module))) ? " doc" : ""}`),
      ),
      "",
      ...lines(
        "map",
        inView.map((u) => `${s(u.unit)} ${u.module ? `-> ${moduleLabel(u.module)}${u.labels.length > 1 ? ` mixed (${u.labels.join(", ")})` : ""}` : "unmapped"}`),
      ),
      "",
      ...lines("item", itemLines),
      "",
      ...lines(
        "overrun",
        over.map((o) => `${o.label} ${count(o.chars)} doc chars > ${count(o.code)} code chars`),
      ),
      ...lines("data", data),
      ...lines("closed", closed.map(s)),
    ],
  };
}

export const DRAIN_DAYS = 30;
export type Drain = { module: Module; legacy: number; commits: number }; // legacy: docs of an older layout that map to it; commits: of the last DRAIN_DAYS that touched its counted code

/** The module to migrate next: of those not migrated, the one with the most recent commits, then by label. null: all are. Migrated = its doc is written, no stub, and no legacy doc maps to it. */
export async function drainNext(g: Graph, legacy: ReadonlyMap<string, string>): Promise<Drain | null> {
  const files = await moduleCode(g.code, g.root),
    tree = moduleTree(files, moduleStemMin(g.root)),
    counted = new Set(files.filter((f) => f.excluded === null).map((f) => f.rel));
  const add = (sums: Map<string, number>, labels: Iterable<string>): void => {
    for (const l of labels) sums.set(l, (sums.get(l) ?? 0) + 1);
  };
  const ofDoc = new Map<string, Set<string>>(),
    older = new Map<string, number>(),
    commits = new Map<string, number>();
  for (const { unit, modules } of mapUnits(g, liveDocs(g), tree)) ofDoc.set(docOf(g, unit), new Set([...(ofDoc.get(docOf(g, unit)) ?? []), ...modules.keys()]));
  for (const doc of legacy.keys()) add(older, ofDoc.get(doc) ?? []);
  const log = (await git(g.code, ["log", "--relative", `--since=${DRAIN_DAYS} days ago`, "--format=%x1e", "--name-only"])) ?? "";
  for (const commit of log.split("\x1e").slice(1))
    add(
      commits,
      new Set(
        commit
          .split("\n")
          .filter((f) => counted.has(f))
          .flatMap((f) => {
            const m = moduleFor(f, tree);
            return m ? [moduleLabel(m)] : [];
          }),
      ),
    );
  const open = [...tree]
    .filter(([label, { module }]) => {
      const text = g.texts.get(moduleDoc(module));
      return text === undefined || frontmatter(text).one_line === stubLine(label) || older.has(label);
    })
    .map(([label, { module }]) => ({ label, module, legacy: older.get(label) ?? 0, commits: commits.get(label) ?? 0 }));
  return open.sort((a, b) => b.commits - a.commits || (a.label < b.label ? -1 : 1))[0] ?? null;
}

const stubLine = (label: string): string => `${label} -- module stub, written in migration M3`;
/** Writes a stub for every module of tree without a doc, then the listings above them; an existing doc is never touched. -> stubs written. */
export async function writeStubs(g: Graph, tree: Tree): Promise<number> {
  const absent = [...tree.values()].map((e) => e.module).filter((m) => !fs.existsSync(path.join(g.docs, moduleDoc(m))));
  for (const m of absent) {
    const label = moduleLabel(m);
    writeDoc(path.join(g.docs, moduleDoc(m)), `---\none_line: ${stubLine(label)}\n---\n\n# ${label}\n${m.stem === null ? `\n${INDEX_BEGIN}\n${INDEX_END}\n` : ""}`);
  }
  if (absent.length) await refresh(g.root, absent.map(moduleDoc), { write: true, quiet: true });
  return absent.length;
}
