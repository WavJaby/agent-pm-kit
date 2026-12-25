// SPDX-License-Identifier: MIT
// Intake hook tests: packing + overflow to .tmp/<task>/intake.txt, git info/exclude, state-note seeding, failure/timeout diagnostics, all 3 platforms + Claude native Agent (single match incl. with tool_result, ambiguous batch fallback, older batch ignored) + codex workerNote paste.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { INTAKE_BODY_MAX, ensureTmpExclude, intakeBlock, packIntake, seedStateNote } from "../lib/intake.ts";
import { NAME, stateNotePath } from "../lib/paths.ts";
import { NOTE_MAX } from "../lib/rules.ts";
import { workerNote } from "../lib/worker-run.ts";
import { PLUGIN, SID, hook, rows, startPayload, withHome } from "./harness.mjs";

const AGY_CONV = SID.replace(/^.{8}/, "11111111");

async function withTempHome(fn) {
  const home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "intake-")));
  const state = path.join(home, "." + NAME);
  const prevHome = process.env.HOME;
  const prevProfile = process.env.USERPROFILE;
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  try {
    return await fn({ home, state });
  } finally {
    if (prevHome === undefined) delete process.env.HOME;
    else process.env.HOME = prevHome;
    if (prevProfile === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = prevProfile;
    fs.rmSync(home, { recursive: true, force: true });
  }
}

function initProject(dir) {
  fs.mkdirSync(path.join(dir, "docs", ".agent"), { recursive: true });
  fs.writeFileSync(path.join(dir, "docs", ".agent", ".project-docs"), "owner: test\n");
  fs.writeFileSync(path.join(dir, "docs", ".agent", "README.md"), "# Root\n\n## S1 Scope\n\nRoot overview.\n");
  fs.writeFileSync(path.join(dir, "docs", ".agent", "guide.md"), "# Guide\n\n## G1 Intro\n\nGuide details.\n");
  const git = (args, cwd = dir) => {
    const r = spawnSync("git", args, { cwd, encoding: "utf8", windowsHide: true });
    assert.equal(r.status, 0, `git ${args.join(" ")}: ${r.stderr || r.stdout}`);
    return r.stdout.trim();
  };
  git(["init", "-q"]);
  git(["config", "user.email", "t@example.com"]);
  git(["config", "user.name", "Test"]);
  git(["add", "."]);
  git(["commit", "-q", "-m", "init"]);
  return dir;
}

test("packIntake: fits within cap without writing overflow file; overflows whole blocks and first-block lines to .tmp/<task>/intake.txt", () =>
  withHome(({ home }) => {
    const cwd = path.join(home, "wt");
    fs.mkdirSync(cwd, { recursive: true });

    const b1 = "node a.md#S1 section L1-10\nread: Read a.md offset=1 limit=10\nup a.md\n1 out link x1.md";
    const b2 = "node b.md#S2 section L1-20\nread: Read b.md offset=1 limit=20\nup b.md\n" + "1 out link y.md\n".repeat(10).trimEnd();
    const b3 = "node c.md#S3 section L1-30\nread: Read c.md offset=1 limit=30\nup c.md\n" + "1 out link z.md\n".repeat(10).trimEnd();
    const raw = `${b1}\n\n${b2}\n\n${b3}`;

    // Fits: returned verbatim, no overflow file.
    const fit = packIntake(raw, ["a.md#S1", "b.md#S2", "c.md#S3"], { maxChars: raw.length + 10, cwd, task: "t-fit" });
    assert.equal(fit, raw);
    assert.equal(fs.existsSync(path.join(cwd, ".tmp", "t-fit", "intake.txt")), false);

    // Overflow dropping b2 and b3: full text written to .tmp/<task>/intake.txt, result <= maxChars.
    const cap = b1.length + 180;
    const packed = packIntake(raw, ["a.md#S1", "b.md#S2", "c.md#S3"], { maxChars: cap, cwd, task: "t-over" });
    assert.ok(packed.length <= cap, `${packed.length} > ${cap}`);
    assert.match(packed, /^node a\.md#S1/);
    assert.match(packed, /Intake omitted \(b\.md#S2, c\.md#S3\)\./);
    assert.match(packed, /\/\.tmp\/t-over\/intake\.txt/);
    const fullFile = path.join(cwd, ".tmp", "t-over", "intake.txt");
    assert.equal(fs.readFileSync(fullFile, "utf8"), raw + "\n");

    // First block alone exceeds cap: keeps leading lines of first block, marks truncated, writes full file.
    const huge1 = ["node big.md#S1 section L1-50", "read: Read big.md offset=1 limit=50", ...Array.from({ length: 20 }, (_, i) => `1 out link x${i}.md`)].join("\n");
    const hugeRaw = `${huge1}\n\n${b2}`;
    const tight = 240;
    const trunc = packIntake(hugeRaw, ["big.md#S1", "b.md#S2"], { maxChars: tight, cwd, task: "t-big" });
    assert.ok(trunc.length <= tight, `${trunc.length} > ${tight}`);
    assert.match(trunc, /^node big\.md#S1/);
    assert.match(trunc, /Intake truncated \(first node over limit; omitted: b\.md#S2\)\./);
    assert.equal(fs.readFileSync(path.join(cwd, ".tmp", "t-big", "intake.txt"), "utf8"), hugeRaw + "\n");

    // Without cwd/task: lists omitted ids, writes no file.
    const noDir = packIntake(raw, ["a.md#S1", "b.md#S2", "c.md#S3"], { maxChars: b1.length + 60 });
    assert.ok(noDir.length <= b1.length + 60);
    assert.match(noDir, /Intake omitted \(b\.md#S2, c\.md#S3\)\./);
    assert.doesNotMatch(noDir, /intake\.txt/);
  }));

test("ensureTmpExclude is idempotent in git repo and linked worktree, no-op outside git", () =>
  withHome(({ home }) => {
    const plain = path.join(home, "plain");
    fs.mkdirSync(plain, { recursive: true });
    assert.equal(ensureTmpExclude(plain), false);

    const repo = initProject(path.join(home, "repo"));
    const exclude = path.join(repo, ".git", "info", "exclude");
    assert.equal(ensureTmpExclude(repo), true);
    assert.equal(ensureTmpExclude(repo), false);
    const lines = fs
      .readFileSync(exclude, "utf8")
      .split(/\r?\n/)
      .filter((l) => l.trim() === "/.tmp/");
    assert.equal(lines.length, 1);

    // Linked worktree resolves to the same common git dir -> already excluded.
    const wt = path.join(home, "repo-wt");
    const r = spawnSync("git", ["worktree", "add", "-q", "-b", "wt-branch", wt], { cwd: repo, encoding: "utf8", windowsHide: true });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(ensureTmpExclude(wt), false);
  }));

test("seedStateNote copies central state note into .tmp/<task>/state.md when absent and never overwrites local", () =>
  withTempHome(({ home }) => {
    const repo = initProject(path.join(home, "repo"));
    const central = stateNotePath(repo, "task-seed");
    fs.mkdirSync(path.dirname(central), { recursive: true });
    fs.writeFileSync(central, "# Central state\n", "utf8");

    assert.equal(seedStateNote(repo, "task-seed"), true);
    const local = path.join(repo, ".tmp", "task-seed", "state.md");
    assert.equal(fs.readFileSync(local, "utf8"), "# Central state\n");

    // Local edit is never overwritten on re-seed.
    fs.writeFileSync(local, "# Local newer state\n", "utf8");
    assert.equal(seedStateNote(repo, "task-seed"), false);
    assert.equal(fs.readFileSync(local, "utf8"), "# Local newer state\n");

    // Missing central -> false.
    assert.equal(seedStateNote(repo, "no-such-task"), false);
  }));

test("intakeBlock logs via hookError and emits one-line manual-command warning on an error, a timeout and a refusal", () =>
  withTempHome(async ({ home, state }) => {
    const failMsg = await intakeBlock({
      root: PLUGIN,
      cwd: home,
      nodes: ["README.md#S1"],
      task: "t-fail",
      run: async () => ({ ok: false, failure: "throw", error: "boom error\n    at stack" }),
    });
    assert.match(failMsg, /^Intake failed \(boom error\)\. Run manually: node ".*docs_graph\.mjs" around --best-effort README\.md#S1$/);

    const timeoutMsg = await intakeBlock({
      root: PLUGIN,
      cwd: home,
      nodes: ["README.md#S1"],
      task: "t-to",
      timeoutMs: 2000,
      run: async () => ({ ok: false, failure: "timeout", error: "x" }),
    });
    assert.match(timeoutMsg, /^Intake failed \(timed out after 2 s\)\. Run manually: node ".*docs_graph\.mjs" around --best-effort README\.md#S1$/);

    const bare = path.join(home, "bare");
    fs.mkdirSync(bare);
    assert.match(await intakeBlock({ root: PLUGIN, cwd: bare, nodes: ["README.md#S1"] }), /^Intake failed \(no project root above the working directory: [^\n]*\)\. Run manually: node /); // the real reader

    const errs = rows(path.join(state, "hook-errors.log"));
    assert.equal(errs.length, 3);
    assert.equal(errs[0].hook, "intake");
    assert.match(errs[0].msg, /boom error/);
    assert.equal(errs[1].hook, "intake");
    assert.match(errs[1].msg, /timed out/);
  }));

test("intakeBlock appends trailing More nodes command line and counts it within maxChars budget", () =>
  withTempHome(async ({ home }) => {
    const moreRe = /\n\nMore nodes: node ".*docs_graph\.mjs" around --best-effort <id\.\.\.>$/;
    const b1 = "node a.md#S1 section L1-10\nread: Read a.md offset=1 limit=10";
    const b2 = "node b.md#S2 section L1-20\n" + "1 out link y.md\n".repeat(20).trimEnd();
    const raw = `${b1}\n\n${b2}\n`;

    const fit = await intakeBlock({
      root: PLUGIN,
      cwd: home,
      nodes: ["a.md#S1", "b.md#S2"],
      task: "t-more-fit",
      run: async () => ({ ok: true, value: { text: raw } }),
    });
    assert.match(fit, moreRe);
    assert.ok(fit.length <= INTAKE_BODY_MAX);

    // Tight cap: body + trailing More nodes line must stay <= cap, overflowing raw to .tmp/<task>/intake.txt.
    const moreLine = fit.split("\n").at(-1);
    const cap = b1.length + moreLine.length + 180;
    const packed = await intakeBlock({
      root: PLUGIN,
      cwd: home,
      nodes: ["a.md#S1", "b.md#S2"],
      task: "t-more-over",
      maxChars: cap,
      run: async () => ({ ok: true, value: { text: raw } }),
    });
    assert.ok(packed.length <= cap, `${packed.length} > ${cap}`);
    assert.match(packed, moreRe);
    assert.match(packed, /Intake omitted \(b\.md#S2\)\./);
    assert.equal(fs.readFileSync(path.join(home, ".tmp", "t-more-over", "intake.txt"), "utf8"), raw);
  }));

test("intake hook: PM sessions and non-brief prompts exit fast without reading the graph", () =>
  withHome(({ home, state, run, write }) => {
    const cases = [
      { platform: "claude", input: startPayload(home) },
      { platform: "claude", input: { session_id: SID, transcript_path: path.join(home, "t.jsonl"), cwd: home, hook_event_name: "UserPromptSubmit", prompt: "Plan the next slice." } },
      { platform: "codex", input: { session_id: SID, cwd: home, hook_event_name: "SessionStart", source: "startup", prompt: "Plan the next slice." } },
      { platform: "antigravity", input: { hookEventName: "SessionStart", conversationId: AGY_CONV, rootConversationId: AGY_CONV, cwd: home, lastUserInput: "Plan the next slice." } },
    ];
    for (const c of cases) {
      const r = run(hook("intake.mjs"), [], { input: c.input, platform: c.platform });
      assert.equal(r.rc, 0, r.err);
      assert.equal(r.out, "");
    }
    assert.equal(fs.existsSync(path.join(state, "hook-errors.log")), false);
  }));

test("intake hook: Claude UserPromptSubmit (first prompt once-only), Codex SessionStart, Antigravity SessionStart", () =>
  withHome(({ home, state, run }) => {
    const repo = initProject(path.join(home, "proj"));
    const central = stateNotePath(repo, "t-multi", state);
    fs.mkdirSync(path.dirname(central), { recursive: true });
    fs.writeFileSync(central, "prior state\n", "utf8");
    const brief = "Role: implementer\nTask: t-multi\nNodes: docs/.agent/README.md#S1 docs/.agent/guide.md#G1\n";

    // 1) Claude UserPromptSubmit: runs once on prompt 1, silent on prompt 2 (marker blocks re-run).
    const ups = { session_id: SID, transcript_path: path.join(home, "t.jsonl"), cwd: repo, hook_event_name: "UserPromptSubmit", prompt: brief };
    const c1 = run(hook("intake.mjs"), [], { input: ups, platform: "claude" });
    assert.equal(c1.rc, 0, c1.err);
    const c1Ctx = JSON.parse(c1.out).hookSpecificOutput.additionalContext;
    const moreRe = /\n\nMore nodes: node ".*docs_graph\.mjs" around --best-effort <id\.\.\.>$/;
    assert.ok(c1Ctx.length <= NOTE_MAX);
    assert.match(c1Ctx, /^\[hook:intake -> Worker; not from the Manager\]\n/);
    assert.match(c1Ctx, /node README\.md#S1 section/);
    assert.match(c1Ctx, /node guide\.md#G1 section/);
    assert.match(c1Ctx, moreRe);
    assert.equal(fs.readFileSync(path.join(repo, ".tmp", "t-multi", "state.md"), "utf8"), "prior state\n");
    assert.match(fs.readFileSync(path.join(repo, ".git", "info", "exclude"), "utf8"), /^\/\.tmp\/$/m);

    const c2 = run(hook("intake.mjs"), [], { input: ups, platform: "claude" });
    assert.equal(c2.rc, 0, c2.err);
    assert.equal(c2.out, "");

    // 2) Codex SessionStart(startup): emits packed intake; Codex UserPromptSubmit is silent.
    const cx = run(hook("intake.mjs"), [], {
      input: { session_id: SID, cwd: repo, hook_event_name: "SessionStart", source: "startup", prompt: brief },
      platform: "codex",
    });
    assert.equal(cx.rc, 0, cx.err);
    const cxCtx = JSON.parse(cx.out).hookSpecificOutput.additionalContext;
    assert.ok(cxCtx.length <= NOTE_MAX);
    assert.match(cxCtx, /node README\.md#S1 section/);
    assert.match(cxCtx, moreRe);
    const cxUps = run(hook("intake.mjs"), [], {
      input: { session_id: SID, cwd: repo, hook_event_name: "UserPromptSubmit", prompt: brief },
      platform: "codex",
    });
    assert.equal(cxUps.rc, 0, cxUps.err);
    assert.equal(cxUps.out, "");

    // 3) Antigravity SessionStart: emits injectSteps systemMessage; PreInvocation is silent.
    const agy = run(hook("intake.mjs"), [], {
      input: { hookEventName: "SessionStart", conversationId: AGY_CONV, rootConversationId: AGY_CONV, cwd: repo, lastUserInput: brief },
      platform: "antigravity",
    });
    assert.equal(agy.rc, 0, agy.err);
    const agyCtx = JSON.parse(agy.out).injectSteps[0].systemMessage.systemMessage;
    assert.ok(agyCtx.length <= NOTE_MAX);
    assert.match(agyCtx, /node README\.md#S1 section/);
    assert.match(agyCtx, moreRe);
    const agyPre = run(hook("intake.mjs"), [], {
      input: { hookEventName: "PreInvocation", invocationNum: 0, conversationId: AGY_CONV, rootConversationId: AGY_CONV, cwd: repo, lastUserInput: brief },
      platform: "antigravity",
    });
    assert.equal(agyPre.rc, 0, agyPre.err);
    assert.equal(agyPre.out, "");
  }));

test("intake hook: Claude native Agent SubagentStart (single with tool_result, ambiguous batch manual line, older batch ignored)", () =>
  withHome(({ home, run, write }) => {
    const repo = initProject(path.join(home, "proj"));
    const brief1 = "Role: implementer\nTask: sub-one\nNodes: docs/.agent/README.md#S1\n";
    const brief2 = "Role: implementer\nTask: sub-two\nNodes: docs/.agent/guide.md#G1\n";

    // 1) Single dispatch with tool_result already present (background Agent "launched" before SubagentStart) -> delivered.
    const parentWithResult = write(
      "parent-with-result.jsonl",
      [
        JSON.stringify({
          type: "assistant",
          message: {
            role: "assistant",
            content: [{ type: "tool_use", id: "toolu_bg_1", name: "Agent", input: { subagent_type: "agent-pm-kit:implementer", prompt: brief1 } }],
          },
        }),
        JSON.stringify({
          type: "user",
          message: {
            role: "user",
            content: [{ type: "tool_result", tool_use_id: "toolu_bg_1", content: "launched" }],
          },
        }),
      ].join("\n") + "\n",
    );
    const singleRes = run(hook("intake.mjs"), [], {
      input: { session_id: SID, transcript_path: parentWithResult, cwd: repo, hook_event_name: "SubagentStart", agent_id: "ag-single", agent_type: "agent-pm-kit:implementer" },
      platform: "claude",
    });
    assert.equal(singleRes.rc, 0, singleRes.err);
    const singleCtx = JSON.parse(singleRes.out).hookSpecificOutput.additionalContext;
    assert.ok(singleCtx.length <= NOTE_MAX);
    assert.match(singleCtx, /node README\.md#S1 section/);

    // 2) Two same-type in one batch -> emits one sticky manual-intake line.
    const parentAmbig = write(
      "parent-ambig.jsonl",
      JSON.stringify({
        type: "assistant",
        message: {
          role: "assistant",
          content: [
            { type: "tool_use", id: "toolu_ambig_1", name: "Agent", input: { subagent_type: "agent-pm-kit:implementer", prompt: brief1 } },
            { type: "tool_use", id: "toolu_ambig_2", name: "Agent", input: { subagent_type: "agent-pm-kit:implementer", prompt: brief2 } },
          ],
        },
      }) + "\n",
    );
    const ambigRes = run(hook("intake.mjs"), [], {
      input: { session_id: SID, transcript_path: parentAmbig, cwd: repo, hook_event_name: "SubagentStart", agent_id: "ag-two", agent_type: "agent-pm-kit:implementer" },
      platform: "claude",
    });
    assert.equal(ambigRes.rc, 0, ambigRes.err);
    const ambigCtx = JSON.parse(ambigRes.out).hookSpecificOutput.additionalContext;
    assert.match(ambigCtx, /^\[hook:intake -> Worker; not from the Manager\]\nIntake not injected, run it yourself: node ".*docs_graph\.mjs" around --best-effort <ids\.\.\.>$/);

    // 3) Older batch's unclaimed tool_use is ignored when a newer assistant record holds a matching Agent tool_use.
    const parentOlderIgnored = write(
      "parent-older.jsonl",
      [
        JSON.stringify({
          type: "assistant",
          message: {
            role: "assistant",
            content: [{ type: "tool_use", id: "toolu_old_unclaimed", name: "Agent", input: { subagent_type: "agent-pm-kit:implementer", prompt: brief1 } }],
          },
        }),
        JSON.stringify({
          type: "assistant",
          message: {
            role: "assistant",
            content: [{ type: "tool_use", id: "toolu_new_1", name: "Agent", input: { subagent_type: "agent-pm-kit:implementer", prompt: brief2 } }],
          },
        }),
      ].join("\n") + "\n",
    );
    const newerRes = run(hook("intake.mjs"), [], {
      input: { session_id: SID, transcript_path: parentOlderIgnored, cwd: repo, hook_event_name: "SubagentStart", agent_id: "ag-new", agent_type: "agent-pm-kit:implementer" },
      platform: "claude",
    });
    assert.equal(newerRes.rc, 0, newerRes.err);
    const newerCtx = JSON.parse(newerRes.out).hookSpecificOutput.additionalContext;
    assert.ok(newerCtx.length <= NOTE_MAX);
    assert.match(newerCtx, /node guide\.md#G1 section/);
    assert.doesNotMatch(newerCtx, /node README\.md#S1 section/);
  }));

test("worker-run workerNote (codex paste) embeds packed intake block", () =>
  withTempHome(async ({ home }) => {
    const repo = initProject(path.join(home, "proj"));
    const brief = "Role: implementer\nTask: paste-t\nNodes: docs/.agent/README.md#S1\n";
    const note = await workerNote(PLUGIN, repo, "codex", brief);
    assert.match(note, /\[hook:intake -> Worker; not from the Manager\]\n/);
    assert.match(note, /node README\.md#S1 section/);
    assert.ok(INTAKE_BODY_MAX < NOTE_MAX);
  }));
