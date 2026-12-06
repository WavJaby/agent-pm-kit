// SPDX-License-Identifier: MIT
// Project memory notice (lib/memory.mjs via hooks/bootstrap.mjs): once per docs/.agent project while a platform memory is on or the project's Claude store holds files.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { projectKey, tomlFlat, trustedRoots } from "../lib/memory.mjs";
import { NAME } from "../lib/paths.mjs";
import { migrationProject } from "../lib/migrations.mjs";
import { PLUGIN_VERSION, hook, startPayload, withHome } from "./harness.mjs";

test("projectKey: every char but [A-Za-z0-9] -> '-'", () => {
  assert.ok(projectKey(path.resolve("/q/a.b c_d")).endsWith("-q-a-b-c-d"));
  assert.equal(projectKey(path.resolve("/q")).replace(/^[A-Za-z]-/, ""), "-q"); // a Windows drive letter "C:" -> "C-"
});

test("tomlFlat + trustedRoots: flat keys per table, comments dropped; trusted project paths in either quote form", () => {
  const flat = tomlFlat("[features]\r\nmemories = true # on\r\n[projects.'C:\\x y']\ntrust_level = \"trusted\"\n[projects.\"/a\\\\b\"]\ntrust_level = \"trusted\"\n[projects.'/c']\ntrust_level = \"untrusted\"\n");
  assert.equal(flat["features.memories"], "true");
  assert.deepEqual(trustedRoots(flat), ["C:\\x y", "/a\\b"]);
  assert.deepEqual(tomlFlat("# [features]\nmemories = true\n"), { ".memories": "true" });
});

test("codexMemoryOn: a user key true -> on; the project layer's false wins only while trusted", () => withHome(({ home, exec, write }) => {
  const root = path.join(home, "p");
  const url = JSON.stringify(new URL("../lib/memory.mjs", import.meta.url).href);
  const on = () => JSON.parse(exec(process.execPath, ["--input-type=module", "-e", `import { codexMemoryOn } from ${url}; console.log(codexMemoryOn(${JSON.stringify(root)}).length)`]).out);
  write(".codex/config.toml", "[features]\nmemories = true\n");
  assert.equal(on(), 1);
  write("p/.codex/config.toml", "[features]\nmemories = false\n");
  assert.equal(on(), 1); // untrusted: the project layer is ignored
  write(".codex/config.toml", `[features]\nmemories = true\n\n[projects.'${root}']\ntrust_level = "trusted"\n`);
  assert.equal(on(), 0);
}));

test("bootstrap: memory notice once per docs/.agent project; off + empty store -> silent; Codex on -> named", () => withHome(({ home, state, run, write }) => {
  const ctx = (cwd) => {
    // migration record current for cwd: bootstrap starts no detached migrate child (nothing to join, no race with the temp home's removal)
    const mfile = path.join(state, "migrations.json");
    const mrec = fs.existsSync(mfile) ? JSON.parse(fs.readFileSync(mfile, "utf8")) : { projects: {} };
    mrec.projects[migrationProject(cwd)] = { checked: PLUGIN_VERSION, pending: [] };
    write(`.${NAME}/migrations.json`, mrec);
    const r = run(hook("bootstrap.mjs"), [], { input: startPayload(home, "startup", { cwd }) });
    assert.equal(r.rc, 0);
    return r.out ? JSON.parse(r.out).hookSpecificOutput.additionalContext : "";
  };
  const proj = (n) => { const p = path.join(home, n); fs.mkdirSync(path.join(p, "docs", ".agent"), { recursive: true }); return p; };
  const a = proj("a");
  write(`.claude/projects/${projectKey(a)}/memory/MEMORY.md`, "- x\n");
  write(`.claude/projects/${projectKey(a)}/memory/fact.md`, "x\n");
  const first = ctx(a);
  assert.match(first, /Claude Code auto-memory is on \(global\) in: [^\n]*\.claude\./);
  assert.match(first, /Claude memory files of this project: [^\n]*\.claude \(2 files\)\./);
  assert.match(first, /setup step "Project memory"/);
  assert.doesNotMatch(first, /Codex/);
  assert.doesNotMatch(ctx(a), /Project facts of/); // once per project
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(path.join(state, "memory-notice.json"), "utf8")).projects), [a]);
  // auto-memory off, empty store, no Codex -> nothing to tell
  write(".claude/settings.json", { autoMemoryEnabled: false });
  const b = proj("b");
  assert.doesNotMatch(ctx(b), /Project facts of/);
  // Codex memories on (global) -> told, Claude part absent
  write(".codex/config.toml", "[features]\nmemories = true\n");
  const c = proj("c");
  const third = ctx(c);
  assert.match(third, /Codex memories are on for this project in: [^\n]*\.codex\./);
  assert.doesNotMatch(third, /Claude Code auto-memory is on/);
  // no docs/.agent -> never checked
  fs.mkdirSync(path.join(home, "plain"));
  assert.doesNotMatch(ctx(path.join(home, "plain")), /Project facts of/);
  assert.ok(!fs.readFileSync(path.join(state, "memory-notice.json"), "utf8").includes("plain"));
}));
