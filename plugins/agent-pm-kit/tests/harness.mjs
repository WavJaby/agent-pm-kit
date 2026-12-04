// SPDX-License-Identifier: MIT
// Hook test harness: payloads as Claude Code delivers them, hooks run as separate node processes; HOME/USERPROFILE point at a temp home, so the state root is <home>/.agent-pm-kit.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { NAME } from "../lib/paths.mjs";

export const PLUGIN = fs.realpathSync(fileURLToPath(new URL("..", import.meta.url)));
export const hook = (n) => path.join(PLUGIN, "hooks", n);
export const SID = "0e69b4ff-1111-4222-8333-444455556666";

// Payload fixtures: keys as a real SessionStart delivered them (Claude Code 2.1.332); Stop adds stop_hook_active.
export const startPayload = (home, source = "startup", extra = {}) => ({
  session_id: SID, transcript_path: path.join(home, "t.jsonl"), cwd: home, hook_event_name: "SessionStart", source, ...extra,
});
export const stopPayload = (home, extra = {}) => ({ session_id: SID, transcript_path: path.join(home, "t.jsonl"), cwd: home, hook_event_name: "Stop", stop_hook_active: false, ...extra });

// Ambient variables a developer's shell may carry; each test sets what it needs through extraEnv.
const AMBIENT = ["CLAUDE_CONFIG_DIR", "T3CODE_THREAD_ID", "CLAUDE_CODE_ENTRYPOINT", "CLAUDE_PLUGIN_OPTION_REPLY_LANGUAGE"];

export function withHome(fn) {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "hooks-")));
  const env = { ...process.env, HOME: home, USERPROFILE: home };
  for (const k of AMBIENT) delete env[k];
  const state = path.join(home, "." + NAME);
  const run = (file, args = [], { input = "", extraEnv = {}, cwd } = {}) => {
    const r = spawnSync(process.execPath, [file, ...args], { input: typeof input === "string" ? input : JSON.stringify(input), env: { ...env, ...extraEnv }, encoding: "utf8", cwd });
    return { rc: r.status, out: r.stdout, err: r.stderr };
  };
  const exec = (cmd, args = [], { extraEnv = {} } = {}) => {  // any program (uv, python) under the same temp home
    const r = spawnSync(cmd, args, { env: { ...env, ...extraEnv }, encoding: "utf8" });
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

export const rows = (f) => fs.readFileSync(f, "utf8").trim().split("\n").map((l) => JSON.parse(l));
