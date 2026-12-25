// SPDX-License-Identifier: MIT
// `docs_graph candidates`: live docs to split, by size and by growth since their one_line was set. Nominations only: a reader judges (one proposition per node).
import fs from "node:fs";
import path from "node:path";
import { DOCS_TABLE } from "../paths.ts";
import { short, type Graph, type Node } from "./graph.ts";
import { git, gitRun, isArchived, isPrivate } from "./project.ts";

const { PRIVATE } = DOCS_TABLE;
// A doc one Read cannot take whole, by the harness's Read limits.
const READ_LINES = 2000; // returned without offset and limit
const READ_BYTES = 25_000 * 4; // tokens it refuses above, at its own estimate of 4 characters a token; CJK text runs fewer bytes per token, so it is under-nominated
// Bytes added since the one_line took its value. Measured on a real corpus, the values have one gap, 4110 B to 11427 B; they span a x3 jump, so the threshold is its geometric middle.
const GROWTH_BYTES = Math.round(Math.sqrt(4110 * 11427));

type Change = { status: string; file: string; was: string };
type Commit = { sha: string; root: boolean; changes: Change[] };
type Version = { sha: string; file: string; root: boolean };

const kb = (bytes: number): string => `${(bytes / 1024).toFixed(1)}KB`;
/** One character per byte, CR dropped: lengths are bytes. */
const bytesOf = (b: Buffer): string => b.toString("latin1").replaceAll("\r", "");
/** The one_line of a doc's bytes; null: none. */
const oneLine = (bytes: string): string | null => /^one_line:[ \t]*(.*?)[ \t]*$/m.exec(/^---\n([^]*?)\n---\n/.exec(bytes)?.[1] ?? "")?.[1]!.replace(/^['"]+|['"]+$/g, "") ?? null;

/** First-parent history, newest first. */
async function history(repo: string): Promise<Commit[]> {
  const log = (await git(repo, ["log", "--first-parent", "--diff-merges=first-parent", "-M", "--name-status", "-z", "--format=%x01%H %P", "HEAD"])) ?? "";
  return log
    .split("\x01")
    .slice(1)
    .map((chunk) => {
      const [head = "", ...fields] = chunk.split("\0"),
        [sha, ...parents] = head.trim().split(" "),
        changes: Change[] = [];
      for (let i = 0; fields[i]?.trim(); ) {
        const status = fields[i]!.trim()[0]!,
          renamed = "RC".includes(status),
          was = fields[i + 1]!;
        changes.push({ status, was, file: renamed ? fields[i + 2]! : was });
        i += renamed ? 3 : 2;
      }
      return { sha: sha!, root: !parents.length, changes };
    });
}

/** The committed versions of a file, newest first, renames followed back to where it was added. */
function versions(commits: readonly Commit[], file: string): Version[] {
  const out: Version[] = [];
  for (const { sha, root, changes } of commits) {
    const hit = changes.find((c) => c.file === file);
    if (!hit) continue;
    out.push({ sha, file, root });
    if (hit.status === "A") break;
    file = hit.was;
  }
  return out;
}

/** The bytes of versions in order, one process; null: no such blob. */
async function blobs(repo: string, wanted: readonly Version[]): Promise<(string | null)[]> {
  const { stdout } = await gitRun(repo, ["cat-file", "--batch"], wanted.map((v) => `${v.sha}:${v.file}\n`).join(""));
  let at = 0;
  return wanted.map(() => {
    const end = stdout.indexOf(10, at),
      [, type, size] = stdout.toString("utf8", at, end).split(" ");
    at = end + 1;
    if (type !== "blob") return null;
    at += Number(size) + 1;
    return bytesOf(stdout.subarray(at - 1 - Number(size), at - 1));
  });
}

type Growth = { bytes: number; sha: string; commits: number } | { why: string };
type Walk = { node: Node; now: string; left: Version[]; base: { bytes: number; sha: string } | null; seen: number; result: Growth | null };

/** Takes the next version (its bytes); sets result at the baseline: the oldest version whose one_line still equals the work tree's. */
function step(w: Walk, version: Version, bytes: string | null): void {
  if (bytes === null || oneLine(bytes) !== oneLine(w.now)) w.left = [];
  else {
    w.base = { bytes: bytes.length, sha: version.sha };
    w.seen++;
    if (version.root) w.result = { why: "history starts with its current one_line" }; // growth before the history is invisible
  }
}

/** Growth of each doc of one repository. Rounds double, so a doc whose one_line is young reads few versions. */
async function growths(repo: string, docs: readonly Node[], docsDir: string): Promise<[Node, Growth][]> {
  const commits = await history(repo);
  const walks = docs.map((node): Walk => {
    const file = path.join(docsDir, node.id),
      left = versions(commits, path.relative(repo, file).split(path.sep).join("/"));
    return { node, now: bytesOf(fs.readFileSync(file)), left, base: null, seen: 0, result: left.length ? null : { why: "never committed" } };
  });
  for (let size = 4, open = walks; (open = open.filter((w) => !w.result && w.left.length)).length; size *= 2) {
    const asked = open.flatMap((w) => w.left.splice(0, size).map((version) => ({ w, version }))),
      got = await blobs(
        repo,
        asked.map((a) => a.version),
      );
    const ended = new Set<Walk>();
    asked.forEach(({ w, version }, i) => {
      if (ended.has(w)) return;
      const before = w.seen;
      step(w, version, got[i]!);
      if (w.result || w.seen === before) ended.add(w);
    });
  }
  return walks.map((w) => [w.node, w.result ?? (w.base ? { bytes: w.now.length - w.base.bytes, sha: w.base.sha.slice(0, 7), commits: w.seen - 1 } : { bytes: 0, sha: "", commits: 0 })]); // no base: a one_line set in the work tree, no growth yet
}

/** Nominations, one line each; a doc whose growth cannot be measured is listed with the reason. Archived docs and docs without a one_line are none. */
export async function candidates(g: Graph): Promise<string[]> {
  const docs = g
    .ofType("doc")
    .filter((n) => n.one_line && !isArchived(n.id))
    .sort((a, b) => (a.id < b.id ? -1 : 1));
  const own = path.join(g.docs, PRIVATE),
    apart = fs.existsSync(path.join(own, ".git"));
  const [inside, outside] = [docs.filter((n) => apart && isPrivate(n.id)), docs.filter((n) => !(apart && isPrivate(n.id)))];
  const found = new Map((await Promise.all([growths(own, inside, g.docs), growths(g.root, outside, g.docs)])).flat());
  const size = docs.filter((n) => n.lines! > READ_LINES || n.bytes! > READ_BYTES).map((n) => `size   ${short(g, n.id)}  ${kb(n.bytes!)} ${n.lines}L  ${n.one_line}`);
  const grown = docs.flatMap((n) => {
    const r = found.get(n)!;
    return "bytes" in r && r.bytes >= GROWTH_BYTES ? [`growth ${short(g, n.id)}  +${kb(r.bytes)} since ${r.sha} (${r.commits} commits)  ${n.one_line}`] : [];
  });
  return [
    ...size,
    ...grown,
    ...docs.flatMap((n) => {
      const r = found.get(n)!;
      return "why" in r ? [`unmeasurable  ${short(g, n.id)}  ${r.why}`] : [];
    }),
  ];
}
