import {
  WORKER,
  promptCompletions,
  role
} from "./chunk-2IGRJFAA.mjs";

// plugins/agent-pm-kit/lib/hook-handlers.ts
var always = () => true;
var HANDLERS = {
  bootstrap: { run: async (c) => (await import("./bootstrap-4FADNRZC.mjs")).main(c) },
  "session-acct": { run: async (c) => (await import("./session-acct-DLOHWGA5.mjs")).main(c) },
  "session-note": { run: async (c) => (await import("./session-note-W2RNI5RM.mjs")).main(c), blocks: always },
  "language-note": { run: async (c) => (await import("./language-note-52XA6E5B.mjs")).main(c) },
  "config-links": { run: async (c) => (await import("./config-links-IZB4W2WX.mjs")).main(c) },
  "role-rules": { run: async (c) => (await import("./role-rules-VMYGPWEQ.mjs")).main(c) },
  "project-rules": { run: async (c) => (await import("./project-rules-5TTWFCGB.mjs")).hook(c) },
  "project-state": { run: async (c) => (await import("./project-state-Z7MY2OTZ.mjs")).main(c), blocks: always },
  intake: { run: async (c) => (await import("./intake-WVX5JLD6.mjs")).main(c), blocks: (ev) => ev.event === "SubagentStart" || role(ev) === WORKER },
  "state-note": { run: async (c) => (await import("./state-note-LP4C2QI5.mjs")).main(c) },
  "docs-snap": { run: async (c) => (await import("./docs-snap-ZBGDDFBL.mjs")).main(c), blocks: always },
  pace: { run: async (c) => (await import("./pace-4G43MUT4.mjs")).main(c), blocks: async (ev, [mode]) => (await import("./pace-4G43MUT4.mjs")).measures(ev, mode) },
  "dispatch-log": { run: async (c) => (await import("./dispatch-log-GNBSVQXN.mjs")).main(c), blocks: (ev, [mode]) => mode !== "prompt" || promptCompletions(ev.prompt?.text ?? "").length > 0 },
  "notes-stop": { run: async (c) => (await import("./notes-stop-core-BPW7AIXE.mjs")).main(c), blocks: (_ev, [mode]) => mode !== "prompt" },
  "notes-context": { run: async (c) => (await import("./notes-context-core-APGBS76S.mjs")).main(c) },
  "last-stop": { run: async (c) => (await import("./last-stop-LKFWWWGV.mjs")).main(c) },
  "lang-check": { run: async (c) => (await import("./lang-check-VRASJIFB.mjs")).main(c), blocks: (ev) => ev.lastAssistantText === null }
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
//# sourceMappingURL=chunk-TTMR4RR6.mjs.map
