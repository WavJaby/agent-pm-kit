// SPDX-License-Identifier: MIT
// SessionStart hook: points the stable launcher at this plugin version. Writes <state>/root (this plugin root) and <state>/launch.mjs (copy of lib/launch.mjs), each only when its bytes differ.
// Also: <state>/probe.json (P1 for the install report), <state>/options.json (userConfig for Bash-run tools, SessionStart only) and one setup nudge per plugin version while the shipped rules differ from those setup last recorded.
// Root from the module URL, not CLAUDE_PLUGIN_ROOT: same value inside Claude, and tests need no env. Several config dirs on different versions: last session start wins.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { replyLanguage } from "../lib/options.mjs";
import { stateRoot } from "../lib/paths.mjs";
import { rulesSha } from "../lib/rules.mjs";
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
  // Only a SessionStart payload spends the nudge: a script or `schedule.py install` (empty stdin) would use it up unseen.
  // PM sessions a person reads only: a worker would swallow it too.
  if (p.hook_event_name === "SessionStart" && replyIsRead() && role(p) === PM) {
    const text = nudge(state);
    if (text) addContext("SessionStart", sticky("bootstrap", PM, text));
  }
} catch (e) {
  process.stderr.write(`bootstrap hook: ${e?.message ?? e} (ignored)\n`); // Windows: rename over a file another process holds open fails; the next session retries
}
