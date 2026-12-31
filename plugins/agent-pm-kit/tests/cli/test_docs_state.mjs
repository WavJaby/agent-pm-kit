// SPDX-License-Identifier: MIT
// docs_state show (groups, caps, archive candidates, private worktree members, --clean), context, rec (commits, close, landings), init, and git run inside a WSL distro. Black-box through tests/tool.mjs.
// Judged elsewhere: manager messages and the Stop gate (test_project_state.mjs), requests (test_docs_requests.mjs).
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { cases, has, lacks, PRIVATE } from "../repo.mjs";
import { hook } from "../harness.mjs";
import { tool } from "../tool.mjs";

const lines = (s) => s.split("\n").filter(Boolean);
const starting = (out, word) => lines(out).filter((l) => l.startsWith(word));
const jsonl = (rows) => rows.map((x) => `${JSON.stringify(x)}\n`).join("");
const OPTIN = { t: "optin", ts: "2026-01-01T00:00:00.000Z", session: null };
const state = (node, value, ts = "2026-12-05T00:00:00.000Z") => ({ t: "state", node, value, ts });
const report = (id, status = "completed") => ({ t: "report", id, status });
const planDoc = (sections, { front = "", title = "P" } = {}) => `---\nkind: plan\none_line: demo\n${front}---\n\n# ${title}\n\n${sections.map((s) => `## ${s}\nbody\n`).join("\n")}`;
const unmet = (id, node) => `! ${node}: dispatch ${id} implementer report has no recorded commit (clear: rec {"resolve": {"${id}": "<reason>"}})`;

/** An opted-in project: marker, ledger, corpus files (relative to docs/.agent); git: a repository of its own, else its code root is another directory of the home. */
const project = async (r, dir, rows, corpus, { marker = "", code } = {}) => {
  if (code) r.put(`${dir}/${PRIVATE}/.code-root`, `../${code}\n`);
  else {
    await r.repo(dir, { "pyproject.toml": '[project]\nname = "demo"\n' }, { commit: true });
    r.put(`${dir}/.git/info/exclude`, `/${PRIVATE}/\n`); // as init leaves it: no commit of the code takes the corpus
  }
  r.put(`${dir}/${PRIVATE}/.project-docs`, marker);
  r.put(`${dir}/${PRIVATE}/.ledger.jsonl`, jsonl(rows));
  for (const [rel, text] of Object.entries(corpus)) r.put(`${dir}/${PRIVATE}/${rel}`, text);
};
const show = (r, dir, ...args) => r.ok("docs_state", dir, "show", ...args);
const clean = async (r, dir, session) => {
  const p = await r.run("docs_state", dir, "show", "--clean", "--session", session);
  return [p.rc, p.out.trim()];
};
const rec = (r, dir, payload) => r.feed("docs_state", dir, payload, "rec");
const head = async (r, dir, rev = "HEAD") => (await r.git(dir, "rev-parse", rev)).trim();
const commit = async (r, dir, name, text = name) => {
  r.put(`${dir}/${name}`, text);
  await r.save(dir, name);
  return head(r, dir);
};
// The git tier of a code root on a WSL share. Windows only: elsewhere a share path is a relative file name.
// Stand-in for wsl.exe: CreateProcess and Node both search the cwd first, so an exe of that name there wins. No program at hand takes wsl's own arguments, so a few lines of C#, built by the compiler every Windows ships, pass them to a Node script.
const LAUNCHER =
  "class P { static int Main() { string s = System.Environment.CommandLine; int i = s[0] == '\"' ? s.IndexOf('\"', 1) + 1 : s.IndexOf(' '); var p = System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo(System.Environment.GetEnvironmentVariable(\"FAKE_NODE\"), \"fake-wsl.mjs\" + s.Substring(i)) { UseShellExecute = false }); p.WaitForExit(); return p.ExitCode; } }\n";
// FAKE_WSL: live = Git's own sh, git printing worktrees as a distro does (/c/...); else the first frame (the probe) is answered, then the named fault. hang ends when its stdin does, so a killed launcher leaves nothing behind.
const FAKE_WSL = String.raw`import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { createInterface } from "node:readline";
const [, distro, , ...argv] = process.argv.slice(2), fault = process.env.FAKE_WSL;
if (distro !== "Fake") { console.log("no such distro"); process.exit(1); }
fs.appendFileSync("wsl.log", argv[0] + "\n");
if (argv[0] === "sh" && fault !== "live") {
  const input = createInterface({ input: process.stdin })[Symbol.asyncIterator]();
  const request = async () => { for (let n = Number((await input.next()).value); n > 0; n--) await input.next(); };
  await request();
  fs.writeSync(1, "0 12 0\ngit version\n");
  await request();
  fs.writeSync(1, { header: "W\0S\0L\0\n", short: "0 10 0\nabc" }[fault] ?? "");
  if (fault === "hang") while (!(await input.next()).done);
  process.exit(0);
}
const wrap = 'git() { [ "$1" = -C ] && { d=$(cygpath -m "$2"); shift 2; set -- -C "$d" "$@"; }; MSYS_NO_PATHCONV=1 command git "$@" | sed -E "s#(^|\\x00)worktree ([A-Z]):/#\\1worktree /\\L\\2/#g"; return "$PIPESTATUS"; }; export -f git; "$@" ';
process.exit(spawnSync(process.env.FAKE_SH, ["-c", wrap, "sh", ...argv], { stdio: "inherit" }).status ?? 1);
`;
const SHARE = (distro, posix, host = "wsl.localhost") => `\\\\${host}\\${distro}${posix.replaceAll("/", "\\")}`;
const onWindows = {
  "WSL share: one shell in the distro carries every git call, byte-exact past a pipe buffer and through quoting; worktree paths come back on the share; a shell that stops answering costs one stderr line and one wsl.exe per later call; a missing distro falls back to host git": async (r) => {
    const sh = path.resolve((await r.git(".", "--exec-path")).trim(), "../../../bin/sh.exe");
    const code = "a b's $(x) ü";
    await r.repo(code);
    const COMMITS = 2000; // rev-list prints 41 bytes each: past the 64 KiB pipe buffer
    r.put("history", Array.from({ length: COMMITS }, (_, i) => `commit refs/heads/main\ncommitter t <t@example.invalid> ${1767225600 + i} +0000\ndata 0\n\n`).join(""));
    const load = await r.exec("git", ["fast-import", "--quiet"], { cwd: code, input: r.read("history") });
    assert.equal(load.rc, 0, load.all);
    await r.git(code, "reset", "-q", "--hard");
    await r.git(code, "worktree", "add", "-q", "-b", "wtb", r.at("wt é"));
    const first = (await r.git(code, "rev-list", "--max-parents=0", "main")).trim();
    const odd = "0'$(x)`y`\"\\"; // reaches git on stdin
    const N = ".agent/plan/p.md";
    const posix = (rel) =>
      r
        .at(rel)
        .replace(/^([A-Z]):/, (_, d) => `/${d.toLowerCase()}`)
        .replaceAll("\\", "/");
    r.put("wsl.cs", LAUNCHER);
    const built = await r.exec(path.join(process.env.SystemRoot, "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe"), ["/nologo", "/out:wsl.exe", "wsl.cs"]);
    assert.equal(built.rc, 0, built.all);
    const variant = async (dir, fault, root) => {
      await project(r, dir, [OPTIN, { t: "commit", node: `${N}#S1`, sha: first }, state(`${N}#S1`, "queued", "2000-01-01T00:00:00.000Z"), { t: "commit", node: `${N}#S2`, sha: odd }], { "plan/p.md": planDoc(["S1 a", "S2 b"]), ".code-root": `${root}\n` }, { code });
      r.put(`${dir}/${PRIVATE}/.code-root`, `${root}\n`);
      r.put(`${dir}/fake-wsl.mjs`, FAKE_WSL);
      fs.copyFileSync(r.at("wsl.exe"), r.at(`${dir}/wsl.exe`));
      const [cmd, ...pre] = tool("docs_state");
      const p = await r.exec(cmd, [...pre, "show"], { cwd: dir, extraEnv: { FAKE_WSL: fault, FAKE_SH: sh, FAKE_NODE: process.execPath, NoDefaultCurrentDirectoryInExePath: undefined } }); // that variable would turn the cwd search off
      assert.equal(p.rc, 0, p.all);
      return { out: lines(p.out), err: p.err, started: r.exists(`${dir}/wsl.log`) ? lines(r.read(`${dir}/wsl.log`)) : [] };
    };
    const [live, legacy, closed, header, short, hang] = await Promise.all([variant("live", "live", SHARE("Fake", posix(code))), variant("legacy", "live", SHARE("Fake", posix(code), "wsl$")), ...["closed", "header", "short", "hang"].map((f) => variant(f, f, SHARE("Fake", posix(code))))]);
    const missing = await variant("missing", "live", SHARE("NoSuchDistro-selftest", "/x"));
    const want = (host) => [`! ${N}#S2: recorded commit ${odd} is not in the repository`, `! ${N}#S1: state \`queued\` but commit ${first} is on main`, "backlog 1 docs/evidence nothing names: docs_drift.mjs --only orphan --only plan-closed", `git worktree wtb ${SHARE("Fake", posix("wt é"), host)} removable`];
    assert.deepEqual(live, { out: want(), err: "", started: ["sh"] });
    assert.deepEqual(legacy, { out: want("wsl$"), err: "", started: ["sh"] });
    for (const [got, why] of [
      [closed, "output closed"],
      [header, "bad header "],
      [short, "short frame (3 of 10 bytes)"],
      [hang, "no frame in 10 s"],
    ]) {
      assert.deepEqual(got.out, want(), why);
      assert.equal(lines(got.err).length, 1, got.err);
      has(got.err, `wsl:Fake stopped (${why}`, "later git calls start one wsl.exe each");
      assert.equal(got.started.filter((x) => x === "sh").length, 1);
      assert.ok(got.started.filter((x) => x === "git").length > 1, got.started.join());
    }
    const fallback = missing.out.filter((l) => l.startsWith("git "));
    assert.match(missing.out.join("\n"), /git runner host: wsl\.exe probe failed \([^]+\); worktree dirty may be false \(symlinks, autocrlf\)/);
    assert.equal(fallback.length, 1);
  },
};

/** Routing log of the home and the row shapes route.mjs writes. */
const LOG = ".agent-pm-kit/routing/log.jsonl";
const HAIKU = { model: "haiku", effort: "max", harness: "claude-code", budget: "aaa" };
const OPUS = { model: "opus", effort: "low", harness: "claude-code", budget: "aaa" };
const attempt = (t, task, more) => ({ v: 1, type: "dispatch", t, task, kind: "bounded", x: { files: null, root_cause: null }, chain: [HAIKU], candidate: HAIKU, rank: null, score: null, best: null, tie: null, session: null, src: "hook", ...more });
const outcome = (t, task, candidate, result, more) => ({ v: 1, type: "outcome", t, task, candidate, outcome: result, ...more });
const projectKey = async (r, dir) => (await r.git(dir, "rev-parse", "--path-format=absolute", "--show-toplevel")).trim();

cases("docs_state", {
  "item marks: the latest state row per node wins, null deletes, a request is an item, a `State:` / `! AWAY` line in a doc is prose; bad rows are anomalies; no default branch judges no landing": async (r) => {
    const [t, ts, late] = [".agent/plan/topic/a.md", "2026-12-05T00:00:00.000Z", "2026-12-06T00:00:00.000Z"];
    await r.repo("proj", { "pyproject.toml": "" }, { commit: true });
    await r.git("proj", "branch", "-m", "trunk"); // no origin/HEAD, main or master
    const grammar = ["queued x", "held", "held P0", "manager do it", "dropped 2026-12-05 why", "dropped why", "dropped 2026-12-05"];
    r.put(`proj/${PRIVATE}/plan/topic/a.md`, ["# Plan", "## S1 Good", "## S2 Bad", "## S3 Dropped then cleared", "## S4 Prose only\nState: queued\n! AWAY 2026-12-01: prose -- not -- read", "## S5 Away cleared", ...grammar.map((_, i) => `## G${i} Value`), ""].join("\n\n"));
    const away = (node, date, text) => ({ t: "away", node, date, text, ts });
    r.append(
      "proj",
      { t: "req", id: "req:1", ts, msg: "a1b2c3d4.00000001", text: "a request" },
      state(`${t}#S1`, "held P0 probe"),
      state(`${t}#S1`, "queued", late),
      state(`${t}#S2`, "waiting"),
      state(`${t}#S3`, "dropped 2026-12-05 no"),
      state(`${t}#S3`, null),
      state("req:1", "ask which?"),
      state(`${t}#S9`, "queued"),
      ...grammar.map((v, i) => state(`${t}#G${i}`, v)),
      away(t, "2026-12-03", "top -- why -- ev"),
      away(`${t}#S5`, "2026-12-04", "x -- y -- z"),
      away(`${t}#S5`, "2026-12-05", null),
      away("req:1", "2026-12-04", "picked B -- cheaper -- R3"),
      { t: "commit", node: `${t}#S1`, sha: await head(r, "proj") },
    );
    const [g, out] = await Promise.all([r.graph("proj"), show(r, "proj", "--filter", "anomaly", "--filter", "away", "--filter", "ask")]);
    const marks = (key, pick) => Object.fromEntries(g.nodes.filter((n) => key in n && !/#G\d$/.test(n.id)).map((n) => [n.id.replace(`${t}#`, ""), pick(n)]));
    assert.deepEqual(
      marks("item_state", (n) => [n.item_state, n.item_state_at]),
      { S1: ["queued", late], S2: ["waiting", ts], "req:1": ["ask which?", ts] },
    );
    assert.deepEqual(
      marks("away", (n) => n.away),
      { [t]: [{ date: "2026-12-03", text: "top -- why -- ev" }], "req:1": [{ date: "2026-12-04", text: "picked B -- cheaper -- R3" }] },
    );
    assert.deepEqual(
      lines(out).filter((l) => !/#G\d/.test(l)),
      [
        "! no default branch (origin/HEAD, main, master all absent): landing not judged",
        `! ${t}#S2: state \`waiting\`: unknown state \`waiting\`; known: queued, held, ask, manager, dropped`,
        `! ${t}#S9: state row names no section or request of the graph`,
        `! ${t}#S1: state \`queued\` in a doc that is not a live plan (no kind): \`next\` never lists it; move the item into a plan`,
        "ask req:1 which?",
        "away plan/topic/a.md 2026-12-03 top -- why -- ev",
        "away req:1 2026-12-04 picked B -- cheaper -- R3",
      ],
    );
    assert.deepEqual(
      lines(out)
        .filter((l) => /#G\d/.test(l))
        .map((l) => /#G(\d)/.exec(l)[1]),
      ["0", "1", "5", "6"],
    ); // queued bare; held needs an argument; dropped needs date + why
  },

  "show: every group in order with its line shape and `(+N: ...)` lines; --filter uncapped, --plan, --max-chars, --json; --clean needs --session and stops at a merge in progress": async (r) => {
    const [P, SHOW] = ["plan/topic/p.md", "sess-show"];
    const N = `.agent/${P}`;
    const p = planDoc(["S1 First", "S2 Second", "**S10**: Tenth", "S3 Held", "S4 Ask", "S5 Manager", "S8 Landed", "S9 Held with commit", "S11 Review", "S12 Gone", "S13 Thirteenth", "D1 Decision\nCites (req:3) and `req:99`."]);
    const queue = (letter, n, front) =>
      planDoc(
        Array.from({ length: n }, (_, i) => `${letter}${i + 1}${letter + i === "T2" ? "" : ` Item ${letter}${i + 1}`}`),
        { front },
      );
    const finding = (n, what) => `---\none_line: ${what}\n---\n\n## R${n} finding\n`;
    await project(r, "proj", [], {
      [P]: p,
      "plan/topic/q.md": queue("Q", 5, "relations:\n  - {type: after, to: r.md}\n"),
      "plan/topic/r.md": queue("T", 4),
      ...Object.fromEntries([1, 2, 3, 4, 5, 6, 7].map((n) => [`report/R${n}.md`, finding(n, `finding ${n}`)])),
      "report/R0.md": finding(0, "closed one"),
      "report/R8.md": finding(8, "asked finding"),
      "archive/report/R9.md": finding(9, "done one"),
    });
    const base = await head(r, "proj");
    await r.git("proj", "checkout", "-qb", "feat");
    const feat = await commit(r, "proj", "feat");
    await r.git("proj", "checkout", "-q", "main");
    await r.git("proj", "worktree", "add", "-q", r.at("wt feat"), "feat");
    await r.git("proj", "worktree", "add", "-q", "-b", "done", r.at("wt-done"), "main");
    r.say(SHOW);
    const [gone, old, msg] = ["0".repeat(40), "2000-01-01T00:00:00.000Z", "a1b2c3d4.00000001"];
    const dispatch = (id, nodes, more) => ({ t: "dispatch", id, role: "implementer", nodes, task: "t", ...more });
    r.append(
      "proj",
      OPTIN,
      { t: "req", id: "req:1", text: "review me", msg },
      { t: "req", id: "req:2", text: "open one", msg, at: `${N}#D1` },
      { t: "req", id: "req:3", text: "closed by ledger", msg },
      { t: "close", node: "req:3", reason: "done" },
      { t: "msg", key: msg, reqs: ["req:1", "req:2", "req:3"] },
      { t: "msg", key: `${SHOW.slice(0, 8)}.00000001`, session: SHOW, ts: old, reqs: null },
      dispatch("agent-run", [`${P}#S2`], { task: "build thing", model: "sonnet" }),
      { t: "dispatch", id: "agent-nonode", task: "no nodes" },
      dispatch("agent-done", [`${P}#S11`]),
      dispatch("agent-bad", [`${P}#S13`]),
      report("agent-done"),
      report("agent-bad"),
      ...[
        ["S8", base],
        ["S9", feat],
        ["S11", feat],
        ["S12", gone],
      ].map(([id, sha]) => ({ t: "commit", node: `${N}#${id}`, sha })),
      { t: "commit", node: "req:1", sha: feat },
      ...Object.entries({ S1: "queued", S2: "queued", S10: "queued", S3: "held waiting for X", S4: "ask which option?", S5: "manager approve the merge", S8: "queued", S9: "held review owed", S13: "queued" }).map(([id, v]) => state(`${N}#${id}`, v, old)),
      ...["q.md#Q1", "q.md#Q2", "q.md#Q3", "q.md#Q4", "q.md#Q5", "r.md#T1", "r.md#T2", "r.md#T3", "r.md#T4"].map((id) => state(`.agent/plan/topic/${id}`, "queued", old)),
      state(".agent/report/R0.md#R0", "dropped 2026-12-01 fixed", old),
      state(".agent/report/R1.md#R1", "queued", old),
      state(".agent/report/R8.md#R8", "ask which way?", old),
      { t: "away", node: `${N}#D1`, date: "2026-12-01", text: "chose A -- manager away -- test", ts: old },
    );
    const f7 = feat.slice(0, 7);
    const expected = [
      `! ${N}#S12: recorded commit ${gone} is not in the repository`,
      `! ${N}#S8: state \`queued\` but commit ${base} is on main`,
      '! -: dispatch agent-nonode brief has no `Nodes:` line (clear: rec {"resolve": {"agent-nonode": "<reason>"}})',
      unmet("agent-bad", `${N}#S13`),
      `! ${N}:${p.split("\n").indexOf("Cites (req:3) and `req:99`.") + 1}: cites \`req:99\`: no such request in the ledger`,
      "backlog 12 docs/evidence nothing names: docs_drift.mjs --only orphan --only plan-closed", // ahead of the long lists: the bound cuts from the tail
      `running ${P}#S2 implementer agent-run build thing sonnet`,
      "running - implementer agent-nonode no nodes",
      `review ${P}#S11 ${f7} feat`,
      `review req:1 ${f7} feat`,
      `request req:2 open @${P}#D1 "open one"`,
      `held ${P}#S3 waiting for X`,
      `held ${P}#S9 review owed (${f7} on feat)`,
      `ask ${P}#S4 which option?`,
      "ask report/R8.md#R8 which way?",
      `manager ${P}#S5 approve the merge`,
      `away ${P}#D1 2026-12-01 chose A -- manager away -- test`,
      `next ${P}#S1 First`,
      `next ${P}#S10 Tenth`,
      `next ${P}#S13 Thirteenth`,
      "next plan/topic/r.md#T1 Item T1",
      "next plan/topic/r.md#T2 Item T2",
      "next plan/topic/r.md#T3",
      "next plan/topic/q.md#Q1 Item Q1",
      "next plan/topic/q.md#Q2 Item Q2",
      "(+5: docs_state.mjs show --filter next)",
      ...[7, 6, 5, 4, 3].map((n) => `report report/R${n}.md finding ${n}`),
      "(+1: docs_state.mjs show --filter report)",
    ];
    const [all, some, reports, one, cut, json, ready, bare] = await Promise.all([
      show(r, "proj"),
      show(r, "proj", "--filter", "request", "--filter", "next"),
      show(r, "proj", "--filter", "report"),
      show(r, "proj", "--plan", "plan/topic/q.md"),
      show(r, "proj", "--max-chars", "700"),
      show(r, "proj", "--json", "--filter", "ask"),
      clean(r, "proj", SHOW),
      r.run("docs_state", "proj", "show", "--clean"),
    ]);
    const got = lines(all);
    assert.deepEqual(got.slice(0, expected.length), expected);
    assert.deepEqual(
      got
        .slice(expected.length)
        .map((l) => l.replace(/ (?:[A-Z]:)?\/.*\//, " "))
        .sort(),
      ["git worktree done wt-done removable", "git worktree feat wt feat unmerged"],
    );
    assert.ok(all.length <= 6000, `${all.length}`);
    assert.deepEqual(
      lines(some).map((l) => l.split(" ")[0]),
      ["request", ...Array(13).fill("next")],
    ); // 3 + 5 + 4 plan items + the queued report
    assert.equal(lines(some).at(-1), "next report/R1.md#R1 finding"); // older than the 5 newest: the report cap would hide it
    lacks(reports, "report/R1.md");
    assert.deepEqual(lines(one), ["next plan/topic/q.md#Q1 Item Q1", "next plan/topic/q.md#Q2 Item Q2", "next plan/topic/q.md#Q3 Item Q3", "(+2: docs_state.mjs show --filter next)"]);
    const total = (s) => lines(s).reduce((n, l) => n + Number(/^\(\+(\d+): /.exec(l)?.[1] ?? 1), 0); // lines shown + lines hidden
    assert.ok(cut.length <= 700, cut);
    assert.match(lines(cut).at(-1), /^\(\+\d+: .*--filter/);
    assert.equal(total(cut), total(all));
    assert.deepEqual(JSON.parse(json), {
      groups: { ask: [`ask ${P}#S4 which option?`, "ask report/R8.md#R8 which way?"] },
      hidden: { ask: 0 },
      git_runner: "host",
      items: [
        { id: `${N}#S4`, type: "section", title: "Ask", text: null, state: "ask", state_text: "which option?", since: old, opened: null, decision: null, at: null, messages: [] },
        { id: ".agent/report/R8.md#R8", type: "section", title: "finding", text: null, state: "ask", state_text: "which way?", since: old, opened: null, decision: null, at: null, messages: [] },
      ],
    });
    assert.deepEqual(ready, [0, "clean"]);
    assert.deepEqual([bare.rc, bare.out], [2, ""]);
    has(bare.err, "--clean needs --session");

    await r.git("proj", "checkout", "-qb", "c1");
    await commit(r, "proj", "x.txt", "one");
    await r.git("proj", "checkout", "-qb", "c2", "main");
    await commit(r, "proj", "x.txt", "two");
    assert.notEqual((await r.tryGit("proj", "merge", "c1")).rc, 0);
    const [merging, shown] = await Promise.all([clean(r, "proj", SHOW), show(r, "proj", "--filter", "git")]);
    assert.deepEqual(merging, [1, "git operation in progress in the code root: MERGE_HEAD"]);
    assert.equal(lines(shown)[0], "git in-progress MERGE_HEAD");
    await r.git("proj", "merge", "--abort");
    assert.deepEqual(await clean(r, "proj", SHOW), [0, "clean"]);
  },

  "git state: a landed commit under any open state is an anomaly, one under no state is not; origin/HEAD is the default branch; unpushed counts; markers are per worktree": async (r) => {
    const N = ".agent/plan/p.md";
    await project(r, "proj", [OPTIN], { "plan/p.md": planDoc(["A1 Queued", "B1 Held", "C1 Manager", "D1 Ask", "E1 None"]) });
    const base = await head(r, "proj");
    const landed = await commit(r, "proj", "landed");
    await r.git("proj", "worktree", "add", "-q", "-b", "wtb", r.at("wt"));
    const old = "2000-01-01T00:00:00.000Z";
    r.append("proj", ...["A1", "B1", "C1", "D1", "E1"].map((id) => ({ t: "commit", node: `${N}#${id}`, sha: landed })), state(`${N}#A1`, "queued", old), state(`${N}#B1`, "held P0 probe", old), state(`${N}#C1`, "manager pick the cache layout", old), state(`${N}#D1`, "ask keep the v1 format?", old));
    const before = await show(r, "proj");
    assert.deepEqual(
      starting(before, "!").sort(),
      [
        ["A1", "queued"],
        ["B1", "held"],
        ["C1", "manager"],
        ["D1", "ask"],
      ].map(([id, kw]) => `! ${N}#${id}: state \`${kw}\` but commit ${landed} is on main`),
    );
    lacks(before, "review ", "git unpushed", "git in-progress");

    await r.git("proj", "update-ref", "refs/remotes/origin/main", base);
    await r.git("proj", "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
    for (const [k, v] of [
      ["remote.origin.url", "."],
      ["remote.origin.fetch", "+refs/heads/*:refs/remotes/origin/*"],
      ["branch.main.remote", "origin"],
      ["branch.main.merge", "refs/heads/main"],
    ])
      await r.git("proj", "config", k, v);
    r.append("proj", { t: "commit", node: `${N}#E1`, sha: base }, state(`${N}#E1`, "queued", old));
    fs.writeFileSync(path.join(r.at("proj/.git"), "MERGE_HEAD"), `${base}\n`);
    fs.mkdirSync(r.at("proj/.git/rebase-merge"));
    fs.writeFileSync(r.at("proj/.git/worktrees/wt/CHERRY_PICK_HEAD"), `${base}\n`); // the linked worktree's own operation
    const after = await show(r, "proj");
    assert.deepEqual(starting(after, "!"), [`! ${N}#E1: state \`queued\` but commit ${base} is on origin/main`]);
    assert.deepEqual(
      starting(after, "review "),
      ["A1", "C1", "D1"].map((id) => `review plan/p.md#${id} ${landed.slice(0, 7)} main,wtb`),
    ); // a held item names its commit on the held line
    assert.deepEqual(
      starting(after, "git ").filter((l) => !l.startsWith("git worktree")),
      ["git in-progress MERGE_HEAD", "git in-progress rebase-merge", "git unpushed main ahead 1"],
    );
  },

  "dispatch anomalies: judged from the optin row on, an old `adopt` row is none; a context node is judged while the dispatch runs, a missing commit after an implementer's hand-back": async (r) => {
    const NODE = ".agent/plan/p.md#L1";
    const [early, late] = ["2026-12-04T00:00:00.000Z", "2026-12-06T00:00:00.000Z"];
    const context = (id, role) => ({ t: "dispatch", id, ts: late, role, nodes: [NODE, "gone/renamed.py#Sym"] });
    const optin = { ...OPTIN, ts: "2026-12-05T00:00:00.000Z" };
    const pre = [
      { t: "dispatch", id: "old", ts: early, nodes: [] },
      { t: "adopt", ts: optin.ts },
      { t: "dispatch", id: "new", ts: late, nodes: [] },
    ];
    await r.repo("code", { x: "" }, { commit: true });
    const variants = {
      optin: [optin, ...pre],
      none: pre,
      running: [optin, context("d-ctx", "researcher")],
      completed: [optin, context("d-ctx", "researcher"), report("d-ctx")],
      cancelled: [optin, context("d-ctx", "researcher"), report("d-ctx", "cancelled")],
      impl: [optin, context("d-ctx", "implementer"), report("d-ctx")],
    };
    const got = Object.fromEntries(
      await Promise.all(
        Object.entries(variants).map(async ([name, rows]) => {
          await project(r, name, rows, { "plan/p.md": planDoc(["L1 Item"]) }, { code: "code" });
          return [name, starting(await show(r, name, "--filter", "anomaly"), "!")];
        }),
      ),
    );
    assert.deepEqual(got.optin, ['! -: dispatch new brief has no `Nodes:` line (clear: rec {"resolve": {"new": "<reason>"}})']);
    assert.equal(got.running.length, 1);
    has(got.running[0], `! ${NODE}: dispatch d-ctx gone/renamed.py#Sym: `, "names no file");
    assert.deepEqual([got.none, got.completed, got.cancelled, got.impl], [[], [], [], [unmet("d-ctx", NODE)]]);
  },

  "owed: a landing lists the open requests its section cites until a row names the request; archive candidates agree with docs_drift, held by open items and running dispatches": async (r) => {
    const [P, N] = ["plan/topic/p.md", ".agent/plan/topic/p.md"];
    await project(r, "proj", [OPTIN], {
      [P]: "---\nkind: plan\none_line: p\n---\n\n# Plan\n\nIntro cites req:2 outside any section.\n\n## S1 First\nUnblocks req:1.\n\n## S2 Second\nbody\n",
      "archive/plan/topic/old.md": planDoc(["A1 Done"]),
    });
    r.append("proj", { t: "req", id: "req:1", text: "waits on the first section", msg: "a1b2c3d4.00000001" }, { t: "req", id: "req:2", text: "cited outside any section", msg: "a1b2c3d4.00000001" });
    const sha = (await head(r, "proj")).slice(0, 7);
    const owed = async () => lines(await show(r, "proj", "--filter", "owed"));
    const candidate = `archive? ${N}: docs_move.mjs --archive ${N}`;
    const line = `owed req:1: ${P}#S1 landed ${sha}`;
    const landing = await rec(r, "proj", { state: { [`${P}#S2`]: "queued" }, commits: { [`${P}#S1`]: sha } });
    assert.equal(landing.rc, 0, landing.all);
    assert.deepEqual(
      lines(landing.out).filter((l) => l.startsWith("owed")),
      [line, "owed: 1 (docs_state.mjs show --filter owed)"],
    );
    assert.deepEqual(await owed(), [line]);
    const named = await rec(r, "proj", { state: { "req:1": "queued" } });
    assert.equal(named.rc, 0, named.all);
    lacks(named.out, "owed:");
    assert.deepEqual(await owed(), ["no open state"]);
    assert.equal((await rec(r, "proj", { state: { [`${P}#S2`]: null } })).rc, 0);
    assert.deepEqual(await owed(), [candidate]);
    r.append("proj", { t: "dispatch", id: "d1", nodes: [`${N}#S2`], task: "t", role: "implementer", ts: "2999-01-01T00:00:00.000Z" });
    assert.deepEqual(await owed(), ["no open state"]);
    r.append("proj", report("d1"));
    const [again, drift] = await Promise.all([owed(), r.run("docs_drift", "proj", "--only", "plan-closed")]);
    assert.deepEqual(again, [candidate]);
    has(drift.out, `${N}: candidate`);
    lacks(drift.out, "old.md");
  },

  "archive candidates: a README is held by every live doc below it, a doc by its `parent:` descendants, an open request anchored at it and a running dispatch; dead docs hold nothing, of a parent cycle one edge is dropped": async (r) => {
    const doc = (front, ...ids) => `---\nkind: plan\none_line: x\n${front}---\n\n# X\n\n${ids.map((id) => `## ${id} Item\nbody\n`).join("\n")}`,
      plain = (...ids) => doc("", ...ids),
      under = (to, ...ids) => doc(`parent: ${to}\n`, ...ids);
    const files = {
      "a/README.md": plain(),
      "a/sub/child.md": under("../../elsewhere.md", "S1"),
      "elsewhere.md": plain(),
      "done.md": plain("S1"), // held up both ways; done: dropped
      "b/README.md": plain(),
      "b/old.md": doc("status: superseded\n", "S1"),
      "b/landed.md": plain("S1"),
      "top.md": plain(),
      "mid.md": under("top.md"),
      "leaf.md": under("mid.md", "S1"),
      "rev/parent.md": plain(),
      "rev/child.md": under("parent.md", "S1"),
      "p/README.md": plain(),
      "p/doc.md": plain("P4"),
      "q/doc.md": plain("S1"),
      "r/doc.md": plain(),
      "d/README.md": plain(),
      "d/child.md": plain("S1"),
      "c1.md": under("c2.md", "S1"),
      "c2.md": under("c1.md"),
    };
    const N = ".agent/plan",
      req = (n, at) => ({ t: "req", id: `req:${n}`, text: "x", msg: "a1b2c3d4.00000001", at: `${N}/${at}` });
    await project(r, "proj", [], { ...Object.fromEntries(Object.entries(files).map(([f, text]) => [`plan/${f}`, text])), "archive/plan/b/arch.md": under("../../../plan/b/README.md", "S1") });
    const base = await head(r, "proj");
    await r.git("proj", "checkout", "-qb", "feat");
    const feat = await commit(r, "proj", "feat");
    await r.git("proj", "checkout", "-q", "main");
    r.append(
      "proj",
      OPTIN,
      state(`${N}/a/sub/child.md#S1`, "queued"),
      state(`${N}/done.md#S1`, "dropped 2026-12-01 superseded"),
      state(`${N}/b/old.md#S1`, "queued"),
      state(".agent/archive/plan/b/arch.md#S1", "queued"),
      state(`${N}/leaf.md#S1`, "held waiting"),
      state(`${N}/c1.md#S1`, "queued"),
      { t: "commit", node: `${N}/b/landed.md#S1`, sha: base },
      { t: "commit", node: `${N}/rev/child.md#S1`, sha: feat },
      req(1, "p/doc.md#P4"),
      req(2, "q/doc.md#S1"),
      { t: "close", node: "req:2", reason: "answered" },
      req(3, "r/doc.md#missing"),
      { t: "dispatch", id: "d1", ts: "2026-12-18T00:00:00Z", role: "researcher", nodes: [`${N}/d/child.md#S1`] },
    );
    const candidates = async () => starting(await show(r, "proj", "--filter", "owed"), "archive? ").map((l) => /^archive\? \.agent\/plan\/(.*): /.exec(l)[1]);
    assert.deepEqual(await candidates(), ["b/README.md", "b/landed.md", "c2.md", "done.md", "q/doc.md"]);
    r.append("proj", report("d1"));
    assert.deepEqual(await candidates(), ["b/README.md", "b/landed.md", "c2.md", "d/README.md", "d/child.md", "done.md", "q/doc.md"]);
  },

  "backlog: show counts what drift orphan and plan-closed report, and says nothing without either; not under --plan": async (r) => {
    await project(r, "proj", [OPTIN], {});
    assert.deepEqual(starting(await show(r, "proj"), "backlog"), []);
    r.put(`proj/${PRIVATE}/plan/done.md`, "---\nkind: plan\none_line: p\n---\n# Done\n");
    r.put(`proj/${PRIVATE}/plan/evidence/raw/one.log`, "1\n");
    const drifted = await r.ok("docs_drift", "proj", "--only", "orphan", "--only", "plan-closed");
    has(drifted, "=== orphan: 2 ===", "=== plan-closed: 1 ===");
    const line = "backlog 2 docs/evidence nothing names, 1 live plan(s) to archive?: docs_drift.mjs --only orphan --only plan-closed";
    assert.deepEqual(starting(await show(r, "proj"), "backlog"), [line]);
    assert.equal((await show(r, "proj", "--filter", "backlog")).trim(), line);
    lacks(await show(r, "proj", "--json"), "backlog "); // not computed for a reader that did not ask
    has(await show(r, "proj", "--json", "--filter", "backlog"), line);
    assert.deepEqual(starting(await show(r, "proj", "--plan", ".agent/plan/done.md"), "backlog"), []);
  },

  "git group: a worktree set is judged with its private members, unlanded private branches are listed; a nested repository with a remote is no member; a headless dispatch holds its worktree until any report": async (r) => {
    await r.repo("main", { ".gitignore": "/docs/.agent/\n/.agents/\n/vendor/\n" }, { commit: true });
    const nested = { "docs/.agent": "master", ".agents": "rules", vendor: "main" };
    for (const [rel, base] of Object.entries(nested)) {
      await r.repo(`main/${rel}`, { "README.md": "baseline\n" }, { commit: true });
      if (base !== "main") await r.git(`main/${rel}`, "branch", "-m", base);
    }
    await r.git("main/vendor", "remote", "add", "origin", "https://example.invalid/vendor.git");
    await r.git("main", "worktree", "add", "-qb", "worker", r.at("wt"));
    for (const rel of Object.keys(nested)) await r.git(`main/${rel}`, "worktree", "add", "-qb", "worker", r.at(`wt/${rel}`));
    await r.git("main", "config", "status.showUntrackedFiles", "no");
    const wt = r.at("wt").replaceAll("\\", "/"),
      git = async () => lines(await show(r, "main", "--filter", "git", "--max-chars", "0")),
      outer = (verdict) => `git worktree worker ${wt} ${verdict}`;
    const member = (rel, verdict) => `git member ${rel} worker ${wt}/${rel} ${verdict}`;
    r.put("wt/untracked.txt", "outer work\n");
    assert.ok((await git()).includes(outer("dirty")));
    fs.rmSync(r.at("wt/untracked.txt"));
    r.put("wt/.agents/README.md", "new rules\n");
    assert.deepEqual(
      (await git()).filter((l) => /dirty/.test(l)),
      [outer("dirty"), member(".agents", "dirty")],
    );
    await r.git("wt/.agents", "commit", "-qam", "update rules");
    await r.git("main/.agents", "branch", "saved", "worker");
    assert.deepEqual((await git()).sort(), [outer("unmerged"), member(".agents", "unmerged"), member("docs/.agent", "landed"), "git unlanded member .agents saved", "git unlanded member .agents worker"].sort());
    await r.git("main/.agents", "merge", "-q", "--ff-only", "worker");
    assert.deepEqual(
      (await git()).filter((l) => !l.startsWith("git member")),
      [outer("removable")],
    );
    for (const status of ["completed", "failed", "cancelled", "closed"]) {
      r.put(`main/${PRIVATE}/.ledger.jsonl`, jsonl([{ t: "dispatch", tool: "headless", id: "worker", task: "example", worktrees: [{ path: r.at("wt") }] }]));
      assert.ok((await git()).includes(outer("in use")));
      r.append("main", report("worker", status));
      assert.ok((await git()).includes(outer("removable")), status);
    }
  },

  "context: one line per id that names nothing, judged by its form, with close section ids; a word is not judged; no line and exit 0 when all resolve": async (r) => {
    await r.repo("proj", { "src/m.mjs": "export function run() {}\n" }, { commit: true });
    r.put(`proj/${PRIVATE}/plan/p.md`, planDoc(["S10 One", "S2 Two"]));
    r.append("proj", { t: "req", id: "req:1", text: "x", msg: "a1b2c3d4.00000001" });
    const context = (...args) => r.ok("docs_state", "proj", "context", ...args).then(lines);
    const [good, bad] = await Promise.all([context("--work", "plan/p.md#S2", "req:1", "plan/p.md", "src/m.mjs#run", "src", "word"), context("--work", "plan/p.md#S11", "plan/p.md#S100", "plan/none.md#S1", "req:9", "src/gone.mjs", "src/m.mjs#runs")]);
    assert.deepEqual(good, []);
    assert.deepEqual(bad.slice(0, 5), [
      "work plan/p.md#S11: names no id'd section or request; did you mean plan/p.md#S10",
      "plan/p.md#S100: names no id'd section or request; did you mean plan/p.md#S10",
      "plan/none.md#S1: names no id'd section or request",
      "req:9: names no id'd section or request",
      "src/gone.mjs: names no file of the code root",
    ]);
    assert.equal(bad.length, 6);
    has(bad[5], "src/m.mjs#runs: ", "did you mean run");
  },

  "landing from commit rows: judged at the merge time against the state row's write; worktrees of running dispatches are in use, through a directory link and unrecorded ones too": async (r) => {
    const [TIP, WRITE, MERGE, REWRITE] = ["2026-01-01T00:00:00Z", "2026-01-01T12:00:00Z", "2026-01-02T00:00:00Z", "2026-01-03T00:00:00Z"];
    const P = "plan/t/p.md";
    const N = `.agent/${P}`;
    await r.repo("code", { "f.txt": "" });
    await r.git("code", "add", "-A");
    await r.gitAt(TIP, "code", "commit", "-qm", "base");
    const tips = {};
    for (const b of ["wa", "wb", "wc"]) {
      await r.git("code", "checkout", "-qb", b, "main");
      r.put(`code/${b}.txt`, b);
      await r.git("code", "add", "-A");
      await r.gitAt(TIP, "code", "commit", "-qm", b);
      tips[b] = await head(r, "code");
    }
    await r.git("code", "checkout", "-q", "main");
    for (const b of ["wa", "wb"]) await r.gitAt(MERGE, "code", "merge", "-q", "--no-ff", "-m", `merge ${b}`, b);
    // dispatch rows name the worktrees through a directory link, git prints the resolved path (as macOS /var, Windows RUNNER~1 do)
    fs.mkdirSync(r.at("real"));
    fs.symlinkSync(r.at("real"), r.at("alias"), "junction");
    await r.git("code", "worktree", "add", "-q", r.at("real/wc"), "wc");
    for (const b of ["we", "wf"]) await r.git("code", "worktree", "add", "-q", "-b", b, r.at(`real/${b}`), "main"); // clean at main's HEAD: we has a running worker, wf none
    const wt = (...names) => names.map((n) => ({ path: r.at(`alias/${n}`) }));
    const run = (id, node, worktrees, more) => ({ t: "dispatch", id, role: "implementer", nodes: [`${P}#${node}`], task: id.slice(1).toLowerCase(), worktrees, ...more });
    const rows = [
      OPTIN,
      ...[
        ["A1", "manager verify on hardware"],
        ["A2", "manager verify the release"],
        ["A3", "queued"],
        ["A4", "queued"],
        ["A5", "queued"],
      ].map(([id, v]) => state(`${N}#${id}`, v, WRITE)),
      run("dA", "A1", wt("gone-a")),
      run("dB", "A2", wt("gone-b")),
      run("dC", "A3", wt("wc")),
      run("dD", "A4", wt("gone-d")),
      run("dE", "A5", wt("we"), { nodes: [`${P}#A5,`, `${P}#A1`] }), // a row from before the comma split
      { t: "dispatch", id: "dF", role: "researcher", nodes: [`${P}#Z9`], task: "f" },
      report("dA"),
      report("dB"),
      report("dD"),
      { t: "commit", node: `${N}#A1`, sha: tips.wa },
      { t: "commit", node: `${N}#A2`, sha: tips.wb },
    ];
    const done = [...rows, report("dE")];
    // T3 delegate_task returns before T3 adds the worktree: isolation, no `worktrees`
    const t3 = { t: "dispatch", id: "dG", ts: "2026-12-06T19:51:26.079Z", tool: "delegate_task", task: "docs-review", role: "researcher", nodes: [`${P}#A3`], isolation: "worktree" };
    const variants = {
      first: rows,
      rewritten: [...rows, state(`${N}#A2`, "manager verify the release on hardware", REWRITE)],
      reported: done,
      t3: [...done, t3],
      t3Since: [...done, { ...t3, since: "2999-01-01T00:00:00.000Z" }],
      t3Cancelled: [...done, t3, report("dG", "cancelled")],
      t3Shared: [...done, { ...t3, isolation: "shared" }],
      ended: [...rows, report("dC", "cancelled"), report("dE", "killed")],
      parallel: [...done, run("dH", "A6", wt("wf", "gone-a"))],
    };
    const open = async (name) => {
      const out = await show(r, name, "--max-chars", "0");
      return { out: lines(out), trees: Object.fromEntries(starting(out, "git worktree ").map((l) => [l.split(" ")[2], /(in use|\S+)$/.exec(l)[1]])), running: starting(out, "running ").map((l) => l.split(" ")[3]) };
    };
    const doc = { [P]: planDoc(["A1 a", "A2 b", "A3 c", "A4 d", "A5 e", "A6 f"]) };
    const got = Object.fromEntries(
      await Promise.all(
        Object.entries(variants).map(async ([name, ledger]) => {
          await project(r, name, ledger, doc, { code: "code" });
          return [name, await open(name)];
        }),
      ),
    );
    const landed = (id, b) => `! ${N}#${id}: state \`manager\` but commit ${tips[b]} is on main`;
    const bangs = (v) => v.out.filter((l) => l.startsWith("!")).sort();
    const undefinedNode = `! ${P}#Z9: dispatch dF names no id'd section or request (clear: rec {"resolve": {"dF": "<reason>"}})`;
    assert.deepEqual(bangs(got.first), [landed("A1", "wa"), landed("A2", "wb"), unmet("dD", `${N}#A4`), undefinedNode]); // written before the merge, after the tip; `#A5,` is normalised
    assert.deepEqual(
      got.first.out.filter((l) => /^(running|review|next) /.test(l)),
      [`running ${P}#A3 implementer dC c`, `running ${P}#A5 implementer dE e`, `running ${P}#Z9 researcher dF f`, `next ${P}#A4 d`],
    ); // unmerged branch commits derive no review
    assert.deepEqual(bangs(got.rewritten), [landed("A1", "wa"), unmet("dD", `${N}#A4`), undefinedNode]);
    assert.deepEqual(bangs(got.ended), bangs(got.first)); // ended without a hand-back: no missing commit
    assert.deepEqual(got.ended.running, ["dF"]);
    const trees = (wc, we, wf) => ({ wc, we, wf });
    assert.deepEqual(Object.fromEntries(Object.entries(got).map(([k, v]) => [k, v.trees])), {
      first: trees("in use", "in use", "removable"),
      rewritten: trees("in use", "in use", "removable"),
      reported: trees("in use", "removable", "removable"),
      t3: trees("in use", "removable", "in use"), // claims the worktrees born after it that no row records
      t3Since: trees("in use", "removable", "removable"),
      t3Cancelled: trees("in use", "removable", "removable"),
      t3Shared: trees("in use", "removable", "removable"),
      ended: trees("unmerged", "removable", "removable"),
      parallel: trees("in use", "removable", "in use"),
    });

    const refused = await Promise.all(
      [
        [{ dX: "lost" }, "close 'dX': no running dispatch"],
        [{ dA: "done already" }, "close 'dA': no running dispatch"],
        [{ dC: "" }, "close 'dC': the reason must be one non-empty line"],
      ].map(async ([close, why]) => {
        const p = await rec(r, "first", { close });
        has(p.err, why);
        return p.rc;
      }),
    );
    assert.deepEqual(refused, [2, 2, 2]);
    assert.equal(r.ledger("first").length, rows.length);
    const closed = await rec(r, "first", { close: { dC: "thread stopped", [`${P}#A5`]: "session gone" } }); // by id, by item
    assert.equal(closed.rc, 0, closed.all);
    has(closed.out, "x dC closed: thread stopped", "x dE closed: session gone");
    assert.deepEqual(
      r
        .ledger("first")
        .slice(rows.length)
        .map((x) => [x.t, x.id, x.status, x.reason]),
      [
        ["report", "dC", "closed", "thread stopped"],
        ["report", "dE", "closed", "session gone"],
      ],
    );
    const after = await open("first");
    assert.deepEqual([after.running, after.trees.we], [["dF"], "removable"]);
  },

  "migration: incremental: show counts the legacy docs left and lists them with their reason, reads only; the next rec at zero removes the flag line and nothing else": async (r) => {
    const FLAG = "owner: pm-a\r\nplan/ pm-a\r\nmigration: incremental\r\n";
    const item = (front) => `${front ? `---\n${front}\n---\n\n` : ""}# x\n\n## S1 Open\n`;
    const rows = [OPTIN, ...["README", "a", "b"].map((n) => state(`.agent/plan/t/${n}.md#S1`, "queued"))];
    const both = {
      // plan/t/ mirrors t/ and each plan holds an open item; archived docs are history
      "plan/t/README.md": item("kind: plan\none_line: clean README"),
      "archive/plan/t/old.md": item("kind: working-state\none_line: kept\nstatus: done"),
      "archive/legacy/HANDOFF.md": item("kind: archive"),
    };
    await r.repo("code", { "t/x.py": "X = 1\n" }, { commit: true });
    await project(r, "left", rows, { ...both, "report/R1.md": item("kind: plan\none_line: kind contradicts the path"), "plan/t/a.md": item(), "plan/t/b.md": item("one_line: no kind") }, { marker: FLAG, code: "code" });
    await project(
      r,
      "zero",
      rows,
      { ...both, "report/R1.md": item("one_line: clean"), "plan/t/a.md": item("kind: state\none_line: a"), "plan/t/b.md": item("kind: evidence\none_line: b"), "reference/README.md": item("one_line: root module"), "reference/t/README.md": item("one_line: t module") },
      { marker: FLAG, code: "code" },
    );
    const marker = (dir) => r.read(`${dir}/${PRIVATE}/.project-docs`);
    const migration = async (dir, ...args) => starting(await show(r, dir, ...args), "migration");
    const [count, listed, zero] = await Promise.all([migration("left"), migration("left", "--filter", "migration"), migration("zero")]);
    assert.equal(count.length, 1);
    has(count[0], "migration incremental: 3 legacy doc(s) left", "--filter migration");
    assert.deepEqual(listed.slice(1).sort(), ["migration .agent/plan/t/a.md no `one_line`", "migration .agent/plan/t/b.md no `kind` (its path states none)", "migration .agent/report/R1.md kind `plan` contradicts its path (`unscheduled-finding`)"]);
    const done = "migration incremental done: no legacy doc left and no module open; ";
    assert.deepEqual(zero, [`${done}the next \`rec\` removes the \`migration:\` line from docs/.agent/.project-docs`]);
    assert.deepEqual([marker("left"), marker("zero")], [FLAG, FLAG]);
    const record = async (session) => {
      r.say(session);
      const p = await rec(r, "zero", { msgs: { [`${session}.00000001`]: null } });
      assert.equal(p.rc, 0, p.all);
      return starting(p.all, "migration");
    };
    assert.deepEqual(await record("aaaaaaaa"), [`${done}removed the \`migration:\` line from docs/.agent/.project-docs`]);
    assert.deepEqual(await record("bbbbbbbb"), []);
    assert.equal(marker("zero"), "owner: pm-a\r\nplan/ pm-a\r\n");
    assert.deepEqual(await migration("zero"), []);
  },

  "migration-drain: on: show names the open module with the most commits; a reference doc closes a module unless a legacy doc maps to it; rec keeps the flag while one is open": async (r) => {
    await r.repo("code");
    for (const d of ["t", "u", "v"]) r.put(`code/${d}/x.py`, "X = 1\n");
    await r.save("code", "code 1");
    for (const [d, n] of [
      ["v", 2],
      ["t", 2],
      ["t", 3],
    ])
      await commit(r, "code", `${d}/x.py`, `X = ${n}\n`); // commits: t 3, v 2, u 1
    const FLAG = "owner: pm-a\r\nmigration: incremental\r\n";
    const ON = `${FLAG}migration-drain: on\r\n`;
    const ref = (m) => ({ [`reference/${m}README.md`]: "---\none_line: module\n---\n\n# m\n" });
    const legacy = { "report/R1.md": "---\nkind: plan\none_line: kind contradicts the path\n---\n\n# R1\n", "plan/u/b.md": "# b\n\n### P1 cites v\n\nSee `v/x.py`.\n" }; // b.md maps to v/ by its citation
    const planned = { ...legacy, "plan/u/b.md": `---\nkind: plan\none_line: cites v\n---\n\n${legacy["plan/u/b.md"]}` };
    const tv = { ...ref("t/"), ...ref("v/") };
    const clear = { ...planned, ...tv, "report/R1.md": "---\none_line: fixed\n---\n\n# R1\n" };
    const variants = {
      absent: [FLAG, legacy, []],
      off: [`${FLAG}migration-drain: off\r\n`, legacy, []],
      on: [ON, legacy, ["drain next: t/ (0 legacy doc(s), 3 commits 30 d)"]],
      tDone: [ON, { ...legacy, ...ref("t/") }, ["drain next: v/ (1 legacy doc(s), 2 commits 30 d)"]],
      vHeld: [ON, { ...legacy, ...tv }, ["drain next: v/ (1 legacy doc(s), 2 commits 30 d)"]],
      vDone: [ON, { ...planned, ...tv }, ["drain next: u/ (0 legacy doc(s), 1 commits 30 d)"]],
      clear: [ON, clear, ["drain next: u/ (0 legacy doc(s), 1 commits 30 d)"]],
    };
    const item = state(".agent/plan/u/b.md#P1", "queued");
    const out = Object.fromEntries(
      await Promise.all(
        Object.entries(variants).map(async ([name, [marker, corpus]]) => {
          await project(r, name, [OPTIN, item], corpus, { marker, code: "code" });
          return [name, await show(r, name)];
        }),
      ),
    );
    for (const [name, [, , want]] of Object.entries(variants)) assert.deepEqual(starting(out[name], "drain"), want, name);
    has(out.clear, "migration incremental: no legacy doc left, modules still to migrate");
    await project(r, "all", [OPTIN, item], { ...clear, ...ref("u/"), ...ref("") }, { marker: ON, code: "code" });
    r.say("aaaaaaaa");
    const flags = await Promise.all(
      ["clear", "all"].map(async (dir) => {
        const p = await rec(r, dir, { msgs: { "aaaaaaaa.00000001": null } });
        assert.equal(p.rc, 0, p.all);
        return r.read(`${dir}/${PRIVATE}/.project-docs`).includes("migration:");
      }),
    );
    assert.deepEqual(flags, [true, false]);
  },

  "routing line: this project's open attempts and the oldest three; a state note with no live task is a leftover; none open -> no line": async (r) => {
    await r.repo("code", { x: "" }, { commit: true });
    const names = ["two", "four", "closed"];
    for (const n of names) await r.repo(n);
    const keys = Object.fromEntries(await Promise.all(names.map(async (n) => [n, { project: await projectKey(r, n) }])));
    await Promise.all(names.map((n) => project(r, n, [OPTIN], {}, { code: "code" })));
    const { two, four, closed } = keys;
    r.put(
      LOG,
      jsonl([
        attempt(1, "alpha", two),
        attempt(2, "beta", two),
        attempt(3, "beta", { ...two, candidate: OPUS, chain: [OPUS] }),
        attempt(3.5, "other", { project: "C:/elsewhere" }),
        attempt(3.6, "legacy"),
        outcome(4, "beta", HAIKU, "fail", two),
        ...["alpha", "beta", "gamma", "delta"].map((task, i) => attempt(i + 1, task, four)),
        attempt(1, "alpha", closed),
        outcome(5, "alpha", HAIKU, "done", closed),
      ]),
    );
    for (const task of ["alpha", "stray"]) r.put(`.agent-pm-kit/state-notes/${path.resolve(four.project).replace(/[^A-Za-z0-9]/g, "-")}/${task}.md`, "x");
    const out = await Promise.all(names.map(async (n) => starting(await show(r, n), "routing")));
    assert.deepEqual(out, [
      ["routing 2 open attempt(s), this project; oldest: alpha, beta (route.mjs audit)"],
      ["routing 4 open attempt(s), this project; oldest: alpha, beta, gamma (route.mjs audit)", "routing 1 leftover state note(s): stray (no outcome); remove those no continuation will read: route.mjs note --remove stray"],
      [],
    ]);
  },

  "--clean --session: this session's ended attempts and commit-less hand-backs block until resolved, or while a later-started dispatch of the same task runs": async (r) => {
    const NODE = ".agent/plan/p.md#S1";
    await project(r, "proj", [], { "plan/p.md": planDoc(["S1 Item"]) });
    const key = { project: await projectKey(r, "proj") };
    const at = (hour) => `2026-12-10T${hour}:00.000Z`;
    const [route, ledger, want] = [[], [OPTIN], {}];
    const ATTEMPT = "open routing attempts: 1 (route.mjs audit)";
    const handBack = (id) => `implementer hand-back ${id} has no commit row for ${NODE}`;
    const worker = (id, session, task, hour, more) => ledger.push({ t: "dispatch", id, ts: at(hour), role: "implementer", nodes: [NODE], session, ...(task && { task }), ...more });
    /** One session: its worker `<name>-1` of task <name> with an open attempt ended at 01:00; other = what else runs. */
    const session = (name, reasons, other = () => {}) => {
      const s = `${name.padEnd(8, "-")}-session`;
      r.put(`.claude/projects/t/${s}.jsonl`, `${JSON.stringify({ type: "assistant", message: { role: "assistant", content: [] } })}\n`); // no manager message
      route.push(attempt(1, name, { ...key, session: s, id: `${name}-1` }));
      worker(`${name}-1`, s, name, "01:00");
      ledger.push(report(`${name}-1`));
      other(s);
      want[s] = reasons ? [1, [ATTEMPT, handBack(`${name}-1`)].join("\n")] : [0, "clean"];
      return s;
    };
    session("continued", false, (s) => worker("c-2", s, "continued", "02:00"));
    session("handover", false, () => worker("h-2", "another-session", "handover", "02:00")); // another session of the project continues it
    session("alone", true);
    session("overtook", true, (s) => {
      worker("o-2", s, "overtook", "02:00");
      ledger.push(report("o-2", "cancelled"));
    });
    session("othertask", true, (s) => worker("t-2", s, "something-else", "02:00"));
    session("earlier", true, (s) => worker("e-0", s, "earlier", "00:30"));
    session("sametime", true, (s) => worker("s-2", s, "sametime", "01:00"));
    session("unnamed", true, (s) => worker("u-2", s, null, "02:00"));
    const plain = (name, fill, answer) => {
      const s = `${name}-session`;
      r.put(`.claude/projects/t/${s}.jsonl`, `${JSON.stringify({ type: "assistant" })}\n`);
      fill(s);
      want[s] = answer;
    };
    plain("nothing1", () => {}, [0, "clean"]); // others' open attempts and hand-backs never block
    plain(
      "running1",
      (s) => {
        route.push(attempt(1, "busy", { ...key, session: s, id: "b-1" }));
        worker("b-1", s, "busy", "01:00");
      },
      [0, "clean"],
    );
    plain(
      "notask11",
      (s) => {
        worker("n-1", s, null, "01:00");
        ledger.push(report("n-1"));
        worker("n-2", s, null, "02:00");
      },
      [1, handBack("n-1")],
    );
    plain(
      "closed11",
      (s) => {
        worker("x-1", s, null, "01:00");
        ledger.push(report("x-1", "closed"), report("x-1"));
      },
      [0, "clean"],
    ); // a completion read after the PM closed it is no hand-back
    plain(
      "resolved",
      (s) => {
        for (const id of ["r-1", "r-2"]) {
          worker(id, s, null, "01:00", { nodes: id === "r-1" ? [NODE] : [] });
          ledger.push(report(id), { t: "resolve", id, reason: "checked by hand" });
        }
        worker("r-3", s, null, "01:00", { nodes: [] });
        ledger.push(report("r-3"));
      },
      [1, "implementer hand-back r-3 has no Nodes item or commit row"],
    );
    r.put(LOG, jsonl(route));
    r.put(`proj/${PRIVATE}/.ledger.jsonl`, jsonl(ledger));
    const got = Object.fromEntries(await Promise.all(Object.keys(want).map(async (s) => [s, await clean(r, "proj", s)])));
    assert.deepEqual(got, want);
  },

  "rec of a landing closes the item's one handed-back attempt as done; a review commit, a running sibling, two handed-back tasks and a second rec close nothing": async (r) => {
    const P = "plan/topic/p.md";
    await project(r, "proj", [OPTIN], { [P]: planDoc(["S1 First", "S2 Second"]) });
    const [base, second] = [await head(r, "proj"), await commit(r, "proj", "second")];
    await r.git("proj", "checkout", "-qb", "feat");
    const feat = await commit(r, "proj", "feat");
    await r.git("proj", "checkout", "-q", "main");
    const key = { project: await projectKey(r, "proj") };
    const dispatch = (task, id) => ({ t: "dispatch", id: `d-${task}`, task, role: "implementer", nodes: [`${P}#${id}`] });
    r.append("proj", dispatch("land-a", "S1"), report("d-land-a"), dispatch("land-run", "S1"), dispatch("land-b", "S2"), report("d-land-b"), dispatch("land-c", "S2"), report("d-land-c"));
    r.put(LOG, jsonl(["land-a", "land-run", "land-b", "land-c"].map((task, i) => attempt(i + 1, task, key))));
    /** rec of one commit -> its routing lines + every outcome row of the log. */
    const land = async (id, sha) => {
      const p = await rec(r, "proj", { commits: { [`${P}#${id}`]: sha.slice(0, 7) } });
      assert.equal(p.rc, 0, p.all);
      return [
        lines(p.out)
          .filter((l) => l.includes(" routing"))
          .map((l) => l.replace(/(closed: done) .*/, "$1")),
        lines(r.read(LOG))
          .map((l) => JSON.parse(l))
          .filter((x) => x.type === "outcome")
          .map((x) => [x.task, x.outcome, x.project]),
      ];
    };
    const outcomes = [["land-a", "done", key.project]];
    assert.deepEqual(await land("S1", feat), [[], []]);
    assert.deepEqual(await land("S1", base), [["x land-a routing closed: done"], outcomes]);
    assert.deepEqual(starting(await show(r, "proj"), "routing"), ["routing 3 open attempt(s), this project; oldest: land-run, land-b, land-c (route.mjs audit)"]);
    assert.deepEqual(await land("S1", base), [[], outcomes]);
    assert.deepEqual(await land("S2", second), [["land-b", "land-c"].map((t) => `! ${t} routing: several open tasks: record done or fail --cause`), outcomes]);
  },

  "rec of a landing leaves a task open that took two rounds or has two candidates, with what it owes; a recorded fail stays": async (r) => {
    const P = "plan/topic/p.md",
      tasks = { "land-rounds": "S1", "land-two": "S2", "land-fail": "S3" };
    await project(r, "proj", [OPTIN], { [P]: planDoc(["S1 First", "S2 Second", "S3 Third"]) });
    const [sha, key] = [(await head(r, "proj")).slice(0, 7), { project: await projectKey(r, "proj") }];
    r.append("proj", ...Object.entries(tasks).flatMap(([task, id]) => [{ t: "dispatch", id: `d-${task}`, task, role: "implementer", nodes: [`${P}#${id}`] }, report(`d-${task}`)]));
    const log = jsonl([attempt(1, "land-rounds", key), attempt(2, "land-rounds", key), attempt(3, "land-two", key), attempt(4, "land-two", { ...key, chain: [OPUS], candidate: OPUS }), attempt(5, "land-fail", key), outcome(6, "land-fail", HAIKU, "fail", { cause: "brief", ...key })]);
    r.put(LOG, log);
    const p = await rec(r, "proj", { commits: Object.fromEntries(Object.values(tasks).map((id) => [`${P}#${id}`, sha])) });
    assert.equal(p.rc, 0, p.all);
    assert.deepEqual(
      lines(p.out)
        .filter((l) => l.includes(" routing"))
        .sort(),
      ["! land-rounds routing: 2 rounds: record done or fail --cause", "! land-two routing: several open attempts: record --candidate"],
    );
    assert.equal(r.read(LOG), log); // no outcome written
  },
});

if (process.platform === "win32") cases("docs_state, code root in WSL", onWindows);

const files = (r, dir) =>
  fs
    .readdirSync(r.at(dir), { recursive: true })
    .map((f) => f.replaceAll("\\", "/"))
    .filter((f) => !f.split("/").includes(".git"))
    .sort();
const init = (r, dir, ...args) => r.run("docs_state", dir, "init", ...args);
const exclude = (dir) => `${dir}/.git/info/exclude`;

cases("docs_state init", {
  "an empty project gets a private corpus in its own repository, invisible to the product repository; a second init changes nothing; rec, docs_drift and the Stop snapshot work on it": async (r) => {
    const priv = `repo/${PRIVATE}`;
    await r.repo("repo");
    const record = () => rec(r, "repo", { msgs: { "abcd1234.00000001": null } });
    assert.equal((await record()).rc, 2);
    const first = await init(r, "repo");
    assert.equal(first.rc, 0, first.all);
    const rows = r.ledger("repo");
    assert.deepEqual([rows.length, rows[0].t], [1, "optin"]);
    assert.match(rows[0].ts, /Z$/);
    has(r.read(exclude("repo")), "/docs/.agent/");
    assert.deepEqual([r.exists("repo/.gitignore"), r.exists("repo/.git/hooks/pre-commit"), await r.git("repo", "status", "--porcelain", "-uall")], [false, false, ""]);
    await r.git("repo", "check-ignore", "-q", "docs/.agent/x");
    has(await r.git(priv, "log", "--format=%s", "--name-only"), "docs_state.mjs init", ".project-docs", ".gitignore");
    const drift = await r.run("docs_drift", "repo", "--only", "visibility");
    assert.equal(drift.rc, 0, drift.all);
    has(drift.out, "=== visibility: 0 ===");
    r.put(".claude/projects/t/abcd1234.jsonl", `${JSON.stringify({ type: "user", uuid: "u", promptId: "00000001-0000", promptSource: "sdk", timestamp: new Date().toISOString(), message: { role: "user", content: "x" } })}\n`); // sent after the opt-in
    const recorded = await record();
    assert.equal(recorded.rc, 0, recorded.all);
    r.put(`${priv}/report/R1.md`, "---\none_line: first finding\n---\n# R1\n");
    const snap = await r.exec(process.execPath, [hook("docs-snap.mjs"), "--platform", "claude"], { cwd: "repo", input: JSON.stringify({ cwd: r.at("repo"), session_id: "init-leg", hook_event_name: "Stop" }) });
    assert.equal(snap.rc, 0, snap.all);
    const now = async () => [files(r, "repo"), r.read(exclude("repo")), r.read(`${priv}/.ledger.jsonl`), lines(await r.git(priv, "log", "--format=%s"))];
    const before = await now();
    assert.equal(before[3].length, 2);
    assert.match(before[3][0], /^docs\(snap\): init-leg/);
    const again = await init(r, "repo");
    assert.equal(again.rc, 0, again.all);
    assert.deepEqual(await now(), before);
  },

  "--gate installs a gate git_hooks accepts, a non-shell pre-commit refuses it; a private-only name in docs/ refuses init; a step that fails restores every file": async (r) => {
    const HOOK = "#!/usr/bin/env python3\nprint('x')\n";
    await Promise.all([r.repo("gate"), r.repo("pyhook"), r.repo("old", { "docs/plan/a.md": "# A\n" }), r.repo("fail", { ".gitignore": "build/\r\n", [`${PRIVATE}/.git`]: "not a gitdir\n" })]); // fail: the corpus repository cannot be made
    r.put("pyhook/.git/hooks/pre-commit", HOOK);
    const excluded = r.read(exclude("fail"));
    const [gate, pyhook, old, fail] = await Promise.all([init(r, "gate", "--gate"), init(r, "pyhook", "--gate"), init(r, "old"), init(r, "fail")]);
    assert.deepEqual([gate.rc, pyhook.rc, old.rc, fail.rc], [0, 2, 2, 2], gate.all);
    has(r.read("gate/.git/hooks/pre-commit"), "# >>> project-docs pre-commit >>>");
    await r.ok("git_hooks", "gate", "--check");
    has(pyhook.err, "not a shell script");
    assert.deepEqual([files(r, "pyhook"), r.read("pyhook/.git/hooks/pre-commit")], [[], HOOK]);
    has(old.err, "docs/plan: a private-only name");
    assert.deepEqual(files(r, "old"), ["docs", "docs/plan", "docs/plan/a.md"]);
    has(fail.err, "restored, nothing changed");
    assert.deepEqual([files(r, "fail"), r.read("fail/.gitignore"), r.read(exclude("fail"))], [[".gitignore", "docs", PRIVATE], "build/\r\n", excluded]);
  },

  "a baseline commit that fails removes the corpus repository, its read-only objects included": async (r) => {
    await r.repo("repo");
    const excluded = r.read(exclude("repo")),
      [cmd, ...pre] = tool("docs_state");
    const p = await r.exec(cmd, [...pre, "init"], { cwd: "repo", extraEnv: { GIT_COMMITTER_DATE: "no date" } });
    assert.equal(p.rc, 2, p.all);
    has(p.err, "restored, nothing changed");
    assert.deepEqual([files(r, "repo"), r.read(exclude("repo"))], [[], excluded]);
  },

  "--layout off is dispatch-only and refuses --gate; init turns it full; off again only once no live doc is left": async (r) => {
    const priv = `repo/${PRIVATE}`;
    const marker = () => r.read(`${priv}/.project-docs`);
    const off = () => init(r, "repo", "--layout", "off");
    await r.repo("repo");
    const gated = await init(r, "repo", "--layout", "off", "--gate");
    assert.equal(gated.rc, 2);
    has(gated.err, "--gate");
    assert.deepEqual(files(r, "repo"), []);
    for (let i = 0; i < 2; i++) {
      // the second changes nothing
      const p = await off();
      assert.equal(p.rc, 0, p.all);
      assert.deepEqual([marker(), r.ledger("repo").map((x) => x.t), r.exists(`${priv}/.git/HEAD`), r.exists("repo/.git/hooks/pre-commit")], ["layout: off\n", ["optin"], true, false]);
      assert.equal(await r.git("repo", "status", "--porcelain", "-uall"), "");
      has(r.read(exclude("repo")), "/docs/.agent/");
    }
    const full = await init(r, "repo");
    assert.equal(full.rc, 0, full.all);
    lacks(marker(), "layout");
    assert.equal(r.read(`${priv}/.external-roots`).trim(), "docs");
    r.put(`${priv}/plan/a.md`, "# A\n");
    const before = marker();
    const refused = await off();
    assert.equal(refused.rc, 2);
    has(refused.err, "plan/a.md");
    assert.equal(marker(), before);
    fs.mkdirSync(r.at(`${priv}/archive`));
    fs.renameSync(r.at(`${priv}/plan/a.md`), r.at(`${priv}/archive/a.md`));
    const archived = await off();
    assert.equal(archived.rc, 0, archived.all);
    has(marker(), "layout: off");
  },

  "show --json items: every state in order, whole texts past 100 chars, filter, plan, dropped absent, null title, --messages found/missing, --messages without --json refused": async (r) => {
    const [P, Q] = ["plan/p.md", "plan/q.md"];
    const [NP, NQ] = [`.agent/${P}`, `.agent/${Q}`];
    const [T1, T2, T3, T4] = ["2026-12-01T00:00:00.000Z", "2026-12-02T00:00:00.000Z", "2026-12-03T00:00:00.000Z", "2026-12-04T00:00:00.000Z"];
    const longText = "L".repeat(140);
    const longState = "S".repeat(130);
    const longDecision = "D".repeat(125);
    await project(r, "proj", [], {
      [P]: planDoc(["A1 Ask Sec", "M1 Manager Sec", "H1 Held Sec", "Q1 Queued Sec", "D1 Dropped Sec"]),
      [Q]: planDoc(["Q2 `other` plan"]),
    });
    const [kFound, kQuote, kMiss] = ["msgfnd00.00000011", "msgfnd00.00000012", "nomatch0.00000099"];
    const question = { question: "Pick one?", header: "Pick", options: [{ label: "A" }, { label: "B" }] };
    r.put(
      ".claude/projects/t/msgfnd00.jsonl",
      [
        { type: "user", uuid: "00000011-1111", promptId: "00000011-0000", promptSource: "sdk", timestamp: T1, message: { role: "user", content: "hello world" } },
        { type: "user", uuid: "00000012-1111", promptId: "00000012-0000", promptSource: "sdk", timestamp: T2, message: { role: "user", content: 'with quote\n<assistant_citations>[{"citation":{"text":"quoted line","comment":"note"}}]</assistant_citations>' } },
        { type: "assistant", uuid: "asked", message: { role: "assistant", content: [{ type: "tool_use", id: "tu1", name: "AskUserQuestion", input: { questions: [question] } }] } },
        { type: "user", uuid: "00000013-1111", promptId: "00000013-0000", timestamp: T3, message: { role: "user", content: [{ type: "tool_result", tool_use_id: "tu1", content: "ok" }] }, toolUseResult: { answers: { "Pick one?": "B" } } },
      ]
        .map((x) => `${JSON.stringify(x)}\n`)
        .join(""),
    );
    const kAns = "msgfnd00.00000013";
    r.append(
      "proj",
      OPTIN,
      { t: "req", id: "req:1", ts: T1, msg: kFound, text: longText, title: "長標題", at: `${NP}#A1` },
      { t: "req", id: "req:2", ts: T1, msg: kQuote, text: "decided req" },
      { t: "req", id: "req:3", ts: T1, msg: kMiss, text: "held req with decision" },
      { t: "req", id: "req:4", ts: T1, msg: kAns, text: "queued req" },
      { t: "req", id: "req:5", ts: T1, msg: kFound, text: "dropped req" },
      { t: "msg", key: kFound, ts: T1, reqs: ["req:1", "req:5"] },
      { t: "msg", key: kQuote, ts: T2, reqs: ["req:2"], records: { "req:2": longDecision } },
      { t: "msg", key: kMiss, ts: T2, reqs: ["req:3"], records: { "req:3": "keep going" } },
      { t: "msg", key: kAns, ts: T3, reqs: ["req:4"] },
      state(`${NP}#A1`, `ask ${longState}`, T3),
      state(`${NP}#M1`, "manager approve", T3),
      state(`${NP}#H1`, "held blocker", T3),
      state(`${NP}#Q1`, "queued", T3),
      state(`${NP}#D1`, "dropped 2026-12-03 done", T3),
      state(`${NQ}#Q2`, "queued", T3),
      state("req:3", "held waiting on host", T4),
      state("req:4", "queued", T4),
      state("req:5", "dropped 2026-12-04 dupe", T4),
    );
    const bad = await r.run("docs_state", "proj", "show", "--messages");
    assert.equal(bad.rc, 2);
    has(bad.err, "--messages needs --json");

    const all = JSON.parse(await show(r, "proj", "--json", "--max-chars", "120"));
    assert.deepEqual(
      all.items.map((x) => [x.id, x.state]),
      [
        [`${NP}#A1`, "ask"],
        [`${NP}#M1`, "manager"],
        ["req:1", "open"],
        ["req:2", "decided"],
        [`${NP}#H1`, "held"],
        ["req:3", "held"],
        [`${NP}#Q1`, "queued"],
        [`${NQ}#Q2`, "queued"],
        ["req:4", "queued"],
      ],
    );
    const byId = Object.fromEntries(all.items.map((x) => [x.id, x]));
    assert.equal(byId[`${NQ}#Q2`].title, "`other` plan");
    assert.deepEqual(byId[`${NP}#A1`], { id: `${NP}#A1`, type: "section", title: "Ask Sec", text: null, state: "ask", state_text: longState, since: T3, opened: null, decision: null, at: null, messages: [] });
    assert.deepEqual(byId["req:1"], { id: "req:1", type: "request", title: "長標題", text: longText, state: "open", state_text: null, since: T1, opened: T1, decision: null, at: `${NP}#A1`, messages: [{ key: kFound }] });
    assert.deepEqual(byId["req:2"], { id: "req:2", type: "request", title: null, text: "decided req", state: "decided", state_text: null, since: T2, opened: T1, decision: { ts: T2, key: kQuote, text: longDecision }, at: null, messages: [{ key: kQuote }] });
    assert.deepEqual(byId["req:3"], { id: "req:3", type: "request", title: null, text: "held req with decision", state: "held", state_text: "waiting on host", since: T4, opened: T1, decision: { ts: T2, key: kMiss, text: "keep going" }, at: null, messages: [{ key: kMiss }] });
    assert.equal(byId[`${NP}#D1`], undefined);
    assert.equal(byId["req:5"], undefined);

    const [fReq, fNext, fGit, fPlan, withMsg] = await Promise.all([
      show(r, "proj", "--json", "--filter", "request").then(JSON.parse),
      show(r, "proj", "--json", "--filter", "next").then(JSON.parse),
      show(r, "proj", "--json", "--filter", "git").then(JSON.parse),
      show(r, "proj", "--json", "--plan", P).then(JSON.parse),
      show(r, "proj", "--json", "--messages").then(JSON.parse),
    ]);
    assert.deepEqual(
      fReq.items.map((x) => x.id),
      ["req:1", "req:2"],
    );
    assert.deepEqual(
      fNext.items.map((x) => x.id),
      [`${NP}#Q1`, `${NQ}#Q2`, "req:4"],
    );
    assert.deepEqual(fGit.items, []);
    assert.deepEqual(
      fPlan.items.map((x) => x.id),
      [`${NP}#A1`, `${NP}#M1`, "req:1", `${NP}#H1`, `${NP}#Q1`],
    );
    const msgsOf = (id) => withMsg.items.find((x) => x.id === id).messages;
    assert.deepEqual(msgsOf("req:1"), [{ key: kFound, ts: T1, text: "hello world" }]);
    assert.deepEqual(msgsOf("req:2"), [{ key: kQuote, ts: T2, text: "with quote\n> quoted line -- note" }]);
    assert.deepEqual(msgsOf("req:3"), [{ key: kMiss, ts: null, text: null, why: "no transcript on this host" }]);
    assert.deepEqual(msgsOf("req:4"), [{ key: kAns, ts: T3, text: "? Pick one? -> B" }]);
  },
});
