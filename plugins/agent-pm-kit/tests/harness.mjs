// SPDX-License-Identifier: MIT
// Hook test harness: payloads as Claude Code delivers them, hooks run as separate node processes; HOME/USERPROFILE point at a temp home, so the state root is <home>/.agent-pm-kit.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { NAME } from "../lib/paths.ts";
import { readEvent } from "../lib/platform/claude.ts";

export const SOURCE_PLUGIN = fs.realpathSync(fileURLToPath(new URL("..", import.meta.url)));
export const PLUGIN = fs.realpathSync(process.env.AGENT_PM_KIT_TEST_ROOT ?? SOURCE_PLUGIN);
export const hook = (n) => path.join(PLUGIN, "hooks", n);
export const lib = (n) => path.join(SOURCE_PLUGIN, "lib", n); // library modules under test are imported from source
export const PLUGIN_VERSION = JSON.parse(fs.readFileSync(path.join(PLUGIN, ".claude-plugin", "plugin.json"), "utf8")).version;
export const SID = "0e69b4ff-1111-4222-8333-444455556666";
const isHookEntry = (file) => /\/(?:hooks|skills\/project-docs\/hooks)\/[^/]+\.mjs$/i.test(path.resolve(file).replaceAll("\\", "/"));

// Payload fixtures: keys as a real SessionStart delivered them (Claude Code 2.1.332); Stop adds stop_hook_active.
export const startPayload = (home, source = "startup", extra = {}) => ({
  session_id: SID,
  transcript_path: path.join(home, "t.jsonl"),
  cwd: home,
  hook_event_name: "SessionStart",
  source,
  ...extra,
});
export const stopPayload = (home, extra = {}) => ({ session_id: SID, transcript_path: path.join(home, "t.jsonl"), cwd: home, hook_event_name: "Stop", stop_hook_active: false, ...extra });
export const claudeEvent = (payload) => readEvent(JSON.stringify(payload));

// Ambient variables a developer's shell may carry; each test sets what it needs through extraEnv.
export const AMBIENT = ["CLAUDE_CONFIG_DIR", "T3CODE_THREAD_ID", "CLAUDE_CODE_ENTRYPOINT", "AGENT_PM_KIT_WORKER"];

export function withHome(fn) {
  // .native: expands 8.3 names (TEMP = C:\Users\RUNNER~1 on CI) as projectRoot does; plain realpathSync keeps them -> paths compare unequal
  const home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "hooks-")));
  const env = { ...process.env, HOME: home, USERPROFILE: home };
  for (const k of AMBIENT) delete env[k];
  const state = path.join(home, "." + NAME);
  const run = (file, args = [], { input = "", extraEnv = {}, cwd, platform = "claude" } = {}) => {
    const argv = [...args];
    if (isHookEntry(file) && platform !== null && !argv.includes("--platform")) argv.push("--platform", platform);
    const r = spawnSync(process.execPath, [file, ...argv], { input: typeof input === "string" ? input : JSON.stringify(input), env: { ...env, ...extraEnv }, encoding: "utf8", cwd });
    if (r.signal) throw new Error(`${path.basename(file)} ${argv.join(" ")} ended by ${r.signal}: ${r.stderr}`); // else a crash reads as a silent hook
    return { rc: r.status, out: r.stdout, err: r.stderr };
  };
  const exec = (cmd, args = [], { input, extraEnv = {}, cwd } = {}) => {
    // any program (git, node) under the same temp home
    const r = spawnSync(cmd, args, { input, env: { ...env, ...extraEnv }, encoding: "utf8", cwd });
    return { rc: r.status, out: r.stdout, err: r.stderr };
  };
  const write = (rel, data) => {
    const f = path.join(home, rel);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, typeof data === "string" ? data : JSON.stringify(data));
    return f;
  };
  try {
    return fn({ home, state, run, exec, write });
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
}

export const rows = (f) =>
  fs
    .readFileSync(f, "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));

// Time bound of a wait in these tests = its time measured quiet x this. Ends a hang; no performance gate.
// Loaded / alone measured 2026-12-08 (20 cpus; load = other builds at --jobs 20): a whole test suite run serially 5.6x, one test of it 10.8x (185 s / 17 s). 15 = that worst ratio with headroom: a false timeout costs a CI rerun, a late one only minutes.
const LOAD_FACTOR = 15;
export const loadedMs = (quietS) => quietS * 1000 * LOAD_FACTOR;
// One detached child of bootstrap (personal or setup sync): slowest whole test ending on one, quiet 3.0 s (2026-12-08, Windows 11, 20 cpus; the child alone 0.3-0.45 s).
export const CHILD_WAIT_MS = loadedMs(3);
