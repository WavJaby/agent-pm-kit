// SPDX-License-Identifier: MIT
// The one way node starts a Python tool: `uv run`, so PEP 723 headers carry each tool's dependencies. No fallback runner: setup checks uv.
// uv = <state>/tools.json "uv" while that file exists (scheduled jobs start with a minimal PATH), else PATH lookup: same rule as scripts/_paths.tool().
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { stateRoot } from "./paths.mjs";

/** Stored path while it is a file (a reinstall or a moved uv leaves a stale record), else "uv" for PATH. */
export function uv() {
  try {
    const u = JSON.parse(fs.readFileSync(path.join(stateRoot(), "tools.json"), "utf8")).uv;
    if (typeof u === "string" && u && fs.statSync(u).isFile()) return u;
  } catch { }
  return "uv";
}

/** argv for one tool run; callers that need several tools at once spawn these themselves (async). */
export const toolArgv = (script, args = []) => [uv(), "run", "--no-project", "--quiet", script, ...args];

/** Synchronous run; opts go to spawnSync. */
export function runTool(script, args = [], opts = {}) {
  const [cmd, ...rest] = toolArgv(script, args);
  return spawnSync(cmd, rest, opts);
}
