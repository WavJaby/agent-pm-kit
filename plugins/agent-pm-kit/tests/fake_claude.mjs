// SPDX-License-Identifier: MIT
// Fake Claude CLI of test_quota_sample.mjs.
// Answers one get_usage control request as <config dir>/fake.json says ({"mode": ...}; no file = reply); --version prints a number.
// Modes: reply, scoped, no-window, error (exit 1), changed (a reply without rate_limits), hang, reply-hang (replies, then hangs), orphan (replies, exits, a grandchild keeps stdout).
// Writes {cfg, argv, cwd} of every poll to its own file in $FAKE_CLAUDE_CALLS, the pid of a hanging process to its parent directory.
// Default: mutating
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const HANG_MS = 60_000; // far above any --timeout of the tests
const argv = process.argv.slice(2),
  cfg = process.env.CLAUDE_CONFIG_DIR ?? null,
  calls = process.env.FAKE_CLAUDE_CALLS;
if (argv[0] === "--version") {
  console.log("9.9.9 (Claude Code)");
  process.exit(0);
}
fs.writeFileSync(path.join(calls, `${process.hrtime.bigint()}-${process.pid}.json`), JSON.stringify({ cfg, argv, cwd: process.cwd() }), { flag: "wx" });
let mode = "reply";
try {
  mode = JSON.parse(fs.readFileSync(path.join(cfg ?? path.join(os.homedir(), ".claude"), "fake.json"), "utf8")).mode;
} catch {}
const req = JSON.parse(fs.readFileSync(0, "utf8"));
if (mode === "error" || req.request?.subtype !== "get_usage") process.exit(1);
const pidFile = path.join(calls, "..", `${mode}.pid`),
  hang = () => {
    fs.writeFileSync(pidFile, String(process.pid));
    setTimeout(() => {}, HANG_MS);
  };
if (mode === "hang") hang();
else {
  // 2033-05-18T03:33:20Z = 2e9 s: 5 h window ends at 2e9 + 3600, 7 d window at 2e9 + 86400
  const limits = mode === "no-window" ? { five_hour: null, seven_day: { utilization: 0, resets_at: null } } : { five_hour: { utilization: 12, resets_at: "2033-05-18T04:33:20.000000+00:00" }, seven_day: { utilization: 34, resets_at: "2033-05-19T03:33:20Z" } };
  if (mode === "scoped") Object.assign(limits, { model_scoped: [{ display_name: "Fable", utilization: 9 }], weekly_scoped_shares: [{ limit_index: 0, used_percent_of_weekly: 5, allowance_percent_of_weekly: 50 }] });
  console.log(JSON.stringify({ type: "system", subtype: "init" }));
  console.log(JSON.stringify({ type: "control_response", response: { subtype: "success", request_id: req.request_id, response: mode === "changed" ? {} : { rate_limits: limits } } }));
  if (mode === "reply-hang") hang();
  if (mode === "orphan") {
    const g = spawn(process.execPath, ["-e", `setTimeout(() => {}, ${HANG_MS})`], { stdio: ["ignore", "inherit", "inherit"], detached: true });
    fs.writeFileSync(pidFile, String(g.pid));
    g.unref();
  }
}
