import {
  loadState,
  planCandidates
} from "./chunk-BMQWPE2A.mjs";
import {
  EVIDENCE_DIR,
  KINDS,
  LIVE_TOPS,
  STATUSES,
  covers,
  fileStem,
  frontmatter,
  git,
  isArchived,
  isPrivate,
  isUnmanaged,
  locationKind,
  moduleDoc,
  moduleLabel,
  moduleOfDoc
} from "./chunk-2RD2VYHF.mjs";
import {
  DOCS_TABLE,
  migrationMode
} from "./chunk-2PWBDHSI.mjs";

// plugins/agent-pm-kit/lib/project-docs/layout.ts
import fs from "node:fs";
import path from "node:path";
var { ARCHIVE, LEGACY, PLAN } = DOCS_TABLE;
var oneOf = (names) => [...names].sort().join(", ");
var CANDIDATE = "candidate -- read it, then archive it (docs_move.mjs --archive) or record its open work as a state row";
function kindProblems(doc, text) {
  const front = frontmatter(text), field = (name) => typeof front[name] === "string" ? front[name] : "";
  const kind = field("kind"), status = field("status"), derived = locationKind(doc, text);
  const out = [];
  if (kind && derived) out.push(`kind \`${kind}\` ${kind === derived ? "restates its path -- drop it" : `contradicts its path (\`${derived}\`)`}`);
  else if (kind && !KINDS.includes(kind)) out.push(`kind \`${kind}\` is not one of ${oneOf(KINDS)}`);
  if (status && !STATUSES.includes(status)) out.push(`status \`${status}\` is not one of ${oneOf(STATUSES)}${status === "stale" ? " -- retired = under archive/" : ""}`);
  return out;
}
function mirrorProblem(doc) {
  if (doc.startsWith(`${LEGACY}/`)) return null;
  const rest = doc.slice(ARCHIVE.length + 1).split("/");
  return (rest.length > 1 ? LIVE_TOPS.includes(rest[0]) : rest[0] === "README.md") ? null : `mirrors no live dir (${LIVE_TOPS.join(", ")}) -- \`${LEGACY}/\` holds older layouts`;
}
var Head = class _Head {
  #deletions = null;
  #dirs;
  code;
  files;
  constructor(code, files) {
    [this.code, this.files] = [code, files];
    this.#dirs = new Set(
      files.flatMap(
        (f) => f.split("/").slice(0, -1).map((_, i, dirs) => dirs.slice(0, i + 1).join("/"))
      )
    );
  }
  /** null outside git: there is no HEAD to judge against. */
  static async read(code) {
    const files = fs.existsSync(path.join(code, ".git")) ? await git(code, ["ls-tree", "-r", "--name-only", "HEAD"]) : null;
    return files === null ? null : new _Head(code, files.split("\n").filter(Boolean));
  }
  /** Every commit of HEAD that deleted files, newest first: one walk, not one per module. */
  async #deleted() {
    const log = await git(this.code, ["log", "--relative", "--no-renames", "--diff-filter=D", "--format=%x01%h", "--name-only", "HEAD"]) ?? "";
    return log.split("").slice(1).map((c) => {
      const [sha, ...files] = c.split("\n").filter(Boolean);
      return { sha, files };
    });
  }
  /** A plan's directory names a code dir, or `<dir>/<stem>` a stem group; its evidence/ parts are data, no path. */
  planProblem(doc) {
    const dirs = doc.slice(PLAN.length + 1).split("/").slice(0, -1), at = dirs.filter((d) => d !== EVIDENCE_DIR).join("/"), slash = at.lastIndexOf("/");
    const group = { dir: at.slice(0, Math.max(slash, 0)), stem: at.slice(slash + 1) };
    return !at || this.#dirs.has(at) || this.files.some((f) => covers(group, f)) ? null : `\`${dirs.join("/")}/\` is no code path at HEAD -- plan/ mirrors the code tree`;
  }
  /** A module doc whose code is not at HEAD. */
  async moduleProblem(doc, m) {
    if (this.files.some((f) => covers(m, f))) return null;
    const at = m.dir && `${m.dir}/`, was = (f) => m.stem === null ? f === m.dir || f.startsWith(at) : f.startsWith(`${at}${m.stem}.`) || f.startsWith(`${at}${m.stem}_`);
    const sha = (await (this.#deletions ??= this.#deleted())).find((c) => c.files.some(was))?.sha, label = moduleLabel(m);
    if (sha === void 0) return `no code \`${label}\` at HEAD, never deleted in its history`;
    const to = await this.#movedTo(m, sha);
    return to ? `code \`${label}\` moved to \`${moduleLabel(to)}\` in ${sha} -- docs_move.mjs ${doc} ${moduleDoc(to)}` : `code \`${label}\` deleted in ${sha} -- archive the doc (docs_move.mjs --archive)`;
  }
  /** Where the deleting commit renamed a module's files to: a dir module follows them to one dir, a stem group follows its main file `<stem>.*`, else its first. */
  async #movedTo(m, sha) {
    const shown = await git(this.code, ["show", "-M", "--name-status", "--format=", sha]) ?? "";
    const renames = shown.split("\n").filter((l) => l.startsWith("R")).map((l) => l.split("	")).filter(([, old]) => covers(m, old));
    if (!renames.length) return null;
    if (m.stem === null) {
      const targets = new Set(
        renames.map(([, old, now2]) => {
          const rest = `/${m.dir ? old.slice(m.dir.length + 1) : old}`;
          return now2.endsWith(rest) ? now2.slice(0, -rest.length) : null;
        })
      );
      const [dir] = targets;
      return targets.size === 1 && dir != null ? { dir, stem: null } : null;
    }
    const [, , now] = renames.find(([, old]) => fileStem(path.posix.basename(old)) === m.stem) ?? renames[0], slash = now.lastIndexOf("/");
    return { dir: now.slice(0, Math.max(slash, 0)), stem: fileStem(now.slice(slash + 1)) };
  }
};
var Layout = class {
  #g;
  #on;
  #head = null;
  #closed = null;
  constructor(g) {
    [this.#g, this.#on] = [g, migrationMode(g.root) === "incremental"];
  }
  /** The docs among docs (docs-relative; others are left out) still in an older layout -> the first reason; none unless `migration: incremental` is on. */
  async legacy(docs) {
    const found = /* @__PURE__ */ new Map();
    for (const doc of this.#on ? [...new Set(docs)].sort() : []) {
      const why = await this.#why(doc);
      if (why) found.set(doc, why);
    }
    return found;
  }
  async #why(doc) {
    const text = this.#g.texts.get(doc);
    if (text === void 0 || !isPrivate(doc) || isUnmanaged(doc)) return null;
    if (isArchived(doc)) return mirrorProblem(doc);
    const front = frontmatter(text), module = moduleOfDoc(doc), isPlan = doc.startsWith(`${PLAN}/`), has = (name) => Boolean(front[name]?.length);
    const [wrong] = kindProblems(doc, text);
    if (wrong) return wrong;
    if (isPlan || module) {
      const head = await (this.#head ??= Head.read(this.#g.code)), problem = isPlan ? head?.planProblem(doc) : await head?.moduleProblem(doc, module);
      if (problem) return problem;
    }
    if (isPlan && (await (this.#closed ??= loadState(this.#g).then((s) => new Set(planCandidates(this.#g, s))))).has(doc)) return CANDIDATE;
    if (!has("one_line")) return "no `one_line`";
    return !locationKind(doc, text) && !has("kind") ? "no `kind` (its path states none)" : null;
  }
};

export {
  CANDIDATE,
  kindProblems,
  mirrorProblem,
  Head,
  Layout
};
//# sourceMappingURL=chunk-UMWYDBIQ.mjs.map
