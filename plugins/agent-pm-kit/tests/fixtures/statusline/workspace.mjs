// SPDX-License-Identifier: MIT
// Shared by test_statusline.mjs and record.mjs: the case list (cases.json) and the temp workspace each case runs in.
// Case fields: name, now (pinned clock, epoch s), leaf (cwd basename), cwd_kind repo|plain|absent, branch/dirty (repo only),
// settings (settings.json or null), usage_now (null | "shared" = ../usage-now.json | object), stdin (object, or raw string).
// "{{cwd}}" in stdin is replaced by the workspace cwd.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const CASES = path.join(HERE, "cases.json");
export const SHARED_USAGE = path.join(HERE, "..", "usage-now.json");

export const loadCases = () => JSON.parse(fs.readFileSync(CASES, "utf8"));
const escapeJson = (s) => JSON.stringify(s).slice(1, -1);

/** Temp workspace for one case; cleanup() removes it. */
export function makeWorkspace(c) {
  const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "statusline-")));
  const cwd = path.join(base, c.leaf);
  if (c.cwd_kind !== "absent") fs.mkdirSync(cwd);
  if (c.cwd_kind === "repo") {
    execFileSync("git", ["init", "-q", cwd], { stdio: "ignore" });
    execFileSync("git", ["-C", cwd, "symbolic-ref", "HEAD", `refs/heads/${c.branch}`], { stdio: "ignore" });
    if (c.dirty) fs.writeFileSync(path.join(cwd, "untracked.txt"), "x\n");
  }
  const dir = path.join(base, "config");
  fs.mkdirSync(dir);
  if (c.settings) fs.writeFileSync(path.join(dir, "settings.json"), JSON.stringify(c.settings));
  if (c.usage_now === "shared") fs.copyFileSync(SHARED_USAGE, path.join(dir, "usage-now.json"));
  else if (c.usage_now) fs.writeFileSync(path.join(dir, "usage-now.json"), JSON.stringify(c.usage_now));
  const stdin = typeof c.stdin === "string" ? c.stdin : JSON.stringify(c.stdin).replaceAll("{{cwd}}", escapeJson(cwd));
  return { base, cwd, dir, stdin, cleanup: () => fs.rmSync(base, { recursive: true, force: true }) };
}
