// Publish the tested plugin tree and verify the release branch stays reproducible.
//
// Snapshot .build/plugin before running its tests. Publish checks that snapshot against the current output, commits the matching tree and pushes it. A tag above every published version goes on top of origin's release branch, branch and distribution tag pushed atomically. A lower tag (a patch of an older version line) gets only its distribution tag, on top of the newest distribution below it.
// Is-latest says whether a published tag is the highest one, for GitHub's "latest" mark.
// Drift-tag selects the latest source tag using the fetched refs. After rebuilding it, check-drift compares that tree with the fetched release branch; run it from the rebuilt worktree.
// Works on the current directory's repository, not on the one this file is in: the drift workflow runs this branch's tool on an older tag's worktree.
// Reads: .build/plugin, local source tags and origin's release branch and distribution tags. Writes: publish pushes to origin. Tests: tools/test_repo_tools.mjs.
// Default: read-only
import type { SpawnSyncReturns } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { compareVersions, isMain, runGit, usageError } from "./repo_cli.ts";

export const ARTIFACT = ".build/plugin";
export const PLUGIN_PREFIX = "plugins/agent-pm-kit/";
export const RELEASE_REF = "refs/heads/release";
const TRACKING_REF = "refs/remotes/origin/release";
const SOURCE_TAG = /^v[0-9]+\.[0-9]+\.[0-9]+$/;
const DIST_REF = /^refs\/tags\/(v[0-9]+\.[0-9]+\.[0-9]+)-dist$/;

export class ReleaseError extends Error {}

type Dist = { version: number[]; oid: string };

function failure(r: SpawnSyncReturns<string>, command: string): ReleaseError {
  return new ReleaseError(r.stderr.trim() || `git ${command} exited ${r.status}`);
}

/** Trimmed stdout; a non-zero exit is a ReleaseError with git's own message. */
function git(repo: string, args: readonly string[], env?: Record<string, string>): string {
  const r = runGit(repo, args, env);
  if (r.status !== 0) throw failure(r, args[0]!);
  return r.stdout.trim();
}

/** Stages the built output under its install path in a temporary index -> tree id. */
export function snapshot(repo: string): string {
  const output = path.join(repo, ARTIFACT);
  if (!fs.statSync(output, { throwIfNoEntry: false })?.isDirectory()) throw new ReleaseError(`missing built plugin directory ${output}`);
  const gitDir = git(repo, ["rev-parse", "--absolute-git-dir"]);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "release-index-"));
  try {
    const index = { GIT_INDEX_FILE: path.join(tmp, "index") };
    git(output, ["-c", "core.autocrlf=false", `--git-dir=${gitDir}`, `--work-tree=${output}`, "add", "--force", "--all", "--", "."], index);
    const tree = git(repo, ["write-tree"], index);
    git(repo, ["read-tree", "--empty"], index);
    git(repo, ["read-tree", `--prefix=${PLUGIN_PREFIX}`, tree], index);
    return git(repo, ["write-tree"], index);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function version(tag: string): number[] {
  if (!SOURCE_TAG.test(tag)) throw new ReleaseError(`expected a source version tag vX.Y.Z, got '${tag}'`);
  return tag.slice(1).split(".").map(Number);
}

/** origin's release tip (null: no branch) and distributions, lowest version first. */
function published(repo: string): { release: string | null; dists: Dist[] } {
  let release: string | null = null;
  const dists: Dist[] = [];
  for (const line of git(repo, ["ls-remote", "--refs", "origin", RELEASE_REF, "refs/tags/v*-dist"]).split("\n").filter(Boolean)) {
    const [oid, ref] = line.trim().split(/\s+/) as [string, string];
    const tag = DIST_REF.exec(ref)?.[1];
    if (ref === RELEASE_REF) release = oid;
    else if (tag) dists.push({ version: version(tag), oid });
  }
  return { release, dists: dists.sort((a, b) => compareVersions(a.version, b.version)) };
}

export function isLatest(repo: string, tag: string): boolean {
  const current = version(tag);
  const { dists } = published(repo);
  if (!dists.some((d) => compareVersions(d.version, current) === 0)) throw new ReleaseError(`${tag}-dist is not published`);
  return compareVersions(dists.at(-1)!.version, current) === 0;
}

/** Pushes the distribution of the checked-out tag -> the line to print. */
export function publish(repo: string, tag: string, testedTree: string): string {
  const current = version(tag);
  const source = git(repo, ["rev-parse", "--verify", `refs/tags/${tag}^{commit}`]);
  if (source !== git(repo, ["rev-parse", "HEAD"])) throw new ReleaseError(`check out the source tag ${tag} before publishing`);
  const tree = snapshot(repo);
  if (tree !== testedTree) throw new ReleaseError(`built tree changed since testing: expected ${testedTree}, got ${tree}`);

  const { release, dists } = published(repo);
  const existing = dists.find((d) => compareVersions(d.version, current) === 0)?.oid;
  const newest = dists.every((d) => compareVersions(current, d.version) >= 0);
  const parent = newest ? release : (dists.findLast((d) => compareVersions(d.version, current) < 0)?.oid ?? null);
  const needed = new Set([parent, existing].filter((oid) => oid != null));
  if (needed.size) git(repo, ["fetch", "--no-tags", "origin", ...needed]);
  if (existing) {
    if (git(repo, ["rev-parse", `${existing}^{tree}`]) !== tree) throw new ReleaseError(`${tag}-dist already names a different tree`);
    if (newest && (!parent || runGit(repo, ["merge-base", "--is-ancestor", existing, parent]).status !== 0)) throw new ReleaseError(`${tag}-dist is outside release branch history`);
    return `release: ${tag}-dist already published at ${existing}`;
  }
  const commit = git(repo, ["commit-tree", tree, ...(parent ? ["-p", parent] : []), "-m", `release ${tag} from ${source}`]);
  const targets = [...(newest ? [RELEASE_REF] : []), `refs/tags/${tag}-dist`];
  git(repo, ["push", "--atomic", "origin", ...targets.map((ref) => `${commit}:${ref}`)]);
  return `release: published ${tag}-dist at ${commit}${newest ? "" : ", release branch unchanged: a higher version is published"}`;
}

/** Highest fetched source tag; null while origin has no release branch. */
export function driftTag(repo: string): string | null {
  const branch = runGit(repo, ["show-ref", "--verify", "--quiet", TRACKING_REF]);
  if (branch.status === 1) return null;
  if (branch.status !== 0) throw failure(branch, "show-ref");
  const tag = git(repo, ["tag", "--list", "--sort=-version:refname"])
    .split("\n")
    .find((t) => SOURCE_TAG.test(t));
  if (!tag) throw new ReleaseError("release branch exists but no vX.Y.Z source tag was fetched");
  return tag;
}

export function checkDrift(repo: string): string {
  const diff = runGit(repo, ["diff", "--exit-code", "--name-status", `${TRACKING_REF}^{tree}`, snapshot(repo)]);
  if (diff.status === 1) throw new ReleaseError(`rebuilt release differs from origin/release:\n${diff.stdout.trimEnd()}`);
  if (diff.status !== 0) throw failure(diff, "diff");
  return "release drift: rebuilt tree matches origin/release";
}

const USAGE = "usage: release_branch.ts [-h] {snapshot,publish,is-latest,drift-tag,check-drift} ...";
const HELP = `${USAGE}

Publish the tested plugin tree and verify the release branch stays reproducible.

commands:
  snapshot                 print the built plugin's Git tree ID before running its tests
  publish TAG TESTED_TREE  push the tested tree to origin as a distribution release: TAG = source tag of the checked-out commit, TESTED_TREE = tree ID recorded before the tests ran
  is-latest TAG            print true when no published version is above TAG, else false; fails when TAG has no distribution
  drift-tag                print the latest source tag, or nothing if origin has no release branch
  check-drift              compare the rebuilt tree with the fetched origin/release
`;

/** Command -> its operands and action; the action returns stdout, null for none. */
const COMMANDS: Record<string, { operands: string[]; run: (repo: string, args: string[]) => string | null }> = {
  "snapshot": { operands: [], run: snapshot },
  "publish": { operands: ["TAG", "TESTED_TREE"], run: (repo, [tag, tree]) => publish(repo, tag!, tree!) },
  "is-latest": { operands: ["TAG"], run: (repo, [tag]) => String(isLatest(repo, tag!)) },
  "drift-tag": {
    operands: [],
    run: (repo) => {
      const tag = driftTag(repo);
      if (tag === null) console.error("release drift: no release branch yet");
      return tag;
    },
  },
  "check-drift": { operands: [], run: checkDrift },
};

function main(argv: string[]): number {
  let parsed;
  try {
    parsed = parseArgs({ args: argv, options: { help: { type: "boolean", short: "h" } }, allowPositionals: true });
  } catch (e) {
    return usageError(USAGE, (e as Error).message);
  }
  if (parsed.values.help) {
    process.stdout.write(HELP);
    return 0;
  }
  const [name, ...args] = parsed.positionals;
  const command = name !== undefined && Object.hasOwn(COMMANDS, name) ? COMMANDS[name]! : null;
  if (!command) return usageError(USAGE, name === undefined ? "a command is required" : `invalid command '${name}'`);
  if (args.length !== command.operands.length) return usageError(USAGE, `${name} takes ${command.operands.join(" ") || "no operands"}`);
  try {
    const out = command.run(process.cwd(), args);
    if (out !== null) console.log(out);
    return 0;
  } catch (e) {
    if (!(e instanceof ReleaseError)) throw e;
    console.error(`release: ${e.message}`);
    return 1;
  }
}

if (isMain(import.meta.url)) process.exitCode = main(process.argv.slice(2));
