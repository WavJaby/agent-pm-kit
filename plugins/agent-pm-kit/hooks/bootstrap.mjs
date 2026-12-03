// SPDX-License-Identifier: MIT
// SessionStart hook: points the stable launcher at this plugin version. Writes <state>/root (this plugin root) and <state>/launch.mjs (copy of lib/launch.mjs), each only when its bytes differ.
// Also: <state>/probe.json (P1 for the install report), <state>/options.json (userConfig for Bash-run tools, SessionStart only) and one setup nudge per plugin version while the shipped rules differ from those setup last recorded.
// Update notice: <state>/plugin-version holds the version the last PM session start saw; the Action needed items of the versions after it go to the PM once (CHANGELOG.md of this plugin root).
// Migrations: <state>/migrations.json {projects: {<project root>: {checked: version}}}; a PM session start in a project whose record is older than the installed version runs `tools/migrate.py list` once (time-boxed, silent on failure) and lists the pending ones.
// Root from the module URL, not CLAUDE_PLUGIN_ROOT: same value inside Claude, and tests need no env. Several config dirs on different versions: last session start wins.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { actionSince } from "../lib/changelog.mjs";
import { hookError } from "../lib/hook-errors.mjs";
import { replyLanguage } from "../lib/options.mjs";
import { stateRoot } from "../lib/paths.mjs";
import { rulesSha } from "../lib/rules.mjs";
import { runTool } from "../lib/run-tool.mjs";
import { PM, addContext, readPayload, replyIsRead, role, sticky } from "./sticky.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** Replace file when content differs; temp + rename so a job starting the launcher never reads half a file. */
function sync(file, bytes) {
  try { if (fs.readFileSync(file).equals(bytes)) return; } catch { }
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, bytes);
  try { fs.renameSync(tmp, file); } catch (e) { fs.rmSync(tmp, { force: true }); throw e; }
}

const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return {}; } };

/** Setup nudge text, or "" when the rules this version ships are the ones setup last showed, or this version already nudged. Marks the version as nudged. */
function nudge(state) {
  const version = readJson(path.join(root, ".claude-plugin", "plugin.json")).version ?? "";
  const done = readJson(path.join(state, "setup.json"));
  if (done.rules_sha === rulesSha(root)) return "";
  const mark = path.join(state, "setup-nudged");
  let last = "";
  try { last = fs.readFileSync(mark, "utf8").trim(); } catch { }
  if (last === version) return "";
  sync(mark, Buffer.from(version, "utf8"));
  // rules "declined" = the manager reviewed them and chose not to import (setup skip): nudge again only because they changed, and say so
  const what = !done.rules_sha ? "agent-pm-kit is installed but its setup has not run."
    : done.rules === "declined" ? `The rules shipped by agent-pm-kit changed in version ${version} since the Manager reviewed and declined them.`
    : `The rules shipped by agent-pm-kit changed in version ${version}.`;
  return `${what} Tell the Manager once, in this turn's closing message: run \`/agent-pm-kit:setup\` to review the rules against their CLAUDE.md and import them (it backs up CLAUDE.md and settings.json first). Do not run setup yourself.`;
}

/** Action needed items since the version recorded at the last PM session start -> notice text, else "". Records the installed version either way; nothing recorded (first install) -> silent. */
function updateNotice(state, root) {
  const installed = readJson(path.join(root, ".claude-plugin", "plugin.json")).version;
  if (!installed) return "";
  const mark = path.join(state, "plugin-version");
  let recorded = "";
  try { recorded = fs.readFileSync(mark, "utf8").trim(); } catch { }
  // No record but setup ran: an install from before this record existed (<= 0.1.5); setup.json's version is the last one it knew. Fresh install: neither -> silent.
  if (!recorded) recorded = readJson(path.join(state, "setup.json")).version ?? "";
  if (recorded === installed) return "";
  let items = [];
  if (recorded) {
    try { items = actionSince(fs.readFileSync(path.join(root, "CHANGELOG.md"), "utf8"), recorded, installed); } catch { } // no CHANGELOG in this copy: nothing to relay
  }
  sync(mark, Buffer.from(installed + "\n", "utf8"));
  if (!items.length) return "";
  return `agent-pm-kit is now ${installed} (was ${recorded}). Action needed for the Manager:\n${items.map((i) => `- ${i}`).join("\n")}\nRelay each item to the Manager once, in this turn's closing message. Do not act on them yourself.`;
}

const MIGRATE_TIMEOUT_MS = 6_000; // hooks.json gives bootstrap 10 s; a slow uv start must not eat the rest

/** cwd's repo root (first ancestor holding .git), else cwd. */
function projectRoot(cwd) {
  for (let d = path.resolve(cwd); ; d = path.dirname(d)) {
    if (fs.existsSync(path.join(d, ".git"))) return d;
    if (path.dirname(d) === d) return path.resolve(cwd);
  }
}

/** Pending migrations of the project at cwd -> notice text, else "". Spawns the runner only when this project's record is older than the installed version; records only a run that answered. */
function migrationNotice(state, root, cwd) {
  const installed = readJson(path.join(root, ".claude-plugin", "plugin.json")).version;
  if (!installed || !cwd) return "";
  const project = projectRoot(cwd);
  const file = path.join(state, "migrations.json");
  const rec = readJson(file);
  rec.projects ??= {};
  if (rec.projects[project]?.checked === installed) return "";
  const script = path.join(root, "tools", "migrate.py");
  const r = runTool(script, ["list", "--project", project], { encoding: "utf8", timeout: MIGRATE_TIMEOUT_MS, windowsHide: true });
  if (r.status !== 0) return ""; // no uv, timeout, broken registry: retried at the next session start
  let list;
  try { list = JSON.parse(r.stdout); } catch { return ""; } // the other notices still go out
  rec.projects[project] = { checked: installed };
  sync(file, Buffer.from(JSON.stringify(rec, null, 1) + "\n", "utf8"));
  if (!list.length) return "";
  const cmd = (verb, id) => `\`uv run --no-project --quiet "${script}" ${verb} ${id} --project "${project}"\``;
  const all = list.length > 1 ? ` All ${list.length} as one set, version order, stopping at the first failure: preview ${cmd("plan", "--all")}, apply ${cmd("apply", "--all")}.` : "";
  return `agent-pm-kit ${installed} has migrations pending for ${project}:\n${list.map((m) => `- ${m.id} (${m.scope}): ${m.summary} Until it runs: ${m.while_pending} Preview: ${cmd("plan", m.id)}`).join("\n")}\n` +
    `Run the preview, then ask the Manager in this turn's closing message whether to apply; apply only after a yes: ${cmd("apply", "<id>")}.${all} Declined: the project stays as "Until it runs" says, and is asked again at the next plugin version.`;
}

try {
  const state = stateRoot();
  fs.mkdirSync(state, { recursive: true });
  sync(path.join(state, "launch.mjs"), fs.readFileSync(path.join(root, "lib", "launch.mjs")));
  sync(path.join(state, "root"), Buffer.from(root, "utf8"));
  // Probe P1 for setup's install report: does a hook see the reply_language option? Hook env only; Bash-tool processes get no plugin variables.
  const v = process.env.CLAUDE_PLUGIN_OPTION_REPLY_LANGUAGE;
  sync(path.join(state, "probe.json"), Buffer.from(JSON.stringify({ reply_language_env: v === undefined ? "absent" : v === "" ? "empty" : "set" }) + "\n"));
  let p = {};
  try { p = readPayload(); } catch { }
  // Bash-tool processes get no plugin variables and a user_config placeholder in skill text stays literal when unset (Bash: bad substitution): tools read the option here.
  // SessionStart only: a script run of this hook (empty stdin) has no option env and would blank it.
  if (p.hook_event_name === "SessionStart") sync(path.join(state, "options.json"), Buffer.from(JSON.stringify({ reply_language: replyLanguage() }) + "\n"));
  // Only a SessionStart payload spends the notices: a script or `schedule.py install` (empty stdin) would use them up unseen.
  // PM sessions a person reads only: a worker would swallow them too, and would record the version before the PM saw it.
  // One additionalContext per run: the notices are joined, so stdout stays one JSON object.
  if (p.hook_event_name === "SessionStart" && replyIsRead() && role(p) === PM) {
    const notes = [updateNotice(state, root), migrationNotice(state, root, p.cwd), nudge(state)].filter(Boolean).map((text) => sticky("bootstrap", PM, text));
    if (notes.length) addContext("SessionStart", notes.join("\n\n"));
  }
} catch (e) {
  hookError("bootstrap", e); // Windows: rename over a file another process holds open fails; the next session retries
}
