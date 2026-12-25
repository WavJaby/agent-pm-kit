// SPDX-License-Identifier: MIT
// Old layouts (lib/legacy-state.ts): one fixture per table row -> its id is refused and nothing changes; a current home and project -> silent; look-alikes of an old layout stay silent.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { IDS } from "../lib/legacy-state.ts";
import { NAME } from "../lib/paths.ts";
import { PLUGIN, withHome } from "./harness.mjs";

const ENTRY = path.join(PLUGIN, "tools", "migrate.mjs");
const OPTIN = '{"t":"optin","ts":"2026-01-01T00:00:00.000Z","session":null}\n';
const S = `.${NAME}`;
const CONFIG = `${S}/delegation-orchestrator/config.json`;
const RULES = ["pm/git"];

/** A current project: docs layout on, opted in. */
function project(h) {
  fs.mkdirSync(path.join(h.home, "p", ".git"), { recursive: true });
  h.write("p/docs/.agent/.project-docs", "");
  h.write("p/docs/.agent/.ledger.jsonl", OPTIN);
  return path.join(h.home, "p");
}
/** {path: bytes} of every file under dir. */
const tree = (dir) =>
  Object.fromEntries(
    fs
      .readdirSync(dir, { recursive: true, withFileTypes: true })
      .filter((e) => e.isFile())
      .map((e) => path.join(e.parentPath, e.name))
      .sort()
      .map((f) => [f, fs.readFileSync(f, "latin1")]),
  );
const link = (target, at) => {
  fs.mkdirSync(target, { recursive: true });
  fs.mkdirSync(path.dirname(at), { recursive: true });
  fs.symlinkSync(target, at, "junction");
};

// id -> fixtures on top of a current home and project; every one alone must be refused.
const FIXTURES = {
  "0.1.18_docs_private": [
    (h) => h.write("p/docs/plan/a.md", "# A\n"),
    (h) => {
      fs.rmSync(path.join(h.home, "p", "docs"), { recursive: true });
      h.write("p/docs/HANDOFF.md", "x\n");
      h.write("p/docs/report/R1.md", "x\n");
    },
    (h) => {
      fs.rmSync(path.join(h.home, "p", "docs"), { recursive: true });
      h.write("p/docs/.project-docs", "");
    },
  ],
  "0.1.19_data_dotfile": [(h) => h.write("p/docs/.agent/data/ledger.jsonl", OPTIN)],
  "0.1.19_notes_store": [(h) => h.write("p/docs/.agent/hidden-note/src/a.pyi", "x\n")],
  "0.1.19_routing_pins": [(h) => h.write(CONFIG, { "routing.bounded": "opus" }), (h) => h.write(CONFIG, { _temp: { "routing.bounded": { value: "opus" } } })],
  "0.1.19_rules_dir": [(h) => h.write(".claude/CLAUDE.md", `mine\n<!-- ${NAME}:begin -->\n@x/rules/git.md\n<!-- ${NAME}:end -->\n`)],
  "0.1.19_rules_modules": [(h) => h.write(`${S}/setup.json`, { choice: "import", rules: ["git"] }), (h) => h.write(`${S}/setup.json`, { choice: "merge", modules: [] })],
  "0.1.20_note_keys": [(h) => h.write("p/docs/.agent/hidden-note/.notes-hashes.json", { symbols: { "src.a.f": "1" }, bodies: {} })],
  "0.1.20_state_ledger": [(h) => h.write("p/docs/.agent/plan/x.md", "# X\n\n## S1 Item\nState: queued\n"), (h) => h.write("p/docs/.agent/plan/x.md", "# X\n\n! AWAY 2026-01-02: chose a\n")],
  "0.1.22_optin_row": [(h) => fs.rmSync(path.join(h.home, "p/docs/.agent/.ledger.jsonl"))],
  "0.1.23_cost_usd_only": [(h) => h.write(`${S}/routing/benchmarks.local.json`, { cost: { anchor: {}, table: [] } }), (h) => h.write(`${S}/routing/benchmarks.local.json`, { cost: { table: [{ pct5h: 1 }] } })],
  "0.1.25_routing_keys": [(h) => h.write(CONFIG, { "route.trial.off.x": "off" }), (h) => h.write(CONFIG, { "mode.a": 1 })],
  "0.1.25_rules_split": [(h) => h.write(`${S}/setup.json`, { choice: "import", modules: [], installed: ["git"] }), (h) => link(path.join(h.home, S, "rules"), path.join(h.home, ".claude", "rules", NAME))],
  "0.1.28_reply_language": [(h) => h.write(".claude/settings.json", { pluginConfigs: { [`${NAME}@x`]: { options: { reply_language: "en" } } } })],
  "0.1.30_private_repos": [(h) => h.write("p/scripts/.agent/t.py", "x\n")],
  "0.1.31_codex_memory_global": [(h) => h.write(`${S}/setup.json`, { platforms: { "memory-codex": {} } })],
  "0.1.36_t3_rules_entry": [(h) => h.write(`${S}/setup.json`, { platforms: { antigravity: { t3: {} } } })],
};
const list = (h, cwd) => {
  const r = h.run(ENTRY, ["list", "--project", cwd]);
  assert.equal(r.rc, 0, r.err);
  return JSON.parse(r.out).map((o) => o.id);
};

test("every table row has a fixture", () => assert.deepEqual(Object.keys(FIXTURES), IDS));

for (const [id, cases] of Object.entries(FIXTURES)) {
  cases.forEach((make, i) =>
    test(`${id} #${i + 1}: refused by id, exit 1, tree byte-identical`, () =>
      withHome((h) => {
        const p = project(h);
        make(h);
        const before = tree(h.home);
        assert.deepEqual(list(h, p), [id]);
        const r = h.run(ENTRY, ["check", "--project", p]);
        assert.equal(r.rc, 1, r.err);
        assert.ok(r.out.includes(`- ${id} (`) && r.out.includes("Nothing was changed.") && r.out.includes("git clone --quiet --depth 1 --branch 0.1.x "), r.out);
        assert.deepEqual(tree(h.home), before);
      })),
  );
}

test("a fresh home and a current home + project: silent, exit 0", () =>
  withHome((h) => {
    assert.deepEqual(h.run(ENTRY, ["check", "--project", h.home]), { rc: 0, out: "", err: "" });
    const p = project(h);
    h.write(`${S}/setup.json`, { choice: "import", rules: RULES, modules: [], installed: RULES, platforms: { antigravity: { choice: "import", rules: RULES } } });
    h.write(`${S}/options.json`, { reply_language: "en" });
    h.write(CONFIG, { "route.ladder": [] });
    link(path.join(h.home, S, "rules", "shared"), path.join(h.home, ".claude", "rules", NAME));
    assert.deepEqual(h.run(ENTRY, ["check", "--project", p]), { rc: 0, out: "", err: "" });
  }));

test("look-alikes stay silent: own docs, a foreign docs/HANDOFF.md, a dispatch-only project, a State: line beside ledger state rows, uncovered 0.1.x ids", () =>
  withHome((h) => {
    h.write("f/.git/x", "");
    h.write("f/docs/HANDOFF.md", "theirs\n");
    assert.deepEqual(list(h, path.join(h.home, "f")), []);
    const p = project(h);
    h.write("p/docs/plan/a.md", "theirs\n");
    h.write("p/docs/.agent/.external-roots", "docs/plan\n");
    h.write("p/docs/.agent/.ledger.jsonl", OPTIN + '{"t":"state","node":"x#S1","value":"queued"}\n{"t":"req","id":"req:1"}\n');
    h.write("p/docs/.agent/plan/x.md", "## S1 Item\nState: queued\n\n(req:1) req:1\n");
    h.write("p/docs/.agent/HANDOFF.md", "x\n");
    h.write("p/docs/.agent/memory/M1.md", "x\n");
    h.write(`${S}/accounts.json`, { accounts: { a: { policy: "catch-up" } } });
    assert.deepEqual(list(h, p), []);
    fs.rmSync(path.join(p, "docs/.agent/.external-roots"));
    h.write("p/docs/.agent/.project-docs", "layout: off\n");
    h.write("p/docs/.agent/hidden-note/a.pyi", "x\n");
    assert.deepEqual(list(h, p), []);
  }));

test("the command: only the listed scopes; the two citation migrations are declined before --all, a declined owed one is named", () =>
  withHome((h) => {
    const p = project(h);
    const line = (args = []) =>
      h
        .run(ENTRY, ["check", "--project", p, ...args])
        .out.trim()
        .split("\n")
        .at(-1);
    h.write(CONFIG, { "routing.bounded": "opus" });
    assert.match(line(), /migrate\.py" apply --all --scope global$/);
    assert.ok(!line().includes("decline"));
    h.write("p/scripts/.agent/t.py", "x\n");
    const key = p.replace(/^[a-z]:/, (d) => d.toUpperCase());
    const both = line();
    assert.ok(both.includes(`decline 0.1.22_req_citations --project "${key}" && `) && both.includes(`decline 0.1.33_req_record_retire --project "${key}" && `) && both.endsWith(`apply --all --project "${key}"`), both);
    assert.ok(line(["--scope", "project"]).endsWith(`apply --all --scope project --project "${key}"`));
    h.write(`${S}/migrations.json`, { global: { declined: [] }, projects: { [key]: { declined: ["0.1.22_req_citations", "0.1.33_req_record_retire", "0.1.30_private_repos"] } } });
    const named = line();
    assert.ok(!named.includes(" decline ") && named.includes(`apply 0.1.30_private_repos --project "${key}" && `), named);
  }));

test("usage: an unknown verb, option or scope exits 2", () =>
  withHome((h) => {
    for (const args of [[], ["apply"], ["check", "--all", "x"], ["check", "--scope", "x"], ["check", "--project"]]) assert.equal(h.run(ENTRY, args).rc, 2, args.join(" "));
  }));
