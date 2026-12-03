// SPDX-License-Identifier: MIT
// Migration notice, split so no hook waits on Python: bootstrap starts `tools/migrate.py list --record` detached when a project's record is older than the installed version;
// the runner writes <state>/migrations.json {projects: {<project root>: {checked: version, pending: [{id, scope, summary, while_pending}]}}} (failure -> nothing, next start retries);
// the PM's next hook that adds context (bootstrap at a later start, pace on UserPromptSubmit) delivers it once per project per version and marks it {delivered: version}.
// Lock: <file>.lock created exclusively, the protocol of _paths.locked (the runner's side); a hook never waits on it: held -> no delivery this time, the next hook tries again.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { toolArgv } from "./run-tool.mjs";

const LOCK_STALE_MS = 60_000; // = _paths.LOCK_STALE_S: a lock this old outlived its holder

const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return {}; } };
const installedVersion = (root) => readJson(path.join(root, ".claude-plugin", "plugin.json")).version;
const recordFile = (state) => path.join(state, "migrations.json");

/** cwd's repo root (first ancestor holding .git), else cwd. Same key the runner gets as --project. */
export function migrationProject(cwd) {
  for (let d = path.resolve(cwd); ; d = path.dirname(d)) {
    if (fs.existsSync(path.join(d, ".git"))) return d;
    if (path.dirname(d) === d) return path.resolve(cwd);
  }
}

/** Starts the runner for cwd's project when its record is older than the installed version; returns at once (detached, no stdio). */
export function startCheck(state, root, cwd) {
  const installed = installedVersion(root);
  if (!installed || !cwd) return;
  const project = migrationProject(cwd);
  if (readJson(recordFile(state)).projects?.[project]?.checked === installed) return;
  const [cmd, ...args] = toolArgv(path.join(root, "tools", "migrate.py"), ["list", "--project", project, "--record"]);
  const child = spawn(cmd, args, { detached: true, stdio: "ignore", windowsHide: true });
  child.on("error", () => { }); // no uv: nothing recorded, the next start retries
  child.unref();
}

/** Pending notice for cwd's project when recorded for the installed version and not yet delivered -> text, marked delivered; else "". */
export function deliverNotice(state, root, cwd) {
  const installed = installedVersion(root);
  if (!installed || !cwd) return "";
  const project = migrationProject(cwd);
  const file = recordFile(state);
  const peek = readJson(file).projects?.[project];
  if (peek?.checked !== installed || peek.delivered === installed || !peek.pending?.length) return ""; // the common path takes no lock
  const lock = file + ".lock";
  try {
    fs.closeSync(fs.openSync(lock, "wx"));
  } catch {
    try { if (Date.now() - fs.statSync(lock).mtimeMs > LOCK_STALE_MS) fs.rmSync(lock, { force: true }); } catch { }
    return "";
  }
  let list;
  try {
    const rec = readJson(file);
    const cur = rec.projects?.[project];
    if (cur?.checked !== installed || cur.delivered === installed || !cur.pending?.length) return "";
    list = cur.pending;
    cur.delivered = installed;
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(rec, null, 2) + "\n");
    try { fs.renameSync(tmp, file); } catch (e) { fs.rmSync(tmp, { force: true }); throw e; }
  } finally {
    fs.rmSync(lock, { force: true });
  }
  const script = path.join(root, "tools", "migrate.py");
  const cmd = (verb, id) => `\`uv run --no-project --quiet "${script}" ${verb} ${id} --project "${project}"\``;
  const all = list.length > 1 ? ` All ${list.length} as one set, version order, stopping at the first failure: preview ${cmd("plan", "--all")}, apply ${cmd("apply", "--all")}.` : "";
  return `agent-pm-kit ${installed} has migrations pending for ${project}:\n${list.map((m) => `- ${m.id} (${m.scope}): ${m.summary} Until it runs: ${m.while_pending} Preview: ${cmd("plan", m.id)}`).join("\n")}\n` +
    `Run the preview, then ask the Manager in this turn's closing message whether to apply; apply only after a yes: ${cmd("apply", "<id>")}.${all} Declined: the project stays as "Until it runs" says, and is asked again at the next plugin version.`;
}
