// SPDX-License-Identifier: MIT
// Platform hook dispatcher (S2 H1): selects an event's entries from hooks/hooks.json, translates tool matchers via ToolKind, handles startup deferral to first prompt, runs entries in parallel with per-entry timeouts, and merges outputs via the platform adapter.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { hookError } from "./hook-errors.ts";
import { dispatchedPlatform, platformTools, readHookStdin } from "./platform/index.ts";
import { type DispatchedPlatform, type HookEvent, type HookEventName, type MappedHookEvent, type PlatformName, type ToolKind } from "./platform/types.ts";
import { pluginRoot } from "./plugin-root.ts";

export interface HookCommand {
  readonly type: string;
  readonly command: string;
  readonly args: readonly string[];
  readonly timeout?: number;
}

export interface HookGroup {
  readonly matcher?: string;
  readonly hooks: readonly HookCommand[];
}

export interface HooksConfig {
  readonly hooks: Readonly<Record<string, readonly HookGroup[]>>;
}

export interface RunnableEntry {
  readonly key: string;
  readonly label: string;
  readonly command: string;
  readonly args: readonly string[];
  readonly stdin: string;
  readonly timeoutMs: number | undefined;
}

const ROOT_TOKEN = "${CLAUDE_PLUGIN_ROOT}/";
const TOOL_EVENTS: ReadonlySet<HookEventName> = new Set(["PreToolUse", "PostToolUse"]);

/** Read and parse hooks/hooks.json under plugin root. */
export function loadHooksConfig(root: string): HooksConfig {
  return JSON.parse(fs.readFileSync(path.join(root, "hooks", "hooks.json"), "utf8")) as HooksConfig;
}

/**
 * Translate a hooks.json tool matcher (Claude tool names separated by `|`) via sourceTools -> ToolKind -> targetTools.
 * Kinds the target platform lacks are dropped; an empty result means the group has no matching tools on that platform.
 */
export function translateToolMatcher(
  matcher: string,
  targetTools: Readonly<Record<ToolKind, readonly string[]>>,
  sourceTools: Readonly<Record<ToolKind, readonly string[]>> = platformTools("claude"),
): string[] {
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

function eventGroups(config: HooksConfig, event: HookEventName, moveEditToPost: boolean): HookGroup[] {
  const own = config.hooks[event] ?? [];
  if (!moveEditToPost) return [...own];
  if (event === "PreToolUse") return own.filter((g) => !isEditOnlyMatcher(g.matcher));
  if (event === "PostToolUse") return [...own, ...(config.hooks.PreToolUse ?? []).filter((g) => isEditOnlyMatcher(g.matcher))];
  return [...own];
}

/**
 * Return the per-event hooks.json entries applicable to `platform`, dropping tool-event groups whose matcher translates to no tool names on `platform` and relocating edit-only PreToolUse groups to PostToolUse when `editHooksAtPostToolUse` is set.
 */
export function platformEntries(config: HooksConfig, platform: PlatformName): Record<string, HookCommand[]> {
  const targetTools = platformTools(platform);
  const moveEditToPost = Boolean(dispatchedPlatform(platform)?.editHooksAtPostToolUse);
  const result: Record<string, HookCommand[]> = {};
  for (const event of Object.keys(config.hooks)) {
    const kept: HookCommand[] = [];
    for (const group of eventGroups(config, event as HookEventName, moveEditToPost)) {
      if (TOOL_EVENTS.has(event as HookEventName) && group.matcher) {
        if (translateToolMatcher(group.matcher, targetTools).length === 0) continue;
      }
      kept.push(...group.hooks);
    }
    result[event] = kept;
  }
  return result;
}

/**
 * Outer wall-clock bound (seconds) derived from hooks.json: entries run in parallel, each bounded by its own timeout, so the dispatcher's outer bound is the maximum entry timeout in hooks.json (0 when none set).
 */
export function outerTimeoutSec(config: HooksConfig): number {
  let max = 0;
  for (const groups of Object.values(config.hooks)) {
    for (const group of groups) {
      for (const h of group.hooks) {
        if (typeof h.timeout === "number" && h.timeout > max) max = h.timeout;
      }
    }
  }
  return max;
}

function matchesGroup(
  event: HookEventName,
  group: HookGroup,
  ev: HookEvent,
  payload: Record<string, unknown>,
  targetTools: Readonly<Record<ToolKind, readonly string[]>>,
): boolean {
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

function materializeEntry(entry: HookCommand, platform: PlatformName, root: string, stdin: string): RunnableEntry {
  const command = entry.command === "node" ? process.execPath : entry.command;
  const args = entry.args.map((arg) => (arg.startsWith(ROOT_TOKEN) ? path.join(root, arg.slice(ROOT_TOKEN.length)) : arg));
  const flag = args.indexOf("--platform");
  if (flag >= 0 && flag + 1 < args.length) args[flag + 1] = platform;
  else args.push("--platform", platform);
  const timeoutMs = typeof entry.timeout === "number" && entry.timeout > 0 ? entry.timeout * 1000 : undefined;
  return {
    key: JSON.stringify([command, ...args]),
    label: path.basename(args[0] ?? command),
    command,
    args,
    stdin,
    timeoutMs,
  };
}

function selectMappedEntries(
  config: HooksConfig,
  mapped: readonly MappedHookEvent[],
  rawPayload: Record<string, unknown>,
  rawStdin: string,
  adapter: DispatchedPlatform,
  platform: PlatformName,
  root: string,
): RunnableEntry[] {
  const selected: RunnableEntry[] = [];
  const seen = new Set<string>();
  const dedup = mapped.length > 1;
  const moveEditToPost = Boolean(adapter.editHooksAtPostToolUse);
  for (const step of mapped) {
    const stepStdin = step.payload === rawPayload ? rawStdin : JSON.stringify(step.payload);
    const evObj = adapter.readEvent(stepStdin);
    for (const group of eventGroups(config, step.event, moveEditToPost)) {
      if (!matchesGroup(step.event, group, evObj, step.payload, adapter.tools)) continue;
      for (const h of group.hooks) {
        const runnable = materializeEntry(h, platform, root, stepStdin);
        if (dedup && seen.has(runnable.key)) continue;
        seen.add(runnable.key);
        selected.push(runnable);
      }
    }
  }
  return selected;
}

/**
 * Select and materialize runnable entries for `platformEvent` in hooks.json order via `adapter.eventOf`.
 * Multi-event mappings (e.g. Codex first prompt prepending deferred SessionStart(startup)) dedupe by entry+args; platforms with `editHooksAtPostToolUse` run edit-only PreToolUse groups at PostToolUse.
 */
export function selectEntries(
  config: HooksConfig,
  platformEvent: string,
  payload: Record<string, unknown>,
  rawStdin: string,
  adapter: DispatchedPlatform,
  platform: PlatformName,
  root: string,
): RunnableEntry[] {
  const mapped = adapter.eventOf(platformEvent, payload);
  if (!mapped || mapped.length === 0) return [];
  return selectMappedEntries(config, mapped, payload, rawStdin, adapter, platform, root);
}

/** Spawn one hook entry, enforcing its hooks.json timeout. Never throws; failures log via hookError and return "". */
export function runEntry(entry: RunnableEntry): Promise<string> {
  return new Promise((resolve) => {
    let settled = false;
    let stdout = "";
    let stderr = "";
    let timer: ReturnType<typeof setTimeout> | undefined;

    const finish = (out: string): void => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      resolve(out);
    };

    const child = spawn(entry.command, entry.args, { stdio: ["pipe", "pipe", "pipe"] });
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => { stdout += chunk; });
    child.stderr.on("data", (chunk: string) => { stderr += chunk; });
    child.stdin.on("error", () => {}); // child may exit before reading stdin

    if (entry.timeoutMs !== undefined) {
      timer = setTimeout(() => {
        if (settled) return;
        hookError("hook-run", new Error(`${entry.label} timed out after ${entry.timeoutMs! / 1000}s`));
        try { child.kill(); } catch {}
        child.stdout.destroy();
        child.stderr.destroy();
        child.unref();
        finish("");
      }, entry.timeoutMs);
    }

    child.on("error", (err) => {
      hookError("hook-run", new Error(`${entry.label}: ${err.message}`));
      finish("");
    });

    child.on("close", (code, signal) => {
      if (settled) return;
      if (stderr) process.stderr.write(stderr);
      if (code !== 0) {
        hookError("hook-run", new Error(`${entry.label} exited ${code ?? signal}`));
        finish("");
        return;
      }
      finish(stdout);
    });

    child.stdin.end(entry.stdin);
  });
}

function parsePayloadObject(stdin: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(stdin || "{}");
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new SyntaxError("Expected a JSON object for hook input");
  }
  return parsed as Record<string, unknown>;
}

/** CLI entry point for hooks/run.mjs: `<PlatformEvent>` in argv (after platformOf removes `--platform <name>`), raw hook JSON on stdin. */
export async function main(entryUrl: string, platform: PlatformName, argv: string[] = []): Promise<void> {
  try {
    const platformEvent = argv[0];
    if (!platformEvent) {
      hookError("hook-run", new Error("missing hook event"));
      return;
    }
    const adapter = dispatchedPlatform(platform);
    if (!adapter) {
      hookError("hook-run", new Error(`${platform} does not use the hook dispatcher`));
      return;
    }

    const rawStdin = readHookStdin();
    const rawPayload = parsePayloadObject(rawStdin);
    const mapped = adapter.eventOf(platformEvent, rawPayload);
    if (mapped === null) {
      hookError("hook-run", new Error(`unknown hook event ${platformEvent}`));
      return;
    }
    if (mapped.length === 0) return;

    const root = pluginRoot(entryUrl);
    const config = loadHooksConfig(root);
    const entries = selectMappedEntries(config, mapped, rawPayload, rawStdin, adapter, platform, root);
    if (entries.length === 0) return;

    const outputs = await Promise.all(entries.map(runEntry));
    const final = mapped[mapped.length - 1]!;
    // Always route through adapter.merge with payload (including single-hook PostToolUse, so Antigravity overwriteResult preserves payload.result).
    const merged = adapter.merge(outputs, final.event, final.payload);
    if (merged) process.stdout.write(merged);
  } catch (e) {
    hookError("hook-run", e);
  }
}
