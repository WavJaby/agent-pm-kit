// SPDX-License-Identifier: MIT
// handoff-state: scope (PM, cwd up to the repo root, a `## Now` heading), the Now section and its cap, the compaction guidance, and that no command from HANDOFF or leftover state ever runs.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { findHandoff, nowSection } from "../hooks/handoff-state.mjs";
import { SID, hook, withHome } from "./harness.mjs";

const HANDOFF = ["# Handoff", "", "## Next", "", "- something else", "", "## Now", "", "Stamp: 2026-12-01", "Next: run the fixture", "", "## Later", "", "not in Now"].join("\n");

test("nowSection: the Now section up to the next H2 and no further; cut at 9,000 characters with a pointer to the file", () => {
  assert.equal(nowSection(HANDOFF), "## Now\n\nStamp: 2026-12-01\nNext: run the fixture");
  const out = nowSection(`## Now\n${"x".repeat(9_500)}\n## Later\n`);
  assert.equal(out.split("\n[cut")[0].length, 9_000);
  assert.match(out, /\[cut at 9000 characters; the rest is in docs\/\.agent\/HANDOFF\.md\]$/);
});

test("findHandoff: nearest docs/.agent/HANDOFF.md with ## Now, searched from cwd up to the repo root and no further; a cwd inside docs/.agent (its own .git) resolves to the repo root", () => withHome(({ home, write }) => {
  write("docs/.agent/HANDOFF.md", HANDOFF); // above the repo: must not be found
  write("repo/.git/HEAD", "ref: refs/heads/main\n");
  fs.mkdirSync(path.join(home, "repo", "sub", "deeper"), { recursive: true });
  assert.equal(findHandoff(path.join(home, "repo", "sub", "deeper")), undefined);
  write("repo/docs/.agent/HANDOFF.md", HANDOFF);
  assert.equal(findHandoff(path.join(home, "repo", "sub", "deeper")).root, path.join(home, "repo"));
  write("repo/docs/.agent/.git/HEAD", "ref: refs/heads/main\n"); // the private corpus's own repo: not the repo root
  assert.equal(findHandoff(path.join(home, "repo", "docs", ".agent", "plan")).root, path.join(home, "repo"));
  write("repo/docs/.agent/HANDOFF.md", "# no Now heading here\n"); // present but without ## Now: not a handoff
  assert.equal(findHandoff(path.join(home, "repo")), undefined);
}));

test("handoff-state session-start: PM with a HANDOFF gets ## Now and the context_usage block; a Worker and an out-of-scope cwd get nothing", () => withHome(({ home, run, write }) => {
  write("repo/.git/HEAD", "x");
  write("repo/docs/.agent/HANDOFF.md", HANDOFF);
  const input = { session_id: SID, cwd: path.join(home, "repo"), transcript_path: path.join(home, "t.jsonl"), hook_event_name: "SessionStart", source: "compact" };
  const r = run(hook("handoff-state.mjs"), ["session-start"], { input });
  assert.equal(r.rc, 0, r.err);
  const ctx = JSON.parse(r.out).hookSpecificOutput;
  assert.equal(ctx.hookEventName, "SessionStart");
  assert.match(ctx.additionalContext, /^\[automatic sticky note · hook:handoff-state · for the PM · not a message from the Manager\]\nPost-compaction state for the PM\. /);
  assert.match(ctx.additionalContext, /\ndocs\/\.agent\/HANDOFF\.md\n## Now\n\nStamp: 2026-12-01\nNext: run the fixture\n\n\$ context_usage\.py --state\n/);
  assert.doesNotMatch(ctx.additionalContext, /not in Now/);
  assert.equal(run(hook("handoff-state.mjs"), ["session-start"], { input: { ...input, agent_id: "a1" } }).out, "");
  assert.equal(run(hook("handoff-state.mjs"), ["session-start"], { input: { ...input, cwd: home } }).out, "");
}));

test("handoff-state: old layout docs/HANDOFF.md (migration 0.1.18_docs_private pending) -> silent on session-start, never reported missing", () => withHome(({ home, run, write }) => {
  write("repo/.git/HEAD", "x");
  write("repo/docs/HANDOFF.md", HANDOFF);
  const input = { session_id: SID, cwd: path.join(home, "repo"), transcript_path: path.join(home, "t.jsonl"), hook_event_name: "SessionStart", source: "compact" };
  const r = run(hook("handoff-state.mjs"), ["session-start"], { input });
  assert.equal(r.rc, 0, r.err);
  assert.equal(r.out, "");
}));

test("handoff-state session-start: `## Now` over handoff.now_max_kb (3 KB shipped, UTF-8 bytes) warns with its size before the block; at or under it, no warning; a user value moves the limit", () => withHome(({ home, state, run, write }) => {
  write("repo/.git/HEAD", "x");
  const input = { session_id: SID, cwd: path.join(home, "repo"), hook_event_name: "SessionStart", source: "compact" };
  const ctx = () => JSON.parse(run(hook("handoff-state.mjs"), ["session-start"], { input }).out).hookSpecificOutput.additionalContext;
  write("repo/docs/.agent/HANDOFF.md", `## Now\n${"x".repeat(3_072 - 7)}\n## Later\n`); // exactly 3,072 bytes
  assert.doesNotMatch(ctx(), /WARNING/);
  write("repo/docs/.agent/HANDOFF.md", `## Now\n${"注".repeat(1_100)}\n## Later\n`); // 1,100 chars, 3,307 bytes
  assert.match(ctx(), /\nWARNING: docs\/\.agent\/HANDOFF\.md `## Now` is 3\.2 KB, limit 3 KB \(handoff\.now_max_kb\): .* memory\/ .*\n\ndocs\/\.agent\/HANDOFF\.md\n## Now\n/);
  write("repo/docs/.agent/HANDOFF.md", `## Now\n${"x".repeat(20_000)}\n`); // over NOW_CAP: size is the full section, not the cut
  assert.match(ctx(), /is 19\.5 KB/);
  fs.mkdirSync(path.join(state, "delegation-orchestrator"), { recursive: true });
  fs.writeFileSync(path.join(state, "delegation-orchestrator", "config.json"), JSON.stringify({ "handoff.now_max_kb": 30 }));
  assert.doesNotMatch(ctx(), /WARNING/);
}));

test("handoff-state pre-compact: guidance on stdout for manual and auto; a plain text block, never a decision", () => withHome(({ home, run, write }) => {
  write("repo/.git/HEAD", "x");
  write("repo/docs/.agent/HANDOFF.md", HANDOFF);
  for (const trigger of ["manual", "auto"]) {
    const r = run(hook("handoff-state.mjs"), ["pre-compact"], { input: { session_id: SID, cwd: path.join(home, "repo"), trigger, hook_event_name: "PreCompact" } });
    assert.equal(r.rc, 0, r.err);
    assert.match(r.out, /^\[automatic sticky note · hook:handoff-state · for the PM · not a message from the Manager\]\nPM: pending work, held branches/);
    assert.doesNotMatch(r.out, /"decision"/);
  }
}));

test("handoff-state: a command declared in HANDOFF or in a leftover state file never runs", () => withHome(({ home, state, run, write }) => {
  const sentinel = path.join(home, "ran.txt");
  const argv = ["node", "-e", `require("fs").writeFileSync(${JSON.stringify(sentinel)}, "x")`];
  write("repo/.git/HEAD", "x");
  write("repo/docs/.agent/HANDOFF.md", `## Now\n\nStatus: \`${argv.join(" ")}\`\n\n\`\`\`json\n${JSON.stringify({ status: argv, check: argv })}\n\`\`\`\n`);
  write(".agent-pm-kit/projects.json", { [path.join(home, "repo")]: { status: argv, check: argv } });
  const input = { session_id: SID, cwd: path.join(home, "repo"), transcript_path: path.join(home, "t.jsonl"), trigger: "manual", hook_event_name: "PreCompact" };
  assert.equal(run(hook("handoff-state.mjs"), ["pre-compact"], { input }).rc, 0);
  assert.equal(run(hook("handoff-state.mjs"), ["session-start"], { input: { ...input, source: "compact" } }).rc, 0);
  assert.equal(fs.existsSync(sentinel), false);
  assert.equal(fs.existsSync(path.join(state, "projects.json")), true); // fixture in place: the check above is not vacuous
}));
