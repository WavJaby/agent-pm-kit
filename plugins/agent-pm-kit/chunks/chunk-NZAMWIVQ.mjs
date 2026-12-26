// plugins/agent-pm-kit/lib/brief.ts
var ROLES = ["implementer", "researcher", "designer", "reviewer", "tester"];
var ROLE_LINE = new RegExp(`^Role: (${ROLES.join("|")})[ \\t\\r]*$`, "m");
var TASK_LINE = /^Task: (?!<)(\S+)[ \t\r]*$/m;
var KIND_LINE = /^Kind: (?!<)(\S+)[ \t\r]*$/m;
var EFFORT_LINE = /^Effort: (\S+)[ \t\r]*$/m;
var NODES_LINE = /^Nodes:[ \t]*(.*)$/m;
var NODES_SEP = /[\s,]+/;
var SENDER_LINE = /^\s*\[T3 Code: the agent in T3 thread "([^"\n]*)" sent this message, not the user\.\]\r?\n/;
function parseBrief(text) {
  return {
    role: ROLE_LINE.exec(text)?.[1] ?? "implementer",
    task: TASK_LINE.exec(text)?.[1] ?? null,
    kind: KIND_LINE.exec(text)?.[1] ?? null,
    nodes: NODES_LINE.exec(text)?.[1].split(NODES_SEP).filter(Boolean) ?? [],
    effort: EFFORT_LINE.exec(text)?.[1] ?? null
  };
}
function briefText(p) {
  const input = p.tool?.input;
  return String((p.tool?.kind === "dispatch-native" ? input?.prompt : input?.task) ?? "");
}
function lookupCall(p) {
  if (p.tool?.kind !== "dispatch-native") return false;
  const type = p.tool.input?.subagent_type;
  return !ROLE_LINE.test(briefText(p)) && !(typeof type === "string" && type.startsWith("agent-pm-kit:"));
}

// plugins/agent-pm-kit/lib/platform/types.ts
var PLATFORM_NAMES = ["claude", "codex", "antigravity"];
var PLATFORM_SESSION_ENV = {
  claude: "CLAUDE_CODE_SESSION_ID",
  // set by Claude Code in the Bash tool environment
  codex: "CODEX_THREAD_ID",
  // injected by Codex into shell tool env (openai/codex codex-rs/core/src/exec_env.rs `CODEX_THREAD_ID_ENV_VAR`; matches hook `session_id: ThreadId`)
  antigravity: "ANTIGRAVITY_CONVERSATION_ID"
  // set by Antigravity in `run_command` env to the full UUIDv4 `conversationId`
};
var SESSION_ENVS = PLATFORM_NAMES.map((p) => PLATFORM_SESSION_ENV[p]);
var HOOK_EVENT_NAMES = ["SessionStart", "SubagentStart", "SubagentStop", "UserPromptSubmit", "PreToolUse", "PostToolUse", "PreCompact", "Stop"];

export {
  ROLE_LINE,
  TASK_LINE,
  KIND_LINE,
  NODES_LINE,
  NODES_SEP,
  SENDER_LINE,
  parseBrief,
  briefText,
  lookupCall,
  PLATFORM_NAMES,
  PLATFORM_SESSION_ENV,
  SESSION_ENVS,
  HOOK_EVENT_NAMES
};
//# sourceMappingURL=chunk-NZAMWIVQ.mjs.map
