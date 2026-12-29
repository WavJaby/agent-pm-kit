// SPDX-License-Identifier: MIT
// What runs at each hook event, on every platform: lib/hook-run.ts selects from HOOKS and runs the handlers in one process. hooks/hooks.json only starts that process for Claude Code.
// Matchers name Claude tools; hook-run translates them per platform. Order = order of the joined output.
import { setHookCwd } from "./hook-errors.ts";
import { promptCompletions } from "./platform/claude-transcript.ts";
import { WORKER, role } from "./sticky.ts";
import type { HookCall, HookEvent, HookEventName, HookResult } from "./platform/types.ts";

export interface Handler {
  readonly run: (call: HookCall) => Promise<HookResult>;
  // true: this call may hold its thread (synchronous git or another child process, a lock wait, a whole transcript read) -> a worker thread, where its time limit can end it.
  // A worker costs a thread start and a second module load, so a call that ends after a few small file reads says so and stays in the main thread. Absent = small file reads and writes only.
  readonly blocks?: (ev: HookEvent, args: readonly string[]) => boolean | Promise<boolean>;
}

const always = (): boolean => true;

export const HANDLERS = {
  bootstrap: { run: async (c) => (await import("./bootstrap.ts")).main(c) },
  "session-acct": { run: async (c) => (await import("./session-acct.ts")).main(c) },
  "session-note": { run: async (c) => (await import("./session-note.ts")).main(c), blocks: always },
  "language-note": { run: async (c) => (await import("./language-note.ts")).main(c) },
  "config-links": { run: async (c) => (await import("./config-links.ts")).main(c) },
  "role-rules": { run: async (c) => (await import("./role-rules.ts")).main(c) },
  "project-rules": { run: async (c) => (await import("./project-rules.ts")).hook(c) },
  "project-state": { run: async (c) => (await import("./project-state.ts")).main(c), blocks: always },
  intake: { run: async (c) => (await import("./intake.ts")).main(c), blocks: (ev) => ev.event === "SubagentStart" || role(ev) === WORKER },
  "state-note": { run: async (c) => (await import("./state-note.ts")).main(c) },
  "docs-snap": { run: async (c) => (await import("./docs-snap.ts")).main(c), blocks: always },
  pace: { run: async (c) => (await import("./pace.ts")).main(c), blocks: async (ev, [mode]) => (await import("./pace.ts")).measures(ev, mode!) },
  "dispatch-log": { run: async (c) => (await import("./dispatch-log.ts")).main(c), blocks: (ev, [mode]) => mode !== "prompt" || promptCompletions(ev.prompt?.text ?? "").length > 0 },
  "notes-stop": { run: async (c) => (await import("../skills/project-docs/hooks/notes-stop-core.ts")).main(c), blocks: (_ev, [mode]) => mode !== "prompt" },
  "notes-context": { run: async (c) => (await import("../skills/project-docs/hooks/notes-context-core.ts")).main(c) },
  "last-stop": { run: async (c) => (await import("./last-stop.ts")).main(c) },
  "lang-check": { run: async (c) => (await import("./lang-check.ts")).main(c), blocks: (ev) => ev.lastAssistantText === null },
} satisfies Record<string, Handler>;

export type HandlerName = keyof typeof HANDLERS;

export interface HookEntry {
  readonly name: HandlerName;
  readonly args: readonly string[];
  readonly timeoutS: number;
  // its text alone may fill the platform's limit for one process (Platform.capsJoinedText)
  readonly alone?: true;
}

export interface HookGroup {
  readonly matcher?: string;
  readonly hooks: readonly HookEntry[];
}

const h = (name: HandlerName, timeoutS: number, ...args: string[]): HookEntry => ({ name, args, timeoutS });
const alone = (e: HookEntry): HookEntry => ({ ...e, alone: true });

export const HOOKS: Readonly<Record<HookEventName, readonly HookGroup[]>> = {
  SessionStart: [
    { hooks: [h("bootstrap", 10), h("session-acct", 10)] },
    { matcher: "startup|resume|clear|compact", hooks: [h("session-note", 10), h("language-note", 10)] },
    { hooks: [h("config-links", 10, "session-start")] },
    { matcher: "startup|clear|compact", hooks: [alone(h("role-rules", 10)), h("project-rules", 10)] },
    { matcher: "startup|resume|clear|compact", hooks: [alone(h("project-state", 45, "session-start"))] },
    { matcher: "startup", hooks: [h("intake", 45)] },
  ],
  SubagentStart: [{ matcher: "agent-pm-kit:.*", hooks: [h("session-note", 10), alone(h("intake", 45))] }],
  SubagentStop: [{ matcher: "agent-pm-kit:.*", hooks: [h("state-note", 10)] }],
  PreCompact: [{ matcher: "manual|auto", hooks: [h("project-state", 10, "pre-compact"), h("docs-snap", 35)] }],
  UserPromptSubmit: [{ hooks: [h("language-note", 10), h("pace", 15, "prompt"), h("project-state", 10, "prompt"), h("dispatch-log", 10, "prompt"), h("notes-stop", 130, "prompt"), h("intake", 45)] }],
  PostToolUse: [
    { hooks: [h("pace", 15, "tool")] },
    { matcher: "Read|Bash|PowerShell", hooks: [h("notes-context", 130)] },
    { matcher: "Agent|mcp__t3-code__delegate_task|mcp__t3-code__task_cancel|mcp__t3-code__t3_pending_request|mcp__t3-code__t3_thread_send", hooks: [h("dispatch-log", 10, "post-tool")] },
    { matcher: "Edit|Write|MultiEdit", hooks: [h("state-note", 10)] },
  ],
  PreToolUse: [
    { matcher: "Agent|mcp__t3-code__delegate_task", hooks: [h("dispatch-log", 10, "pre-tool")] },
    { matcher: "Edit|Write|MultiEdit", hooks: [h("notes-context", 130)] },
  ],
  Stop: [{ hooks: [h("notes-stop", 130), h("last-stop", 10), h("dispatch-log", 10, "stop"), h("project-state", 10, "stop"), h("docs-snap", 35)] }, { hooks: [h("config-links", 10, "stop"), h("lang-check", 10), h("state-note", 10)] }],
};

function payloadCwd(stdin: string): string | undefined {
  try {
    const o = JSON.parse(stdin || "{}") as { cwd?: unknown } | null;
    return typeof o?.cwd === "string" && o.cwd ? o.cwd : undefined;
  } catch {
    return undefined;
  }
}

/** Worker-thread side of a handler call that `blocks` (hook-run.ts names it by path). */
export const runHandler = (name: HandlerName, call: HookCall): Promise<HookResult> => {
  setHookCwd(payloadCwd(call.stdin));
  return HANDLERS[name].run(call);
};
