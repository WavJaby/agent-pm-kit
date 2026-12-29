import {
  CAP_ROWS
} from "./chunk-OTSJPZ26.mjs";
import {
  sessionNotices
} from "./chunk-BDTMZ34D.mjs";
import {
  HOST
} from "./chunk-EIA3ZEAD.mjs";
import {
  sessionIssues
} from "./chunk-H6EVMJO3.mjs";
import {
  NOTE_MAX,
  fitRules,
  workerRules
} from "./chunk-JQOVGNNW.mjs";
import {
  claudeImported,
  moduleOn,
  platformImported
} from "./chunk-HUOHXK5H.mjs";
import {
  FAMILIES,
  family
} from "./chunk-6HMMKTTL.mjs";
import {
  configLine,
  effective,
  forFamily
} from "./chunk-K3GZTREI.mjs";
import {
  WORKER,
  callEvent,
  contextOutput,
  platformAdapter,
  replyIsRead,
  role,
  sticky
} from "./chunk-ODCB5EOM.mjs";
import {
  hookError,
  markHookErrorsReported,
  unreportedHookErrors
} from "./chunk-4NKKRRMP.mjs";
import {
  PLUGIN_ROOT
} from "./chunk-5IZVCS4I.mjs";
import {
  NAME,
  hookErrorLog,
  layoutOn,
  nodeRun,
  pluginTools,
  projectRoot,
  stateOn,
  stateRoot
} from "./chunk-2PWBDHSI.mjs";

// plugins/agent-pm-kit/lib/session-note.ts
import fs from "node:fs";
import path from "node:path";
var WORKER_NOTE = {
  full: "Follow your brief: role, scope, paths and definition of done are there and in the rules section Worker. Load agent-pm-kit:project-docs only before creating, moving or restructuring files under docs/.",
  dispatchOnly: "Follow your brief: role, scope, paths and definition of done are there and in the rules section Worker. Do not load project-docs: this project is dispatch-only (layout off), so no docs/ layout rules apply. Write no `@@` hidden notes: nothing extracts them here."
};
var AGENT_HEAD = "pm-kit worker agent: the Skill and Agent tools are off. ";
var SANDBOX_LINE = "Sandbox: commands that read or write outside your worktree -- `uv` (its cache), `git` (the common git dir in the main checkout) -- need your platform's sandbox-exit request (rules section Reach); make it, never skip the command.";
var AGENT_PREFIX = `${NAME}:`;
function projectMds(cwd) {
  if (typeof cwd !== "string" || !cwd) return [];
  return [...platformAdapter("claude").ruleFiles(cwd, process.env).project];
}
function docsRuleLine(root, dispatch) {
  const skill = (n) => path.join(root, "skills", n, "SKILL.md");
  return dispatch ? `Skills by path: before a non-trivial design decision read ${skill("design-principles")}. Dispatch-only project (layout off): the docs/ layout rules do not apply; write no @@ hidden notes.` : `Skills by path: before creating, moving or restructuring files under docs/ read ${skill("project-docs")}; before a non-trivial design decision read ${skill("design-principles")}.`;
}
function projectLine(cwd) {
  const mds = projectMds(cwd);
  return mds.length ? `Project instructions, not loaded for you: read first, before anything else (they name the definition of done): ${mds.join(", ")}.` : "";
}
function workerNote({ route, cwd, root, platform, model }) {
  const dispatch = isDispatchOnly(cwd);
  const docs = route === "session" ? WORKER_NOTE[dispatch ? "dispatchOnly" : "full"] : (route === "agent" ? AGENT_HEAD : "") + docsRuleLine(root, dispatch);
  let caps = "";
  try {
    caps = capLine(model ?? "", route === "agent" ? "native" : void 0, platform);
  } catch (e) {
    hookError("session-note:config", e);
  }
  const state = stateRoot();
  const reached = route === "session" ? true : rulesReached(route, platform, state);
  const files = route === "agent" && reached ? workerRules(root, state, { reached: false, on: (n) => moduleOn(n) }).map(({ file }) => file) : [];
  const fallback = files.length ? `If your loaded instructions lack the Worker section, read these worker and shared rule files first: ${files.join(", ")}.` : "";
  const adapter = platformAdapter(platform);
  const sandbox = adapter.sandboxed ? SANDBOX_LINE : "";
  const extra = adapter.workerNoteLines ?? [];
  const lines = [docs, route === "paste" ? projectLine(cwd ?? void 0) : "", fallback, caps, sandbox, ...extra].filter(Boolean).join("\n");
  if (route === "session") return lines;
  const rules = workerRules(root, state, { reached, on: (n) => moduleOn(n) });
  if (!rules.length) return lines;
  const open = `${lines}
Worker rules:

`;
  const own = reached ? rules.length : workerRules(root, state, { reached: true, on: (n) => moduleOn(n) }).length;
  return open + fitRules(rules, route === "agent" ? NOTE_MAX - sticky("session-note", WORKER, open).length : Infinity, own);
}
function rulesReached(route, platform, state) {
  if (route === "paste") return platformImported(platform);
  return claudeImported(state);
}
var capOf = (caps, sub) => typeof caps[sub] === "number" ? `${caps[sub]}k` : "unset";
var capPct = (c) => `start wrapping up at ${c["worker.wrap_up_pct"]} % of it`;
var kindsOf = (val) => [...CAP_ROWS.map(([sub, ks]) => `${ks.join(", ")} -> ${sub ? `${sub}${val(sub)}` : "none"}`), `tooling or refactor (your own choice): tooling${val("tooling")}`].join("; ");
function pluginRootLine(root, platform) {
  return `Plugin root for "\${CLAUDE_PLUGIN_ROOT}" in skill and reference text (${platform} does not expand it): ${root}.`;
}
function kitToolsBlock(root) {
  const t = pluginTools(root);
  const rows = [
    ["worktree_set", nodeRun(t.worktreeSetMjs)],
    ["project_rules", nodeRun(t.projectRulesMjs)],
    ["personal", nodeRun(t.personalMjs)],
    ["config", nodeRun(t.configMjs)],
    ["docs_state", nodeRun(t.docsStateMjs)],
    ["docs_graph", nodeRun(t.docsGraphMjs)],
    ["docs_drift", nodeRun(t.docsDriftMjs)],
    ["docs_move", nodeRun(t.docsMoveMjs)],
    ["route", nodeRun(t.routeMjs)],
    ["quota_status", nodeRun(t.quotaStatusMjs)],
    ["context_usage", nodeRun(t.contextUsageMjs)]
  ];
  return `Kit tools:
${rows.map(([name, cmd]) => `- ${name}: ${cmd}`).join("\n")}`;
}
function postCompactLine(cwd) {
  const root = projectRoot(cwd ?? process.cwd());
  const docs = root !== null && fs.existsSync(path.join(root, "docs", ".agent")) ? ", and skill `agent-pm-kit:project-docs`" : "";
  return `Before the next dispatch or docs write after this compaction: invoke skill \`agent-pm-kit:delegation-orchestrator\`${docs}, each only if its text is not in your context.`;
}
function capLine(model, runtime, platform = "claude") {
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
  if (platform !== "claude") return defaultCapLine();
  const rows = FAMILIES.map((f) => [f, forFamily(c["worker.caps_k"], f, runtime)]);
  if (rows.every(([, caps]) => !caps)) return "";
  const row = (caps) => caps ? subs.map((sub) => capOf(caps, sub)).join(" / ") : "off";
  return `Context cap, soft (rules section Worker) (model not known here: take your family's row): ${pct}. By brief Kind: ${kinds(() => "")}. ${subs.join(" / ")}: ${rows.map(([f, caps]) => `${f} ${row(caps)}`).join("; ")}.`;
}
function defaultCapLine() {
  const c = effective("delegation-orchestrator");
  const caps = forFamily(c["worker.caps_k"], null, void 0);
  return caps ? `Context cap, soft (rules section Worker) (no Claude family for this model: the default row): ${capPct(c)}. By brief Kind: ${kindsOf((sub) => ` ${capOf(caps, sub)}`)}.` : "";
}
function isDispatchOnly(cwd) {
  try {
    const root = typeof cwd === "string" && cwd ? projectRoot(cwd) : null;
    return root !== null && stateOn(root) && !layoutOn(root);
  } catch (e) {
    hookError("session-note:layout", e);
    return false;
  }
}
function errorLine() {
  let f;
  try {
    f = unreportedHookErrors();
  } catch (e) {
    hookError("session-note:errors", e);
    return "";
  }
  if (!f) return "";
  try {
    markHookErrorsReported(f.newest);
  } catch (e) {
    hookError("session-note:errors", e);
  }
  const hooks = [...new Set(f.rows.map((r) => r.hook))].join(", ");
  const last = f.rows[f.rows.length - 1];
  const projOf = (r) => typeof r.project === "string" ? r.project : "";
  const projects = new Set(f.rows.map(projOf).filter(Boolean));
  const lastProj = projOf(last);
  const projNote = !projects.size ? "" : lastProj ? ` (project: ${lastProj}${projects.size > 1 ? `; ${projects.size} projects` : ""})` : ` (no project; ${projects.size} ${projects.size === 1 ? "project" : "projects"})`;
  return `Hook errors: ${f.floor ? "at least " : ""}${f.rows.length} new since the last session start (${hooks}). Newest, ${last.hook}: "${last.msg}" at ${last.t}${projNote}. Log: ${hookErrorLog()}. Relay to the Manager once, in this turn's closing message.`;
}
function routingLine() {
  if (!fs.existsSync(path.join(stateRoot(), "routing"))) return "";
  try {
    return sessionNotices(void 0, { ...HOST, run: (cmd) => HOST.run(cmd, 8e3) }).join("\n");
  } catch (e) {
    hookError("session-note:routing", e);
    return "";
  }
}
function issueLines(cwd) {
  try {
    return sessionIssues(cwd ?? process.cwd());
  } catch (e) {
    hookError("session-note:issues", e);
    return "";
  }
}
function main(call) {
  const root = PLUGIN_ROOT;
  try {
    const ev = callEvent(call);
    if (ev.event === "SubagentStart") {
      if (ev.subagent?.type?.startsWith(AGENT_PREFIX)) return contextOutput(ev, sticky("session-note", WORKER, workerNote({ route: "agent", cwd: ev.cwd, root, platform: ev.platform })));
    } else {
      const r = role(ev);
      let text;
      if (r === WORKER) text = workerNote({ route: "session", cwd: ev.cwd, root, platform: ev.platform, model: ev.model ?? void 0 });
      else {
        let extra = "";
        try {
          extra = configLine();
        } catch (e) {
          hookError("session-note:config", e);
        }
        const rootLine = ev.platform !== "claude" ? pluginRootLine(root, ev.platform) : "";
        const tools = kitToolsBlock(root);
        const read = ev.event === "SessionStart" && replyIsRead(call.platform);
        const errors = read ? errorLine() : "";
        const routing = read ? routingLine() : "";
        const issues = read ? issueLines(ev.cwd) : "";
        const compact = ev.source === "compact" ? postCompactLine(ev.cwd) : "";
        text = [extra, rootLine, tools, compact, routing, issues, errors].filter(Boolean).join("\n");
      }
      if (text) return contextOutput({ platform: ev.platform, event: "SessionStart" }, sticky("session-note", r, text));
    }
  } catch (e) {
    hookError("session-note", e);
  }
  return "";
}

export {
  projectMds,
  workerNote,
  capLine,
  defaultCapLine,
  isDispatchOnly,
  main
};
//# sourceMappingURL=chunk-KUJJRPKC.mjs.map
