// SPDX-License-Identifier: MIT
// SessionStart hook: Worker -> what to load and follow; PM -> Kit tools command prefixes (every platform). SubagentStart of a plugin worker agent (agents/<role>.md): workerNote, the worker rules its global rules lack. PM: + one line of non-default config values and account policies (lib/config.ts), + one line of hook errors since the last start (lib/hook-errors.ts). Worker: + its context caps. Never fails the session; an error is logged.
import { configLine, effective, forFamily } from "./config.ts";
import { FAMILIES, family } from "./quota/parse.ts";
import { hookError, markHookErrorsReported, unreportedHookErrors } from "./hook-errors.ts";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { claudeImported, claudePreSplitImported, moduleOn, platformImported, setupRecord } from "./modules.ts";
import { NAME, hookErrorLog, layoutOn, nodeRun, pluginTools, projectRoot, stateOn, stateRoot, uvRun } from "./paths.ts";
import { toolArgv } from "./run-tool-core.ts";
import { NOTE_MAX, fitRules, nativeRuleFiles, preSplit, workerRules } from "./rules.ts";
import { CAP_ROWS } from "./worker-caps.ts";
import { WORKER, addContext, replyIsRead, role, sticky } from "./sticky.ts";
import { PLUGIN_ROOT } from "./plugin-root.ts";
import { platformAdapter, readHookEvent } from "./platform/index.ts";
import type { PlatformName } from "./platform/types.ts";

// Worker only: a PM loads each skill by its trigger (rules, skill description), never up front: a forced preload cost ~83 KB per PM session.
// dispatchOnly = state store on, `layout: off` (isDispatchOnly): no project-docs layout rules, no @@ hidden notes.
// No "report in English" line: rule module `language` carries it and is in context whenever that line would be.
const WORKER_NOTE = {
  full: "Follow your brief: role, scope, paths and definition of done are there and in the rules section Worker. Load agent-pm-kit:project-docs only before creating, moving or restructuring files under docs/.",
  dispatchOnly:
    "Follow your brief: role, scope, paths and definition of done are there and in the rules section Worker. Do not load project-docs: this project is dispatch-only (layout off), so no docs/ layout rules apply. Write no `@@` hidden notes: nothing extracts them here.",
};
const AGENT_HEAD = "pm-kit worker agent: the Skill and Agent tools are off. ";
const SANDBOX_LINE = "Sandbox: commands that read or write outside your worktree -- `uv` (its cache), `git` (the common git dir in the main checkout) -- need your platform's sandbox-exit request (rules section Reach); make it, never skip the command.";
// Plugin agent types (agents/<role>.md) start with this; any other subagent gets nothing here.
const AGENT_PREFIX = `${NAME}:`;

/** Project CLAUDE.md files a non-Claude worker misses: Claude's project rule files in cwd and every ancestor, outermost first. The user file <config>/CLAUDE.md is not one. */
export function projectMds(cwd: string | undefined): string[] {
  if (typeof cwd !== "string" || !cwd) return [];
  return [...platformAdapter("claude").ruleFiles(cwd, process.env).project];
}

/** Docs rule of a worker note: dispatch-only = no layout rules, no @@ hidden notes; full = the project-docs and design-principles skills by path. */
function docsRuleLine(root: string, dispatch: boolean): string {
  const skill = (n: string) => path.join(root, "skills", n, "SKILL.md");
  return dispatch
    ? `Skills by path: before a non-trivial design decision read ${skill("design-principles")}. Dispatch-only project (layout off): the docs/ layout rules do not apply; write no @@ hidden notes.`
    : `Skills by path: before creating, moving or restructuring files under docs/ read ${skill("project-docs")}; before a non-trivial design decision read ${skill("design-principles")}.`;
}

/** Project CLAUDE.md files of cwd and its ancestors, named as the first read; "" when none. */
function projectLine(cwd: string | undefined): string {
  const mds = projectMds(cwd);
  return mds.length ? `Project instructions, not loaded for you: read first, before anything else (they name the definition of done): ${mds.join(", ")}.` : "";
}

// Probe 2026-12-09 through T3: an imported Codex install reaches it via AGENTS.override.md.

/** Where a worker note goes; the lines are the same, only these differ (one table, no per-route assembly):
 *  session = SessionStart of a Claude/Codex/Antigravity worker: a Skill tool loads the skills, the rules come from the role-rules hook (own NOTE_MAX budget), project instructions load natively.
 *  agent   = SubagentStart of a pm-kit role agent (Skill + Agent off): skills by path, `native` caps, rules inline within the hook limit, read-first rule files when the global set may lack them.
 *  paste   = headless worker brief prefix (worker_run codex): skills by path, project CLAUDE.md named as read-first, rules inline (no limit) unless the platform's installed copy reaches it. */
export type NoteRoute = "session" | "agent" | "paste";
export type NoteCtx = { route: NoteRoute; cwd: string | null | undefined; root: string; platform: PlatformName; model?: string };

/** The worker start note, for every route: docs rule, project CLAUDE.md, caps, sandbox-exit line (sandboxed platforms), platform extra lines, then the rules its global set lacks (workerRules). root = plugin root. */
export function workerNote({ route, cwd, root, platform, model }: NoteCtx): string {
  const dispatch = isDispatchOnly(cwd);
  const docs = route === "session" ? WORKER_NOTE[dispatch ? "dispatchOnly" : "full"] : (route === "agent" ? AGENT_HEAD : "") + docsRuleLine(root, dispatch);
  let caps = "";
  try { caps = capLine(model ?? "", route === "agent" ? "native" : undefined, platform); } catch (e) { hookError("session-note:config", e); }
  const state = stateRoot();
  const record = route === "session" ? null : setupRecord(state);
  const reached = route === "session" ? true : rulesReached(route, platform, state, record);
  const files = route === "agent" && reached ? nativeRuleFiles(root, state, record, (n) => moduleOn(n)) : [];
  const fallback = files.length ? `If your loaded instructions lack the Worker section, read these worker and shared rule files first: ${files.join(", ")}.` : "";
  const adapter = platformAdapter(platform);
  const sandbox = adapter.sandboxed ? SANDBOX_LINE : "";
  const extra = adapter.workerNoteLines ?? [];
  const lines = [docs, route === "paste" ? projectLine(cwd ?? undefined) : "", fallback, caps, sandbox, ...extra].filter(Boolean).join("\n");
  if (route === "session") return lines;
  const rules = workerRules(root, state, record, { reached, on: (n) => moduleOn(n) });
  if (!rules.length) return lines;
  const open = `${lines}\nWorker rules:\n\n`;
  return open + fitRules(rules, route === "agent" ? NOTE_MAX - sticky("session-note", WORKER, open).length : Infinity);
}

/** Does the worker's global instruction set already hold shared/ (and the pre-split flat set)? agent: its Claude config link; paste: the platform's imported copy. */
function rulesReached(route: NoteRoute, platform: PlatformName, state: string, record: unknown): boolean {
  if (route === "paste") return platformImported(platform);
  return preSplit(record) ? claudePreSplitImported(state) : claudeImported(state);
}

const capOf = (caps: Record<string, unknown>, sub: string) => (typeof caps[sub] === "number" ? `${caps[sub]}k` : "unset");
const capPct = (c: Record<string, unknown>) => `start wrapping up at ${c["worker.wrap_up_pct"]} % of it`;
/** Brief Kind -> cap text: "bounded, ... -> impl 300k; ...; tooling or refactor (your own choice): tooling 200k". val(sub) = the value text of a sub-key. */
const kindsOf = (val: (sub: string) => string): string => [...CAP_ROWS.map(([sub, ks]) => `${ks.join(", ")} -> ${sub ? `${sub}${val(sub)}` : "none"}`), `tooling or refactor (your own choice): tooling${val("tooling")}`].join("; ");

/** Non-Claude PM: the skill text names scripts as ${CLAUDE_PLUGIN_ROOT}/..., which only Claude expands; this line gives the root to substitute. */
function pluginRootLine(root: string, platform: PlatformName): string {
  return `Plugin root for "\${CLAUDE_PLUGIN_ROOT}" in skill and reference text (${platform} does not expand it): ${root}.`;
}

/** Compact runnable command prefixes for the kit tools named by PM/shared rules, one line per tool. */
function kitToolsBlock(root: string): string {
  const t = pluginTools(root);
  const rows: readonly [string, string][] = [
    ["worktree_set", nodeRun(t.worktreeSetMjs)],
    ["project_rules", nodeRun(t.projectRulesMjs)],
    ["personal.py", uvRun(t.personalPy)],
    ["config", nodeRun(t.configMjs)],
    ["docs_state.py", uvRun(t.docsStatePy)],
    ["docs_graph.py", uvRun(t.docsGraphPy)],
    ["docs_drift.py", uvRun(t.docsDriftPy)],
    ["docs_move.py", uvRun(t.docsMovePy)],
    ["route.py", uvRun(t.routePy)],
    ["quota_status.py", uvRun(t.quotaStatusPy)],
    ["context_usage.py", uvRun(t.contextUsagePy)],
  ];
  return `Kit tools:\n${rows.map(([name, cmd]) => `- ${name}: ${cmd}`).join("\n")}`;
}

/** SessionStart `compact` for a PM, any project: the skill bodies are not reloaded after a compaction, so the PM re-invokes them before its next dispatch or docs write (project-docs only where docs/.agent exists). */
function postCompactLine(cwd: string | null): string {
  const root = projectRoot(cwd ?? process.cwd());
  const docs = root !== null && fs.existsSync(path.join(root, "docs", ".agent")) ? ", and skill `agent-pm-kit:project-docs`" : "";
  return `After this compaction the skill bodies are not reloaded: re-invoke skill \`agent-pm-kit:delegation-orchestrator\`${docs} before the next dispatch or docs write.`;
}

/** Worker context caps, one line (worker.caps_k via forFamily, worker.wrap_up_pct): the brief Kind -> sub-key rows of lib/worker-caps.ts CAP_ROWS, + tooling (no Kind: the worker's own choice). model = SessionStart payload model; a known family gets its values inline. runtime "native" = a native Agent role agent (its `<family>:native` entries).
 *  Claude, no model (startup, resume: the payload has none) or an unknown one: the rows by sub-key, then every family's values; the worker takes its own. Other platforms (Codex, Antigravity): no Claude family, the `default` row (defaultCapLine). "" when the caps are off (for the family, or for every family). */
export function capLine(model: string, runtime?: string, platform: PlatformName = "claude"): string {
  const c = effective("delegation-orchestrator");
  const pct = capPct(c);
  const subs = [...CAP_ROWS.map(([sub]) => sub).filter(Boolean), "tooling"] as string[];
  const kinds = kindsOf;
  const fam = family(model);
  if (fam) {
    const caps = forFamily(c["worker.caps_k"], fam, runtime);
    if (!caps) return "";
    return `Context cap, soft (rules section Worker) (this session runs ${model}): ${pct}. By brief Kind: ${kinds((sub) => ` ${capOf(caps, sub)}`)}.`;
  }
  if (platform !== "claude") return defaultCapLine();
  const rows = FAMILIES.map((f) => [f, forFamily(c["worker.caps_k"], f, runtime)]);
  if (rows.every(([, caps]) => !caps)) return "";
  const row = (caps: Record<string, unknown> | null) => (caps ? subs.map((sub) => capOf(caps, sub)).join(" / ") : "off");
  return `Context cap, soft (rules section Worker) (model not known here: take your family's row): ${pct}. By brief Kind: ${kinds(() => "")}. ` +
    `${subs.join(" / ")}: ${rows.map(([f, caps]) => `${f} ${row(caps)}`).join("; ")}.`;
}

/** Non-Claude worker (Codex, Gemini models: no Claude family entry): the `default` row, one line; "" when the caps are off. */
export function defaultCapLine(): string {
  const c = effective("delegation-orchestrator");
  const caps = forFamily(c["worker.caps_k"], null, undefined);
  return caps ? `Context cap, soft (rules section Worker) (no Claude family for this model: the default row): ${capPct(c)}. By brief Kind: ${kindsOf((sub) => ` ${capOf(caps, sub)}`)}.` : "";
}

/** Dispatch-only project: state store on, `layout: off` (lib/paths.ts). Its layout rules and hidden notes do not apply. No project, no state store, or an error: false (full). */
export function isDispatchOnly(cwd: string | null | undefined): boolean {
  try {
    const root = typeof cwd === "string" && cwd ? projectRoot(cwd) : null;
    return root !== null && stateOn(root) && !layoutOn(root);
  } catch (e) {
    hookError("session-note:layout", e);
    return false;
  }
}

/** One line for the hook errors since the last session start, "" when none. Moves the mark when it reports. Never throws: a broken log is noted on stderr; a mark that cannot be written leaves the rows to be reported again. */
function errorLine(): string {
  let f;
  try { f = unreportedHookErrors(); } catch (e) { hookError("session-note:errors", e); return ""; }
  if (!f) return "";
  try { markHookErrorsReported(f.newest); } catch (e) { hookError("session-note:errors", e); }
  const hooks = [...new Set(f.rows.map((r) => r.hook))].join(", ");
  const last = f.rows[f.rows.length - 1]!;
  return `Hook errors: ${f.floor ? "at least " : ""}${f.rows.length} new since the last session start (${hooks}). Newest, ${last.hook}: "${last.msg}" at ${last.t}. Log: ${hookErrorLog()}. Relay to the Manager once, in this turn's closing message.`;
}

/** Routing notices (route.py notice): each new offered model once, a stale-inputs reminder once per stale period. "" with no routing state (no run) or nothing to say.
 *  One Python run, bounded: the session start waits for it. A failed run is logged and gives no line. */
function routingLine(root: string): string {
  if (!fs.existsSync(path.join(stateRoot(), "routing"))) return "";
  try {
    const [cmd, ...args] = toolArgv(pluginTools(root).routePy, ["notice"]);
    const r = spawnSync(cmd!, args, { encoding: "utf8", timeout: 8_000, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    if (r.error || r.status !== 0) throw new Error(`route.py notice: ${r.error?.message ?? `exit ${r.status}: ${String(r.stderr).trim()}`}`);
    return String(r.stdout).trim();
  } catch (e) {
    hookError("session-note:routing", e);
    return "";
  }
}

export function main(platform: PlatformName): void {
  const root = PLUGIN_ROOT;
  try {
    const ev = readHookEvent(platform);
    if (ev.event === "SubagentStart") {
      if (ev.subagent?.type?.startsWith(AGENT_PREFIX)) addContext(ev, sticky("session-note", WORKER, workerNote({ route: "agent", cwd: ev.cwd, root, platform: ev.platform })));
    } else {
      const r = role(ev);
      let text: string;
      if (r === WORKER) text = workerNote({ route: "session", cwd: ev.cwd, root, platform: ev.platform, model: ev.model ?? undefined });
      else {
        let extra = "";
        try { extra = configLine(); } catch (e) { hookError("session-note:config", e); }
        const rootLine = ev.platform !== "claude" ? pluginRootLine(root, ev.platform) : "";
        const tools = kitToolsBlock(root);
        // Only a SessionStart payload that a person reads spends the report: a script run (empty stdin) or print mode would use it up unseen.
        const read = ev.event === "SessionStart" && replyIsRead(platform);
        const errors = read ? errorLine() : "";
        const routing = read ? routingLine(root) : "";
        const compact = ev.source === "compact" ? postCompactLine(ev.cwd) : "";
        text = [extra, rootLine, tools, compact, routing, errors].filter(Boolean).join("\n");
      }
      if (text) addContext({ platform: ev.platform, event: "SessionStart" }, sticky("session-note", r, text));
    }
  } catch (e) {
    hookError("session-note", e);
  }
}
