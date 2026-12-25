// SPDX-License-Identifier: MIT
// State-note mirror hook tests: PostToolUse (Claude/Codex/Antigravity), Stop, SubagentStop, atomic mirror, 0-byte guard, task validation, worktree resolution, and timeout invariant.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { HOOKS } from "../lib/hook-handlers.ts";
import { stateNotePath } from "../lib/paths.ts";
import { isValidTask, mirrorStateNote, stateNoteTarget } from "../lib/state-note.ts";
import { PLUGIN, SID, hook, rows, withHome } from "./harness.mjs";

const SID_A = SID.replace(/.{8}$/, "aaaa1111");
const AGY_CONV = SID.replace(/^.{8}/, "22222222");
const ROLLOUT_NAME = `rollout-2026-12-20T08-00-00-${SID_A}.jsonl`;
const SENDER = '[T3 Code: the agent in T3 thread "mcp:synthetic-parent" sent this message, not the user.]\n\n';
const BRIEF = (task) => `Role: implementer\nTask: ${task}\nKind: bounded\n`;
const jsonl = (...records) => records.map((r) => JSON.stringify(r)).join("\n") + "\n";

function initRepoWithWorktree(home) {
  const main = path.join(home, "repo");
  fs.mkdirSync(path.join(main, "docs", ".agent"), { recursive: true });
  fs.writeFileSync(path.join(main, "docs", ".agent", ".project-docs"), "owner: test\n");
  fs.writeFileSync(path.join(main, "README.md"), "# repo\n");
  const git = (args, cwd = main) => {
    const r = spawnSync("git", args, { cwd, encoding: "utf8", windowsHide: true });
    assert.equal(r.status, 0, `git ${args.join(" ")}: ${r.stderr || r.stdout}`);
    return r.stdout.trim();
  };
  git(["init", "-q"]);
  git(["config", "user.email", "t@example.com"]);
  git(["config", "user.name", "Test"]);
  git(["add", "."]);
  git(["commit", "-q", "-m", "init"]);
  const wt = path.join(home, "wt-1");
  git(["worktree", "add", "-q", "-b", "wt-1", wt]);
  return { main: fs.realpathSync.native(main), wt: fs.realpathSync.native(wt) };
}

test("isValidTask and stateNoteTarget reject pm, empty, traversal and non-state-note paths", () => {
  assert.equal(isValidTask("my-task_1.2"), true);
  for (const bad of ["", ".", "..", "pm", "PM", "Pm", "a/b", "a\\b", "bad task", "a:b", null, undefined]) {
    assert.equal(isValidTask(bad), false, String(bad));
  }
  const dir = path.resolve("/proj/wt");
  assert.deepEqual(stateNoteTarget(path.join(dir, ".tmp", "task-1", "state.md")), { dir, task: "task-1" });
  assert.deepEqual(stateNoteTarget(".tmp/task-1/state.md", dir), { dir, task: "task-1" });
  assert.equal(stateNoteTarget(path.join(dir, ".tmp", "pm", "state.md")), null);
  assert.equal(stateNoteTarget(path.join(dir, ".tmp", "task-1", "other.md")), null);
  assert.equal(stateNoteTarget(path.join(dir, "tmp", "task-1", "state.md")), null);
  assert.equal(stateNoteTarget(path.join(dir, ".tmp", "task-1", "sub", "state.md")), null);
});

test("mirrorStateNote: atomic mirror, worktree -> main project key, identical-bytes skip, and 0-byte guard", () =>
  withHome(({ home, state }) => {
    const prevHome = process.env.HOME;
    const prevProfile = process.env.USERPROFILE;
    process.env.HOME = home;
    process.env.USERPROFILE = home;
    try {
      const { main, wt } = initRepoWithWorktree(home);
      const local = path.join(wt, ".tmp", "slice-a", "state.md");
      const central = stateNotePath(main, "slice-a", state);

      // Missing local -> false, no error.
      assert.equal(mirrorStateNote(wt, null, "slice-a", state), false);
      assert.equal(fs.existsSync(central), false);
      assert.equal(fs.existsSync(path.join(state, "hook-errors.log")), false);

      // First write -> mirrors to main checkout's stateNotePath.
      fs.mkdirSync(path.dirname(local), { recursive: true });
      fs.writeFileSync(local, "# Done\n- step 1\n", "utf8");
      assert.equal(mirrorStateNote(wt, null, "slice-a", state), true);
      assert.equal(fs.readFileSync(central, "utf8"), "# Done\n- step 1\n");

      // Same bytes -> skipped (returns false).
      assert.equal(mirrorStateNote(wt, null, "slice-a", state), false);

      // Updated bytes -> central updated.
      fs.writeFileSync(local, "# Done\n- step 1\n- step 2\n", "utf8");
      assert.equal(mirrorStateNote(wt, null, "slice-a", state), true);
      assert.equal(fs.readFileSync(central, "utf8"), "# Done\n- step 1\n- step 2\n");

      // 0-byte local must NEVER overwrite non-empty central; logs hookError and skips.
      fs.writeFileSync(local, "", "utf8");
      assert.equal(mirrorStateNote(wt, null, "slice-a", state), false);
      assert.equal(fs.readFileSync(central, "utf8"), "# Done\n- step 1\n- step 2\n");
      const errs = rows(path.join(state, "hook-errors.log"));
      assert.equal(errs.length, 1);
      assert.match(errs[0].msg, /0-byte/);

      // Invalid task `pm` -> ignored, no central file.
      const pmLocal = path.join(wt, ".tmp", "pm", "state.md");
      fs.mkdirSync(path.dirname(pmLocal), { recursive: true });
      fs.writeFileSync(pmLocal, "pm scratch\n", "utf8");
      assert.equal(mirrorStateNote(wt, null, "pm", state), false);
      assert.equal(fs.existsSync(stateNotePath(main, "pm", state)), false);

      // Explicit project arg (worker-run finalize path) mirrors from worktree to project's central path.
      const local2 = path.join(wt, ".tmp", "slice-b", "state.md");
      fs.mkdirSync(path.dirname(local2), { recursive: true });
      fs.writeFileSync(local2, "from finalize\n", "utf8");
      assert.equal(mirrorStateNote(wt, main, "slice-b", state), true);
      assert.equal(fs.readFileSync(stateNotePath(main, "slice-b", state), "utf8"), "from finalize\n");
    } finally {
      if (prevHome === undefined) delete process.env.HOME;
      else process.env.HOME = prevHome;
      if (prevProfile === undefined) delete process.env.USERPROFILE;
      else process.env.USERPROFILE = prevProfile;
    }
  }));

test("Claude PostToolUse (Write/Edit/MultiEdit): worker mirrors state.md silently; PM and non-state paths ignored", () =>
  withHome(({ home, state, run, write }) => {
    const { main, wt } = initRepoWithWorktree(home);
    const workerTp = write(`${SID}.jsonl`, jsonl({ type: "user", message: { role: "user", content: BRIEF("claude-post") } }));
    const pmTp = write(`pm-${SID}.jsonl`, jsonl({ type: "user", message: { role: "user", content: "Plan the next slice." } }));
    const local = path.join(wt, ".tmp", "claude-post", "state.md");
    fs.mkdirSync(path.dirname(local), { recursive: true });
    fs.writeFileSync(local, "v1\n", "utf8");

    // PM session editing the same path -> ignored.
    const pmRes = run(hook("state-note.mjs"), [], {
      platform: "claude",
      input: { hook_event_name: "PostToolUse", session_id: SID, cwd: wt, transcript_path: pmTp, tool_name: "Write", tool_input: { file_path: local } },
    });
    assert.equal(pmRes.rc, 0, pmRes.err);
    assert.equal(pmRes.out, "");
    assert.equal(fs.existsSync(stateNotePath(main, "claude-post", state)), false);

    // Worker editing a non-state-note path -> ignored.
    const other = path.join(wt, "README.md");
    const otherRes = run(hook("state-note.mjs"), [], {
      platform: "claude",
      input: { hook_event_name: "PostToolUse", session_id: SID, cwd: wt, transcript_path: workerTp, tool_name: "Edit", tool_input: { file_path: other } },
    });
    assert.equal(otherRes.rc, 0, otherRes.err);
    assert.equal(otherRes.out, "");
    assert.equal(fs.existsSync(stateNotePath(main, "claude-post", state)), false);

    // Worker writing .tmp/claude-post/state.md -> mirrored, zero stdout.
    const wRes = run(hook("state-note.mjs"), [], {
      platform: "claude",
      input: { hook_event_name: "PostToolUse", session_id: SID, cwd: wt, transcript_path: workerTp, tool_name: "Write", tool_input: { file_path: local } },
    });
    assert.equal(wRes.rc, 0, wRes.err);
    assert.equal(wRes.out, "");
    assert.equal(fs.readFileSync(stateNotePath(main, "claude-post", state), "utf8"), "v1\n");
  }));

test("Codex PostToolUse (apply_patch): worker mirrors state.md silently; remote target ignored", () =>
  withHome(({ home, state, run, write }) => {
    const { main, wt } = initRepoWithWorktree(home);
    const rollout = write(
      ROLLOUT_NAME,
      jsonl(
        { timestamp: "2026-12-20T08:00:00.000Z", type: "session_meta", payload: { id: SID_A } },
        { timestamp: "2026-12-20T08:00:01.000Z", type: "event_msg", payload: { type: "item_completed", turn_id: "t1", item: { type: "UserMessage", id: "u1", content: [{ type: "text", text: `${SENDER}${BRIEF("codex-post")}` }] } } },
      ),
    );
    const local = path.join(wt, ".tmp", "codex-post", "state.md");
    fs.mkdirSync(path.dirname(local), { recursive: true });
    fs.writeFileSync(local, "codex v1\n", "utf8");
    const patch = "*** Begin Patch\n*** Add File: .tmp/codex-post/state.md\n+codex v1\n*** End Patch";

    // Remote target -> ignored.
    const remoteRes = run(hook("state-note.mjs"), [], {
      platform: "codex",
      input: { hook_event_name: "PostToolUse", session_id: SID_A, cwd: wt, transcript_path: rollout, tool_name: "apply_patch", tool_input: { command: patch }, tool_target_is_remote: true },
    });
    assert.equal(remoteRes.rc, 0, remoteRes.err);
    assert.equal(remoteRes.out, "");
    assert.equal(fs.existsSync(stateNotePath(main, "codex-post", state)), false);

    // Local target -> mirrored, zero stdout.
    const okRes = run(hook("state-note.mjs"), [], {
      platform: "codex",
      input: { hook_event_name: "PostToolUse", session_id: SID_A, cwd: wt, transcript_path: rollout, tool_name: "apply_patch", tool_input: { command: patch }, tool_target_is_remote: false },
    });
    assert.equal(okRes.rc, 0, okRes.err);
    assert.equal(okRes.out, "");
    assert.equal(fs.readFileSync(stateNotePath(main, "codex-post", state), "utf8"), "codex v1\n");
  }));

test("Antigravity PostToolUse (write_file) and Stop: worker mirrors state.md with zero stdout (no overwriteResult)", () =>
  withHome(({ home, state, run, write }) => {
    const { main, wt } = initRepoWithWorktree(home);
    const agyBrief = `${SENDER}${BRIEF("agy-task")}`;
    const tp = write(`brain/${AGY_CONV}/.system_generated/logs/transcript_full.jsonl`, jsonl({ step_index: 0, type: "USER_INPUT", content: `<USER_REQUEST>\n<user_request>\n${agyBrief}\n</user_request>\n</USER_REQUEST>` }));
    const local = path.join(wt, ".tmp", "agy-task", "state.md");
    fs.mkdirSync(path.dirname(local), { recursive: true });
    fs.writeFileSync(local, "agy v1\n", "utf8");

    const postRes = run(hook("state-note.mjs"), [], {
      platform: "antigravity",
      input: {
        hookEventName: "PostToolUse",
        conversationId: AGY_CONV,
        rootConversationId: AGY_CONV,
        cwd: wt,
        transcriptPath: tp,
        lastUserInput: agyBrief,
        result: "Created file.",
        toolCall: { id: "c1", name: "write_file", args: { Path: local } },
      },
    });
    assert.equal(postRes.rc, 0, postRes.err);
    assert.equal(postRes.out, "");
    assert.equal(fs.readFileSync(stateNotePath(main, "agy-task", state), "utf8"), "agy v1\n");

    // Shell-style update before Stop -> Stop mirrors it.
    fs.writeFileSync(local, "agy v2 via shell\n", "utf8");
    const stopRes = run(hook("state-note.mjs"), [], {
      platform: "antigravity",
      input: {
        hookEventName: "Stop",
        conversationId: AGY_CONV,
        rootConversationId: AGY_CONV,
        cwd: wt,
        transcriptPath: tp,
        lastUserInput: agyBrief,
      },
    });
    assert.equal(stopRes.rc, 0, stopRes.err);
    assert.equal(stopRes.out, "");
    assert.equal(fs.readFileSync(stateNotePath(main, "agy-task", state), "utf8"), "agy v2 via shell\n");
  }));

test("Stop (Claude + Codex) and SubagentStop (Claude native Agent): mirror shell-written state.md from brief Task:", () =>
  withHome(({ home, state, run, write }) => {
    const { main, wt } = initRepoWithWorktree(home);

    // Claude Stop.
    const claudeTp = write(`${SID}.jsonl`, jsonl({ type: "user", message: { role: "user", content: `${SENDER}${BRIEF("stop-claude")}` } }));
    const localC = path.join(wt, ".tmp", "stop-claude", "state.md");
    fs.mkdirSync(path.dirname(localC), { recursive: true });
    fs.writeFileSync(localC, "shell claude\n", "utf8");
    const rC = run(hook("state-note.mjs"), [], {
      platform: "claude",
      input: { hook_event_name: "Stop", session_id: SID, cwd: wt, transcript_path: claudeTp },
    });
    assert.equal(rC.rc, 0, rC.err);
    assert.equal(rC.out, "");
    assert.equal(fs.readFileSync(stateNotePath(main, "stop-claude", state), "utf8"), "shell claude\n");

    // Codex Stop.
    const rollout = write(
      ROLLOUT_NAME,
      jsonl(
        { timestamp: "2026-12-20T08:00:00.000Z", type: "session_meta", payload: { id: SID_A } },
        { timestamp: "2026-12-20T08:00:01.000Z", type: "event_msg", payload: { type: "item_completed", turn_id: "t1", item: { type: "UserMessage", id: "u1", content: [{ type: "text", text: `${SENDER}${BRIEF("stop-codex")}` }] } } },
      ),
    );
    const localX = path.join(wt, ".tmp", "stop-codex", "state.md");
    fs.mkdirSync(path.dirname(localX), { recursive: true });
    fs.writeFileSync(localX, "shell codex\n", "utf8");
    const rX = run(hook("state-note.mjs"), [], {
      platform: "codex",
      input: { hook_event_name: "Stop", session_id: SID_A, cwd: wt, transcript_path: rollout },
    });
    assert.equal(rX.rc, 0, rX.err);
    assert.equal(rX.out, "");
    assert.equal(fs.readFileSync(stateNotePath(main, "stop-codex", state), "utf8"), "shell codex\n");

    // Claude SubagentStop: reads first prompt from agent_transcript_path (parent transcript holds PM prompt).
    const parentTp = write(`parent-${SID}.jsonl`, jsonl({ type: "user", message: { role: "user", content: "PM parent prompt." } }));
    const agentTp = write(`subagents/agent-a1.jsonl`, jsonl({ type: "user", message: { role: "user", content: BRIEF("subagent-task") } }));
    const localS = path.join(wt, ".tmp", "subagent-task", "state.md");
    fs.mkdirSync(path.dirname(localS), { recursive: true });
    fs.writeFileSync(localS, "from subagent\n", "utf8");
    const rS = run(hook("state-note.mjs"), [], {
      platform: "claude",
      input: {
        hook_event_name: "SubagentStop",
        session_id: SID,
        cwd: wt,
        transcript_path: parentTp,
        agent_id: "a1",
        agent_type: "agent-pm-kit:implementer",
        agent_transcript_path: agentTp,
      },
    });
    assert.equal(rS.rc, 0, rS.err);
    assert.equal(rS.out, "");
    assert.equal(fs.readFileSync(stateNotePath(main, "subagent-task", state), "utf8"), "from subagent\n");
  }));

test("the longest handler limit stays 130 s: setup writes it into hook definitions Codex trusts by their text", () => {
  assert.equal(
    Math.max(
      ...Object.values(HOOKS)
        .flat()
        .flatMap((g) => g.hooks.map((h) => h.timeoutS)),
    ),
    130,
  );
});
