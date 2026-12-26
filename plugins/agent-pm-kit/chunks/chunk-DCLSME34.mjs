import {
  defaultBranch,
  headings,
  lfText
} from "./chunk-JMXD4LL6.mjs";
import {
  UsageError,
  runCli,
  say
} from "./chunk-R5YPHG3R.mjs";
import {
  Refusal,
  codeRoot,
  externalRoots,
  git,
  relPosix,
  requireRoot,
  toHost
} from "./chunk-GU7OSSWG.mjs";
import {
  DOCS_TABLE,
  realPath
} from "./chunk-2PWBDHSI.mjs";

// plugins/agent-pm-kit/lib/project-docs/landed.ts
import fs from "node:fs";
import path from "node:path";
var HELP = `usage: docs_landed.mjs DOC#ID --since DATE [--code-root DIR]

Commits since a date that may have landed one doc item, ranked.

An item's recorded state can be older than the code, and a landing made outside the PM leaves no ledger row, so \`docs_state.mjs show\` cannot see it. This lists candidates; the reader judges each and records a real landing (\`docs_state.mjs rec\` \`commits\`) or a corrected state (\`state\`).
Nothing is matched by meaning. Recall is not promised: a rebased landing whose branch is gone and whose message names nothing of the section stays invisible.

Searched for, from the item's section:
  names  its id, every backticked span without spaces (4+ characters), every word that is a branch of the repository; case-sensitive, whole
  words  every other word (4+ characters), any case, whole

A commit of any ref since DATE is a candidate when its subject or body holds one, or, off HEAD only, the ref it was reached by does.
Score: a term that matches n of the N commits carries log2(N / n) bits, and a commit scores the sum of its terms. Dropped: a term that matches over half of them (and more than one), and the default branch's name. Best score first, then oldest.

Repositories: the code root, then every external root outside docs/ that is a git work tree. A line per candidate:
  <score> <sha> <date> <ref> <subject>  <- <names>  ~ <words>
ref: HEAD when the commit is on the checked-out branch, with \`<repository>:\` in front when several are searched.

Reads: the item's doc, the code root and the external roots with their git logs
Default: read-only

  DOC#ID           docs-relative doc (or bare, read under .agent/) and section id
  --since DATE     the date of the note, YYYY-MM-DD or anything \`git --since\` takes
  --code-root DIR  code checkout; default: the first line of docs/${DOCS_TABLE.CODE_ROOT}, else the project root
`;
var MIN_NAME = 4;
var SPAN = /`([^`\s]+)`/g;
var TOKEN = /[A-Za-z0-9_]+/g;
function termsOf(section, id, branches) {
  const spans = [...section.matchAll(SPAN)].map((m) => m[1]).filter((s) => s.length >= MIN_NAME);
  const named = (section.match(/[\p{L}\p{N}_./-]+/gu) ?? []).map((w) => w.replace(/^[./-]+|[./-]+$/g, "")).filter((w) => branches.has(w));
  const names = [.../* @__PURE__ */ new Set([id, ...spans, ...named])], taken = new Set(names.flatMap((n) => n.toLowerCase().match(TOKEN) ?? []));
  const words = (section.replace(SPAN, " ").match(/[A-Za-z][A-Za-z0-9_]*/g) ?? []).map((w) => w.toLowerCase()).filter((w) => w.length >= MIN_NAME && !taken.has(w));
  return { names, words: [...new Set(words)] };
}
var History = class _History {
  #windows = /* @__PURE__ */ new Map();
  code;
  branches;
  main;
  constructor(code, branches, main2) {
    [this.code, this.branches, this.main] = [code, branches, main2];
  }
  static async open(code) {
    const [refs, main2] = await Promise.all([git(code, ["for-each-ref", "--format=%(refname:short)", "refs/heads", "refs/remotes"]), defaultBranch(code)]);
    return new _History(
      code,
      new Set(
        (refs ?? "").split("\n").filter(Boolean).map((r) => r.replace(/^origin\//, ""))
      ),
      main2?.name ?? null
    );
  }
  since(date) {
    let commits = this.#windows.get(date);
    if (!commits) this.#windows.set(date, commits = this.#read(date));
    return commits;
  }
  async #read(date) {
    const [log, onHead] = await Promise.all([git(this.code, ["log", "--all", "--source", `--since=${date}`, "--date=short", "--reverse", "--format=%x1e%H%x1f%S%x1f%ad%x1f%s%x1f%b"]), git(this.code, ["rev-list", `--since=${date}`, "HEAD"])]);
    if (log === null) throw new Refusal(`git log failed in ${this.code}: not a work tree?`);
    const head = new Set((onHead ?? "").split("\n"));
    return log.split("").slice(1).map((record) => {
      const [sha = "", source = "", day = "", subject = "", body = ""] = record.split(""), ref = head.has(sha) ? "HEAD" : source.replace(/^refs\/(?:heads|remotes)\//, "");
      const text = `${subject}
${body}${ref === "HEAD" ? "" : `
${ref}`}`;
      return { sha, ref, date: day, subject, text, tokens: new Set(text.toLowerCase().match(TOKEN)) };
    });
  }
  /** Best score first, then oldest, and the terms left out. A term's bits: log2(commits / commits it matches); one that matches over half the window, or names the default branch, singles nothing out. */
  async rank(date, { names, words }) {
    const commits = await this.since(date), seen = /* @__PURE__ */ new Map();
    const patterns = names.map((n) => [n, new RegExp(`(?<![A-Za-z0-9_])${n.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&")}(?![A-Za-z0-9_])`)]);
    const hits = commits.map((c) => ({ names: patterns.filter(([, p]) => p.test(c.text)).map(([n]) => n), words: words.filter((w) => c.tokens.has(w)) }));
    for (const t of hits.flatMap((h) => [...h.names, ...h.words])) seen.set(t, (seen.get(t) ?? 0) + 1);
    const dropped = new Set(
      [...names, ...words].filter((t) => {
        const n = seen.get(t) ?? 0;
        return t === this.main || n > 1 && n * 2 > commits.length;
      })
    ), kept = (terms) => terms.filter((t) => !dropped.has(t));
    const ranked = commits.map((commit, i) => {
      const mine = { names: kept(hits[i].names), words: kept(hits[i].words) };
      return { commit, ...mine, score: [...mine.names, ...mine.words].reduce((sum, t) => sum + Math.log2(commits.length / seen.get(t)), 0) };
    });
    return { ranked: ranked.filter((r) => r.names.length || r.words.length).sort((a, b) => b.score - a.score), dropped: [...dropped] };
  }
};
async function repositories(root, code) {
  const docs = realPath(path.join(root, "docs")), found = /* @__PURE__ */ new Map();
  for (const dir of [code, ...externalRoots(root).map((r) => r.dir)].filter((d) => fs.statSync(d, { throwIfNoEntry: false })?.isDirectory()).map(realPath)) {
    const inside = relPosix(dir, docs);
    if (inside !== ".." && !inside.startsWith("../") && !path.isAbsolute(inside)) continue;
    const top = (await git(dir, ["rev-parse", "--show-toplevel"]))?.trim(), key = top && toHost(dir, top);
    if (key && !found.has(key)) found.set(key, dir);
  }
  return [...found.values()];
}
function sectionOf(root, doc, id) {
  const file = [doc, `${DOCS_TABLE.PRIVATE}/${doc}`].map((d) => path.join(root, "docs", d)).find((f) => fs.statSync(f, { throwIfNoEntry: false })?.isFile());
  if (file === void 0) throw new Refusal(`${doc}: no such doc under docs/ or docs/${DOCS_TABLE.PRIVATE}/`);
  const lines = lfText(file).split("\n"), at = headings(lines).find((h) => h.id === id);
  if (!at) throw new Refusal(`${doc}: no heading with id ${id}`);
  return lines.slice(at.line - 1, at.end).join("\n");
}
var main = (argv) => runCli(HELP, { since: { type: "string" }, "code-root": { type: "string" } }, argv, async ({ values, positionals: [item = "", ...more] }) => {
  const [, doc, id] = /^([^#]+)#(.+)$/.exec(item) ?? [], since = values.since;
  if (!doc || !id || more.length) throw new UsageError("one DOC#ID is required");
  if (!since) throw new UsageError("--since DATE is required");
  const root = requireRoot(), section = sectionOf(root, doc, id), code = codeRoot(root, values["code-root"]), repos = await repositories(root, code);
  if (!repos.length) throw new Refusal(`no git work tree at the code root ${code}`);
  let total = 0;
  for (const repo of repos) {
    const history = await History.open(repo), terms = termsOf(section, id, history.branches), { ranked, dropped } = await history.rank(since, terms), name = repos.length > 1 ? `${path.basename(repo)}:` : "";
    say(`${repo.split(path.sep).join("/")}: ${(await history.since(since)).length} commit(s) since ${since}; names: ${terms.names.join(", ")}; ${terms.words.length} feature word(s)${dropped.length ? `; dropped (match most of the window or the default branch): ${dropped.join(", ")}` : ""}`);
    for (const { score, commit: c, names, words } of ranked) say(`${score.toFixed(1)} ${c.sha.slice(0, 7)} ${c.date} ${name}${c.ref} ${c.subject}  <- ${names.join(", ") || "-"}${words.length ? `  ~ ${words.join(", ")}` : ""}`);
    total += ranked.length;
  }
  if (!total) say(`no commit since ${since} names any of them`);
  return 0;
});

export {
  termsOf,
  History,
  repositories,
  main
};
//# sourceMappingURL=chunk-DCLSME34.mjs.map
