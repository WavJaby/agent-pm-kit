// Fails when the plugin version breaks the release policy, or the changelog lacks its section.
//
// Policy: the plugin version changes only at a release; the release commit is tagged vX.Y.Z when released. Commits between releases keep the version (their notes go under `## [Unreleased]`), so they pass; dev installs follow a content key (rules_sha), not the version.
// Base = --base REV, else the nearest tag reachable from HEAD; no tag or no plugin.json there -> pass. HEAD's version below the base's -> FAIL (the version only moves up). Equal -> pass (between releases). Above -> pass: tagged vX.Y.Z, or `release in preparation: vX.Y.Z not tagged` (a bump may wait for its release; the tag is never required on the commit that set the version, release.yml needs only plugin.json = tag at the tagged commit). CI checks out with fetch-depth 0 so the tags exist.
// plugins/agent-pm-kit/CHANGELOG.md (the only changelog): plugin.json's version needs a section with the fixed subsections. --notes TAG prints that section (the release body) and fails when plugin.json says another version.
// Every v0.1.* tag needs its section too, whatever branch it was tagged on: 0.1.x releases are cut on their own branch, and the update notice reads the installed file. Exempt: a tag HEAD is an ancestor of (HEAD is older on the same line).
// Reads: git tags, git show of plugin.json; the changelog. Read-only. Tests: tools/test_repo_tools.mjs.
// Default: read-only
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { compareVersions, isMain, runGit, usageError } from "./repo_cli.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
export const PLUGIN = "plugins/agent-pm-kit";
export const MANIFEST = `${PLUGIN}/.claude-plugin/plugin.json`;
export const CHANGELOG = `${PLUGIN}/CHANGELOG.md`; // the one changelog: the plugin hook reads it from the installed tree, README and the release body link it
const PATCH_TAG = /^v(0\.1\.\d+)$/; // the 0.1.x lane, released beside main
const SUBSECTIONS = ["### Added", "### Fixed", "### Action needed"]; // every version section carries all three

/** ok + the line to print. */
export type Verdict = [ok: boolean, line: string];

const lines = (text: string): string[] => text.split(/\r\n|\r|\n/);
const vtuple = (v: string): number[] => (v.match(/\d+/g) ?? []).map(Number);
const versionIn = (json: string): string | null => (JSON.parse(json) as { version?: string }).version ?? null;

function nearestTag(repo: string): string | null {
  const r = runGit(repo, ["describe", "--tags", "--abbrev=0"]);
  return r.status === 0 ? r.stdout.trim() : null;
}

function versionAt(repo: string, rev: string): string | null {
  const r = runGit(repo, ["show", `${rev}:${MANIFEST}`]);
  return r.status === 0 ? versionIn(r.stdout) : null;
}

/** HEAD's version against base: a revision, default the nearest tag. */
export function check(repo: string, base: string | null = nearestTag(repo)): Verdict {
  if (base === null) return [true, "pass: no release tag yet, nothing released"];
  const old = versionAt(repo, base);
  if (old === null) return [true, `pass: ${MANIFEST} absent at ${base}`];
  const now = versionAt(repo, "HEAD");
  if (now === null) return [false, `FAIL: ${MANIFEST} absent at HEAD`];
  if (compareVersions(vtuple(now), vtuple(old)) < 0) return [false, `FAIL: version ${now} is below ${old} of ${base}: the version only moves up, at a release`];
  if (now === old) return [true, `pass: version ${old} as at ${base}: between releases, changes stay under [Unreleased]`];
  if (runGit(repo, ["rev-parse", "-q", "--verify", `refs/tags/v${now}`]).status === 0) return [true, `pass: version ${now} above ${old} of ${base}, tagged v${now}`];
  return [true, `pass: release in preparation: v${now} not tagged (version ${now} above ${old} of ${base})`];
}

function readText(repo: string, rel: string): string | null {
  try {
    return fs.readFileSync(path.join(repo, rel), "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
}

function manifestVersion(repo: string): string | null {
  return versionIn(fs.readFileSync(path.join(repo, MANIFEST), "utf8"));
}

/** Lines under `## [version]` up to the next `## ` heading, heading excluded; null when absent. */
function section(text: string, version: string | null): string[] | null {
  const head = `## [${version}]`;
  const all = lines(text);
  const at = all.findIndex((l) => l.startsWith(head) && /^(\s|$)/.test(l.slice(head.length)));
  if (at < 0) return null;
  const rest = all.slice(at + 1);
  const end = rest.findIndex((l) => l.startsWith("## "));
  return end < 0 ? rest : rest.slice(0, end);
}

/** plugin.json's version has a section with every SUBSECTIONS heading. */
export function changelog(repo: string): Verdict {
  const version = manifestVersion(repo);
  const text = readText(repo, CHANGELOG);
  if (text === null) return [false, `FAIL: ${CHANGELOG} is missing`];
  const body = section(text, version);
  if (body === null) return [false, `FAIL: ${CHANGELOG} has no \`## [${version}]\` section`];
  const missing = SUBSECTIONS.filter((h) => !body.includes(h));
  if (missing.length) return [false, `FAIL: \`## [${version}]\` in ${CHANGELOG} lacks ${missing.join(", ")}`];
  return [true, `pass: ${CHANGELOG} has section ${version}`];
}

/** The changelog has a section for every PATCH_TAG tag, except those HEAD is an ancestor of. */
export function forwardPorted(repo: string): Verdict {
  const text = readText(repo, CHANGELOG) ?? "";
  const tags = runGit(repo, ["tag", "--list", "--sort=version:refname"]);
  if (tags.status !== 0) throw new Error(tags.stderr.trim());
  const versions = lines(tags.stdout).flatMap((tag) => PATCH_TAG.exec(tag)?.[1] ?? []);
  const missing = versions.filter((v) => section(text, v) === null && runGit(repo, ["merge-base", "--is-ancestor", "HEAD", `refs/tags/v${v}`]).status !== 0);
  if (missing.length) return [false, `FAIL: ${CHANGELOG} lacks the section of released ${missing.map((v) => `v${v}`).join(", ")}: copy it from the tag`];
  return [true, `pass: ${CHANGELOG} has the section of every v0.1.* tag HEAD must carry`];
}

/** The changelog section of the tag's version (the release body); fails unless plugin.json says that version. */
export function notes(repo: string, tag: string): Verdict {
  const version = tag.replace(/^v/, "");
  const manifest = manifestVersion(repo);
  if (manifest !== version) return [false, `FAIL: tag ${tag} but ${MANIFEST} says ${manifest}`];
  const text = readText(repo, CHANGELOG);
  const body = text === null ? null : section(text, version);
  if (body === null) return [false, `FAIL: ${CHANGELOG} has no \`## [${version}]\` section: the release for ${tag} needs it`];
  return [true, `${body.join("\n").trim()}\n`];
}

const USAGE = "usage: version_check.ts [-h] [--base REV] [--notes TAG]";
const HELP = `${USAGE}

Fails when the plugin version breaks the release policy, or the changelog lacks its section.

options:
  --base REV   revision to compare with (default: nearest tag reachable from HEAD)
  --notes TAG  print the CHANGELOG section of TAG's version (release body); fails when it is missing or plugin.json says another version
`;

function main(argv: string[]): number {
  let values;
  try {
    ({ values } = parseArgs({ args: argv, options: { base: { type: "string" }, notes: { type: "string" }, help: { type: "boolean", short: "h" } } }));
  } catch (e) {
    return usageError(USAGE, (e as Error).message);
  }
  if (values.help) {
    process.stdout.write(HELP);
    return 0;
  }
  if (values.notes !== undefined) {
    const [ok, out] = notes(ROOT, values.notes);
    if (ok) process.stdout.write(out);
    else process.stderr.write(`${out}\n`);
    return ok ? 0 : 1;
  }
  const results = [check(ROOT, values.base), changelog(ROOT), forwardPorted(ROOT)];
  for (const [, line] of results) console.log(line);
  return results.every(([ok]) => ok) ? 0 : 1;
}

if (isMain(import.meta.url)) process.exitCode = main(process.argv.slice(2));
