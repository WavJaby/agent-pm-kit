export const PLATFORM_NAMES = ["claude", "codex", "antigravity", "grok"] as const;

export type PlatformName = (typeof PLATFORM_NAMES)[number];

/** Per-platform shell session env var name. */
export const PLATFORM_SESSION_ENV: Readonly<Record<PlatformName, string>> = {
  claude: "CLAUDE_CODE_SESSION_ID", // set by Claude Code in the Bash tool environment
  codex: "CODEX_THREAD_ID", // injected by Codex into shell tool env (openai/codex codex-rs/core/src/exec_env.rs `CODEX_THREAD_ID_ENV_VAR`; matches hook `session_id: ThreadId`)
  antigravity: "ANTIGRAVITY_CONVERSATION_ID", // set by Antigravity in `run_command` env to the full UUIDv4 `conversationId`
  grok: "CURSOR_CONVERSATION_ID", // set by Grok Build / Cursor SDK in the Shell tool environment
};

/** Ordered per-platform shell session env vars. */
export const SESSION_ENVS: readonly string[] = PLATFORM_NAMES.map((p) => PLATFORM_SESSION_ENV[p]);

export const HOOK_EVENT_NAMES = ["SessionStart", "SubagentStart", "SubagentStop", "UserPromptSubmit", "PreToolUse", "PostToolUse", "PreCompact", "Stop"] as const;

export type HookEventName = (typeof HOOK_EVENT_NAMES)[number];

export type ToolKind = "dispatch-native" | "dispatch-t3" | "cancel-t3" | "pending-t3" | "send-t3" | "read" | "edit";

export interface Quote {
  readonly text: string;
  readonly comment: string;
}

export interface MessageAnswer {
  readonly question: string;
  readonly answer: string;
  readonly notes?: string;
}

export interface MessageParts {
  readonly text: string;
  readonly quotes: Quote[];
  readonly answers?: MessageAnswer[];
}

export interface ManagerMessage {
  readonly key: string;
  readonly ts?: any;
  readonly text: string;
  readonly raw: string;
  readonly parts?: MessageParts;
  readonly promptId?: string;
  readonly uuid?: string;
  readonly steer: boolean;
}

export interface Notice {
  readonly key: string;
  readonly ts?: any;
}

export interface Completion {
  readonly id: string; // agent id, T3 task id, or child thread id: what the notification names
  readonly status: string;
  readonly consult?: boolean; // absent = no question
  readonly error?: string; // failed only: the run's terminal failure message
}

export interface CompactState {
  readonly queued: boolean;
  readonly boundary: { readonly stamp: any; readonly epoch: number } | null;
}

export interface OwnEditCall {
  readonly paths: readonly string[];
}

/**
 * Own edit calls since the last Manager message or worker dispatch, newest first.
 * `since`: stable key of the Manager message or dispatch that opened the stretch (unchanged while the stretch grows), or `null` when none is found in the file (including a missing file).
 */
export interface OwnEdits {
  readonly since: string | null;
  readonly calls: readonly OwnEditCall[];
}

export interface Transcript {
  readonly ref: string;
  readonly sessionKey: string;
  firstPrompt(): string | undefined;
  managerMessages(sinceTs?: string): ManagerMessage[];
  /** Stop tail: messages from byte `from` to EOF, and the next Stop offset (last complete line, or an unanswered AskUserQuestion's line). Omitted -> Stop reads the whole file. */
  managerMessagesFrom?(sinceTs: string | undefined, from: number): { messages: ManagerMessage[]; next: number };
  automatedNotices(): Notice[];
  promptMessage(sinceTs: string | undefined, prompt: HookEvent["prompt"]): ManagerMessage | undefined;
  completions(): Completion[];
  toolUseTime(useId: string | null | undefined): number | null;
  lastAssistantText(): string | undefined;
  compactState(thread: string): CompactState;
  ownEdits(cwd?: string): OwnEdits;
}

/** Prompt size of the last request of a transcript's own thread. window null: the platform records none. */
export interface ContextReading {
  readonly session: string;
  readonly model: string | null;
  readonly at: string | null;
  readonly tokens: number;
  readonly window: number | null;
  readonly readCostUsd?: number; // next request's cache read, where the price is known
}

/** Main thread now. tokens null = no usage yet. ended = the last record ends a turn; absent where the platform's reader does not tell. */
export interface MainThread {
  readonly tokens: number | null;
  readonly model: string | null;
  readonly ended?: boolean;
}

export type Compaction = readonly [at: string, trigger: string | null, before: number | null, after: number | null];

/** Where a platform keeps its sessions' transcripts on this host, and the context each holds (`context.ts` maps platform -> reader). */
export interface ContextReader {
  // usage = what a report misses when there is none, stateUsage = the same in a --state line; modelWidth = column of --active
  readonly text: { readonly transcript: string; readonly usage: string; readonly stateUsage: string; readonly modelWidth: number };
  readonly hasWindow: boolean;
  sessionOf(file: string): string; // full session id a transcript path names
  transcripts(): Promise<string[]>; // every local session's, native subagents' left out
  find(session: string): Promise<string | null>; // full session id
  measure(file: string, agent?: boolean): ContextReading | null; // agent: the file is a native subagent's own; null before the first request with usage
  main(file: string): MainThread | null;
  compactions(file: string): Compaction[]; // oldest first; [] where none are read
  lastCompaction(file: string, agent?: boolean): number | null; // epoch s, of the transcript's own thread
  // the platform groups transcripts by project: dirs of a cwd, their transcripts, one session's transcript in them
  readonly projects?: { dirs(cwd: string): string[]; files(dirs: readonly string[]): string[]; file(dirs: readonly string[], session: string): string | null };
  // native subagents have transcripts of their own: path beside the parent's (may not exist), lookup by agent id
  readonly agents?: { file(parent: string, agent: string): string; find(agent: string): string | null };
}

export interface HookEvent {
  readonly platform: PlatformName;
  readonly event: HookEventName | undefined;
  readonly sessionId: string | null;
  readonly cwd: string | null;
  readonly source: string | null;
  readonly prompt: { readonly text: string; readonly id: string | null } | null;
  // paths: host paths the call edits or reads, set by the adapter (Claude: file_path; Codex: apply_patch targets, literal shell-read operands); absent = none.
  readonly tool: { readonly name: string | null; readonly kind: ToolKind | null; readonly input: unknown; readonly response: unknown; readonly useId: string | null; readonly paths?: readonly string[] } | null;
  readonly subagent: { readonly id: string | null; readonly type: string | null; readonly transcriptRef?: string | null } | null;
  readonly stopActive: boolean;
  readonly lastAssistantText: string | null;
  readonly transcript: Transcript | null;
  readonly model: string | null;
}

/** What one hook handler gets: plain data, so it also crosses to a worker thread. args = the handler's own words (its mode). */
export interface HookCall {
  readonly platform: PlatformName;
  readonly stdin: string;
  readonly args: readonly string[];
}

/** A handler's rendered output, "" = nothing to say. delivered runs once the output is written: for state that records a notice as given (handlers of this thread only). */
export type HookResult = string | { readonly out: string; readonly delivered: () => void };

export type HookOutput =
  | { kind: "text"; text: string }
  | { kind: "context"; event: string | null | undefined; text: string }
  | { kind: "block"; reason: string }
  | { kind: "deny"; reason: string } // PreToolUse only: the tool call does not run, the model reads the reason
  | { kind: "notice"; message: string };

export interface Platform {
  readEvent(stdin: string): HookEvent;
  render(output: HookOutput): string;
  readonly tools: Readonly<Record<ToolKind, readonly string[]>>;
  readonly sessionEnv: string;
  readonly sandboxed: boolean;
  readonly workerNoteLines?: readonly string[];
  replyIsRead(env?: NodeJS.ProcessEnv): boolean;
  configDir(env?: NodeJS.ProcessEnv): string;
  ruleFiles(cwd: string, env?: NodeJS.ProcessEnv): { user: string; project: readonly string[] };
  transcriptAt(ref: string): Transcript;
  // True when `error`, a worker's whole terminal failure message, says the account's plan ended, its payment is due or its credit is gone. Never for a limit, an overload or a login failure: those recover or need another fix.
  // Absent = the platform has no message that says so.
  billingError?(error: string): boolean;
  // session-acct row of a SessionStart: acct = the budget key quota readers use, cfg = config dir's basename. Absent = Claude's CLAUDE_CONFIG_DIR login (lib/session-acct.ts).
  sessionAccount?(ev: HookEvent): { acct: string; cfg: string };
  // the platform cuts one hook process's context text at a limit that a single full note nearly fills: handlers marked `alone` (lib/hook-handlers.ts) get a process of their own
  readonly capsJoinedText?: boolean;
  // no file of the platform's own carries private project rules: lib/project-rules.ts injects them at SessionStart
  readonly projectRulesByHook?: boolean;
  // platform PreToolUse has no context field: move edit-only PreToolUse groups to PostToolUse
  readonly editHooksAtPostToolUse?: boolean;
  // every session on this platform is a worker for hooks (sticky.role)
  readonly alwaysWorker?: boolean;
  // no rule file is written for this platform: role-rules carries shared rules beside the role's own
  readonly sharedRulesByHook?: boolean;
  // replaces NOTE_MAX for session-start rule/note budgets (role-rules, project-rules, session-note)
  readonly sessionNoteMax?: number;
  // prompt hook context does not reach the model: hook-run holds it per session and delivers it with PostToolUse results within this character limit per call
  readonly holdPromptMaxChars?: number;
  // map platform event + payload to core HookEventName(s) to run in order ([] = known no-op, null = unknown event)
  eventOf(platformEvent: string, payload: Record<string, unknown>): readonly MappedHookEvent[] | null;
  // handler outputs, in handler order -> the one output of the event
  merge(outputs: string[], event: HookEventName, payload?: Record<string, unknown>): string;
}

export interface MappedHookEvent {
  readonly event: HookEventName;
  readonly payload: Record<string, unknown>;
}
