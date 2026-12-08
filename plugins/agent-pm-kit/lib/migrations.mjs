// SPDX-License-Identifier: MIT
// Migration notice, split so no hook waits on Python: bootstrap starts `tools/migrate.py list --record <registryKey>` detached when a record entry's key differs from the shipped registry's;
// the runner writes <state>/migrations.json {global: E, projects: {<project root>: E}}, E = {checked: key, pending: [{id, scope, summary, while_pending}]} (failure -> nothing, next start retries).
// global = every SCOPE global migration, one entry per host; projects = SCOPE project and corpus (corpus only where layoutOn), only for a cwd with a project root (lib/paths.mjs projectRoot): no entry for scratch or temp dirs.
// The PM's next hook that adds context (bootstrap at a later start, pace on UserPromptSubmit) shows it and, once emitted, marks each shown entry {delivered: key}.
// Lock: <file>.lock, lib/lockfile.mjs = the protocol of _paths.locked (the runner's side); a hook never waits on it: held at the mark -> shown again by the next hook.
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { cmpVersion } from "./changelog.mjs";
import { startDetached } from "./detach.mjs";
import { acquire, release, writeFileAtomic } from "./lockfile.mjs";
import { layoutOn, projectRoot } from "./paths.mjs";
import { toolArgv } from "./run-tool.mjs";

const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return {}; } };
const installedVersion = (root) => readJson(path.join(root, ".claude-plugin", "plugin.json")).version;
const recordFile = (state) => path.join(state, "migrations.json");
const projectOf = (cwd) => projectRoot(path.resolve(cwd));

/** Identity of what a check can find: plugin version + migration file names (= migrate.py load()'s set). A checkout that gains a migration without a version bump gets a new key. "" = no version. */
export function registryKey(root) {
  const version = installedVersion(root);
  if (!version) return "";
  let names = [];
  try { names = fs.readdirSync(path.join(root, "migrations")).filter((n) => n.endsWith(".py") && !n.startsWith("_")).sort(); } catch (e) { if (e.code !== "ENOENT") throw e; }
  return `${version}+${createHash("sha256").update(names.join("\0")).digest("hex").slice(0, 12)}`;
}

// The one ask-again rule, global and project entries alike: a migration is offered once, never again automatically, whatever the key (a decline stays declined); a new migration is a new id. `migrate.py list` (setup step 2) still lists it.
// entry.delivered = ids already shown (a pre-id string value counts as none: shown once more).
const answered = (entry, m) => Array.isArray(entry.delivered) && entry.delivered.includes(m.id);
const owed = (entry, key) => (entry?.checked === key ? (entry.pending ?? []).filter((m) => !answered(entry, m)) : []);
/** Record entries that concern a session in `project` (null = no project root): [global entry, project entry]. */
const entries = (rec, project) => [rec.global, project === null ? undefined : rec.projects?.[project]];

/** Starts the runner when the global entry, or cwd's project entry, is not of the shipped key; returns at once (detached). */
export function startCheck(state, root, cwd) {
  const key = registryKey(root);
  if (!key || !cwd) return;
  const project = projectOf(cwd);
  const [global, own] = entries(readJson(recordFile(state)), project);
  if (global?.checked === key && (project === null || own?.checked === key)) return;
  const [cmd, ...args] = toolArgv(path.join(root, "tools", "migrate.py"), ["list", "--record", key, ...(project === null ? [] : ["--project", project])]);
  startDetached(cmd, args); // a failed run records nothing (logged by the launcher), the next start retries
}

const byVersion = (a, b) => cmpVersion(a.id.split("_")[0], b.id.split("_")[0]) || a.id.localeCompare(b.id);

/** Undelivered pending migrations for a session in cwd -> {text, mark}, else null. mark() records the delivery: call it only after text was emitted. */
export function deliverNotice(state, root, cwd) {
  const key = registryKey(root);
  if (!key || !cwd) return null;
  const project = projectOf(cwd);
  const file = recordFile(state);
  const layout = project !== null && layoutOn(project); // corpus entries are owed only while the docs layout is on: read now, the record may be older
  const shown = entries(readJson(file), project).map((e) => owed(e, key).filter((m) => m.scope !== "corpus" || layout));
  const [global, own] = shown;
  const list = shown.flat().sort(byVersion);
  if (!list.length) return null;
  const mark = () => {
    const lock = file + ".lock";
    if (!acquire(lock)) return;
    try {
      const rec = readJson(file);
      entries(rec, project).forEach((e, i) => { if (shown[i].length && e?.checked === key) e.delivered = [...new Set([...(Array.isArray(e.delivered) ? e.delivered : []), ...shown[i].map((m) => m.id)])]; });
      writeFileAtomic(file, JSON.stringify(rec, null, 2) + "\n");
    } finally {
      release(lock);
    }
  };
  // The commands select exactly the listed scopes: an `apply` must not run a migration this notice did not show.
  const where = !own.length ? "--scope global" : `${global.length ? "" : "--scope project "}--project "${project}"`;
  const script = path.join(root, "tools", "migrate.py");
  const cmd = (verb, id) => `\`uv run --no-project --quiet "${script}" ${verb} ${id} ${where}\``;
  const all = list.length > 1 ? ` All ${list.length} as one set, version order, stopping at the first failure: preview ${cmd("plan", "--all")}, apply ${cmd("apply", "--all")}.` : "";
  const options = (m) => (m.options?.length ? ` Options, the Manager picks one (never pick for them): ${m.options.join("; ")}.` : "");
  const text = `agent-pm-kit ${installedVersion(root)} has migrations pending for ${own.length ? project : "this host (global)"}:\n${list.map((m) => `- ${m.id} (${m.scope}): ${m.summary} Until it runs: ${m.while_pending} Preview: ${cmd("plan", m.id)}${options(m)}`).join("\n")}\n` +
    `Run the preview, then ask the Manager in this turn's closing message whether to apply (one with options: which option); apply only after a yes: ${cmd("apply", "<id>")}.${all} Declined: things stay as "Until it runs" says, it is not offered again automatically, and setup step 2 (\`migrate.py list\`) still lists it.`;
  return { text, mark };
}
