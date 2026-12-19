// SPDX-License-Identifier: MIT
// S2 hooks + stable launcher, driven as Claude Code drives them (payload on stdin, temp home: see harness.mjs).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { NAME } from "../lib/paths.ts";
import { isBrief } from "../lib/sticky.ts";
import { OVR_HEAD, codexStale, rulesSha, staleCopies } from "../lib/rules.ts";
import { CHILD_WAIT_MS, PLUGIN, PLUGIN_VERSION, SID, SOURCE_PLUGIN, currentRecord, hook, joinMigrate, rows, startPayload, stopPayload, withHome } from "./harness.mjs";

const KEY = "7bc0261905eb"; // sha256("uuid-default")[:12], independent implementation (hashlib)

test("session-acct: default dir, then a named dir inside T3, one row each", () => withHome(({ home, state, run, write }) => {
  write(".claude.json", { oauthAccount: { accountUuid: "uuid-default" } });
  fs.mkdirSync(path.join(home, ".claude"));
  write(".claude-b/.claude.json", { oauthAccount: { accountUuid: "uuid-b" } });
  const t0 = Math.floor(Date.now() / 1000);
  assert.equal(run(hook("session-acct.mjs"), [], { input: startPayload(home) }).rc, 0);
  assert.equal(run(hook("session-acct.mjs"), [], { input: startPayload(home, "resume"), extraEnv: { CLAUDE_CONFIG_DIR: path.join(home, ".claude-b"), T3CODE_THREAD_ID: "thread:delegated-task:x" } }).rc, 0);
  const [a, b] = rows(path.join(state, "session-acct.jsonl"));
  assert.ok(a.t >= t0 && a.t <= Math.floor(Date.now() / 1000));
  assert.deepEqual({ ...a, t: 0 }, { t: 0, session_id: SID, acct: KEY, cfg: ".claude", source: "startup", thread: "" });
  assert.deepEqual(Object.keys(b), ["t", "session_id", "acct", "cfg", "source", "thread"]);
  assert.equal(b.cfg, ".claude-b");
  assert.match(b.acct, /^[0-9a-f]{12}$/);
  assert.notEqual(b.acct, KEY);
  assert.equal(b.source, "resume");
  assert.equal(b.thread, "thread:delegated-task:x");
  assert.equal(run(hook("session-acct.mjs"), [], { input: startPayload(home), extraEnv: { AGENT_PM_KIT_WORKER: "run-1", T3CODE_THREAD_ID: "parent" } }).rc, 0);
  assert.equal(rows(path.join(state, "session-acct.jsonl"))[2].thread, "thread:delegated-task:worker-run:run-1");
}));

test("session-acct: no login -> acct null; malformed payload -> exit 0, no row", () => withHome(({ home, state, run }) => {
  assert.equal(run(hook("session-acct.mjs"), [], { input: "{not json" }).rc, 0);
  assert.equal(fs.existsSync(path.join(state, "session-acct.jsonl")), false);
  run(hook("session-acct.mjs"), [], { input: startPayload(home, "compact") });
  assert.equal(rows(path.join(state, "session-acct.jsonl"))[0].acct, null);
}));

test("session-acct --platform codex: the Codex budget key and CODEX_HOME's dir name, never the Claude login", () => withHome(({ home, state, run, write }) => {
  write(".claude.json", { oauthAccount: { accountUuid: "uuid-default" } });
  const extraEnv = { CODEX_HOME: path.join(home, ".codex-b") };
  assert.equal(run(hook("session-acct.mjs"), [], { input: startPayload(home), extraEnv, platform: "codex" }).rc, 0);
  assert.deepEqual({ ...rows(path.join(state, "session-acct.jsonl"))[0], t: 0 }, { t: 0, session_id: SID, acct: "codex", cfg: ".codex-b", source: "startup", thread: "" });
}));

test("last-stop: epoch seconds per session; ids that are not a UUID write nothing", () => withHome(({ home, state, run }) => {
  const t0 = Math.floor(Date.now() / 1000);
  assert.equal(run(hook("last-stop.mjs"), [], { input: stopPayload(home) }).rc, 0);
  const t = Number(fs.readFileSync(path.join(state, "last-stop", SID), "utf8"));
  assert.ok(t >= t0 && t <= Math.floor(Date.now() / 1000));
  for (const input of [stopPayload(home, { session_id: "../../evil-0000-0000-0000-000000000000" }), "", "{bad"]) assert.equal(run(hook("last-stop.mjs"), [], { input }).rc, 0);
  assert.deepEqual(fs.readdirSync(path.join(state, "last-stop")), [SID]);
}));

test("session-note: PM by default (Kit tools block, no worker note), Worker for a subagent or a brief, English header", () => withHome(({ home, run, write }) => {
  const ctx = (input, extraEnv) => {
    const r = run(hook("session-note.mjs"), [], { input, extraEnv });
    assert.equal(r.rc, 0);
    const o = JSON.parse(r.out).hookSpecificOutput;
    assert.equal(o.hookEventName, "SessionStart");
    return o.additionalContext;
  };
  const pm = ctx(startPayload(home));
  assert.match(pm, /-> PM;/);
  assert.match(pm, /^Kit tools:\n/m);
  assert.doesNotMatch(pm, /Follow your brief/);
  assert.match(ctx(startPayload(home, "startup", { agent_id: "a1" })), /-> Worker;/);
  assert.match(ctx(startPayload(home), { T3CODE_THREAD_ID: "thread:delegated-task:x" }), /-> Worker;/);
  assert.match(ctx(startPayload(home), { AGENT_PM_KIT_WORKER: "run-1" }), /-> Worker;/);
  assert.match(ctx(startPayload(home), { AGENT_PM_KIT_WORKER: "" }), /-> PM;/);
  write("t.jsonl", JSON.stringify({ type: "user", message: { content: "Role: implementer\nTask: x" } }) + "\n");
  assert.match(ctx(startPayload(home, "compact")), /-> Worker;/);
  assert.doesNotMatch(ctx(startPayload(home, "startup", { agent_id: "a1" })), /[　-鿿]/);
}));

test("session-note: a Worker note has no report-language line, module language on or off (the module's own text carries it)", () => withHome(({ home, run, write }) => {
  const worker = () => JSON.parse(run(hook("session-note.mjs"), [], { input: startPayload(home, "startup", { agent_id: "a1" }) }).out).hookSpecificOutput.additionalContext;
  assert.doesNotMatch(worker(), /in English/); // no setup yet: module on
  write(".agent-pm-kit/setup.json", { choice: "import", rules: ["roles"], modules: [] });
  assert.doesNotMatch(worker(), /in English/);
}));

test("session-note: Worker notes (SessionStart, SubagentStart) carry one intake command line for this install's docs_graph.py under uv run; the PM note has none", () => withHome(({ home, run }) => {
  const tool = `${PLUGIN.split(path.sep).join("/")}/skills/project-docs/tools/docs_graph.py`;
  assert.ok(fs.existsSync(tool), tool);
  const intake = `Intake command: uv run --no-project --quiet "${tool}" around <id>, once per id on your brief's Nodes: line.`;
  const lines = (input) => JSON.parse(run(hook("session-note.mjs"), [], { input }).out).hookSpecificOutput.additionalContext.split("\n");
  assert.equal(lines(startPayload(home, "startup", { agent_id: "a1" })).filter((l) => l === intake).length, 1);
  assert.equal(lines({ session_id: SID, transcript_path: path.join(home, "t.jsonl"), cwd: home, agent_id: "a1", agent_type: "agent-pm-kit:implementer", hook_event_name: "SubagentStart" }).filter((l) => l === intake).length, 1);
  assert.equal(lines(startPayload(home)).filter((l) => l.startsWith("Intake command:")).length, 0); // PM: no intake line
}));

test("session-note dispatch-only (state store on, layout: off): a Worker gets no project-docs, no @@ notes, intake for req: ids only; a full project keeps the project-docs line and the per-id intake", () => withHome(({ home, run, write }) => {
  const tool = `${PLUGIN.split(path.sep).join("/")}/skills/project-docs/tools/docs_graph.py`;
  const project = (name, marker) => {
    write(`${name}/.git/HEAD`, "ref: refs/heads/main\n");
    write(`${name}/docs/.agent/.project-docs`, marker);
    return path.join(home, name);
  };
  const dispatch = project("dispatch", "layout: off\n");
  const full = project("full", "");
  const ctx = (cwd, extra = {}) => {
    const r = run(hook("session-note.mjs"), [], { input: { session_id: SID, transcript_path: path.join(home, "t.jsonl"), cwd, hook_event_name: "SessionStart", source: "startup", ...extra } });
    assert.equal(r.rc, 0);
    return JSON.parse(r.out).hookSpecificOutput.additionalContext;
  };
  const intakeOf = (text) => text.split("\n").filter((l) => l.startsWith("Intake command"));
  const dispatchIntake = `Intake command: uv run --no-project --quiet "${tool}" around <id>, once per id on your brief's Nodes: line (dispatch-only: req:<n>, code path and docs/ ids).`;
  const fullIntake = `Intake command: uv run --no-project --quiet "${tool}" around <id>, once per id on your brief's Nodes: line.`;
  const w = ctx(dispatch, { agent_id: "a1" });
  assert.match(w, /Do not load project-docs/);
  assert.doesNotMatch(w, /delegation-orchestrator/);
  assert.doesNotMatch(w, /Load agent-pm-kit:project-docs/);
  assert.match(w, /Write no `@@` hidden notes/);
  assert.deepEqual(intakeOf(w), [dispatchIntake]);
  const wf = ctx(full, { agent_id: "a1" });
  assert.match(wf, /Load agent-pm-kit:project-docs only before creating/);
  assert.doesNotMatch(wf, /@@/);
  assert.deepEqual(intakeOf(wf), [fullIntake]);
  const sub = (cwd) => JSON.parse(run(hook("session-note.mjs"), [], { input: { session_id: SID, transcript_path: path.join(home, "t.jsonl"), cwd, agent_id: "a1", agent_type: "agent-pm-kit:implementer", hook_event_name: "SubagentStart" } }).out).hookSpecificOutput.additionalContext;
  const sd = sub(dispatch);
  assert.doesNotMatch(sd, /skills[\\/]project-docs[\\/]SKILL\.md/);
  assert.match(sd, /write no @@ hidden notes/);
  assert.deepEqual(intakeOf(sd), [dispatchIntake]);
  assert.match(sub(full), /skills[\\/]project-docs[\\/]SKILL\.md/);
  assert.deepEqual(intakeOf(sub(full)), [fullIntake]);
}));

// Rules fixtures. Expectations are read from the shipped tree by literal file names, never through lib/rules.ts.
const ruleText = (f) => fs.readFileSync(path.join(PLUGIN, "rules", f), "utf8").trim();
const PM_CORE = ["decision-gate", "execution", "git", "personal-memory", "roles"], WORKER_CORE = ["worker"], SHARED_CORE = ["decision-gate", "execution", "git", "project-rules", "role-rules", "roles"];
const SHARED_MODS = ["language", "source-tags", "writing", "line-breaks", "commits", "efficiency", "code-search-auto", "web-research"]; // binds all, the fresh-install set
const OFFERED = [...SHARED_MODS.slice(0, 1), "reply-shape", ...SHARED_MODS.slice(1, 7), "code-search-builtin", "web-research"]; // manifest order
const SPLIT_SET = { ...Object.fromEntries(PM_CORE.map((n) => [`pm/${n}`, `pm/${n}.md`])), ...Object.fromEntries(SHARED_CORE.map((n) => [`shared/${n}`, `shared/${n}.md`])), ...Object.fromEntries(WORKER_CORE.map((n) => [`worker/${n}`, `worker/${n}.md`])),
  ...Object.fromEntries(SHARED_MODS.map((n) => [`shared/${n}`, `modules/${n}.md`])), "pm/reply-shape": "modules/reply-shape.md" };
const HOOK_LIMIT = 9_000; // characters of one hook note, header included; Claude Code cuts at 10,000
const directoryLink = (target, link) => {
  fs.mkdirSync(path.dirname(link), { recursive: true });
  fs.symlinkSync(target, link, "junction");
};
const removeDirectoryLink = (link) => {
  if (!fs.lstatSync(link, { throwIfNoEntry: false })) return;
  if (fs.lstatSync(link).isSymbolicLink()) fs.unlinkSync(link);
  else fs.rmdirSync(link);
};
const roleNote = ({ home, run }, payload, extraEnv) => {
  const x = run(hook("role-rules.mjs"), [], { input: payload, extraEnv });
  assert.equal(x.rc, 0, x.err);
  return x.out ? JSON.parse(x.out).hookSpecificOutput.additionalContext : "";
};
const agentStart = ({ home, run }, agent_type = "agent-pm-kit:implementer") => {
  const x = run(hook("session-note.mjs"), [], { input: { session_id: SID, transcript_path: path.join(home, "t.jsonl"), cwd: home, agent_id: "a1", agent_type, hook_event_name: "SubagentStart" } });
  assert.equal(x.rc, 0, x.err);
  if (!x.out) return "";
  const o = JSON.parse(x.out).hookSpecificOutput;
  assert.equal(o.hookEventName, "SubagentStart");
  return o.additionalContext;
};
/** An install as setup leaves it: the copies, the record and a real link to shared/. */
function installSplit({ home, write }, rec = {}) {
  for (const [name, src] of Object.entries(SPLIT_SET)) write(`.${NAME}/rules/${name}.md`, ruleText(src) + "\n");
  write(`.${NAME}/setup.json`, { choice: "import", installed: Object.keys(SPLIT_SET), modules: OFFERED.filter((n) => n !== "code-search-builtin"), offered: OFFERED, ...rec });
  const link = path.join(home, ".claude", "rules", NAME);
  removeDirectoryLink(link);
  if (rec.choice !== "skip") directoryLink(path.join(home, `.${NAME}`, "rules", "shared"), link);
}
/** An install from before the split: one flat set, worker.md with its role table; global as a whole. */
const FLAT_WORKER = "# Worker\n\n| Role | May |\n\n- old flat contract";
function installFlat({ home, write }, rec = {}) {
  write(`.${NAME}/rules/worker.md`, FLAT_WORKER + "\n");
  for (const n of ["git", "commits", "reply-shape"]) write(`.${NAME}/rules/${n}.md`, `# ${n}\n\n- old flat ${n}\n`);
  write(`.${NAME}/setup.json`, { choice: "import", installed: ["git", "worker", "reply-shape", "commits"], modules: ["reply-shape", "commits"], offered: OFFERED, ...rec });
  const link = path.join(home, ".claude", "rules", NAME);
  removeDirectoryLink(link);
  directoryLink(path.join(home, `.${NAME}`, "rules"), link);
}

test("shared rules leave the default worker role in worker/", () => {
  const shared = path.join(PLUGIN, "rules", "shared");
  const texts = fs.readdirSync(shared).filter((name) => name.endsWith(".md")).map((name) => fs.readFileSync(path.join(shared, name), "utf8"));
  assert.ok(texts.some((text) => /start note that says Worker/.test(text) && /otherwise you are the PM/.test(text)));
  for (const text of texts) assert.doesNotMatch(text, /No role line:/i);
  assert.match(ruleText("worker/worker.md"), /No role line: implementer\./);
});

test("role-rules: a PM gets pm/, a worker worker/, each whole in one note under the limit; a file the person added loads; no shared text twice", () => withHome((h) => {
  installSplit(h);
  const pm = roleNote(h, startPayload(h.home));
  assert.match(pm, /^\[hook:role-rules -> PM; not from the Manager\]\n/);
  for (const f of [...PM_CORE.map((n) => `pm/${n}.md`), "modules/reply-shape.md"]) assert.ok(pm.includes(ruleText(f)), f);
  const worker = roleNote(h, startPayload(h.home), { T3CODE_THREAD_ID: "thread:delegated-task:x" });
  assert.match(worker, /^\[hook:role-rules -> Worker; not from the Manager\]\n/);
  for (const f of WORKER_CORE.map((n) => `worker/${n}.md`)) assert.ok(worker.includes(ruleText(f)), f);
  for (const [who, note] of Object.entries({ pm, worker })) {
    assert.ok(note.length < HOOK_LIMIT, `${who}: ${note.length}`);
    assert.doesNotMatch(note, /Rules past the note limit/, who);
    for (const n of SHARED_CORE) assert.ok(!note.includes(ruleText(`shared/${n}.md`)), `${who} ${n}`);
  }
  assert.ok(!pm.includes(ruleText("worker/worker.md")) && !worker.includes(ruleText("pm/personal-memory.md")));
  h.write(`.${NAME}/rules/pm/mine.md`, "# Mine\n\n- my PM rule\n");
  assert.ok(roleNote(h, startPayload(h.home)).includes("- my PM rule"));
}));

test("role-rules: registered for startup, clear and compact, not for resume (the transcript still holds the copy); every registered start gives the whole text again", () => withHome((h) => {
  installSplit(h);
  const groups = JSON.parse(fs.readFileSync(path.join(PLUGIN, "hooks", "hooks.json"), "utf8")).hooks.SessionStart.filter((g) => g.hooks.some((x) => x.args[0].endsWith("/role-rules.mjs")));
  assert.equal(groups.length, 1);
  const runs = (source) => new RegExp(`^(${groups[0].matcher})$`).test(source);
  assert.deepEqual(["startup", "resume", "clear", "compact"].filter(runs), ["startup", "clear", "compact"]);
  const first = roleNote(h, startPayload(h.home));
  for (const source of ["clear", "compact"]) assert.equal(roleNote(h, startPayload(h.home, source)), first, source);
}));

test("role-rules: silent when this config dir does not load the rules: no setup, declined, not linked; and on a pre-split install", () => withHome((h) => {
  const silent = (why, extraEnv) => {
    assert.equal(roleNote(h, startPayload(h.home), extraEnv), "", why);
    assert.equal(roleNote(h, startPayload(h.home), { ...extraEnv, T3CODE_THREAD_ID: "thread:delegated-task:x" }), "", `${why}, worker`);
  };
  silent("no setup");
  installSplit(h, { choice: "skip" });
  silent("declined");
  installSplit(h);
  silent("config dir without the link", { CLAUDE_CONFIG_DIR: path.join(h.home, ".claude-b") });
  installFlat(h);
  silent("pre-split: the whole set is global");
  assert.equal(fs.existsSync(path.join(h.state, "hook-errors.log")), false);
}));

test("role-rules: a link to another installed audience does not count as the shared rules link", () => withHome((h) => {
  installSplit(h);
  const link = path.join(h.home, ".claude", "rules", NAME);
  removeDirectoryLink(link);
  directoryLink(path.join(h.state, "rules", "pm"), link);
  assert.equal(roleNote(h, startPayload(h.home)), "");
}));

test("role-rules: rules past the note limit are named by path, never cut; the note stays under the limit", () => withHome((h) => {
  installSplit(h);
  const big = h.write(`.${NAME}/rules/pm/aaa.md`, `# Big\n\n${"- a long line of mine\n".repeat(400)}`);
  const pm = roleNote(h, startPayload(h.home));
  assert.ok(pm.length < HOOK_LIMIT, String(pm.length));
  assert.ok(pm.endsWith(`Rules past the note limit, read first: ${big}`), pm.slice(-200));
  assert.ok(!pm.includes("a long line of mine") && pm.includes(ruleText("pm/personal-memory.md")));
}));

test("session-note SubagentStart: a pm-kit worker agent gets worker/ when the shared rules load globally; any other agent type gets nothing", () => withHome((h) => {
  installSplit(h);
  const c = agentStart(h, "agent-pm-kit:reviewer");
  assert.match(c, /^\[hook:session-note -> Worker; not from the Manager\]\n/);
  for (const n of WORKER_CORE) assert.ok(c.includes(ruleText(`worker/${n}.md`)), n);
  for (const n of SHARED_CORE) assert.ok(!c.includes(ruleText(`shared/${n}.md`)), n);
  for (const n of SHARED_MODS) assert.ok(!c.includes(ruleText(`modules/${n}.md`)), n);
  assert.ok(c.length < HOOK_LIMIT, String(c.length));
  assert.doesNotMatch(c, /Rules past the note limit|no CLAUDE\.md is loaded|Project instructions/); // CLAUDE.md files load as in any session
  assert.match(c, /^Context cap, soft .*model not known here/m);
  assert.ok(c.includes(path.join(PLUGIN, "skills", "project-docs", "SKILL.md")));
  for (const t of ["general-purpose", "Explore", "other-plugin:reviewer"]) assert.equal(agentStart(h, t), "", t);
}));

test("session-note SubagentStart: rules not global -> worker/ whole, then shared/ as far as the note holds, the rest by path; modules follow the choice", () => withHome((h) => {
  const paths = (c) => (/Rules past the note limit, read first: (.*)$/.exec(c)?.[1] ?? "").split(", ").filter(Boolean);
  const given = (c, f) => c.includes(ruleText(f)) || paths(c).some((p) => fs.readFileSync(p, "utf8").trim() === ruleText(f));
  const check = (why, on, off) => {
    const c = agentStart(h);
    assert.ok(c.length < HOOK_LIMIT, `${why}: ${c.length}`);
    for (const n of WORKER_CORE) assert.ok(c.includes(ruleText(`worker/${n}.md`)), `${why}: ${n}`);
    for (const f of [...SHARED_CORE.map((n) => `shared/${n}.md`), ...on.map((n) => `modules/${n}.md`)]) assert.ok(given(c, f), `${why}: ${f} missing`);
    for (const n of off) assert.ok(!given(c, `modules/${n}.md`), `${why}: ${n} given`);
  };
  check("no setup: the fresh-install set, from the plugin", SHARED_MODS, ["code-search-builtin", "reply-shape"]);
  h.write(`.${NAME}/setup.json`, { choice: "import", modules: ["commits", "code-search-builtin"], offered: OFFERED }); // no link in this config dir
  check("Built-in answered", ["commits", "code-search-builtin"], ["code-search-auto", "language", "reply-shape"]);
  installSplit(h, { choice: "skip", modules: [] }); // copies there for another platform, rules declined here
  fs.rmSync(path.join(h.home, ".claude"), { recursive: true, force: true });
  check("declined: no module", [], [...SHARED_MODS, "reply-shape"]);
}));

test("pre-split install (migration pending): a worker agent whose config dir loads the old set gets no second copy; one that does not gets the old flat contract", () => withHome((h) => {
  installFlat(h);
  let c = agentStart(h);
  assert.doesNotMatch(c, /Worker rules:|old flat/);
  const fallback = c.split("\n").find((line) => line.startsWith("If your loaded instructions lack the Worker section"));
  assert.ok(fallback?.includes(path.join(h.state, "rules", "worker.md")), c);
  assert.ok(fallback?.includes(path.join(h.state, "rules", "git.md")), c);
  assert.match(c, /^Intake command/m);
  fs.rmSync(path.join(h.home, ".claude"), { recursive: true });
  c = agentStart(h);
  assert.ok(c.includes(FLAT_WORKER) && c.includes("- old flat commits"), c);
  assert.doesNotMatch(c, /old flat git|old flat reply-shape/); // as that layout gave it: worker.md + the modules that bind workers
}));

test("session-note --worker-note: project CLAUDE.md files of the project dir and its ancestors named as read-first, outermost first; none -> no line", () => withHome(({ home, run, write }) => {
  const line = (cwd) => {
    const r = run(hook("session-note.mjs"), ["--worker-note", "--platform", "antigravity", cwd]);
    return r.out.split("\n").find((l) => l.startsWith("Project instructions"));
  };
  // Files above the temp home are the machine's, not the fixture's: listed by a walk of their own (names literal, outermost first).
  const above = [];
  for (let d = path.dirname(home); ; d = path.dirname(d)) {
    above.unshift(...["CLAUDE.md", path.join(".claude", "CLAUDE.md"), "CLAUDE.local.md"].map((f) => path.join(d, f)).filter((f) => fs.existsSync(f)));
    if (path.dirname(d) === d) break;
  }
  const expect = (files) => (files.length ? `Project instructions, not loaded for you: read first, before anything else (they name the definition of done): ${files.join(", ")}.` : undefined);
  const sub = path.join(home, "proj", "pkg");
  fs.mkdirSync(sub, { recursive: true });
  assert.equal(line(sub), expect(above));
  write(".claude/CLAUDE.md", "user file: Claude only\n");
  write("proj/CLAUDE.md", "p\n");
  write("proj/.claude/CLAUDE.md", "p2\n");
  write("proj/pkg/CLAUDE.local.md", "l\n");
  assert.equal(line(sub), expect([...above, path.join(home, "proj", "CLAUDE.md"), path.join(home, "proj", ".claude", "CLAUDE.md"), path.join(sub, "CLAUDE.local.md")]));
}));

test("agents/: one worker agent per role, CLAUDE.md files loaded (shared rules, project rules), Skill + Agent + AskUserQuestion denied, PowerShell denied for the roles that run no Windows-native work", () => {
  const dir = path.join(PLUGIN, "agents");
  // Literal expectation: the five roles of rules/shared/roles.md and lib/sticky.ts ROLE_LINE; PowerShell kept where a role builds or runs apps.
  const want = { implementer: ["Skill", "Agent", "AskUserQuestion"], researcher: ["Skill", "Agent", "PowerShell", "AskUserQuestion"], designer: ["Skill", "Agent", "PowerShell", "AskUserQuestion"], reviewer: ["Skill", "Agent", "PowerShell", "AskUserQuestion"], tester: ["Skill", "Agent", "AskUserQuestion"] };
  assert.deepEqual(fs.readdirSync(dir).sort(), Object.keys(want).map((r) => `${r}.md`).sort());
  for (const [r, deny] of Object.entries(want)) {
    const t = fs.readFileSync(path.join(dir, `${r}.md`), "utf8").replace(/\r\n/g, "\n"); // a core.autocrlf checkout writes CRLF
    const fm = Object.fromEntries(/^---\n([\s\S]*?)\n---\n/.exec(t)[1].split("\n").map((l) => [l.slice(0, l.indexOf(":")), l.slice(l.indexOf(":") + 1).trim()]));
    assert.equal(fm.name, r);
    assert.equal(fm.omitClaudeMd, undefined, r);
    assert.deepEqual(fm.disallowedTools.split(/,\s*/), deny, r);
    assert.ok(fm.description.includes(`Role: ${r}`), r);
    assert.ok(isBrief(`Role: ${r}\nTask: x`), r);
  }
});

test("isBrief: only the kit's dispatch shapes (T3 wrapper sentence, exact Role: line) mark a Worker; a person's 'Act as the ...' / 'Role:' prose stays PM (#1)", () => withHome(({ home, run, write }) => {
  for (const t of ["Act as the implementer sub-agent for this task.\n\nRole: implementer\nTask: x", "Act as the test sub-agent for this task.\r\n\r\nsay hi", "Role: reviewer\nTask: x", "  Role: tester", "Role: designer \r\nTask: y"])
    assert.equal(isBrief(t), true, t);
  for (const t of ["Act as the reviewer for this repo and tell me what is wrong with it.", "Act as the PM.", "Act as the implementer sub-agent for this task and also fix X", "Role: you are my reviewer", "Role: implementer of the new parser\nok", "Role:implementer", "role: implementer", "hello\nRole: implementer"])
    assert.equal(isBrief(t), false, t);
  const who = () => JSON.parse(run(hook("session-note.mjs"), [], { input: startPayload(home, "compact") }).out || "{}").hookSpecificOutput?.additionalContext ?? "";
  write("t.jsonl", JSON.stringify({ type: "user", message: { content: "Act as the reviewer for this repo and tell me what is wrong with it." } }) + "\n");
  assert.match(who(), /^\[hook:session-note -> PM; not from the Manager\]\n/);
  assert.match(who(), /\nAfter this compaction the skill bodies are not reloaded: re-invoke skill `agent-pm-kit:delegation-orchestrator` before the next dispatch or docs write\.$/); // PM after a compaction: Kit tools + skill re-invocation line
  write("t.jsonl", JSON.stringify({ type: "user", message: { content: "Act as the reviewer sub-agent for this task.\n\nRole: reviewer\nTask: x" } }) + "\n");
  assert.match(who(), /-> Worker;/);
}));

test("role() from the transcript: a first prompt with the T3 sender line (t3_thread_launch / t3_thread_send) reads Worker for a brief, PM for ordinary text", () => withHome(({ home, run, write }) => {
  const who = () => JSON.parse(run(hook("session-note.mjs"), [], { input: startPayload(home, "compact") }).out || "{}").hookSpecificOutput?.additionalContext ?? "";
  const SENDER = '[T3 Code: the agent in T3 thread "thread-1" sent this message, not the user.]';
  write("t.jsonl", JSON.stringify({ type: "user", message: { content: `${SENDER}\n\nRole: researcher\nTask: x` } }) + "\n");
  assert.match(who(), /-> Worker;/);
  write("t.jsonl", JSON.stringify({ type: "user", message: { content: `${SENDER}\n\nPlease check the release notes.` } }) + "\n");
  assert.match(who(), /-> PM;/);
}));

test("bootstrap: pointer + launcher written, unchanged bytes not rewritten, stale ones replaced", () => withHome(({ state, run }) => {
  assert.equal(run(hook("bootstrap.mjs"), [], { input: "{}" }).rc, 0);
  const root = path.join(state, "root"), launch = path.join(state, "launch.mjs");
  assert.equal(fs.readFileSync(root, "utf8"), PLUGIN);
  assert.ok(fs.readFileSync(launch).equals(fs.readFileSync(path.join(PLUGIN, "lib", "launch.mjs"))));
  const old = new Date(2000, 0, 1);
  fs.utimesSync(launch, old, old);
  run(hook("bootstrap.mjs"), [], { input: "{}" });
  assert.equal(fs.statSync(launch).mtimeMs, old.getTime());
  fs.writeFileSync(root, "/gone");
  run(hook("bootstrap.mjs"), [], { input: "{}" });
  assert.equal(fs.readFileSync(root, "utf8"), PLUGIN);
  assert.deepEqual(fs.readdirSync(state).sort(), ["launch.mjs", "root"]); // no temp file left; "{}" is no SessionStart: no nudge marker
}));

test("joinMigrate: throws naming the file when no record, returns on a current record with the lock free, throws 'held' while the lock exists", () => withHome(({ home, state }) => {
  fs.mkdirSync(state, { recursive: true });
  const file = path.join(state, "migrations.json");
  assert.throws(() => joinMigrate(state, home, PLUGIN, 0), (e) => e.message.includes(file));
  fs.writeFileSync(file, JSON.stringify(currentRecord(home)));
  joinMigrate(state, home, PLUGIN, 0);
  fs.writeFileSync(file + ".lock", "");
  assert.throws(() => joinMigrate(state, home, PLUGIN, 0), /lock held/);
}));

test("bootstrap: options.json is setup's, not the hook's: bootstrap neither writes it nor reads a plugin env var; no probe.json", () => withHome(({ home, state, run, write }) => {
  const opts = path.join(state, "options.json");
  write(`.${NAME}/options.json`, { reply_language: "zh-TW" });
  const old = new Date(2000, 0, 1);
  fs.utimesSync(opts, old, old);
  const r = run(hook("bootstrap.mjs"), [], { input: startPayload(home), extraEnv: { CLAUDE_PLUGIN_OPTION_REPLY_LANGUAGE: "en" } });
  assert.equal(r.rc, 0, r.err);
  joinMigrate(state, home);
  assert.deepEqual(JSON.parse(fs.readFileSync(opts, "utf8")), { reply_language: "zh-TW" });
  assert.equal(fs.statSync(opts).mtimeMs, old.getTime()); // not rewritten
  assert.equal(fs.existsSync(path.join(state, "probe.json")), false);
}));

test("bootstrap: a run without a SessionStart payload (script, schedule install) gets no nudge and does not use it up",() => withHome(({ home, state, run }) => {
  for (const input of ["", "{}", JSON.stringify({ session_id: SID })]) { // hook_event_name is what marks a SessionStart
    const r = run(hook("bootstrap.mjs"), [], { input });
    assert.deepEqual([r.rc, r.out], [0, ""], JSON.stringify(input));
  }
  assert.equal(fs.existsSync(path.join(state, "setup-nudged")), false);
  const r = run(hook("bootstrap.mjs"), [], { input: startPayload(home) });
  assert.equal(r.rc, 0, r.err);
  joinMigrate(state, home);
  assert.match(JSON.parse(r.out).hookSpecificOutput.additionalContext, /setup has not run/);
}));

test("bootstrap: setup nudge once per shipped rule set for the PM, silent once setup recorded these rules", () => withHome(({ home, state, run, write }) => {
  const ctx = (input, extraEnv) => {
    const r = run(hook("bootstrap.mjs"), [], { input, extraEnv });
    assert.equal(r.rc, 0, r.err);
    return r.out ? JSON.parse(r.out).hookSpecificOutput.additionalContext : "";
  };
  assert.equal(ctx(startPayload(home, "startup", { agent_id: "a1" })), ""); // a worker neither gets nor uses up the nudge
  assert.equal(ctx(startPayload(home), { CLAUDE_CODE_ENTRYPOINT: "sdk-cli" }), ""); // print-mode script
  const first = ctx(startPayload(home));
  joinMigrate(state, home);
  assert.match(first, /^\[hook:bootstrap -> PM/);
  assert.match(first, /setup has not run[\s\S]*\/agent-pm-kit:setup/);
  assert.equal(ctx(startPayload(home)), ""); // once per rule set
  assert.match(fs.readFileSync(path.join(state, "setup-nudged"), "utf8"), /^[0-9a-f]{64}$/); // the rules_sha, not the version
  // setup recorded other rules, and these were not nudged about yet -> the changed wording
  write(`.${NAME}/setup.json`, { version: "0.0.1", rules_sha: "0".repeat(64), choice: "import", rules: [], modules: [] }); // a record with a module set: no rules-modules migration pending
  fs.writeFileSync(path.join(state, "setup-nudged"), "1".repeat(64));
  assert.match(ctx(startPayload(home)), /rules shipped by agent-pm-kit \(version [^)]+\) changed since setup last recorded them/);
  // reviewed and declined (setup skip) with older rules -> nudged again, naming the decline
  write(`.${NAME}/setup.json`, { version: "0.0.1", rules_sha: "0".repeat(64), choice: "skip", rules: "declined", modules: [] });
  fs.writeFileSync(path.join(state, "setup-nudged"), "1".repeat(64));
  assert.match(ctx(startPayload(home)), /changed since the Manager reviewed and declined them/);
  // setup recorded exactly these rules: silent even for a version never nudged
  const sha = spawnSync(process.execPath, ["--input-type=module", "-e", `import { rulesSha } from ${JSON.stringify(new URL("../lib/rules.ts", import.meta.url).href)}; console.log(rulesSha(${JSON.stringify(PLUGIN)}));`], { encoding: "utf8" }).stdout.trim();
  write(`.${NAME}/setup.json`, { version: PLUGIN_VERSION, rules_sha: sha, choice: "skip", rules: "declined", modules: [] });
  fs.rmSync(path.join(state, "setup-nudged"));
  assert.equal(ctx(startPayload(home)), "");
}));

test("session-note --worker-note: the non-Claude paste carries the lines a Claude worker's note carries (project CLAUDE.md first, docs rule, default cap row, intake; dispatch-only variant on layout off)", () => withHome(({ home, run, write }) => {
  const tool = `${PLUGIN.split(path.sep).join("/")}/skills/project-docs/tools/docs_graph.py`;
  const project = (name, marker) => {
    write(`${name}/.git/HEAD`, "ref: refs/heads/main\n");
    write(`${name}/docs/.agent/.project-docs`, marker);
    return path.join(home, name);
  };
  const dispatch = project("dispatch", "layout: off\n"), full = project("full", "");
  write("full/CLAUDE.md", "# project rules\n");
  const f = run(hook("session-note.mjs"), ["--worker-note", "--platform", "antigravity", full]), d = run(hook("session-note.mjs"), ["--worker-note", "--platform", "antigravity", dispatch]);
  assert.deepEqual([f.rc, d.rc], [0, 0], f.err + d.err);
  assert.ok(f.out.split("\n").some((l) => l.startsWith("Project instructions, not loaded for you") && l.includes(path.join(full, "CLAUDE.md"))), f.out); // the ancestor walk may add the user's own .claude/CLAUDE.md too
  assert.match(f.out, /Context cap, soft \(rules section Worker\) \(no Claude family for this model: the default row\): start wrapping up at 70 % of it\. By brief Kind: mechanical -> one_concept 450k; bounded, unknown, design, plan, review, test -> impl 300k; research -> none; tooling or refactor \(your own choice\): tooling 200k\./);
  assert.ok(f.out.includes(`Intake command: uv run --no-project --quiet "${tool}" around <id>, once per id on your brief's Nodes: line.`), f.out);
  assert.ok(f.out.includes(path.join(PLUGIN, "skills", "project-docs", "SKILL.md")), f.out);
  assert.ok(d.out.includes("Dispatch-only project (layout off)") && d.out.includes("write no @@ hidden notes"), d.out);
  assert.ok(d.out.includes(`Intake command: uv run --no-project --quiet "${tool}" around <id>, once per id on your brief's Nodes: line (dispatch-only`), d.out);
  // the Claude worker's note (SubagentStart) carries the same docs and intake lines: one source
  const sub = JSON.parse(run(hook("session-note.mjs"), [], { input: { session_id: SID, transcript_path: path.join(home, "t.jsonl"), cwd: full, agent_id: "a1", agent_type: "agent-pm-kit:implementer", hook_event_name: "SubagentStart" } }).out).hookSpecificOutput.additionalContext;
  const same = f.out.split("\n").filter((l) => /^(Skills by path|Intake command)/.test(l));
  assert.equal(same.length, 2);
  for (const line of same) assert.ok(sub.includes(line), line);
}));

test("session-note --worker-note --platform: worker/ always, shared/ too unless the installed copy reaches the worker (platform imported); usage errors exit 2", () => withHome((h) => {
  const { home, state, run, write } = h;
  const own = WORKER_CORE.map((n) => ruleText(`worker/${n}.md`));
  const shared = [...SHARED_CORE.map((n) => ruleText(`shared/${n}.md`)), ...SHARED_MODS.map((n) => ruleText(`modules/${n}.md`))];
  const tool = `${PLUGIN.split(path.sep).join("/")}/skills/project-docs/tools/docs_graph.py`;
  const project = (name, marker) => {
    write(`${name}/.git/HEAD`, "ref: refs/heads/main\n");
    write(`${name}/docs/.agent/.project-docs`, marker);
    return path.join(home, name);
  };
  const full = project("full", ""), dispatch = project("dispatch", "layout: off\n");
  const paste = (platform, dir = full) => run(hook("session-note.mjs"), ["--worker-note", "--platform", platform, dir]);
  const cases = [
    ["antigravity imported", "antigravity", { platforms: { antigravity: { choice: "import" } } }, false],
    ["antigravity skipped", "antigravity", { platforms: { antigravity: { choice: "skip" } } }, true],
  ];
  for (const [label, platform, rec, pasted] of cases) {
    fs.rmSync(path.join(state, "setup.json"), { force: true });
    if (rec) write(`.${NAME}/setup.json`, rec);
    const r = paste(platform);
    assert.equal(r.rc, 0, `${label}: ${r.err}`);
    for (const t of own) assert.ok(r.out.includes(t), label);
    for (const t of shared) assert.equal(r.out.includes(t), pasted, label);
    assert.ok(!r.out.includes(ruleText("pm/personal-memory.md")) && !r.out.includes(ruleText("modules/reply-shape.md")), label);
    assert.ok(r.out.includes(`Intake command: uv run --no-project --quiet "${tool}" around <id>, once per id on your brief's Nodes: line.`), label);
  }
  write(`.${NAME}/setup.json`, { platforms: { antigravity: { choice: "import" } } });
  const d = paste("antigravity", dispatch);
  assert.equal(d.rc, 0, d.err);
  for (const t of shared) assert.equal(d.out.includes(t), false, "dispatch-only, antigravity imported");
  // from the installed copies, a kept or added file included
  installSplit(h, { platforms: { antigravity: { choice: "import" } } });
  write(`.${NAME}/rules/worker/mine.md`, "# Mine\n\n- my worker rule\n");
  assert.ok(paste("antigravity").out.includes("- my worker rule"));
  fs.rmSync(path.join(state, "rules"), { recursive: true });
  // pre-split record (migration pending): reached by the old override -> nothing more, as before; not reached -> the old flat contract; its copy gone -> the shipped rules
  const note = (rec) => { installFlat(h, { platforms: { antigravity: rec } }); return paste("antigravity").out; };
  let o = note({ choice: "import" });
  assert.ok(!o.includes("old flat") && !o.includes(own[1]) && o.includes("Intake command"), o);
  for (const rec of [{ choice: "skip" }, undefined]) {
    o = note(rec);
    assert.ok(o.includes(FLAT_WORKER) && o.includes("- old flat commits") && !o.includes("old flat reply-shape"), o);
  }
  fs.rmSync(path.join(state, "rules", "worker.md"));
  o = paste("antigravity").out;
  for (const t of [...own, ruleText("shared/roles.md")]) assert.ok(o.includes(t));
  fs.rmSync(path.join(home, ".claude"), { recursive: true });
  assert.ok(d.out.includes("Dispatch-only project (layout off)") && d.out.includes(`Intake command: uv run --no-project --quiet "${tool}" around <id>, once per id on your brief's Nodes: line (dispatch-only`), d.out);
  for (const args of [["--worker-note", full], ["--worker-note", "--platform", "claude", full], ["--worker-note", "--platform", "codex", full]]) {
    const r = run(hook("session-note.mjs"), args, { platform: null });
    assert.equal(r.rc, 2, args.join(" "));
    assert.match(r.out, /usage: session-note\.mjs --worker-note --platform antigravity \[project dir\]/);
  }
}));

test("bootstrap: a Codex override behind its inputs -> setup.py sync (detached) regenerates it; one sync cannot touch, or older rules, nudge once (F7)", () => withHome(({ home, state, run, write }) => {
  const ctx = () => {
    const r = run(hook("bootstrap.mjs"), [], { input: startPayload(home) });
    assert.equal(r.rc, 0, r.err);
    return r.out ? JSON.parse(r.out).hookSpecificOutput.additionalContext : "";
  };
  const offered = Object.keys(JSON.parse(fs.readFileSync(path.join(PLUGIN, "rules", "modules.json"), "utf8")));
  const installed = [...PM_CORE.map((n) => `pm/${n}`), ...SHARED_CORE.map((n) => `shared/${n}`), ...WORKER_CORE.map((n) => `worker/${n}`), ...offered.map((n) => (n === "reply-shape" ? `pm/${n}` : `shared/${n}`))];
  const shipped = rulesSha(PLUGIN, offered);
  write(".codex/AGENTS.md", "user rules\n");
  const real = fs.realpathSync.native(path.join(home, ".codex"));
  const codex = process.platform === "win32" ? real.toLowerCase() : real; // the key setup records (setup.py canon)
  const setupJson = path.join(state, "setup.json");
  const read = () => JSON.parse(fs.readFileSync(setupJson, "utf8"));
  const record = (rules_sha) => write(`.${NAME}/setup.json`, { version: PLUGIN_VERSION, rules_sha: shipped, choice: "skip", rules: "declined", modules: offered, offered, installed, platforms: { codex: { version: PLUGIN_VERSION, rules_sha, choice: "import", rules: installed, homes: { [codex]: {} } } } });
  const regenerated = () => { // sync started -> wait for the record and its lock
    const end = Date.now() + CHILD_WAIT_MS;
    while ((codexStale(state, read()).sync.length || fs.existsSync(setupJson + ".lock")) && Date.now() < end) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    assert.deepEqual(codexStale(state, read()), { sync: [], blocked: [] });
    return fs.readFileSync(override, "utf8");
  };
  write(`.${NAME}/migrations.json`, currentRecord(home)); // no detached migrate child to join
  const override = write(".codex/AGENTS.override.md", `${OVR_HEAD}\nold\n`);
  record(shipped);
  assert.equal(ctx(), "");
  assert.match(regenerated(), /user rules/);
  const own = write(`.${NAME}/rules/shared/mine.md`, "# Mine\n\n- first\n");
  assert.deepEqual(codexStale(state, read()).sync.length, 1); // an own rule added
  assert.equal(ctx(), "");
  assert.match(regenerated(), /- first/);
  fs.writeFileSync(own, "# Mine\n\n- second\n"); // and edited
  assert.equal(codexStale(state, read()).sync.length, 1);
  assert.equal(ctx(), "");
  assert.match(regenerated(), /- second/);
  fs.writeFileSync(override, "my own file\n"); // not setup's: sync cannot help
  fs.writeFileSync(own, "# Mine\n\n- third\n");
  assert.match(ctx(), /Codex: AGENTS\.override\.md is missing or not setup's/);
  assert.equal(ctx(), ""); // once per change
  fs.rmSync(override);
  write(".codex/AGENTS.override.md", `${OVR_HEAD}\nold\n`);
  ctx();
  regenerated();
  assert.equal(ctx(), "");
  assert.equal(fs.existsSync(path.join(state, "platform-nudged")), false); // the mark was removed
  record("0".repeat(64)); // recorded under older rules of another set
  write(`.${NAME}/setup.json`, { ...read(), offered: [] });
  assert.match(ctx(), /Codex: rules written from an earlier rule set/);
}));

test("bootstrap: shipped texts changed in an unchanged rule set -> setup.py sync (detached) rewrites the copies but a kept one and records the sha, no nudge; a set change nudges", () => withHome(({ home, state, run, write }) => {
  const ctx = () => {
    const r = run(hook("bootstrap.mjs"), [], { input: startPayload(home) });
    assert.equal(r.rc, 0, r.err);
    return r.out ? JSON.parse(r.out).hookSpecificOutput.additionalContext : "";
  };
  const offered = Object.keys(JSON.parse(fs.readFileSync(path.join(PLUGIN, "rules", "modules.json"), "utf8")));
  const installed = [...PM_CORE.map((n) => `pm/${n}`), ...SHARED_CORE.map((n) => `shared/${n}`), ...WORKER_CORE.map((n) => `worker/${n}`), ...offered.map((n) => (n === "reply-shape" ? `pm/${n}` : `shared/${n}`))];
  const shipped = rulesSha(PLUGIN, offered);
  const record = (extra) => ({ version: PLUGIN_VERSION, rules_sha: "0".repeat(64), choice: "import", rules: installed, modules: offered, installed, keep: ["shared/git"], ...extra });
  write(`.${NAME}/migrations.json`, currentRecord(home)); // no detached migrate child to join
  write(`.${NAME}/setup.json`, record({ offered }));
  const mine = write(`.${NAME}/rules/shared/git.md`, "# Git\n\n- mine\n");
  const stale = write(`.${NAME}/rules/shared/execution.md`, "# stale\n");
  const source = fs.readFileSync(path.join(PLUGIN, "rules", "shared", "execution.md"));
  assert.equal(ctx(), ""); // texts only: no setup nudge
  const setupJson = path.join(state, "setup.json");
  const end = Date.now() + CHILD_WAIT_MS; // sync's last acts: the record write, then its lock goes
  while (!(JSON.parse(fs.readFileSync(setupJson, "utf8")).rules_sha === shipped && !fs.existsSync(setupJson + ".lock")) && Date.now() < end) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
  assert.equal(JSON.parse(fs.readFileSync(setupJson, "utf8")).rules_sha, shipped);
  assert.deepEqual(fs.readFileSync(stale), source);
  assert.equal(fs.readFileSync(mine, "utf8"), "# Git\n\n- mine\n");
  assert.ok(installed.every((n) => fs.existsSync(path.join(state, "rules", `${n}.md`)))); // a missing copy is written too
  // a pre-split record: the old copies stay, no sync, until the migration
  write(`.${NAME}/setup.json`, { ...record({ offered }), installed: ["git", "worker", "commits"], keep: [] });
  const flat = write(`.${NAME}/rules/git.md`, "# Git\n\n- old\n");
  assert.deepEqual(staleCopies(PLUGIN, state, JSON.parse(fs.readFileSync(setupJson, "utf8"))), []);
  assert.equal(fs.readFileSync(flat, "utf8"), "# Git\n\n- old\n");
  // A partial platform import still carries flat names after the migration notice has been declined.
  const split = "0.1.25_rules_split";
  const migrations = currentRecord(home);
  migrations.global.declined = [split];
  write(`.${NAME}/migrations.json`, migrations);
  const partial = { ...record({ offered }), platforms: { codex: { choice: "import", rules: ["git"] } } };
  write(`.${NAME}/setup.json`, partial);
  assert.equal(ctx(), "");
  assert.deepEqual(staleCopies(PLUGIN, state, partial), []);
  // a record from before "offered" (the module questions it answered are unknown): set changed -> the nudge, no sync started (copies current)
  write(`.${NAME}/setup.json`, record({}));
  assert.match(ctx(), /changed since setup last recorded them/);
  assert.equal(JSON.parse(fs.readFileSync(setupJson, "utf8")).rules_sha, "0".repeat(64));
}));

test("bootstrap: an imported Antigravity record nudges for a T3 instance lacking the rules entry", () => withHome(({ home, state, run, write }) => {
  const ctx = () => {
    const r = run(hook("bootstrap.mjs"), [], { input: startPayload(home) });
    assert.equal(r.rc, 0, r.err);
    return r.out ? JSON.parse(r.out).hookSpecificOutput.additionalContext : "";
  };
  const shipped = rulesSha(PLUGIN, []);
  write(`.${NAME}/setup.json`, { version: PLUGIN_VERSION, rules_sha: shipped, choice: "skip", rules: "declined", modules: [], platforms: { antigravity: { rules_sha: shipped, choice: "import" } } });
  ctx();
  joinMigrate(state, home);
  assert.equal(ctx(), ""); // no T3 instance
  const inst = ".t3/userdata/providers/antigravity";
  const entry = { path: path.join(home, ".gemini", "config", "rules").replaceAll("\\", "/") };
  write(`${inst}/aaaaaaaaaaaa/config/rules.json`, { entries: [entry] });
  write(`${inst}/cccccccccccc/config/rules/own.md`, "x\n");
  assert.equal(ctx(), ""); // has the entry; has rules of its own
  write(`${inst}/bbbbbbbbbbbb/config/rules.json`, { entries: [{ path: "D:/mine" }] });
  const text = ctx();
  assert.match(text, /Antigravity: T3 Code instance bbbbbbbb does not load the rules/);
  assert.doesNotMatch(text, /aaaaaaaa|cccccccc/);
  assert.equal(ctx(), ""); // once
}));

test("bootstrap: recorded Antigravity hooks nudge for a T3 instance lacking the agent-pm-kit hook key", () => withHome(({ home, state, run, write }) => {
  const ctx = () => {
    const r = run(hook("bootstrap.mjs"), [], { input: startPayload(home) });
    assert.equal(r.rc, 0, r.err);
    return r.out ? JSON.parse(r.out).hookSpecificOutput.additionalContext : "";
  };
  const shipped = rulesSha(PLUGIN, []);
  const inst = ".t3/userdata/providers/antigravity";
  write(`.${NAME}/setup.json`, {
    version: PLUGIN_VERSION, rules_sha: shipped, choice: "skip", rules: "declined", modules: [],
    platforms: { "antigravity-hooks": { [path.join(home, ".gemini")]: { SessionStart: [] } } },
  });
  ctx();
  joinMigrate(state, home);
  write(`${inst}/aaaa00000001/config/hooks.json`, { "other-hook": {}, [NAME]: { SessionStart: [] } });
  assert.equal(ctx(), ""); // has agent-pm-kit key
  write(`${inst}/bbbb00000002/config/hooks.json`, { "other-hook": {} });
  const text = ctx();
  assert.match(text, /Antigravity: T3 Code instance bbbb0000 does not have the agent-pm-kit hooks/);
  assert.doesNotMatch(text, /aaaa0000/);
  assert.equal(ctx(), ""); // once
}));

// A fake plugin root holding only what the launcher table reaches, so each runner is exercised without S3/S5/S10 files.
function fakeRoot(home) {
  const r = path.join(home, "fake-root");
  const put = (rel, text) => { fs.mkdirSync(path.dirname(path.join(r, rel)), { recursive: true }); fs.writeFileSync(path.join(r, rel), text); };
  for (const f of ["run-tool.mjs", "paths.ts"]) put(`lib/${f}`, fs.readFileSync(path.join(SOURCE_PLUGIN, "lib", f)));
  put("lib/statusline.mjs", 'import fs from "node:fs";\nprocess.stdout.write("SL " + process.argv.slice(2).join(",") + " " + fs.readFileSync(0, "utf8"));\nprocess.exit(3);\n');
  put("skills/delegation-orchestrator/scripts/quota_sample.py", 'import sys\nprint("PY " + ",".join(sys.argv[1:]))\n');
  return r;
}

test("launch: runs table entries from the pointed root, exit code passed through", () => withHome(({ home, state, run }) => {
  run(hook("bootstrap.mjs"), [], { input: "{}" });
  fs.writeFileSync(path.join(state, "root"), fakeRoot(home));
  const launch = path.join(state, "launch.mjs");
  const sl = run(launch, ["statusline", "a", "b"], { input: "IN" });
  assert.deepEqual([sl.rc, sl.out], [3, "SL a,b IN"]);
  const py = run(launch, ["sample", "--x", "1"]); // real uv: the one Python runner, no fallback
  assert.deepEqual([py.rc, py.out.trim()], [0, "PY --x,1"], py.err);
  const ka = run(launch, ["keepalive"]); // entry not shipped in this root
  assert.equal(ka.rc, 1);
  assert.match(ka.err, /start a Claude session/);
  assert.equal(run(launch, ["nope"]).rc, 2);
}));

test("launch: pointer missing or stale -> one-line fix; statusline still prints the model", () => withHome(({ home, state, run }) => {
  run(hook("bootstrap.mjs"), [], { input: "{}" });
  const launch = path.join(state, "launch.mjs");
  for (const ptr of [null, path.join(home, "deleted-version")]) {
    if (ptr) fs.writeFileSync(path.join(state, "root"), ptr);
    else fs.rmSync(path.join(state, "root"));
    const s = run(launch, ["sample"]);
    assert.equal(s.rc, 1);
    assert.equal(s.err.trim().split("\n").length, 1);
    assert.match(s.err, /start a Claude session to refresh it/);
    const sl = run(launch, ["statusline"], { input: { model: { display_name: "Opus" } } });
    assert.deepEqual([sl.rc, sl.out], [0, "Opus\n"]);
  }
}));

test("run-tool: uv recorded in tools.json wins while that file exists; a stale record falls back to PATH, as _paths.tool does", () => withHome(({ home, write }) => {
  const argvOut = () => JSON.parse(spawnSync(process.execPath, ["--input-type=module", "-e", `import { toolArgv } from ${JSON.stringify(new URL("../lib/run-tool.mjs", import.meta.url).href)}; console.log(JSON.stringify(toolArgv("s.py", ["a"])));`],
    { env: { ...process.env, HOME: home, USERPROFILE: home }, encoding: "utf8" }).stdout);
  assert.deepEqual(argvOut(), ["uv", "run", "--no-project", "--quiet", "s.py", "a"]); // no record: PATH
  const real = write("bin/uv", "stand-in for uv\n"); // the recorded file exists
  write(`.${NAME}/tools.json`, { claude: "c", node: "n", uv: real });
  assert.equal(argvOut()[0], real);
  fs.rmSync(real); // reinstalled or moved: the record is stale
  assert.deepEqual(argvOut(), ["uv", "run", "--no-project", "--quiet", "s.py", "a"]);
}));

/** Keys that occur twice in one JSON object: JSON.parse keeps the last one silently. -> repeated key names. */
function duplicateKeys(text) {
  const dups = [], scopes = []; // one Set of keys per open object, null per open array
  let expectKey = false;
  for (let i = 0; i < text.length;) {
    const c = text[i];
    if (c === '"') {
      let j = i + 1;
      while (text[j] !== '"') j += text[j] === "\\" ? 2 : 1;
      const keys = scopes.at(-1);
      if (keys && expectKey) {
        const key = JSON.parse(text.slice(i, j + 1));
        if (keys.has(key)) dups.push(key);
        keys.add(key);
        expectKey = false;
      }
      i = j + 1;
      continue;
    }
    if (c === "{") { scopes.push(new Set()); expectKey = true; }
    else if (c === "[") { scopes.push(null); expectKey = false; }
    else if (c === "}" || c === "]") { scopes.pop(); expectKey = false; }
    else if (c === ":") expectKey = false;
    else if (c === ",") expectKey = scopes.at(-1) instanceof Set;
    i++;
  }
  return dups;
}

test("no hook spawns uv directly: Python tools start through lib/run-tool.mjs (tools.json path, --quiet, --no-project)", { skip: PLUGIN !== SOURCE_PLUGIN }, () => {
  for (const d of [path.join(SOURCE_PLUGIN, "hooks"), path.join(SOURCE_PLUGIN, "skills", "project-docs", "hooks")]) for (const f of fs.readdirSync(d).filter((n) => n.endsWith(".mjs"))) {
    assert.doesNotMatch(fs.readFileSync(path.join(d, f), "utf8"), /spawn(Sync)?\(\s*"uv"/, f);
  }
});

test("hook errors: only config-links writes stderr from hook code (its manual relink); every other hook error goes through hookError (lib/hook-errors.ts)", { skip: PLUGIN !== SOURCE_PLUGIN }, () => {
  // hook code = hooks/ entries + the lib modules their entries run (entry split: lib/<name>.ts)
  const bodies = [...fs.readdirSync(path.join(PLUGIN, "hooks")).filter((n) => n.endsWith(".mjs")).map((n) => path.join(PLUGIN, "hooks", n)), ...["config-links", "dispatch-log", "lang-check", "pace"].map((n) => path.join(PLUGIN, "lib", `${n}.ts`))];
  const direct = [...new Set(bodies.filter((f) => /process\.stderr\.write/.test(fs.readFileSync(f, "utf8"))).map((f) => path.basename(f)))];
  assert.deepEqual(direct, ["config-links.ts"]);
});

test("duplicateKeys: a repeated key in one object is found; the same key in sibling objects or array items is not", () => {
  assert.deepEqual(duplicateKeys('{"a":1,"a":2}'), ["a"]);
  assert.deepEqual(duplicateKeys('{"a":{"x":1},"b":{"x":2}}'), []);
  assert.deepEqual(duplicateKeys('[{"x":1},{"x":2}]'), []);
  assert.deepEqual(duplicateKeys('{"s":"a\\"b:{","t":[{"k":1,"k":2}]}'), ["k"]);
});

test("hooks.json: no duplicate keys; exec form; the (event, matcher, script, args) tuples are exactly the expected set", () => {
  const text = fs.readFileSync(path.join(PLUGIN, "hooks", "hooks.json"), "utf8");
  assert.deepEqual(duplicateKeys(text), []);
  const tuples = [];
  for (const [event, groups] of Object.entries(JSON.parse(text).hooks)) for (const g of groups) for (const h of g.hooks) {
    assert.equal(h.type, "command");
    assert.equal(h.command, "node"); // exec form: no shell, so no quoting or ${} expansion differences between OSes
    assert.match(h.args[0], /^\$\{CLAUDE_PLUGIN_ROOT\}\/(hooks|skills\/project-docs\/hooks)\/[\w-]+\.mjs$/);
    const f = h.args[0].replace("${CLAUDE_PLUGIN_ROOT}", PLUGIN);
    assert.ok(fs.existsSync(f), f);
    const args = h.args.slice(1);
    assert.deepEqual(args.splice(-2), ["--platform", "claude"], h.args[0]);
    tuples.push([event, g.matcher ?? null, path.basename(f), args]);
  }
  // Literal expected set: edit together with hooks.json. A dropped or doubled registration fails here.
  const expected = [
    ["SessionStart", null, "bootstrap.mjs", []],
    ["SessionStart", null, "session-acct.mjs", []],
    ["SessionStart", "startup|resume|clear|compact", "session-note.mjs", []],
    ["SessionStart", null, "config-links.mjs", ["session-start"]],
    ["SessionStart", "startup|clear|compact", "role-rules.mjs", []],
    ["SessionStart", "startup|clear|compact", "project-rules.mjs", []],
    ["SessionStart", "startup|resume|clear|compact", "project-state.mjs", ["session-start"]],
    ["PreCompact", "manual|auto", "project-state.mjs", ["pre-compact"]],
    ["PreCompact", "manual|auto", "docs-snap.mjs", []],
    ["SessionStart", "startup|resume|clear|compact", "language-note.mjs", []],
    ["SubagentStart", "agent-pm-kit:.*", "session-note.mjs", []],
    ["WorktreeCreate", null, "worktree.mjs", ["create"]],
    ["WorktreeRemove", null, "worktree.mjs", ["remove"]],
    ["UserPromptSubmit", null, "language-note.mjs", []],
    ["UserPromptSubmit", null, "pace.mjs", ["prompt"]],
    ["UserPromptSubmit", null, "project-state.mjs", ["prompt"]],
    ["UserPromptSubmit", null, "notes-stop.mjs", ["prompt"]],
    ["PostToolUse", null, "pace.mjs", ["tool"]],
    ["PostToolUse", "Read", "notes-context.mjs", []],
    ["PostToolUse", "Agent|mcp__t3-code__delegate_task|mcp__t3-code__task_cancel|mcp__t3-code__t3_pending_request|mcp__t3-code__t3_thread_send", "dispatch-log.mjs", ["post-tool"]],
    ["PreToolUse", "Agent|mcp__t3-code__delegate_task", "dispatch-log.mjs", ["pre-tool"]],
    ["PreToolUse", "Edit|Write|MultiEdit", "notes-context.mjs", []],
    ["Stop", null, "notes-stop.mjs", []],
    ["Stop", null, "last-stop.mjs", []],
    ["Stop", null, "dispatch-log.mjs", ["stop"]],
    ["Stop", null, "project-state.mjs", ["stop"]],
    ["Stop", null, "docs-snap.mjs", []],
    ["Stop", null, "config-links.mjs", ["stop"]],
    ["Stop", null, "lang-check.mjs", []],
  ];
  const key = (t) => JSON.stringify(t);
  assert.deepEqual(tuples.map(key).sort(), expected.map(key).sort());
});

// notes-context (S4): a project with .code-root -> a checkout (.git dir) and a worktree (.git file, gitdir:) laid out as git writes them; no git binary.
const NOTES = path.join(PLUGIN, "skills", "project-docs", "hooks", "notes-context.mjs");
const INDEX = "host/docs/.agent/hidden-note/.notes-index.json"; // relative to the temp home
const CAP = 9_500; // injected-text cap, chars
const MB = 1024 * 1024; // log rotation size, bytes
const CANARY = "S4-CANARY";
function notesFixture(h) {
  const f = { proj: path.join(h.home, "host"), repo: path.join(h.home, "code", "repo"), wt: path.join(h.home, "code", "wt", "land") };
  fs.mkdirSync(path.join(f.repo, ".git", "worktrees", "land"), { recursive: true }); // checkout's common dir + the worktree's admin dir
  fs.mkdirSync(path.join(f.proj, "docs", ".agent", "hidden-note"), { recursive: true });
  h.write("host/docs/.agent/.code-root", f.repo);
  h.write("host/docs/.agent/.project-docs", ""); // layout on
  h.write("code/repo/src/Canary.java", "class Canary {}");
  h.write("code/wt/land/.git", `gitdir: ${path.join(f.repo, ".git", "worktrees", "land").split(path.sep).join("/")}\n`);
  h.write("code/wt/land/src/Canary.java", "class Canary {}");
  return f;
}
const notesRun = (h, file, cwd, event = "PostToolUse", tool = undefined) => h.run(NOTES, [], { input: { session_id: SID, cwd, hook_event_name: event, tool_name: tool, tool_input: { file_path: file } } });
const notesLog = (f) => rows(path.join(f.proj, "docs", ".agent", ".hook-log"));

test("notes-context: a code-root file and its worktree file both get the @code/ note; rows hit, with their checkouts", () => withHome((h) => {
  const f = notesFixture(h);
  h.write(INDEX, { "@code/src/Canary.java": { "@code/src/Canary.java#Canary.run": `${CANARY}: the obvious change was tried and reverted` } });
  const repoFile = path.join(f.repo, "src", "Canary.java"), wtFile = path.join(f.wt, "src", "Canary.java");
  for (const file of [repoFile, wtFile]) {
    const r = notesRun(h, file, f.proj);
    assert.equal(r.rc, 0);
    assert.match(r.out, new RegExp(CANARY));
  }
  assert.match(JSON.parse(notesRun(h, wtFile, f.proj, "PreToolUse").out).hookSpecificOutput.additionalContext, /read before changing it/);
  const [a, b] = notesLog(f);
  assert.deepEqual([a.outcome, b.outcome], ["hit", "hit"]);
  assert.match(a.checkout, /code\/repo$/);
  assert.match(b.checkout, /code\/wt\/land$/);
  assert.deepEqual([a.file, a.session, a.event], [repoFile, SID, "PostToolUse"]);
  assert.deepEqual(Object.keys(a), ["time", "session", "transcript", "event", "tool", "file", "checkout", "outcome"]);
}));

// The row names the tool, so notes-stop can tell this session's edits from its reads (S8). A Read row carries Read; a call with no tool name carries null.
test("notes-context: the log row carries the tool name: Edit, Write and MultiEdit rows for their targets, Read for a read, null without one", () => withHome((h) => {
  const f = notesFixture(h);
  h.write(INDEX, { "@code/src/Canary.java": { "Canary.run": `${CANARY}: tool` } });
  const repoFile = path.join(f.repo, "src", "Canary.java");
  notesRun(h, repoFile, f.proj, "PreToolUse", "Edit");
  notesRun(h, repoFile, f.proj, "PreToolUse", "Write");
  notesRun(h, repoFile, f.proj, "PreToolUse", "MultiEdit");
  notesRun(h, repoFile, f.proj, "PostToolUse", "Read");
  notesRun(h, repoFile, f.proj, "PostToolUse");
  assert.deepEqual(notesLog(f).map((r) => [r.event, r.tool, r.session]), [
    ["PreToolUse", "Edit", SID], ["PreToolUse", "Write", SID], ["PreToolUse", "MultiEdit", SID], ["PostToolUse", "Read", SID], ["PostToolUse", null, SID],
  ]);
}));

test("notes-context: a project's own file keeps its project-relative key, with .code-root or without git; cwd missing -> the file's own project", () => withHome((h) => {
  const f = notesFixture(h);
  h.write(INDEX, { "src/Plain.java": { "Plain.run": `${CANARY}: project key` } });
  const own = h.write("host/src/Plain.java", "class Plain {}");
  assert.match(notesRun(h, own, f.proj).out, new RegExp(CANARY));
  assert.match(notesLog(f)[0].checkout, /host$/);
  h.write("plain/docs/.agent/.project-docs", "");
  h.write("plain/docs/.agent/hidden-note/.notes-index.json", { "src/P.py": { "P.f": `${CANARY}: plain` } });
  const plain = h.write("plain/src/P.py", "def f():\n    pass\n");
  assert.match(notesRun(h, plain, path.join(h.home, "plain")).out, /S4-CANARY: plain/);
  const noCwd = h.run(NOTES, [], { input: { session_id: SID, hook_event_name: "PostToolUse", tool_input: { file_path: plain } } });
  assert.match(noCwd.out, /S4-CANARY: plain/);
}));

test("notes-context: invalid index JSON -> no output, outcome error:index", () => withHome((h) => {
  const f = notesFixture(h);
  h.write(INDEX, "{not json");
  const r = notesRun(h, path.join(f.repo, "src", "Canary.java"), f.proj);
  assert.deepEqual([r.rc, r.out], [0, ""]);
  assert.equal(notesLog(f)[0].outcome, "error:index");
}));

test("notes-context: an unannotated file -> no output, outcome no-notes", () => withHome((h) => {
  const f = notesFixture(h);
  h.write(INDEX, { "@code/src/Other.java": { "Other.run": CANARY } });
  const r = notesRun(h, path.join(f.repo, "src", "Canary.java"), f.proj);
  assert.deepEqual([r.rc, r.out], [0, ""]);
  assert.equal(notesLog(f)[0].outcome, "no-notes");
}));

test("notes-context: past the 9,500-char cap the rest is listed as cut, and the row says truncated", () => withHome((h) => {
  const f = notesFixture(h);
  // 40 symbols x 400 chars: 16 000 chars, well past the cap
  h.write(INDEX, { "@code/src/Canary.java": Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`@code/src/Canary.java#Canary.m${i}`, `${CANARY} ${"x".repeat(400)}`])) });
  const r = notesRun(h, path.join(f.repo, "src", "Canary.java"), f.proj);
  const text = JSON.parse(r.out).hookSpecificOutput.additionalContext;
  assert.ok(text.length <= CAP, String(text.length));
  assert.match(text, /--- @code\/src\/Canary\.java#Canary\.m0\n/);
  assert.doesNotMatch(text, /--- @code\/src\/Canary\.java#Canary\.m39\n/);
  assert.match(text, /Not shown, over the 9500-char cap: .*@code\/src\/Canary\.java#Canary\.m39/);
  assert.equal(notesLog(f)[0].outcome, "truncated");
}));

test("notes-context: no-index, unmapped (foreign checkout) and error:gitdir rows; none of them prints notes", () => withHome((h) => {
  const f = notesFixture(h); // no index file yet
  h.write("code/wt/land/.git", "gitdir: /nonexistent/gitdir\n"); // the worktree's gitdir cannot be read
  fs.mkdirSync(path.join(h.home, "other", ".git"), { recursive: true }); // a checkout that is neither the code root nor the project
  const foreign = h.write("other/src/X.java", "class X {}");
  const outs = [path.join(f.repo, "src", "Canary.java"), path.join(f.wt, "src", "Canary.java"), foreign].map((file) => notesRun(h, file, f.proj));
  assert.deepEqual(outs.map((r) => [r.rc, r.out]), [[0, ""], [0, ""], [0, ""]]);
  const log = notesLog(f);
  assert.deepEqual(log.map((r) => r.outcome), ["no-index", "error:gitdir", "unmapped"]);
  assert.deepEqual([log[1].checkout, log[2].checkout], [null, null]);
}));

test("notes-context: .hook-log rotates to .hook-log.1 at 1 MB; the new log holds only the new row", () => withHome((h) => {
  const f = notesFixture(h);
  const log = path.join(f.proj, "docs", ".agent", ".hook-log");
  fs.writeFileSync(log, `${"x".repeat(MB)}\n`);
  assert.equal(notesRun(h, path.join(f.repo, "src", "Canary.java"), f.proj).rc, 0);
  assert.equal(fs.statSync(`${log}.1`).size, MB + 1);
  assert.deepEqual(notesLog(f).map((r) => r.outcome), ["no-index"]);
}));

test("notes-context: a failed log write keeps the notes in the output and reports through hook-errors", () => withHome((h) => {
  const f = notesFixture(h);
  h.write(INDEX, { "@code/src/Canary.java": { "Canary.run": CANARY } });
  fs.mkdirSync(path.join(f.proj, "docs", ".agent", ".hook-log")); // a directory where the log file goes
  const r = notesRun(h, path.join(f.repo, "src", "Canary.java"), f.proj);
  assert.equal(r.rc, 0);
  assert.match(r.out, new RegExp(CANARY));
  assert.match(r.err, /notes-context\.log hook:/);
}));

test("notes-context: a plain project's worktree (no .code-root) reads the primary's note under the project-relative key; both rows hit, with their checkouts", () => withHome((h) => {
  const main = path.join(h.home, "main"), admin = path.join(main, ".git", "worktrees", "feature"), wt = path.join(h.home, "wt", "feature");
  fs.mkdirSync(admin, { recursive: true }); // the common .git dir + the worktree's admin dir
  fs.mkdirSync(path.join(main, "docs", ".agent", "hidden-note"), { recursive: true });
  h.write("main/docs/.agent/.project-docs", "");
  h.write("main/src/Canary.java", "class Canary {}"); // the primary's file, the one its note is written for
  h.write("main/docs/.agent/hidden-note/.notes-index.json", { "src/Canary.java": { "Canary.run": `${CANARY}: primary` }, "src/Main.java": { "Main.run": `${CANARY}: main tree` } });
  h.write("wt/feature/.git", `gitdir: ${admin.split(path.sep).join("/")}\n`);
  assert.match(notesRun(h, h.write("wt/feature/src/Canary.java", "class Canary {}"), wt).out, /S4-CANARY: primary/);
  assert.match(notesRun(h, h.write("main/src/Main.java", "class Main {}"), wt).out, /S4-CANARY: main tree/);
  const [a, b] = rows(path.join(main, "docs", ".agent", ".hook-log"));
  assert.deepEqual([a.outcome, b.outcome], ["hit", "hit"]);
  assert.match(a.checkout, /wt\/feature$/);
}));

test("notes-context: a worktree of the code root nested in the project -> the @code/ note, logged with its checkout; the project's own file keeps its key", () => withHome((h) => {
  const f = notesFixture(h); // host = the project, its .code-root -> code/repo
  const admin = path.join(f.repo, ".git", "worktrees", "nest");
  fs.mkdirSync(admin, { recursive: true });
  h.write("host/nest/.git", `gitdir: ${admin.split(path.sep).join("/")}\n`); // a worktree of the code root, inside the project tree
  h.write(INDEX, { "@code/src/Canary.java": { "Canary.run": `${CANARY}: nested` }, "src/Plain.java": { "Plain.run": `${CANARY}: project` } });
  assert.match(notesRun(h, h.write("host/nest/src/Canary.java", "class Canary {}"), f.proj).out, /S4-CANARY: nested/);
  assert.match(notesRun(h, h.write("host/src/Plain.java", "class Plain {}"), f.proj).out, /S4-CANARY: project/);
  const [a, b] = notesLog(f);
  assert.deepEqual([a.outcome, b.outcome], ["hit", "hit"]);
  assert.match(a.checkout, /host\/nest$/);
  assert.match(b.checkout, /host$/);
}));

test("notes-context: cwd = project A, file in project B (own docs/.agent and note) -> B's note and B's log row; A's log gets none", () => withHome((h) => {
  h.write("a/docs/.agent/hidden-note/.notes-index.json", {});
  h.write("a/docs/.agent/.project-docs", "");
  h.write("b/docs/.agent/.project-docs", "");
  h.write("b/docs/.agent/hidden-note/.notes-index.json", { "src/Canary.java": { "Canary.run": `${CANARY}: project B` } });
  const r = notesRun(h, h.write("b/src/Canary.java", "class Canary {}"), path.join(h.home, "a"));
  assert.equal(r.rc, 0);
  assert.match(r.out, /S4-CANARY: project B/);
  assert.equal(rows(path.join(h.home, "b", "docs", ".agent", ".hook-log"))[0].outcome, "hit");
  assert.equal(fs.existsSync(path.join(h.home, "a", "docs", ".agent", ".hook-log")), false);
}));

test("notes-context: a code root whose .git file has a bad gitdir -> a file under the project root gets its note: outcome hit, no error", () => withHome((h) => {
  const proj = path.join(h.home, "host");
  h.write("host/docs/.agent/.code-root", path.join(h.home, "code", "repo"));
  h.write("host/docs/.agent/.project-docs", "");
  h.write("code/repo/.git", "gitdir: /nonexistent/gitdir\n"); // the code root's own gitdir cannot be read
  h.write("code/repo/src/Canary.java", "class Canary {}");
  h.write(INDEX, { "src/Plain.java": { "Plain.run": `${CANARY}: in-tree` } });
  const r = notesRun(h, h.write("host/src/Plain.java", "class Plain {}"), proj);
  assert.equal(r.rc, 0);
  assert.match(r.out, new RegExp(CANARY));
  assert.doesNotMatch(r.err, /hook:/);
  assert.deepEqual(notesLog({ proj }).map((x) => x.outcome), ["hit"]);
  assert.equal(fs.existsSync(path.join(h.state, "hook-errors.log")), false);
}));

// S5c: a git-checkout project whose code root is missing. Its own file still gets its note; only a file under the missing root is an error (error:gitdir, no output).
test("notes-context: git-checkout project, .code-root missing -> its own file's note is injected (hit, no error); a file under the missing root -> error:gitdir", () => withHome((h) => {
  const proj = path.join(h.home, "host");
  fs.mkdirSync(path.join(proj, ".git"), { recursive: true }); // a git checkout: its own .git dir
  fs.mkdirSync(path.join(proj, "docs", ".agent", "hidden-note"), { recursive: true });
  h.write("host/docs/.agent/.project-docs", "");
  h.write("host/docs/.agent/.code-root", path.join(h.home, "code", "gone")); // nothing exists there
  h.write(INDEX, { "src/Plain.java": { "Plain.run": `${CANARY}: own` } });
  const r = notesRun(h, h.write("host/src/Plain.java", "class Plain {}"), proj);
  assert.equal(r.rc, 0);
  assert.match(r.out, new RegExp(CANARY));
  assert.doesNotMatch(r.err, /hook:/);
  const gone = notesRun(h, path.join(h.home, "code", "gone", "src", "Canary.java"), proj);
  assert.deepEqual([gone.rc, gone.out], [0, ""]);
  assert.deepEqual(notesLog({ proj }).map((x) => x.outcome), ["hit", "error:gitdir"]);
  assert.equal(fs.existsSync(path.join(h.state, "hook-errors.log")), false);
}));

// S1 (dispatch-only I1): notes injection and the .hook-log row follow layoutOn: no marker, or `layout: off`, -> neither, though the index exists.
test("notes-context: docs/.agent without the marker, or with `layout: off` -> no note injected, no .hook-log row", () => withHome((h) => {
  const f = notesFixture(h);
  h.write(INDEX, { "src/Plain.java": { "Plain.run": `${CANARY}: project key` } });
  const own = h.write("host/src/Plain.java", "class Plain {}");
  const log = path.join(f.proj, "docs", ".agent", ".hook-log");
  const doc = h.write("host/docs/.agent/plan/a.md", "# A\n");
  for (const marker of [null, "layout: off\n"]) {
    const m = path.join(f.proj, "docs", ".agent", ".project-docs");
    if (marker === null) fs.rmSync(m, { force: true });
    else fs.writeFileSync(m, marker);
    const r = notesRun(h, own, f.proj);
    assert.equal(r.rc, 0, r.err);
    assert.doesNotMatch(r.out, new RegExp(CANARY));
    assert.equal(notesRun(h, doc, f.proj, "PreToolUse", "Edit").rc, 0);
    assert.equal(fs.existsSync(log), false, String(marker));
  }
}));

const AGY_CONV = "44444444-4444-4444-8444-444444444444";
const agyT3Wrap = (inner) => `<t3_code_instructions>\nSynthetic instructions.\n</t3_code_instructions>\n\n<user_request>\n${inner}\n</user_request><runtime_info>Synthetic runtime.</runtime_info>`;

test("antigravity SessionStart worker row yields role-rules + session-note (same worker text as Claude, default cap row) and no PM project state; PM row gets pluginRootLine", () => withHome((h) => {
  const { home, state, run, write } = h;
  installSplit(h, { keep: Object.keys(SPLIT_SET), rules_sha: rulesSha(PLUGIN), platforms: { antigravity: { choice: "import" } } });
  const proj = path.join(home, "proj");
  write("proj/docs/.agent/.project-docs", "");
  const launcher = path.join(state, "launch.mjs");
  fs.copyFileSync(path.join(PLUGIN, "lib", "launch.mjs"), launcher);
  fs.writeFileSync(path.join(state, "root"), PLUGIN + "\n");
  fs.writeFileSync(path.join(state, "migrations.json"), JSON.stringify(currentRecord(home)));

  const brief = `[T3 Code: the agent in T3 thread "mcp:synthetic-parent" sent this message, not the user.]\n\nAct as the implementer sub-agent for this task.\n\nRole: implementer\nTask: synthetic-g4\nKind: bounded\n`;
  const wrapped = agyT3Wrap(brief);
  const tp = write(`.t3/userdata/providers/antigravity/inst-a/antigravity-acp/brain/${AGY_CONV}/.system_generated/logs/transcript_full.jsonl`,
    JSON.stringify({ type: "USER_INPUT", content: `<USER_REQUEST>\n${wrapped}\n</USER_REQUEST>` }) + "\n");
  const workerPayload = { hookEventName: "SessionStart", conversationId: AGY_CONV, rootConversationId: AGY_CONV, cwd: proj, transcriptPath: tp, lastUserInput: wrapped, modelName: "gemini-4-neon-low" };

  // End-to-end dispatcher on a SessionStart worker row in an opted-in project.
  const ss = run(launcher, ["hook", "SessionStart", "--platform", "antigravity"], { input: workerPayload, cwd: proj, platform: null });
  assert.equal(ss.rc, 0, ss.err);
  const steps = JSON.parse(ss.out).injectSteps ?? [];
  const text = steps.map((s) => s.systemMessage?.systemMessage ?? "").join("\n");
  assert.match(text, /\[hook:role-rules -> Worker; not from the Manager\]/);
  for (const n of WORKER_CORE) assert.ok(text.includes(ruleText(`worker/${n}.md`)), n);
  assert.match(text, /\[hook:session-note -> Worker; not from the Manager\]/);
  assert.match(text, /Follow your brief: role, scope, paths and definition of done are there and in the rules section Worker\./);
  assert.match(text, /Context cap, soft \(rules section Worker\) \(no Claude family for this model: the default row\):/);
  assert.match(text, /^Intake command: uv run --no-project --quiet /m);
  assert.doesNotMatch(text, /Plugin root for|Project state for the PM|docs_state\.py show/);

  // Direct session-note on an Antigravity PM row emits pluginRootLine + Kit tools for antigravity and no worker note.
  const pmPayload = { ...workerPayload, lastUserInput: agyT3Wrap("Plan the release."), transcriptPath: path.join(home, "missing.jsonl") };
  const pmNote = run(hook("session-note.mjs"), ["--platform", "antigravity"], { input: pmPayload, cwd: proj, platform: null });
  assert.equal(pmNote.rc, 0, pmNote.err);
  const pmText = JSON.parse(pmNote.out).injectSteps[0].systemMessage.systemMessage;
  assert.match(pmText, /Plugin root for "\$\{CLAUDE_PLUGIN_ROOT\}" in skill and reference text \(antigravity does not expand it\): /);
  assert.match(pmText, /^Kit tools:\n/m);
  assert.doesNotMatch(pmText, /Follow your brief/);
  assert.doesNotMatch(text, /^Kit tools:/m);

  // PM Kit tools block on both claude and antigravity lists runnable prefixes with every printed path existing in the plugin build.
  const claudePm = JSON.parse(run(hook("session-note.mjs"), [], { input: startPayload(proj), cwd: proj }).out).hookSpecificOutput.additionalContext;
  const expectedNames = ["worktree_set", "project_rules", "personal.py", "config.py", "docs_state.py", "docs_graph.py", "docs_drift.py", "docs_move.py", "route.py", "quota_status.py", "context_usage.py"];
  for (const [label, noteText] of [["claude", claudePm], ["antigravity", pmText]]) {
    const toolLines = noteText.split("\n").filter((l) => /^- [\w.]+: (node|uv run --no-project --quiet) "[^"]+"$/.test(l));
    assert.deepEqual(toolLines.map((l) => l.slice(2, l.indexOf(":"))), expectedNames, label);
    for (const l of toolLines) {
      const m = /^- ([\w.]+): (node|uv run --no-project --quiet) "([^"]+)"$/.exec(l);
      assert.ok(m, `${label}: ${l}`);
      assert.equal(m[2], m[3].endsWith(".mjs") ? "node" : "uv run --no-project --quiet", `${label}: ${l}`);
      assert.ok(fs.existsSync(m[3]), `${label} missing built tool: ${m[3]}`);
    }
  }

  // Declined on Antigravity -> role-rules silent.
  installSplit(h, { platforms: { antigravity: { choice: "skip" } } });
  const declined = run(hook("role-rules.mjs"), ["--platform", "antigravity"], { input: workerPayload, cwd: proj, platform: null });
  assert.equal(declined.rc, 0, declined.err);
  assert.equal(declined.out, "");
}));

test("pace on Antigravity passes --platform antigravity in wrapUp (default cap row) and measure (--state)", () => withHome(({ home, write, run }) => {
  const brief = "Role: implementer\nTask: synthetic-g4\nKind: bounded\n";
  const tp = write(`.gemini/antigravity-cli/brain/${AGY_CONV}/.system_generated/logs/transcript_full.jsonl`,
    JSON.stringify({ type: "USER_INPUT", content: brief }) + "\n");
  write(`.${NAME}/usage-log.jsonl`, "{}\n");
  const script = write("agy-pace.mjs", `
import { pace, wrapUp } from ${JSON.stringify(new URL("../lib/pace.ts", import.meta.url).href)};
import { readEvent } from ${JSON.stringify(new URL("../lib/platform/antigravity.ts", import.meta.url).href)};
const workerEv = readEvent(JSON.stringify({ hookEventName: "PostToolUse", conversationId: ${JSON.stringify(AGY_CONV)}, cwd: ${JSON.stringify(home)}, transcriptPath: ${JSON.stringify(tp)}, lastUserInput: ${JSON.stringify(brief)}, modelName: "gemini-4-neon-low", toolCall: { id: "c1", name: "read_file", args: {} }, result: "ok" }));
let workerArgs = null;
const wrapText = await wrapUp(workerEv, async (name, args) => { workerArgs = [name, ...args]; return JSON.stringify({ tokens: 220_000, model: "gemini-4-neon-low", extend: null }); });
const pmEv = readEvent(JSON.stringify({ hookEventName: "PreInvocation", invocationNum: 0, conversationId: ${JSON.stringify(AGY_CONV)}, cwd: ${JSON.stringify(home)}, transcriptPath: ${JSON.stringify(tp)}, lastUserInput: "Check status.", modelName: "gemini-4-neon-low" }));
let pmArgs = null;
const pmText = await pace(pmEv, "prompt", async (name, args) => {
  if (name === "context_usage.py") { pmArgs = [name, ...args]; return "parent 44444444 ctx 420K (written 0m ago) band: 400K: stop: run check"; }
  return "";
});
process.stdout.write(JSON.stringify({ workerArgs, wrapText, pmArgs, pmText }));
`);
  const r = run(script);
  assert.equal(r.rc, 0, r.err);
  const got = JSON.parse(r.out);
  assert.deepEqual(got.workerArgs, ["context_usage.py", "--json", "--cwd", home, "--platform", "antigravity", "--transcript", tp]);
  assert.match(got.wrapText, /Context 220K, past 70 % of your 300K impl soft cap \(gemini-4-neon-low\)/);
  assert.deepEqual(got.pmArgs, ["context_usage.py", "--state", "--cwd", home, "--platform", "antigravity", "--transcript", tp]);
  assert.match(got.pmText, /ctx 420K, band: 400K: stop: run check/);
}));
