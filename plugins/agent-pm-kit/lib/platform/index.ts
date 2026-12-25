import { closeSync, openSync, readFileSync, readSync } from "node:fs";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";
import { hookError } from "../hook-errors.ts";
import * as antigravity from "./antigravity.ts";
import * as claude from "./claude.ts";
import * as codex from "./codex.ts";
import { stripWinLongPrefix } from "./codex-transcript.ts";
import { PLATFORM_NAMES, SESSION_ENVS, type DispatchedPlatform, type HookEvent, type HookOutput, type Platform, type PlatformName, type ToolKind } from "./types.ts";

const adapters: Record<PlatformName, Platform> = { claude, codex, antigravity };

export { SESSION_ENVS };

/** Caller's own full session id from the first non-empty `SESSION_ENVS` var, or null when all are unset. */
export function ownSession(env: NodeJS.ProcessEnv = process.env): string | null {
  for (const key of SESSION_ENVS) {
    const value = env[key];
    if (value) return value;
  }
  return null;
}

export function platformAdapter(platform: PlatformName): Platform {
  return adapters[platform]!;
}

/** Platform.billingError of any platform: a dispatch without a routing row does not say which one its worker ran on, and each platform's messages are its own. */
export const isBillingError = (error: string | null | undefined): boolean => Boolean(error) && PLATFORM_NAMES.some((p) => adapters[p].billingError?.(error!) === true);

export function dispatchedPlatform(platform: PlatformName): DispatchedPlatform | null {
  const a = adapters[platform];
  if (!a || !("merge" in a) || !("eventOf" in a)) return null;
  return a as DispatchedPlatform;
}

/** strict: bytes that are not UTF-8 throw instead of reading as U+FFFD. */
export function readHookStdin(strict = false): string {
  return new TextDecoder("utf-8", { fatal: strict, ignoreBOM: !strict }).decode(readFileSync(0));
}

export function readHookEvent(platform: PlatformName): HookEvent {
  return adapters[platform]!.readEvent(readHookStdin());
}

export function renderHookOutput(platform: PlatformName, output: HookOutput): string {
  return adapters[platform]!.render(output);
}

const AGY_RECORD_TYPES = new Set(["USER_INPUT", "PLANNER_RESPONSE", "GENERIC", "SYSTEM_MESSAGE", "ERROR_MESSAGE"]);
const CODEX_RECORD_TYPES = new Set(["session_meta", "turn_context", "event_msg", "response_item", "compacted"]);
const CLAUDE_RECORD_TYPES = new Set(["user", "assistant", "system", "attachment", "progress", "summary", "file-history-snapshot"]);
const DETECT_CHUNK_BYTES = 1 << 16;

function platformFromRecord(o: Record<string, unknown>): PlatformName | null {
  const t = typeof o.type === "string" ? o.type : "";
  if (typeof o.step_index === "number" || AGY_RECORD_TYPES.has(t)) return "antigravity";
  if (CODEX_RECORD_TYPES.has(t)) return "codex";
  if (CLAUDE_RECORD_TYPES.has(t) || "message" in o || "promptId" in o || "uuid" in o) return "claude";
  return null;
}

function platformFromPath(ref: string): PlatformName {
  const norm = stripWinLongPrefix(ref).replaceAll("\\", "/");
  const base = path.posix.basename(norm);
  if (base.startsWith("rollout-")) return "codex";
  if (base === "transcript_full.jsonl" || base === "transcript.jsonl" || /\/brain\/[^/]+\/\.system_generated\/logs\/[^/]+$/.test(norm)) return "antigravity";
  return "claude";
}

/** Pick transcript platform by the first recognizable JSONL record's keys, falling back to the path shape when empty or missing. */
export function transcriptPlatform(ref: string): PlatformName {
  const clean = stripWinLongPrefix(ref);
  let fd: number;
  try { fd = openSync(clean, "r"); } catch { return platformFromPath(clean); }
  try {
    const buf = Buffer.alloc(DETECT_CHUNK_BYTES);
    const dec = new StringDecoder("utf8");
    let rest = "";
    for (;;) {
      const n = readSync(fd, buf, 0, buf.length, null);
      rest += n ? dec.write(buf.subarray(0, n)) : "\n";
      const lines = rest.split("\n");
      rest = lines.pop() as string;
      for (const l of lines) {
        const trimmed = l.trim();
        if (!trimmed) continue;
        let parsed: unknown;
        try { parsed = JSON.parse(trimmed); } catch { continue; }
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          const hit = platformFromRecord(parsed as Record<string, unknown>);
          if (hit) return hit;
        }
      }
      if (!n) return platformFromPath(clean);
    }
  } finally { closeSync(fd); }
}

export function platformTools(platform: PlatformName): Readonly<Record<ToolKind, readonly string[]>> {
  return adapters[platform]!.tools;
}

// These entries also expose CLI commands that do not receive hook config.
const CLI_MODES: Readonly<Record<string, string>> = {
  "config-links.mjs": "relink",
  "notes-stop.mjs": "--code-files",
};

export function platformOf(argv: string[]): PlatformName {
  const entry = path.basename(argv[1] ?? "");
  const cliMode = CLI_MODES[entry];
  if (cliMode !== undefined && argv[2] === cliMode) return "claude";

  const flag = argv.indexOf("--platform", 2);
  const value = flag < 0 ? undefined : argv[flag + 1];
  const hook = entry.replace(/\.mjs$/, "") || "hook";
  if (!PLATFORM_NAMES.includes(value as PlatformName)) {
    hookError(`${hook}:platform`, new Error(value === undefined ? "missing --platform <name>" : `unknown platform ${value}`));
    process.exit(0);
  }

  const platform = value as PlatformName;
  argv.splice(flag, 2);
  return platform;
}
