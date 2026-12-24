// SPDX-License-Identifier: MIT
// Migration notice. checkNow (bootstrap, PM session start) runs `tools/migrate.py list --record <registryKey>` synchronously when a record entry's key differs from the shipped registry's, bounded by CHECK_TIMEOUT_MS: the check and its notice land in the same start.
// The runner writes <state>/migrations.json {global: E, projects: {<project root>: E}}, E = {checked: key, pending: [{id, scope, summary, while_pending, options?}], declined?: [ids]}; failure -> nothing written, logged, the next start retries.
// global = every SCOPE global migration, one entry per host; projects = SCOPE project and corpus (corpus only where layoutOn), only for a cwd with a project root (lib/paths.ts projectRoot): no entry for scratch or temp dirs.
// deliverNotice shows the owed ones (pending, not declined) at every PM session start until `migrate.py decline` or apply; nothing marks a notice as shown.
// Every record write (`list --record`, apply's refresh, `migrate.py decline`) holds <file>.lock (_paths.locked; lib/lockfile.ts is the node half): the session-start runner waits for it only inside CHECK_TIMEOUT_MS.
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { cmpVersion } from "./changelog.ts";
import { hookError } from "./hook-errors.ts";
import { layoutOn, projectRoot, projectStateRoot } from "./paths.ts";
import { runTool } from "./run-tool-core.ts";

const readJson = (f: string): any => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return {}; } };
const installedVersion = (root: string): any => readJson(path.join(root, ".claude-plugin", "plugin.json")).version;
const recordFile = (state: string): string => path.join(state, "migrations.json");
// Windows: a drive letter is case-folded, so e:\x and E:\x are one project with one entry. Pruning stale entries is a separate decision.
const projectOf = (cwd: string): string | null => {
  const own = projectRoot(path.resolve(cwd));
  const p = own === null ? null : projectStateRoot(own); // migrations write the ledger and main corpus, never a worktree's branch
  return p !== null && process.platform === "win32" ? p.replace(/^[a-z]:/, (d) => d.toUpperCase()) : p;
};

/** Identity of what a check can find: plugin version + migration file names (= migrate.py load()'s set). A checkout that gains a migration without a version bump gets a new key. "" = no version. */
export function registryKey(root: string): string {
  const version = installedVersion(root);
  if (!version) return "";
  let names: string[] = [];
  try { names = fs.readdirSync(path.join(root, "migrations")).filter((n) => n.endsWith(".py") && !n.startsWith("_")).sort(); } catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e; }
  return `${version}+${createHash("sha256").update(names.join("\0")).digest("hex").slice(0, 12)}`;
}

// Bound of checkNow = bootstrap's hook timeout (hooks/hooks.json: 10 s) minus the rest of bootstrap (node start, file work, notices; no Python).
// Rest measured 2026-12-09, Windows 11, `node hooks/bootstrap.mjs` with the record current, 5 runs: 496-597 ms (node -e 0: 43 ms). Loaded, measured 2026-12-17 (20 cpus, 40 / 80 powershell starts in flight, 10 runs each): 0.76-2.14 s, quiet 0.15-0.17 s.
// Reserve 4 s = ~2x the slowest loaded run: past the hook timeout the host kills bootstrap and every notice is lost; a check cut short only retries next start.
// Check measured the same day: cold run alone 0.95-1.09 s (empty uv cache, 3 runs); a first start with a stale record took 2.56 s incl. rest. 6 s = ~2.3x the latter.
const HOOK_TIMEOUT_MS = 10_000;
const BOOTSTRAP_REST_MS = 4_000;
export const CHECK_TIMEOUT_MS = HOOK_TIMEOUT_MS - BOOTSTRAP_REST_MS;

// Owed = pending and not declined. `declined` (migrate.py decline ID) is the only way a notice stops short of apply; a new migration is a new id; a declined id stays declined across versions. Old `delivered` fields are ignored.
const declined = (entry: any, m: any): boolean => Array.isArray(entry.declined) && entry.declined.includes(m.id);
const owed = (entry: any, key: string): any[] => (entry?.checked === key ? (entry.pending ?? []).filter((m: any) => !declined(entry, m)) : []);
/** Record entries that concern a session in `project` (null = no project root): [global entry, project entry]. */
const entries = (rec: any, project: string | null): any[] => [rec.global, project === null ? undefined : rec.projects?.[project]];

/** Runs the runner when the global entry, or cwd's project entry, is not of the shipped key; synchronous, bounded by CHECK_TIMEOUT_MS. A failed run (exit, timeout) logs one hook-errors row and records nothing: the next start retries. */
export function checkNow(state: string, root: string, cwd: string | null | undefined): void {
  const key = registryKey(root);
  if (!key || !cwd) return;
  const project = projectOf(cwd);
  const [global, own] = entries(readJson(recordFile(state)), project);
  if (global?.checked === key && (project === null || own?.checked === key)) return;
  // Output to files, not pipes: a pipe still held by an orphaned child (on Windows uv's python outlives a killed uv) would keep spawnSync waiting past the bound.
  const dir = path.join(state, "cache");
  fs.mkdirSync(dir, { recursive: true });
  const logs: [string, string] = [path.join(dir, "migrate-check.out"), path.join(dir, "migrate-check.err")];
  const fds = logs.map((f) => fs.openSync(f, "w"));
  let r;
  try { r = runTool(path.join(root, "tools", "migrate.py"), ["list", "--record", key, ...(project === null ? [] : ["--project", project])], { timeout: CHECK_TIMEOUT_MS, stdio: ["ignore", ...fds], windowsHide: true }); }
  finally { for (const fd of fds) fs.closeSync(fd); }
  if (r.error || r.status !== 0) {
    const last = [logs[1], logs[0]].map((f) => fs.readFileSync(f, "utf8").trim().split(/\r?\n/).pop()).find(Boolean) ?? ""; // stderr's last line, else stdout's
    hookError("bootstrap", new Error(`migrate.py list --record: ${r.error ? (r.error as NodeJS.ErrnoException).code : `exit ${r.status}`}${last ? `: ${last}` : ""}`));
  }
}

const byVersion = (a: any, b: any): number => cmpVersion(a.id.split("_")[0]!, b.id.split("_")[0]!) || a.id.localeCompare(b.id);

/** Owed migrations for a session in cwd -> {text}, else null. */
export function deliverNotice(state: string, root: string, cwd: string | null | undefined): { text: string } | null {
  const key = registryKey(root);
  if (!key || !cwd) return null;
  const project = projectOf(cwd);
  const layout = project !== null && layoutOn(project); // corpus entries are owed only while the docs layout is on: read now, the record may be older
  const [global, own] = entries(readJson(recordFile(state)), project).map((e) => owed(e, key).filter((m) => m.scope !== "corpus" || layout)) as [any[], any[]];
  const list = [...global, ...own].sort(byVersion);
  if (!list.length) return null;
  // The commands select exactly the listed scopes: an `apply` must not run a migration this notice did not show.
  const where = !own.length ? "--scope global" : `${global.length ? "" : "--scope project "}--project "${project}"`;
  const script = path.join(root, "tools", "migrate.py");
  const cmd = (verb: string, id: string): string => `\`uv run --no-project --quiet "${script}" ${verb} ${id} ${where}\``;
  const decline = (id: string): string => `\`uv run --no-project --quiet "${script}" decline ${id}${project === null ? "" : ` --project "${project}"`}\``;
  const all = list.length > 1 ? ` All ${list.length} as one set, version order, stopping at the first failure: preview ${cmd("plan", "--all")}, apply ${cmd("apply", "--all")}.` : "";
  const options = (m: any): string => (m.options?.length ? ` Options, the Manager picks one (never pick for them): ${m.options.join("; ")}.` : "");
  const text = `agent-pm-kit ${installedVersion(root)} has migrations pending for ${own.length ? project : "this host (global)"}:\n${list.map((m) => `- ${m.id} (${m.scope}): ${m.summary} Until it runs: ${m.while_pending} Preview: ${cmd("plan", m.id)}${options(m)}`).join("\n")}\n` +
    `Run the preview, then ask the Manager in this turn's closing message whether to apply (one with options: which option); apply only after a yes: ${cmd("apply", "<id>")}.${all} ` +
    `After a no, or a pick that means later, run ${decline("<id>")}: the notice stops for that id. Until then it is shown at every PM session start. Declined: things stay as "Until it runs" says; setup step 2 (\`migrate.py list\`) still lists it.`;
  return { text };
}
