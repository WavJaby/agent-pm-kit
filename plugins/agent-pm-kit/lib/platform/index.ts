import path from "node:path";
import { hookError } from "../hook-errors.ts";
import { PLATFORM_NAMES, type PlatformName } from "./types.ts";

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
  if (platform !== "claude") {
    hookError(`${hook}:platform`, new Error(`${platform} hooks are not built (D2.3/D2.4)`));
    process.exit(0);
  }

  argv.splice(flag, 2);
  return platform;
}
