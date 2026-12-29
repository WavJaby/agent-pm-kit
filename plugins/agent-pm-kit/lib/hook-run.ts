// SPDX-License-Identifier: MIT
// Hook dispatcher of every platform: one process per event. Selects the event's entries from HOOKS, translates tool matchers via ToolKind, runs the handlers together, each under its own guard and time limit, and joins their outputs through the platform adapter.
import { hookError, setHookCwd } from "./hook-errors.ts";
import { HANDLERS, HOOKS, runHandler, type Handler, type HandlerName, type HookEntry, type HookGroup } from "./hook-handlers.ts";
import { callEvent, platformAdapter, platformOf, platformTools, readHookStdin } from "./platform/index.ts";
import type { HookCall, HookEvent, HookEventName, HookResult, MappedHookEvent, Platform, PlatformName, ToolKind } from "./platform/types.ts";
import { runInWorker } from "./run-tool-core.ts";

export interface SelectedEntry extends HookEntry {
  readonly stdin: string;
}

/** What starts a handler; the tests pass their own. */
export type Runner = (entry: SelectedEntry, platform: PlatformName) => Promise<HookResult>;

const TOOL_EVENTS: ReadonlySet<HookEventName> = new Set(["PreToolUse", "PostToolUse"]);

/**
 * Translate a tool matcher of HOOKS (Claude tool names separated by `|`) via sourceTools -> ToolKind -> targetTools.
 * Kinds the target platform lacks are dropped; an empty result means the group has no matching tools on that platform.
 */
export function translateToolMatcher(matcher: string, targetTools: Readonly<Record<ToolKind, readonly string[]>>, sourceTools: Readonly<Record<ToolKind, readonly string[]>> = platformTools("claude")): string[] {
  const nameToKind = new Map<string, ToolKind>();
  for (const [kind, names] of Object.entries(sourceTools) as [ToolKind, readonly string[]][]) {
    for (const name of names) nameToKind.set(name, kind);
  }
  const out: string[] = [];
  const seen = new Set<string>();
  for (const token of matcher.split("|")) {
    const kind = nameToKind.get(token);
    if (!kind) continue;
    for (const target of targetTools[kind]) {
      if (!seen.has(target)) {
        seen.add(target);
        out.push(target);
      }
    }
  }
  return out;
}

function isEditOnlyMatcher(matcher: string | undefined, sourceTools: Readonly<Record<ToolKind, readonly string[]>> = platformTools("claude")): boolean {
  if (!matcher) return false;
  const nameToKind = new Map<string, ToolKind>();
  for (const [kind, names] of Object.entries(sourceTools) as [ToolKind, readonly string[]][]) {
    for (const name of names) nameToKind.set(name, kind);
  }
  const tokens = matcher.split("|").filter(Boolean);
  return tokens.length > 0 && tokens.every((t) => nameToKind.get(t) === "edit");
}

function eventGroups(event: HookEventName, moveEditToPost: boolean): HookGroup[] {
  const own = HOOKS[event];
  if (!moveEditToPost) return [...own];
  if (event === "PreToolUse") return own.filter((g) => !isEditOnlyMatcher(g.matcher));
  if (event === "PostToolUse") return [...own, ...HOOKS.PreToolUse.filter((g) => isEditOnlyMatcher(g.matcher))];
  return [...own];
}

function matchesGroup(event: HookEventName, group: HookGroup, ev: HookEvent, payload: Record<string, unknown>, targetTools: Readonly<Record<ToolKind, readonly string[]>>): boolean {
  if (!group.matcher) return true;
  if (TOOL_EVENTS.has(event)) {
    const translated = translateToolMatcher(group.matcher, targetTools);
    return translated.length > 0 && ev.tool?.name != null && translated.includes(ev.tool.name);
  }
  if (event === "SessionStart") {
    return ev.source != null && new RegExp(`^(?:${group.matcher})$`).test(ev.source);
  }
  if (event === "PreCompact") {
    const trigger = typeof payload.trigger === "string" ? payload.trigger : ev.source;
    return trigger == null || new RegExp(`^(?:${group.matcher})$`).test(trigger);
  }
  if (event === "SubagentStart" || event === "SubagentStop") {
    return ev.subagent?.type != null && new RegExp(`^(?:${group.matcher})$`).test(ev.subagent.type);
  }
  return true;
}

/**
 * Entries of the mapped events in HOOKS order. Several mapped events (Codex's first prompt runs the deferred SessionStart too) -> an entry with the same name and arguments runs once, at its first event.
 * Where the platform caps the joined text, `only` = one `alone` entry by name, none = every other entry.
 */
export function selectEntries(mapped: readonly MappedHookEvent[], rawPayload: Record<string, unknown>, rawStdin: string, adapter: Platform, only?: string): SelectedEntry[] {
  const selected: SelectedEntry[] = [];
  const seen = new Set<string>();
  for (const step of mapped) {
    const stdin = step.payload === rawPayload ? rawStdin : JSON.stringify(step.payload);
    const ev = adapter.readEvent(stdin);
    for (const group of eventGroups(step.event, Boolean(adapter.editHooksAtPostToolUse))) {
      if (!matchesGroup(step.event, group, ev, step.payload, adapter.tools)) continue;
      for (const entry of group.hooks) {
        if (adapter.capsJoinedText && (only === undefined ? entry.alone : entry.name !== only)) continue;
        const key = JSON.stringify([entry.name, ...entry.args]);
        if (seen.has(key)) continue;
        seen.add(key);
        selected.push({ ...entry, stdin });
      }
    }
  }
  return selected;
}

const labelOf = (e: HookEntry): string => [e.name, ...e.args].join(" ");

/** A call that `blocks` in a worker thread, the others here. */
const startHandler: Runner = async (entry, platform) => {
  const call: HookCall = { platform, stdin: entry.stdin, args: entry.args };
  const handler: Handler = HANDLERS[entry.name];
  if (!(await handler.blocks?.(callEvent(call), call.args))) return runHandler(entry.name, call);
  const r = await runInWorker<HookResult>("lib/hook-handlers.ts", "runHandler", [entry.name, call], entry.timeoutS * 1000);
  if (r.ok) return r.value;
  throw new Error(r.failure === "timeout" ? timedOut(entry) : r.error);
};

const timedOut = (e: HookEntry): string => `timed out after ${e.timeoutS}s`;

/** One entry under its time limit. Never rejects: a failure or a timeout is one hook-errors row and "". */
export function runEntry(entry: SelectedEntry, platform: PlatformName, start: Runner = startHandler): Promise<HookResult> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (out: HookResult, error?: string): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error !== undefined) hookError("hook-run", new Error(`${labelOf(entry)}: ${error}`));
      resolve(out);
    };
    const timer = setTimeout(() => finish("", timedOut(entry)), entry.timeoutS * 1000);
    Promise.resolve()
      .then(() => start(entry, platform))
      .then(
        (out) => finish(out),
        (e) => finish("", String((e as Error)?.message ?? e)),
      );
  });
}

/** Runs the entries together -> their outputs in entry order, joined by the platform, and what to do once that is written. */
export async function runEntries(entries: readonly SelectedEntry[], platform: PlatformName, final: MappedHookEvent, start?: Runner): Promise<{ out: string; delivered: () => void }> {
  const results = await Promise.all(entries.map((e) => runEntry(e, platform, start)));
  const outs = results.map((r) => (typeof r === "string" ? r : r.out));
  // Always through merge with the payload: Antigravity's overwriteResult must carry payload.result, also for one entry.
  return {
    out: platformAdapter(platform).merge(outs, final.event, final.payload),
    delivered: () => {
      for (const r of results) if (typeof r !== "string") r.delivered();
    },
  };
}

/** Writes, then marks as delivered, then ends the process: a handler past its limit may still hold a timer or a socket. */
function finishProcess(out: string, delivered: () => void): void {
  const end = (): void => {
    delivered();
    process.exit(0);
  };
  if (out) process.stdout.write(out, end);
  else end();
}

function parsePayloadObject(stdin: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(stdin || "{}");
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new SyntaxError("Expected a JSON object for hook input");
  }
  return parsed as Record<string, unknown>;
}

/** Entry body of hooks/run.mjs: `<PlatformEvent> [<alone entry>]` in argv (platformOf removed `--platform <name>`), the platform's hook JSON on stdin. */
export async function main(platform: PlatformName, argv: string[] = []): Promise<void> {
  setHookCwd(undefined);
  try {
    const [platformEvent, only] = argv;
    if (!platformEvent) throw new Error("missing hook event");
    const adapter = platformAdapter(platform);
    const rawStdin = readHookStdin();
    const rawPayload = parsePayloadObject(rawStdin);
    if (typeof rawPayload.cwd === "string" && rawPayload.cwd) setHookCwd(rawPayload.cwd);
    const mapped = adapter.eventOf(platformEvent, rawPayload);
    if (mapped === null) throw new Error(`unknown hook event ${platformEvent}`);
    if (mapped.length === 0) return;
    const entries = selectEntries(mapped, rawPayload, rawStdin, adapter, only);
    if (entries.length === 0) return;
    const { out, delivered } = await runEntries(entries, platform, mapped[mapped.length - 1]!);
    finishProcess(out, delivered);
  } catch (e) {
    hookError("hook-run", e);
  }
}

/** Entry body of the one-handler files hooks/<name>.mjs: that handler in this process, its output unjoined; argv = process.argv. */
export async function single(name: HandlerName, argv: string[]): Promise<void> {
  try {
    const r = await runHandler(name, { platform: platformOf(argv), stdin: readHookStdin(), args: argv.slice(2) });
    if (typeof r === "string") process.stdout.write(r);
    else process.stdout.write(r.out, r.delivered);
  } catch (e) {
    hookError(name, e);
  }
}
