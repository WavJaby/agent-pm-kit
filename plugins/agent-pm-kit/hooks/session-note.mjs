// SPDX-License-Identifier: MIT
// SessionStart hook: what to load first, by role. SubagentStart of a plugin worker agent (agents/<role>.md): agentNote, the rules that agent's omitted CLAUDE.md would have carried. Worker: "Report to the PM in English" only while rule module `language` is on (lib/modules.mjs). PM: + one line of non-default config values and account policies (lib/config.mjs), + one line of hook errors since the last start (lib/hook-errors.mjs). Worker: + its context caps + the intake command (uv runs this install's docs_graph.py). Never fails the session; an error is logged.
import { configLine, effective, FAMILIES, family, forFamily } from "../lib/config.mjs";
import { hookError, markHookErrorsReported, unreportedHookErrors } from "../lib/hook-errors.mjs";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { moduleOn, platformImported } from "../lib/modules.mjs";
import { NAME, claudeDir, hookErrorLog, layoutOn, projectRoot, stateOn } from "../lib/paths.mjs";
import { workerRules } from "../lib/rules.mjs";
import { CAP_ROWS } from "../lib/worker-caps.mjs";
import { PM, WORKER, addContext, isDirectRun, readPayload, replyIsRead, role, sticky } from "./sticky.mjs";

// dispatchOnly = state store on, `layout: off` (isDispatchOnly): delegation-orchestrator only, no project-docs layout rules, no @@ hidden notes.
const NOTE = {
  [PM]: {
    full:
      "Before your first substantive action: load the skills agent-pm-kit:delegation-orchestrator and agent-pm-kit:project-docs (Skill tool); where the project has a docs/.agent corpus, the project-state hook injects its state (docs_state.py show). " +
      "Skip what the session clearly does not need: a question with no workers and no docs/ corpus needs neither skill.",
    dispatchOnly:
      "Before your first substantive action: load the skill agent-pm-kit:delegation-orchestrator (Skill tool); the project-state hook injects the project's state (docs_state.py show). " +
      "Skip it when the session clearly does not need it: a question with no workers needs no skill.",
  },
  [WORKER]: {
    full: "Follow your brief: role, scope, paths and definition of done are there and in the rules section Worker. Load agent-pm-kit:project-docs only before creating, moving or restructuring files under docs/. You do not need delegation-orchestrator.",
    dispatchOnly:
      "Follow your brief: role, scope, paths and definition of done are there and in the rules section Worker. You do not need delegation-orchestrator or project-docs: this project is dispatch-only (layout off), so no docs/ layout rules apply. Write no `@@` hidden notes: nothing extracts them here.",
  },
};
const noteOf = (r, dispatch) => NOTE[r][dispatch ? "dispatchOnly" : "full"];
const ENGLISH = "Report to the PM in English.";
const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
// Plugin agent types (agents/<role>.md) start with this; any other subagent loads CLAUDE.md itself and gets nothing here.
const AGENT_PREFIX = `${NAME}:`;

// Project instruction files Claude Code loads from cwd and each ancestor; omitClaudeMd drops them with the user one.
const PROJECT_MDS = ["CLAUDE.md", path.join(".claude", "CLAUDE.md"), "CLAUDE.local.md"];

/** Project CLAUDE.md files an omitClaudeMd agent misses: PROJECT_MDS in cwd and every ancestor, outermost first (Claude Code's load order). The user file <config>/CLAUDE.md is not one: the worker rules replace it. */
export function projectMds(cwd) {
  if (typeof cwd !== "string" || !cwd) return [];
  const user = path.resolve(claudeDir(), "CLAUDE.md");
  const out = [];
  for (let d = path.resolve(cwd); ; d = path.dirname(d)) {
    out.unshift(...PROJECT_MDS.map((f) => path.join(d, f)).filter((f) => path.resolve(f) !== user && fs.statSync(f, { throwIfNoEntry: false })?.isFile()));
    if (path.dirname(d) === d) return out;
  }
}

/** SubagentStart note of a pm-kit worker agent (omitClaudeMd, Skill + Agent denied): what replaces CLAUDE.md and the skill listing (project CLAUDE.md files of cwd by path), + caps (payload has no model) + the intake command + the worker rule set. root = plugin root. */
/** Docs rule of a worker note: dispatch-only = no layout rules, no @@ hidden notes; full = the project-docs and design-principles skills by path. */
function docsRuleLine(root, dispatch) {
  const skill = (n) => path.join(root, "skills", n, "SKILL.md");
  return dispatch
    ? `Skills by path: before a non-trivial design decision read ${skill("design-principles")}. Dispatch-only project (layout off): the docs/ layout rules do not apply; write no @@ hidden notes.`
    : `Skills by path: before creating, moving or restructuring files under docs/ read ${skill("project-docs")}; before a non-trivial design decision read ${skill("design-principles")}.`;
}

/** Project CLAUDE.md files of cwd and its ancestors, named as the first read; "" when none. */
function projectLine(cwd) {
  const mds = projectMds(cwd);
  return mds.length ? `Project instructions, not loaded for you: read first, before anything else (they name the definition of done): ${mds.join(", ")}.` : "";
}

/** SubagentStart note of a pm-kit worker agent (omitClaudeMd, Skill + Agent denied): what replaces CLAUDE.md and the skill listing (project CLAUDE.md files of cwd by path), + caps (payload has no model) + the intake command + the worker rule set. root = plugin root. */
export function agentNote(cwd, root = ROOT) {
  const dispatch = isDispatchOnly(cwd);
  const head = "pm-kit worker agent: no CLAUDE.md is loaded and the Skill and Agent tools are off. " + docsRuleLine(root, dispatch) + (moduleOn("language") ? ` ${ENGLISH}` : "");
  let caps = "";
  try { caps = capLine("", "native"); } catch (e) { hookError("session-note:config", e); }
  return [head, projectLine(cwd), caps, intakeLine(root, dispatch), "Worker rules (rules/worker.md + the rule modules that bind workers):", workerRules(root, (n) => moduleOn(n))].filter(Boolean).join("\n");
}

// Probe 2026-12-08 through T3: a Codex worker has the installed rules (AGENTS.override.md) in context; an Antigravity worker (`agy acp`) has none of ~/.gemini/config/rules/ in context.
const T3_LOADS_INSTALLED = { codex: true, antigravity: false };

/** Non-Claude brief paste (SKILL §4), printed by `node hooks/session-note.mjs --worker-note --platform P [dir]`: the lines a Claude worker's note carries (same functions, no drift) with the `default` cap row,
 * + worker.md and the worker-binding modules unless the installed copy reaches the worker (T3_LOADS_INSTALLED and platformImported). */
export function workerNote(cwd, platform, root = ROOT) {
  const dispatch = isDispatchOnly(cwd);
  const lines = [docsRuleLine(root, dispatch), projectLine(cwd), defaultCapLine(), intakeLine(root, dispatch), moduleOn("language") ? ENGLISH : ""].filter(Boolean).join("\n");
  const loaded = T3_LOADS_INSTALLED[platform] === true && platformImported(platform);
  return loaded ? lines : [workerRules(root, (n) => moduleOn(n)), lines].join("\n\n");
}

const capOf = (caps, sub) => (typeof caps[sub] === "number" ? `${caps[sub]}k` : "unset");
const capPct = (c) => `start wrapping up at ${c["worker.wrap_up_pct"]} % of it`;
/** Brief Kind -> cap text: "bounded, ... -> impl 300k; ...; tooling or refactor (your own choice): tooling 200k". val(sub) = the value text of a sub-key. */
const kindsOf = (val) => [...CAP_ROWS.map(([sub, ks]) => `${ks.join(", ")} -> ${sub ? `${sub}${val(sub)}` : "none"}`), `tooling or refactor (your own choice): tooling${val("tooling")}`].join("; ");

/** Worker context caps, one line (worker.caps_k via forFamily, worker.wrap_up_pct): the brief Kind -> sub-key rows of lib/worker-caps.mjs CAP_ROWS, + tooling (no Kind: the worker's own choice). model = SessionStart payload model; a known family gets its values inline. runtime "native" = a native Agent role agent (its `<family>:native` entries).
 *  No model (startup, resume: the payload has none) or an unknown one: the rows by sub-key, then every family's values; the worker takes its own. "" when the caps are off (for the family, or for every family). */
export function capLine(model, runtime) {
  const c = effective("delegation-orchestrator");
  const pct = capPct(c);
  const subs = [...CAP_ROWS.map(([sub]) => sub).filter(Boolean), "tooling"];
  const kinds = kindsOf;
  const fam = family(model);
  if (fam) {
    const caps = forFamily(c["worker.caps_k"], fam, runtime);
    if (!caps) return "";
    return `Context cap, soft (rules section Worker) (this session runs ${model}): ${pct}. By brief Kind: ${kinds((sub) => ` ${capOf(caps, sub)}`)}.`;
  }
  const rows = FAMILIES.map((f) => [f, forFamily(c["worker.caps_k"], f, runtime)]);
  if (rows.every(([, caps]) => !caps)) return "";
  const row = (caps) => (caps ? subs.map((sub) => capOf(caps, sub)).join(" / ") : "off");
  return `Context cap, soft (rules section Worker) (model not known here: take your family's row): ${pct}. By brief Kind: ${kinds(() => "")}. ` +
    `${subs.join(" / ")}: ${rows.map(([f, caps]) => `${f} ${row(caps)}`).join("; ")}.`;
}

/** Non-Claude worker (Codex, Gemini models: no Claude family entry): the `default` row, one line; "" when the caps are off. */
export function defaultCapLine() {
  const c = effective("delegation-orchestrator");
  const caps = forFamily(c["worker.caps_k"], null, undefined);
  return caps ? `Context cap, soft (rules section Worker) (no Claude family for this model: the default row): ${capPct(c)}. By brief Kind: ${kindsOf((sub) => ` ${capOf(caps, sub)}`)}.` : "";
}

/** Dispatch-only project: state store on, `layout: off` (lib/paths.mjs). Its layout rules and hidden notes do not apply. No project, no state store, or an error: false (full). */
export function isDispatchOnly(cwd) {
  try {
    const root = typeof cwd === "string" && cwd ? projectRoot(cwd) : null;
    return root !== null && stateOn(root) && !layoutOn(root);
  } catch (e) {
    hookError("session-note:layout", e);
    return false;
  }
}

/** Worker intake command for this install: uv runs it (plain python lacks the tree-sitter grammars). Forward slashes: one string for PowerShell and Git Bash. Dispatch-only: req: ids only; code and user docs ids are read directly. */
function intakeLine(root, dispatch = false) {
  const tool = path.join(root, "skills", "project-docs", "tools", "docs_graph.py").split(path.sep).join("/");
  return dispatch
    ? `Intake command: uv run --quiet "${tool}" around <id>, once per req:<n> id on your brief's Nodes: line; code and docs/ ids are read directly (dispatch-only).`
    : `Intake command: uv run --quiet "${tool}" around <id>, once per id on your brief's Nodes: line.`;
}

/** One line for the hook errors since the last session start, "" when none. Moves the mark when it reports. Never throws: a broken log is noted on stderr; a mark that cannot be written leaves the rows to be reported again. */
function errorLine() {
  let f;
  try { f = unreportedHookErrors(); } catch (e) { hookError("session-note:errors", e); return ""; }
  if (!f) return "";
  try { markHookErrorsReported(f.newest); } catch (e) { hookError("session-note:errors", e); }
  const hooks = [...new Set(f.rows.map((r) => r.hook))].join(", ");
  const last = f.rows[f.rows.length - 1];
  return `Hook errors: ${f.floor ? "at least " : ""}${f.rows.length} new since the last session start (${hooks}). Newest, ${last.hook}: "${last.msg}" at ${last.t}. Log: ${hookErrorLog()}. Relay to the Manager once, in this turn's closing message.`;
}

// `node session-note.mjs --worker-note --platform codex|antigravity [dir]`: the non-Claude worker paste (SKILL §4); reads no payload.
// Usage goes to stdout: hooks/ writes stderr only for config-links (test_hooks invariant).
if (isDirectRun(import.meta.url) && process.argv[2] === "--worker-note") {
  const [flag, platform, dir] = process.argv.slice(3);
  if (flag === "--platform" && Object.hasOwn(T3_LOADS_INSTALLED, platform)) process.stdout.write(`${workerNote(dir || process.cwd(), platform)}\n`);
  else {
    process.stdout.write(`usage: session-note.mjs --worker-note --platform ${Object.keys(T3_LOADS_INSTALLED).join("|")} [project dir]\n`);
    process.exitCode = 2;
  }
} else if (isDirectRun(import.meta.url)) {
  try {
    const p = readPayload();
    if (p.hook_event_name === "SubagentStart") {
      if (typeof p.agent_type === "string" && p.agent_type.startsWith(AGENT_PREFIX)) addContext("SubagentStart", sticky("session-note", WORKER, agentNote(p.cwd)));
    } else {
      const r = role(p);
      const dispatch = isDispatchOnly(p.cwd);
      let extra = "";
      try { extra = r === PM ? configLine() : capLine(typeof p.model === "string" ? p.model : ""); } catch (e) { hookError("session-note:config", e); }
      // Only a SessionStart payload that a person reads spends the report: a script run (empty stdin) or print mode would use it up unseen.
      const errors = r === PM && p.hook_event_name === "SessionStart" && replyIsRead() ? errorLine() : "";
      const note = noteOf(r, dispatch) + (r === WORKER && moduleOn("language") ? ` ${ENGLISH}` : "");
      const intake = r === WORKER ? intakeLine(ROOT, dispatch) : "";
      addContext("SessionStart", sticky("session-note", r, [note, extra, intake, errors].filter(Boolean).join("\n")));
    }
  } catch (e) {
    hookError("session-note", e);
  }
}
