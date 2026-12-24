import {
  NAME,
  hookError,
  hookErrorLog,
  layoutOn,
  markHookErrorsReported,
  nodeRun,
  pluginTools,
  projectRoot,
  stateOn,
  stateRoot,
  unreportedHookErrors,
  uvRun
} from "./chunk-7VRE7NCW.mjs";
import {
  CAP_ROWS
} from "./chunk-OTSJPZ26.mjs";
import {
  FAMILIES,
  configLine,
  effective,
  family,
  forFamily
} from "./chunk-36FSY2OO.mjs";
import {
  pluginRoot
} from "./chunk-A2FJXY6R.mjs";
import {
  toolArgv
} from "./chunk-HV3TXR3Z.mjs";
import {
  NOTE_MAX,
  fitRules,
  nativeRuleFiles,
  preSplit,
  workerRules
} from "./chunk-QXB623HK.mjs";
import {
  claudeImported,
  claudePreSplitImported,
  moduleOn,
  platformImported,
  setupRecord
} from "./chunk-DNO7AEPH.mjs";
import {
  WORKER,
  addContext,
  platformAdapter,
  readHookEvent,
  replyIsRead,
  role,
  sticky
} from "./chunk-J7JXZZPH.mjs";

// plugins/agent-pm-kit/lib/session-note.ts
import { spawnSync } from "node:child_process";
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
  const record = route === "session" ? null : setupRecord(state);
  const reached = route === "session" ? true : rulesReached(route, platform, state, record);
  const files = route === "agent" && reached ? nativeRuleFiles(root, state, record, (n) => moduleOn(n)) : [];
  const fallback = files.length ? `If your loaded instructions lack the Worker section, read these worker and shared rule files first: ${files.join(", ")}.` : "";
  const adapter = platformAdapter(platform);
  const sandbox = adapter.sandboxed ? SANDBOX_LINE : "";
  const extra = adapter.workerNoteLines ?? [];
  const lines = [docs, route === "paste" ? projectLine(cwd ?? void 0) : "", fallback, caps, sandbox, ...extra].filter(Boolean).join("\n");
  if (route === "session") return lines;
  const rules = workerRules(root, state, record, { reached, on: (n) => moduleOn(n) });
  if (!rules.length) return lines;
  const open = `${lines}
Worker rules:

`;
  return open + fitRules(rules, route === "agent" ? NOTE_MAX - sticky("session-note", WORKER, open).length : Infinity);
}
function rulesReached(route, platform, state, record) {
  if (route === "paste") return platformImported(platform);
  return preSplit(record) ? claudePreSplitImported(state) : claudeImported(state);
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
    ["personal.py", uvRun(t.personalPy)],
    ["config.py", uvRun(t.configPy)],
    ["docs_state.py", uvRun(t.docsStatePy)],
    ["docs_graph.py", uvRun(t.docsGraphPy)],
    ["docs_drift.py", uvRun(t.docsDriftPy)],
    ["docs_move.py", uvRun(t.docsMovePy)],
    ["route.py", uvRun(t.routePy)],
    ["quota_status.py", uvRun(t.quotaStatusPy)],
    ["context_usage.py", uvRun(t.contextUsagePy)]
  ];
  return `Kit tools:
${rows.map(([name, cmd]) => `- ${name}: ${cmd}`).join("\n")}`;
}
function postCompactLine(cwd) {
  const root = projectRoot(cwd ?? process.cwd());
  const docs = root !== null && fs.existsSync(path.join(root, "docs", ".agent")) ? ", and skill `agent-pm-kit:project-docs`" : "";
  return `After this compaction the skill bodies are not reloaded: re-invoke skill \`agent-pm-kit:delegation-orchestrator\`${docs} before the next dispatch or docs write.`;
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
  return `Hook errors: ${f.floor ? "at least " : ""}${f.rows.length} new since the last session start (${hooks}). Newest, ${last.hook}: "${last.msg}" at ${last.t}. Log: ${hookErrorLog()}. Relay to the Manager once, in this turn's closing message.`;
}
function routingLine(root) {
  if (!fs.existsSync(path.join(stateRoot(), "routing"))) return "";
  try {
    const [cmd, ...args] = toolArgv(pluginTools(root).routePy, ["notice"]);
    const r = spawnSync(cmd, args, { encoding: "utf8", timeout: 8e3, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    if (r.error || r.status !== 0) throw new Error(`route.py notice: ${r.error?.message ?? `exit ${r.status}: ${String(r.stderr).trim()}`}`);
    return String(r.stdout).trim();
  } catch (e) {
    hookError("session-note:routing", e);
    return "";
  }
}
function main(entryUrl, platform) {
  const root = pluginRoot(entryUrl);
  try {
    const ev = readHookEvent(platform);
    if (ev.event === "SubagentStart") {
      if (ev.subagent?.type?.startsWith(AGENT_PREFIX)) addContext(ev, sticky("session-note", WORKER, workerNote({ route: "agent", cwd: ev.cwd, root, platform: ev.platform })));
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

export {
  workerNote,
  main
};
//# sourceMappingURL=chunk-5CYTZMDD.mjs.map
