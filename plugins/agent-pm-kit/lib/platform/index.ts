import { readFileSync } from "node:fs";
import path from "node:path";
import { hookError } from "../hook-errors.ts";
import * as claude from "./claude.ts";
import * as codex from "./codex.ts";
import { PLATFORM_NAMES, type DispatchedPlatform, type HookEvent, type HookOutput, type Platform, type PlatformName, type ToolKind } from "./types.ts";

const adapters: Partial<Record<PlatformName, Platform>> = { claude, codex };

export function platformAdapter(platform: PlatformName): Platform {
  return adapters[platform]!;
}

export function dispatchedPlatform(platform: PlatformName): DispatchedPlatform | null {
  const a = adapters[platform];
  if (!a || !("merge" in a) || !("startPayload" in a)) return null;
  return a as DispatchedPlatform;
}

export function readHookStdin(): string {
  return readFileSync(0, "utf8");
}

export function readHookEvent(platform: PlatformName): HookEvent {
  return adapters[platform]!.readEvent(readHookStdin());
}

export function renderHookOutput(platform: PlatformName, output: HookOutput): string {
  return adapters[platform]!.render(output);
}

export function platformTools(platform: PlatformName): Readonly<Record<ToolKind, readonly string[]>> {
  return adapters[platform]!.tools;
}

// These entries also expose CLI commands that do not receive hook config.
const CLI_MODES: Readonly<Record<string, string>> = {
  "session-note.mjs": "--worker-note",
  "config-links.mjs": "relink",
  "project-state.mjs": "pending",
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
  if (!adapters[platform]) {
    hookError(`${hook}:platform`, new Error(`${platform} hooks are not built (D2.4)`));
    process.exit(0);
  }

  argv.splice(flag, 2);
  return platform;
}
