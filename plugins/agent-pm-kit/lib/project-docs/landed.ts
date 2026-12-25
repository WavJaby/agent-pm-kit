// SPDX-License-Identifier: MIT
// Commits that may have landed a doc item, ranked by the names and words of its section. Candidates only: nothing is matched by meaning, a reader judges.
// Python twin until its CLI is ported: tools/docs_landed.py, whose docstring derives the scoring.
import fs from "node:fs";
import path from "node:path";
import { realPath } from "../paths.ts";
import { defaultBranch } from "./items.ts";
import { externalRoots, git, Refusal, relPosix, toHost } from "./project.ts";

const MIN_NAME = 4; // shorter spans and words match nearly every commit
const SPAN = /`([^`\s]+)`/g;
const TOKEN = /[A-Za-z0-9_]+/g;

export type Commit = { sha: string; ref: string; date: string; subject: string; text: string; tokens: ReadonlySet<string> };
export type Ranked = { score: number; commit: Commit };
type Terms = { names: string[]; words: string[] };

/** names: the id, backticked spans, and words that are branches; words: every other word, lower case. */
export function termsOf(section: string, id: string, branches: ReadonlySet<string>): Terms {
  const spans = [...section.matchAll(SPAN)].map((m) => m[1]!).filter((s) => s.length >= MIN_NAME);
  const named = (section.match(/[\p{L}\p{N}_./-]+/gu) ?? []).map((w) => w.replace(/^[./-]+|[./-]+$/g, "")).filter((w) => branches.has(w));
  const names = [...new Set([id, ...spans, ...named])], taken = new Set(names.flatMap((n) => n.toLowerCase().match(TOKEN) ?? []));
  const words = (section.replace(SPAN, " ").match(/[A-Za-z][A-Za-z0-9_]*/g) ?? []).map((w) => w.toLowerCase()).filter((w) => w.length >= MIN_NAME && !taken.has(w));
  return { names, words: [...new Set(words)] };
}

/** One repository's side of the search: its branches, its default branch, and its commits of any ref since a date, oldest first. */
export class History {
  readonly #windows = new Map<string, Promise<Commit[]>>();
  readonly code: string;
  readonly branches: ReadonlySet<string>;
  readonly main: string | null;
  private constructor(code: string, branches: ReadonlySet<string>, main: string | null) { [this.code, this.branches, this.main] = [code, branches, main]; }
  static async open(code: string): Promise<History> {
    const [refs, main] = await Promise.all([git(code, ["for-each-ref", "--format=%(refname:short)", "refs/heads", "refs/remotes"]), defaultBranch(code)]);
    return new History(code, new Set((refs ?? "").split("\n").filter(Boolean).map((r) => r.replace(/^origin\//, ""))), main?.name ?? null);
  }

  since(date: string): Promise<Commit[]> {
    let commits = this.#windows.get(date);
    if (!commits) this.#windows.set(date, commits = this.#read(date));
    return commits;
  }
  async #read(date: string): Promise<Commit[]> {
    const [log, onHead] = await Promise.all([git(this.code, ["log", "--all", "--source", `--since=${date}`, "--date=short", "--reverse", "--format=%x1e%H%x1f%S%x1f%ad%x1f%s%x1f%b"]), git(this.code, ["rev-list", `--since=${date}`, "HEAD"])]);
    if (log === null) throw new Refusal(`git log failed in ${this.code}: not a work tree?`);
    const head = new Set((onHead ?? "").split("\n"));
    return log.split("\x1e").slice(1).map((record) => {
      const [sha = "", source = "", day = "", subject = "", body = ""] = record.split("\x1f"), ref = head.has(sha) ? "HEAD" : source.replace(/^refs\/(?:heads|remotes)\//, "");
      const text = `${subject}\n${body}${ref === "HEAD" ? "" : `\n${ref}`}`; // on HEAD the ref is any branch sharing the history: it would name every older commit
      return { sha, ref, date: day, subject, text, tokens: new Set(text.toLowerCase().match(TOKEN)) };
    });
  }

  /** Best score first, then oldest. A term's bits: log2(commits / commits it matches); one that matches over half the window, or names the default branch, singles nothing out. */
  async rank(date: string, { names, words }: Terms): Promise<Ranked[]> {
    const commits = await this.since(date), bits = new Map<string, number>();
    const patterns = names.map((n) => [n, new RegExp(`(?<![A-Za-z0-9_])${n.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&")}(?![A-Za-z0-9_])`)] as const);
    const hits = commits.map((c) => [...patterns.filter(([, p]) => p.test(c.text)).map(([n]) => n), ...words.filter((w) => c.tokens.has(w))]);
    for (const t of hits.flat()) bits.set(t, (bits.get(t) ?? 0) + 1);
    for (const [t, n] of bits) if (t === this.main || (n > 1 && n * 2 > commits.length)) bits.delete(t); else bits.set(t, Math.log2(commits.length / n));
    return commits.map((commit, i) => ({ commit, terms: hits[i]!.filter((t) => bits.has(t)) })).filter(({ terms }) => terms.length)
      .map(({ commit, terms }) => ({ commit, score: terms.reduce((sum, t) => sum + bits.get(t)!, 0) })).sort((a, b) => b.score - a.score);
  }
}

/** The code root, then each external root outside docs/ that is a git work tree; one per work tree. */
export async function repositories(root: string, code: string): Promise<string[]> {
  const docs = realPath(path.join(root, "docs")), found = new Map<string, string>();
  for (const dir of [code, ...externalRoots(root).map((r) => r.dir)].filter((d) => fs.statSync(d, { throwIfNoEntry: false })?.isDirectory()).map(realPath)) {
    const inside = relPosix(dir, docs);
    if (inside !== ".." && !inside.startsWith("../") && !path.isAbsolute(inside)) continue;
    const top = (await git(dir, ["rev-parse", "--show-toplevel"]))?.trim(), key = top && toHost(dir, top);
    if (key && !found.has(key)) found.set(key, dir);
  }
  return [...found.values()];
}
