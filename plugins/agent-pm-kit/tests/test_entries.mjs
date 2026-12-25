// Thin entries (req295 B1.11): a file a command line runs (hooks.json, the launcher table, the CLIs a hook or Python spawns) only calls main() of its lib module.
// Nothing imports an entry, and no file under hooks/, lib/ or skills/ branches on argv[1] (the self-run check is gone).
// Limit: Python-built import URLs (tests/test_parity.py os.path.join) are not parsed; their module is checked by its own parity test.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { claudeEvent, hook, rows, SID, startPayload, stopPayload, withHome } from "./harness.mjs";
import { configDir, readEvent, render, replyIsRead, ruleFiles, tools as claudeTools, transcriptAt } from "../lib/platform/claude.ts";
import { PM, WORKER, role } from "../lib/sticky.ts";
import { HANDLERS, HOOKS } from "../lib/hook-handlers.ts";

test("hook stdin is read by platform adapters", () => {
  const dirs = ["lib", "hooks", "skills"];
  const files = dirs.flatMap((dir) => [".ts", ".mjs"].flatMap((ext) => walk(path.join(PLUGIN, dir), ext)));
  const readsHookStdin = /\bprocess\s*\.\s*stdin\b|\breadFileSync\s*\(\s*0\b/;
  const stdinClis = new Set([
    "lib/launch.mjs", // statusline fallback
    "lib/statusline-core.ts", // statusLine command
    "lib/worker-run.ts", // "-" argument
    "lib/project-docs/notes.ts", // move --stdin
  ]);
  const offenders = files.map((file) => path.relative(PLUGIN, file).split(path.sep).join("/"))
    .filter((file) => !file.startsWith("lib/platform/") && !stdinClis.has(file) && readsHookStdin.test(fs.readFileSync(path.join(PLUGIN, file), "utf8")));
  assert.deepEqual(offenders, []);
});

test("CLAUDE_ env reads stay in platform adapters and allowlisted Claude-specific modules", () => {
  const dirs = ["lib", "hooks", "skills"];
  const files = dirs.flatMap((dir) => [".ts", ".mjs"].flatMap((ext) => walk(path.join(PLUGIN, dir), ext)));
  const readsClaudeEnv = /\benv\s*(?:\.\s*CLAUDE_[A-Z0-9_]+\b(?!\s*=(?!=))|\[\s*["']CLAUDE_[A-Z0-9_]+["']\s*\](?!\s*=(?!=)))/;
  const claudeEnvModules = new Set([
    "lib/account-core.ts", // Claude account discovery
    "lib/memory.ts", // Claude auto-memory report
    "lib/export-usage.ts", // standalone over ssh: the Claude adapter needs the plugin root at load
  ]);
  const offenders = files.map((file) => path.relative(PLUGIN, file).split(path.sep).join("/"))
    .filter((file) => !file.startsWith("lib/platform/") && !claudeEnvModules.has(file) && readsClaudeEnv.test(fs.readFileSync(path.join(PLUGIN, file), "utf8")));
  assert.deepEqual(offenders, []);
});

test("transcript_path reads and JSONL transcript parsing stay in platform adapters", () => {
  const dirs = ["lib", "hooks", "skills"];
  const files = dirs.flatMap((dir) => [".ts", ".mjs"].flatMap((ext) => walk(path.join(PLUGIN, dir), ext)));
  const stripComments = (src) => src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  const readsTranscriptPath = /\btranscript_path\b/;
  const transcriptMarker = /"compact_boundary"|"queued_command"|"tool_use"|"assistant"|\bisSidechain\b|\bisCompactSummary\b|transcript_full\.jsonl|rollout-|\bpromptText\b|\binputRecords\b|\btranscriptRecords\b/;
  const parsesTranscriptJsonl = (src) => /\bJSON\.parse\b/.test(src) && transcriptMarker.test(src);
  const transcriptClis = new Set([
    "lib/worker-harness.ts", // headless worker CLI reads Codex rollout-*.jsonl (out of S1 scope)
    "lib/export-usage.ts", // keeps only the usage block of each record; the Transcript interface exposes content, not usage
  ]);
  const offenders = files.map((file) => path.relative(PLUGIN, file).split(path.sep).join("/"))
    .filter((file) => {
      if (file.startsWith("lib/platform/") || transcriptClis.has(file)) return false;
      const code = stripComments(fs.readFileSync(path.join(PLUGIN, file), "utf8"));
      return readsTranscriptPath.test(code) || parsesTranscriptJsonl(code);
    });
  assert.deepEqual(offenders, []);
});

test("Claude adapter: transcriptAt and readEvent expose Transcript methods", () => withHome(({ write }) => {
  const promptId = SID.replace(/^.{8}/, "aaaa1111");
  const file = write(`${SID}.jsonl`, [
    JSON.stringify({ type: "user", promptId, timestamp: "2026-12-10T00:00:00.000Z", message: { role: "user", content: "hello" } }),
    JSON.stringify({ type: "assistant", timestamp: "2026-12-10T00:00:05.000Z", message: { role: "assistant", content: [{ type: "tool_use", id: "tu1", name: "Agent", input: {} }, { type: "text", text: "done" }] } }),
  ].join("\n") + "\n");
  const t = transcriptAt(file);
  assert.equal(t.ref, file);
  assert.equal(t.sessionKey, SID.slice(0, 8));
  assert.equal(t.firstPrompt(), "hello");
  assert.equal(t.lastAssistantText(), "done");
  assert.equal(t.toolUseTime("tu1"), Date.parse("2026-12-10T00:00:05.000Z"));
  assert.deepEqual(t.compactState("t1"), { queued: false, boundary: null });
  assert.deepEqual(t.managerMessages().map((m) => m.key), [`${SID.slice(0, 8)}.aaaa1111`]);
  const ev = readEvent(JSON.stringify({ transcript_path: file }));
  assert.equal(ev.transcript?.ref, file);
  assert.equal(ev.transcript?.firstPrompt(), "hello");
  const sub = readEvent(JSON.stringify({ hook_event_name: "SubagentStop", agent_id: "a1", agent_type: "agent-pm-kit:implementer", agent_transcript_path: file }));
  assert.equal(sub.event, "SubagentStop");
  assert.deepEqual(sub.subagent, { id: "a1", type: "agent-pm-kit:implementer", transcriptRef: file });
}));

test("Claude adapter: replyIsRead, configDir, ruleFiles", () => withHome(({ home, write }) => {
  assert.equal(replyIsRead({}), true);
  assert.equal(replyIsRead({ CLAUDE_CODE_ENTRYPOINT: "sdk-cli" }), false);
  assert.equal(replyIsRead({ CLAUDE_CODE_ENTRYPOINT: "sdk-cli", T3CODE_THREAD_ID: "t1" }), true);
  const customCfg = path.join(home, "custom-claude");
  assert.equal(configDir({ CLAUDE_CONFIG_DIR: customCfg }), path.resolve(customCfg));
  const userMd = write("custom-claude/CLAUDE.md", "# user\n");
  const rootMd = write("proj/CLAUDE.md", "# root\n");
  const dotMd = write("proj/.claude/CLAUDE.md", "# dot\n");
  const localMd = write("proj/sub/CLAUDE.local.md", "# local\n");
  const rf = ruleFiles(path.join(home, "proj", "sub"), { CLAUDE_CONFIG_DIR: customCfg });
  assert.equal(rf.user, path.resolve(userMd));
  assert.equal(rf.project.includes(rf.user), false);
  assert.deepEqual(rf.project.slice(-3), [rootMd, dotMd, localMd]);
}));

test("Claude hook input accepts empty stdin and rejects malformed events", () => {
  assert.deepEqual(readEvent(""), readEvent("{}"));
  for (const stdin of ["{", "null", "[]", "0", "false", '""']) {
    assert.throws(() => readEvent(stdin), SyntaxError, stdin);
  }
});

test("tool matchers of HOOKS match claude.tools and readEvent classifies every tool", () => {
  const matcherNames = ["PreToolUse", "PostToolUse"]
    .flatMap((event) => HOOKS[event])
    .flatMap((group) => (group.matcher ? group.matcher.split("|") : []));
  const tableNames = Object.values(claudeTools).flat();
  assert.deepEqual([...new Set(matcherNames)].sort(), [...tableNames].sort());
  for (const [kind, names] of Object.entries(claudeTools)) {
    for (const name of names) {
      assert.equal(readEvent(JSON.stringify({ tool_name: name })).tool?.kind, kind, name);
    }
  }
  assert.equal(readEvent(JSON.stringify({ tool_name: "UnknownTool" })).tool?.kind, null);
});

const PLUGIN = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SELF = path.normalize(fileURLToPath(import.meta.url));

const walk = (dir, ext) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
  if (d.name === "node_modules") return [];
  const p = path.join(dir, d.name);
  return d.isDirectory() ? walk(p, ext) : d.name.endsWith(ext) ? [p] : [];
});

// Every file a command line runs: hooks.json, the launcher itself and its node table, the CLIs spawned by a hook or Python (account: _paths.py; detach: startDetached).
const ENTRIES = new Set((() => {
  const hooks = JSON.parse(fs.readFileSync(path.join(PLUGIN, "hooks", "hooks.json"), "utf8"));
  const fromHooks = Object.values(hooks.hooks).flatMap((groups) => groups.flatMap((g) => g.hooks.map((h) => h.args[0].replace("${CLAUDE_PLUGIN_ROOT}/", ""))));
  const launch = [...fs.readFileSync(path.join(PLUGIN, "lib", "launch.mjs"), "utf8").matchAll(/\["node", "([^"]+)"\]/g)].map((m) => m[1]);
  // one file per handler: sessions that loaded a hooks.json naming them still start them
  const single = Object.keys(HANDLERS).map((n) => `${n.startsWith("notes-") ? "skills/project-docs/hooks" : "hooks"}/${n}.mjs`);
  return [...fromHooks, ...launch, ...single, "lib/launch.mjs", "lib/account.mjs", "lib/detach.mjs", "lib/transcripts.mjs", "skills/delegation-orchestrator/scripts/worker_run.mjs", "tools/worktree_set.mjs", "tools/migrate.mjs", "tools/project_rules.mjs"].map((rel) => path.normalize(path.join(PLUGIN, rel)));
})());

// Computed `import(<expression>)` sites: file -> the one plugin file its expression names (notes-stop test: the core by its CORE constant).
// null: the caller names the module (runInWorker: a library .ts, held to that by tools/build_plugin.ts).
const COMPUTED_IMPORTS = new Map([
  ["lib/run-tool-core.ts", null],
  ["lib/launch.mjs", null], // the entry its own table names, under the root it reads
  ["tests/test_plugin_root.mjs", "lib/plugin-root.ts"],
  ["tests/test_run_tool.mjs", "lib/run-tool.mjs"],
  ["tests/test_notes_stop.mjs", "skills/project-docs/hooks/notes-stop-core.ts"],
  ["tests/test_lang.mjs", "lib/project-docs/lang/index.ts"],
]);

test("thin entries: the entry set is non-empty and every entry exists", () => {
  assert.notEqual(ENTRIES.size, 0);
  for (const e of ENTRIES) assert.ok(fs.existsSync(e), e);
});

test("hook entry without a platform logs one hook error and exits 0", () => withHome(({ home, state, run }) => {
  const r = run(hook("bootstrap.mjs"), [], { input: startPayload(home), platform: null });
  assert.equal(r.rc, 0, r.err);
  assert.equal(r.out, "");
  assert.equal(r.err.trim().split(/\r?\n/).length, 1);
  const errors = rows(path.join(state, "hook-errors.log"));
  assert.equal(errors.length, 1);
  assert.match(errors[0].msg, /missing --platform/);
}));

test("unknown hook platforms log one hook error and exit 0", () => {
  for (const platform of ["other"]) withHome(({ home, state, run }) => {
    const r = run(hook("bootstrap.mjs"), ["--platform", platform], { input: startPayload(home) });
    assert.equal(r.rc, 0, r.err);
    assert.equal(rows(path.join(state, "hook-errors.log")).length, 1);
  });
});

test("Claude hook I/O: payload fields, role signals and exact output", () => {
  const ev = claudeEvent(stopPayload("project", { stop_hook_active: true, agent_id: "worker", model: "claude-haiku-5-5" }));
  assert.equal(ev.platform, "claude");
  assert.equal(ev.event, "Stop");
  assert.equal(ev.sessionId, SID);
  assert.equal(ev.stopActive, true);
  assert.equal(ev.model, "claude-haiku-5-5");
  assert.equal(role(ev, {}), WORKER);
  assert.equal(role(claudeEvent(startPayload("project")), {}), PM);
  assert.equal(render({ kind: "block", reason: "Try again." }), '{"decision":"block","reason":"Try again."}');
  const prompt = claudeEvent({ hook_event_name: "UserPromptSubmit", prompt: "Role: implementer\nTask: test" });
  assert.equal(role(prompt, {}), WORKER);
  assert.equal(render({ kind: "context", event: prompt.event, text: "Line 1\nLine 2" }), '{"hookSpecificOutput":{"hookEventName":"UserPromptSubmit","additionalContext":"Line 1\\nLine 2"}}');
});

test("role(): the T3 sender line in front of a delegated first prompt does not hide the brief; the scheduled-task header does", () => {
  const SENDER = '[T3 Code: the agent in T3 thread "thread-1" sent this message, not the user.]';
  const SCHED = '[T3 Code: scheduled task "nightly" sent this prompt, not the user typing in this chat.]';
  const first = (prompt) => role(claudeEvent({ hook_event_name: "UserPromptSubmit", prompt }), {});
  assert.equal(first(`${SENDER}\nRole: implementer\nTask: x`), WORKER);
  assert.equal(first(`${SENDER}\n\nRole: reviewer\nTask: x`), WORKER); // blank line after the header
  assert.equal(first(`${SENDER}\r\nAct as the tester sub-agent for this task.\r\n\r\nTask: x`), WORKER); // T3 wrapper sentence
  assert.equal(first(`${SENDER}\nPlease review the diff and tell me what is wrong.`), PM);
  assert.equal(first(`${SENDER}\nRole: you are my reviewer`), PM);
  assert.equal(first(`${SCHED}\nRole: implementer\nTask: x`), PM); // standing prompt of a scheduled task: PM rules
  assert.equal(first("Role: implementer\nTask: x"), WORKER); // no header: unchanged
});

test("hooks/: only command entries and hooks.json", () => {
  const dir = path.join(PLUGIN, "hooks");
  const entries = [...ENTRIES].filter((e) => path.dirname(e) === dir).map((e) => path.basename(e));
  assert.deepEqual(fs.readdirSync(dir).sort(), ["hooks.json", ...entries].sort());
});

test("TypeScript port: .mjs under lib, hooks and project-docs hooks are entries or launch/run-tool", () => {
  const dirs = ["lib", "hooks", "skills/project-docs/hooks"];
  const allowed = new Set([
    ...ENTRIES,
    ...["lib/launch.mjs", "lib/run-tool.mjs"].map((rel) => path.normalize(path.join(PLUGIN, rel))),
  ]);
  const offenders = dirs.flatMap((d) => walk(path.join(PLUGIN, d), ".mjs")).filter((f) => !allowed.has(path.normalize(f)));
  assert.deepEqual(offenders.map((f) => path.relative(PLUGIN, f).split(path.sep).join("/")), []);
});

test("thin entries: no file under hooks/, lib/ or skills/ branches on argv[1] or keeps an isDirectRun / isMain self-run check", () => {
  const hits = ["hooks", "lib", "skills"].flatMap((d) => walk(path.join(PLUGIN, d), ".mjs")).filter((f) => /argv\[1\]|isDirectRun|isMain/.test(fs.readFileSync(f, "utf8")));
  assert.deepEqual(hits.map((f) => path.relative(PLUGIN, f)), []);
});

test("thin entries: no module or test imports an entry file (static, dynamic, and template-built import specifiers; Python `from './x.mjs'` strings)", () => {
  const specs = /\b(?:from|import)\s*\(?\s*["']([^"']+\.mjs)["']|from \$\{JSON\.stringify\(new URL\("([^"]+\.mjs)"/g; // static, side-effect, dynamic import; template-built
  const files = [...walk(PLUGIN, ".mjs"), ...walk(path.join(PLUGIN, "tests"), ".py")].filter((f) => path.normalize(f) !== SELF);
  const offenders = [];
  for (const f of files) {
    for (const m of fs.readFileSync(f, "utf8").matchAll(specs)) {
      const spec = m[1] ?? m[2];
      const base = f.endsWith(".py") ? PLUGIN : path.dirname(f); // a Python test's node snippet resolves from the plugin root
      const target = path.normalize(path.resolve(base, spec));
      if (ENTRIES.has(target)) offenders.push(`${path.relative(PLUGIN, f)} -> ${spec}`);
    }
  }
  assert.deepEqual(offenders, []);
});

test("thin entries: every computed import() (non-literal specifier) is allowlisted; its target exists and is no entry; no allowlist entry is stale", () => {
  const computed = /\bimport\(\s*(?!["'])/;
  const files = [...walk(PLUGIN, ".mjs"), ...walk(PLUGIN, ".ts")].filter((f) => path.normalize(f) !== SELF);
  const found = new Set(files.filter((f) => computed.test(fs.readFileSync(f, "utf8"))).map((f) => path.relative(PLUGIN, f).split(path.sep).join("/")));
  assert.deepEqual([...found].filter((f) => !COMPUTED_IMPORTS.has(f)), []);
  assert.deepEqual([...COMPUTED_IMPORTS.keys()].filter((f) => !found.has(f)), []);
  assert.deepEqual([...COMPUTED_IMPORTS.values()].filter((t) => t !== null).filter((t) => !fs.existsSync(path.join(PLUGIN, t)) || ENTRIES.has(path.normalize(path.join(PLUGIN, t)))), []);
});

test("no hook spawns uv directly: Python tools start through lib/run-tool-core.ts (tools.json path, --quiet, --no-project)", () => {
  for (const d of [path.join(PLUGIN, "hooks"), path.join(PLUGIN, "skills", "project-docs", "hooks")]) for (const f of fs.readdirSync(d).filter((n) => n.endsWith(".mjs"))) {
    assert.doesNotMatch(fs.readFileSync(path.join(d, f), "utf8"), /spawn(Sync)?\(\s*"uv"/, f);
  }
});

test("hook errors: only config-links writes stderr from hook code (its manual relink); every other hook error goes through hookError (lib/hook-errors.ts)", () => {
  // hook code = hooks/ entries + the lib modules their entries run (entry split: lib/<name>.ts)
  const bodies = [...fs.readdirSync(path.join(PLUGIN, "hooks")).filter((n) => n.endsWith(".mjs")).map((n) => path.join(PLUGIN, "hooks", n)), ...["config-links", "dispatch-log", "lang-check", "pace"].map((n) => path.join(PLUGIN, "lib", `${n}.ts`))];
  const direct = [...new Set(bodies.filter((f) => /process\.stderr\.write/.test(fs.readFileSync(f, "utf8"))).map((f) => path.basename(f)))];
  assert.deepEqual(direct, ["config-links.ts"]);
});
