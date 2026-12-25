// SPDX-License-Identifier: MIT
// Records statusline.ps1 output and its usage-now.json side effect into cases.json, one entry per case's `expected`.
// Usage: node record.mjs <path to statusline.ps1>   (needs pwsh 7; the ps1 is read, never written)
// The ps1 runs as a temp copy whose only change is its `$now = ...` line, pinned to the case's now. Config dir is a temp dir, so the live usage-now.json is untouched.
// Default: read-only
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { CASES, loadCases, makeWorkspace } from "./workspace.mjs";

const source = process.argv[2];
if (!source) {
  console.error("usage: node record.mjs <statusline.ps1>");
  process.exit(2);
}
const CLOCK = /^\$now = \[DateTimeOffset\]::UtcNow\.ToUnixTimeSeconds\(\)\r?$/m;
const text = fs.readFileSync(source, "utf8");
if (!CLOCK.test(text)) throw new Error(`${source}: clock line not found; a recording with a live clock would not be reproducible`);

const pinnedDir = fs.mkdtempSync(path.join(os.tmpdir(), "statusline-ps1-"));
const cases = loadCases();
for (const c of cases) {
  const ps1 = path.join(pinnedDir, `${c.name}.ps1`);
  fs.writeFileSync(ps1, text.replace(CLOCK, (m) => (m.endsWith("\r") ? `$now = ${c.now}\r` : `$now = ${c.now}`)));
  const ws = makeWorkspace(c);
  try {
    const runCwd = fs.existsSync(ws.cwd) ? ws.cwd : ws.base; // absent cwd: the ps1 still reads it from stdin
    const r = spawnSync("pwsh", ["-NoProfile", "-NonInteractive", "-File", ps1, "-ClaudeDir", ws.dir], { cwd: runCwd, input: Buffer.from(ws.stdin, "utf8"), maxBuffer: 1 << 24 });
    if (r.status !== 0) throw new Error(`${c.name}: pwsh exit ${r.status}: ${r.stderr}`);
    const usageFile = path.join(ws.dir, "usage-now.json");
    c.expected = {
      output: r.stdout.toString("utf8"),
      usage_now: fs.existsSync(usageFile) ? JSON.parse(fs.readFileSync(usageFile, "utf8")) : null,
    };
    console.log(`${c.name}: ${c.expected.output.length} chars, usage-now ${c.expected.usage_now ? "present" : "absent"}`);
  } finally {
    ws.cleanup();
  }
}
fs.rmSync(pinnedDir, { recursive: true, force: true });
fs.writeFileSync(CASES, JSON.stringify(cases, null, 2) + "\n");
