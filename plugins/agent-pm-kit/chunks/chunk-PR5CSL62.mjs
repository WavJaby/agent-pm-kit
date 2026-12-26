import {
  WORKER,
  promptCompletions,
  role
} from "./chunk-G4PVGOS6.mjs";

// plugins/agent-pm-kit/lib/hook-handlers.ts
var always = () => true;
var HANDLERS = {
  bootstrap: { run: async (c) => (await import("./bootstrap-HQLOH4KM.mjs")).main(c) },
  "session-acct": { run: async (c) => (await import("./session-acct-GTDHOTOG.mjs")).main(c) },
  "session-note": { run: async (c) => (await import("./session-note-VDZHY6ZY.mjs")).main(c), blocks: always },
  "language-note": { run: async (c) => (await import("./language-note-AENHLA6X.mjs")).main(c) },
  "config-links": { run: async (c) => (await import("./config-links-L5GFN7P6.mjs")).main(c) },
  "role-rules": { run: async (c) => (await import("./role-rules-MNICRQ7A.mjs")).main(c) },
  "project-rules": { run: async (c) => (await import("./project-rules-M3ZCQLJQ.mjs")).hook(c) },
  "project-state": { run: async (c) => (await import("./project-state-MRE64PLQ.mjs")).main(c), blocks: always },
  intake: { run: async (c) => (await import("./intake-4VSBVLQY.mjs")).main(c), blocks: (ev) => ev.event === "SubagentStart" || role(ev) === WORKER },
  "state-note": { run: async (c) => (await import("./state-note-LIDK7PKH.mjs")).main(c) },
  "docs-snap": { run: async (c) => (await import("./docs-snap-WU34H7IU.mjs")).main(c), blocks: always },
  pace: { run: async (c) => (await import("./pace-EEHZ36QX.mjs")).main(c), blocks: async (ev, [mode]) => (await import("./pace-EEHZ36QX.mjs")).measures(ev, mode) },
  "dispatch-log": { run: async (c) => (await import("./dispatch-log-EDFRQLJV.mjs")).main(c), blocks: (ev, [mode]) => mode !== "prompt" || promptCompletions(ev.prompt?.text ?? "").length > 0 },
  "notes-stop": { run: async (c) => (await import("./notes-stop-core-GM4TWLIV.mjs")).main(c), blocks: (_ev, [mode]) => mode !== "prompt" },
  "notes-context": { run: async (c) => (await import("./notes-context-core-Y3XIJOZC.mjs")).main(c) },
  "last-stop": { run: async (c) => (await import("./last-stop-VDU6745G.mjs")).main(c) },
  "lang-check": { run: async (c) => (await import("./lang-check-CRJJ4QUS.mjs")).main(c), blocks: (ev) => ev.lastAssistantText === null }
};
var h = (name, timeoutS, ...args) => ({ name, args, timeoutS });
var alone = (e) => ({ ...e, alone: true });
var HOOKS = {
  SessionStart: [
    { hooks: [h("bootstrap", 10), h("session-acct", 10)] },
    { matcher: "startup|resume|clear|compact", hooks: [h("session-note", 10), h("language-note", 10)] },
    { hooks: [h("config-links", 10, "session-start")] },
    { matcher: "startup|clear|compact", hooks: [alone(h("role-rules", 10)), h("project-rules", 10)] },
    { matcher: "startup|resume|clear|compact", hooks: [alone(h("project-state", 45, "session-start"))] },
    { matcher: "startup", hooks: [h("intake", 45)] }
  ],
  SubagentStart: [{ matcher: "agent-pm-kit:.*", hooks: [h("session-note", 10), alone(h("intake", 45))] }],
  SubagentStop: [{ matcher: "agent-pm-kit:.*", hooks: [h("state-note", 10)] }],
  PreCompact: [{ matcher: "manual|auto", hooks: [h("project-state", 10, "pre-compact"), h("docs-snap", 35)] }],
  UserPromptSubmit: [{ hooks: [h("language-note", 10), h("pace", 15, "prompt"), h("project-state", 10, "prompt"), h("dispatch-log", 10, "prompt"), h("notes-stop", 130, "prompt"), h("intake", 45)] }],
  PostToolUse: [
    { hooks: [h("pace", 15, "tool")] },
    { matcher: "Read|Bash|PowerShell", hooks: [h("notes-context", 130)] },
    { matcher: "Agent|mcp__t3-code__delegate_task|mcp__t3-code__task_cancel|mcp__t3-code__t3_pending_request|mcp__t3-code__t3_thread_send", hooks: [h("dispatch-log", 10, "post-tool")] },
    { matcher: "Edit|Write|MultiEdit", hooks: [h("state-note", 10)] }
  ],
  PreToolUse: [
    { matcher: "Agent|mcp__t3-code__delegate_task", hooks: [h("dispatch-log", 10, "pre-tool")] },
    { matcher: "Edit|Write|MultiEdit", hooks: [h("notes-context", 130)] }
  ],
  Stop: [{ hooks: [h("notes-stop", 130), h("last-stop", 10), h("dispatch-log", 10, "stop"), h("project-state", 10, "stop"), h("docs-snap", 35)] }, { hooks: [h("config-links", 10, "stop"), h("lang-check", 10), h("state-note", 10)] }]
};
var runHandler = (name, call) => HANDLERS[name].run(call);

export {
  HANDLERS,
  HOOKS,
  runHandler
};
//# sourceMappingURL=chunk-PR5CSL62.mjs.map
