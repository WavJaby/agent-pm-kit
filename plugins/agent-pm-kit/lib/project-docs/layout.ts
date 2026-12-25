// SPDX-License-Identifier: MIT
// Which docs are still in an older layout, and why: the one rule behind every ` legacy` mark while `migration: incremental` is on.
import fs from "node:fs";
import path from "node:path";
import { DOCS_TABLE, migrationMode } from "../paths.ts";
import type { Graph } from "./graph.ts";
import { loadState, planCandidates } from "./items.ts";
import { covers, EVIDENCE_DIR, fileStem, frontmatter, git, isArchived, isPrivate, isUnmanaged, KINDS, LIVE_TOPS, locationKind, moduleDoc, moduleLabel, moduleOfDoc, STATUSES, type Module } from "./project.ts";

const { ARCHIVE, LEGACY, PLAN } = DOCS_TABLE;
const oneOf = (names: readonly string[]): string => [...names].sort().join(", ");

/** A written `kind` or `status` that the vocabulary or the path refuses. */
function kindProblem(doc: string, text: string): string | null {
  const front = frontmatter(text), field = (name: string): string => (typeof front[name] === "string" ? front[name] : "");
  const kind = field("kind"), status = field("status"), derived = locationKind(doc, text);
  if (kind && derived) return `kind \`${kind}\` ${kind === derived ? "restates its path -- drop it" : `contradicts its path (\`${derived}\`)`}`;
  if (kind && !(KINDS as readonly string[]).includes(kind)) return `kind \`${kind}\` is not one of ${oneOf(KINDS)}`;
  if (status && !(STATUSES as readonly string[]).includes(status)) return `status \`${status}\` is not one of ${oneOf(STATUSES)}${status === "stale" ? " -- retired = under archive/" : ""}`;
  return null;
}

/** An archived doc outside legacy/ that mirrors no live top-level dir. */
function mirrorProblem(doc: string): string | null {
  if (doc.startsWith(`${LEGACY}/`)) return null;
  const rest = doc.slice(ARCHIVE.length + 1).split("/");
  return (rest.length > 1 ? LIVE_TOPS.includes(rest[0]!) : rest[0] === "README.md") ? null : `mirrors no live dir (${LIVE_TOPS.join(", ")}) -- \`${LEGACY}/\` holds older layouts`;
}

/** The code root's HEAD, read once for all docs judged. */
class Head {
  readonly #deletions: { sha: string; files: string[] }[];
  readonly #dirs: ReadonlySet<string>;
  readonly code: string;
  readonly files: readonly string[];
  private constructor(code: string, files: readonly string[], log: string) {
    [this.code, this.files] = [code, files];
    this.#dirs = new Set(files.flatMap((f) => f.split("/").slice(0, -1).map((_, i, dirs) => dirs.slice(0, i + 1).join("/"))));
    this.#deletions = log.split("\x01").slice(1).map((c) => { const [sha, ...names] = c.split("\n").filter(Boolean); return { sha: sha!, files: names }; });
  }
  /** null outside git: there is no HEAD to judge against. modules: the history of deletions is needed too. */
  static async read(code: string, modules: boolean): Promise<Head | null> {
    if (!fs.existsSync(path.join(code, ".git"))) return null;
    const [files, log] = await Promise.all([git(code, ["ls-tree", "-r", "--name-only", "HEAD"]), modules ? git(code, ["log", "--relative", "--no-renames", "--diff-filter=D", "--format=%x01%h", "--name-only", "HEAD"]) : ""]);
    return files === null ? null : new Head(code, files.split("\n").filter(Boolean), log ?? "");
  }

  /** A plan's directory names a code dir, or `<dir>/<stem>` a stem group; its evidence/ parts are data, no path. */
  planProblem(doc: string): string | null {
    const dirs = doc.slice(PLAN.length + 1).split("/").slice(0, -1), at = dirs.filter((d) => d !== EVIDENCE_DIR).join("/"), slash = at.lastIndexOf("/");
    const group: Module = { dir: at.slice(0, Math.max(slash, 0)), stem: at.slice(slash + 1) };
    return !at || this.#dirs.has(at) || this.files.some((f) => covers(group, f)) ? null : `\`${dirs.join("/")}/\` is no code path at HEAD -- plan/ mirrors the code tree`;
  }

  /** A module doc whose code is not at HEAD. */
  async moduleProblem(doc: string, m: Module): Promise<string | null> {
    if (this.files.some((f) => covers(m, f))) return null;
    const at = m.dir && `${m.dir}/`, was = (f: string): boolean => (m.stem === null ? f === m.dir || f.startsWith(at) : f.startsWith(`${at}${m.stem}.`) || f.startsWith(`${at}${m.stem}_`));
    const sha = this.#deletions.find((c) => c.files.some(was))?.sha, label = moduleLabel(m);
    if (sha === undefined) return `no code \`${label}\` at HEAD, never deleted in its history`;
    const to = await this.#movedTo(m, sha);
    return to ? `code \`${label}\` moved to \`${moduleLabel(to)}\` in ${sha} -- docs_move.mjs ${doc} ${moduleDoc(to)}` : `code \`${label}\` deleted in ${sha} -- archive the doc (docs_move.mjs --archive)`;
  }

  /** Where the deleting commit renamed a module's files to: a dir module follows them to one dir, a stem group follows its main file `<stem>.*`, else its first. */
  async #movedTo(m: Module, sha: string): Promise<Module | null> {
    const shown = await git(this.code, ["show", "-M", "--name-status", "--format=", sha]) ?? "";
    const renames = shown.split("\n").filter((l) => l.startsWith("R")).map((l) => l.split("\t") as [string, string, string]).filter(([, old]) => covers(m, old));
    if (!renames.length) return null;
    if (m.stem === null) {
      const targets = new Set(renames.map(([, old, now]) => { const rest = `/${m.dir ? old.slice(m.dir.length + 1) : old}`; return now.endsWith(rest) ? now.slice(0, -rest.length) : null; }));
      const [dir] = targets;
      return targets.size === 1 && dir != null ? { dir, stem: null } : null;
    }
    const [, , now] = renames.find(([, old]) => fileStem(path.posix.basename(old)) === m.stem) ?? renames[0]!, slash = now.lastIndexOf("/");
    return { dir: now.slice(0, Math.max(slash, 0)), stem: fileStem(now.slice(slash + 1)) };
  }
}

/** The docs among docs (docs-relative; others are left out) still in an older layout -> the first reason; none unless `migration: incremental` is on. A public doc is not ours to lay out. */
export async function legacyDocs(g: Graph, docs: Iterable<string>): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  const asked = migrationMode(g.root) === "incremental" ? [...new Set(docs)].filter((d) => g.texts.has(d) && isPrivate(d) && !isUnmanaged(d)).sort() : [];
  if (!asked.length) return found;
  const live = asked.filter((d) => !isArchived(d)), plans = live.filter((d) => d.startsWith(`${PLAN}/`)), modules = live.filter((d) => moduleOfDoc(d));
  const [head, closed] = await Promise.all([plans.length || modules.length ? Head.read(g.code, modules.length > 0) : null, plans.length ? loadState(g).then((s) => new Set(planCandidates(g, s))) : new Set<string>()]);
  const why = async (doc: string): Promise<string | null> => {
    if (isArchived(doc)) return mirrorProblem(doc);
    const text = g.texts.get(doc)!, front = frontmatter(text), module = moduleOfDoc(doc), has = (name: string): boolean => Boolean(front[name]?.length);
    return kindProblem(doc, text) ?? (doc.startsWith(`${PLAN}/`) ? head?.planProblem(doc) : null) ?? (module && await head?.moduleProblem(doc, module))
      ?? (closed.has(doc) ? "candidate -- read it, then archive it (docs_move.mjs --archive) or record its open work as a state row" : null)
      ?? (!has("one_line") ? "no `one_line`" : !locationKind(doc, text) && !has("kind") ? "no `kind` (its path states none)" : null);
  };
  for (const doc of asked) {
    const reason = await why(doc);
    if (reason) found.set(doc, reason);
  }
  return found;
}
