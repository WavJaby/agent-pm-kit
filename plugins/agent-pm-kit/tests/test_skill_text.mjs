// SPDX-License-Identifier: MIT
// Shipped text and manifests: delegation-orchestrator names only files that exist and carries no host history; names that shell and JSON cannot import are spelled as NAME.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { NAME } from "../lib/paths.ts";
import { PLUGIN } from "./harness.mjs";

const SKILL = path.join(PLUGIN, "skills", "delegation-orchestrator");
const BINDINGS = ["t3", "claude-code", "antigravity", "antigravity-pm", "codex", "grok"].map((n) => `references/${n}.md`);
const read = (...p) => fs.readFileSync(path.join(...p), "utf8");
/** Files below dir, relative to it, without the directories named in skip. */
const filesOf = (dir, skip) =>
  fs
    .readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => path.relative(dir, path.join(e.parentPath, e.name)).replaceAll("\\", "/"))
    .filter((f) => !f.split("/").some((d) => skip.includes(d)));

test("every file the skill's text names exists", () => {
  const notPlugin = new Set(["CLAUDE.md", "SKILL.md", "report.md", "state.md"]); // the user's files, the doc itself, a run dir's report, the state note
  const roots = [PLUGIN, SKILL, path.join(SKILL, "scripts"), path.join(PLUGIN, "skills", "project-docs", "tools")],
    missing = [];
  let named = 0;
  for (const doc of ["SKILL.md", "references/measurements.md", "references/quota-report-cache.md", ...BINDINGS]) {
    for (const [, home, rooted, rel] of read(SKILL, doc).matchAll(/(~\/|<)?(\$\{CLAUDE_PLUGIN_ROOT\}\/)?((?:[\w.-]+\/)*[\w-]+\.(?:py|ts|mjs|md))\b/g)) {
      if (home || notPlugin.has(path.basename(rel))) continue; // ~/... is made at run time, <...> is a placeholder
      named++;
      if (!(rooted ? [PLUGIN] : roots).some((d) => fs.existsSync(path.join(d, rel)))) missing.push(`${doc}: ${rel}`);
    }
  }
  assert.ok(named > 0);
  assert.deepEqual(missing, []);
});

test("no host history, account hash or CJK text in the skill, and no file loaded as a CLAUDE.md", () => {
  // private project names: the untracked denylist of tools/lint_public.ts
  const bad = { date: /\b(?:manager|owner) 20\d\d/, policy: /PERMISSION_DENIED|ToS notice/, account: /\b[0-9a-f]{12}\b/, cjk: /[\u3000-\u9fff\uff00-\uffef]/ },
    hits = [];
  for (const f of filesOf(SKILL, ["vendor"])) {
    const text = read(SKILL, f);
    for (const [what, re] of Object.entries(bad)) if (re.test(text)) hits.push(`${f}: ${what} ${re.exec(text)[0]}`);
    if (path.basename(f).toLowerCase() === "claude.md") hits.push(`${f}: read as an instruction file where names ignore case`);
  }
  assert.deepEqual(hits, []);
});

test("each platform binding has one section per concept of SKILL.md's Platform concepts, and no other", () => {
  const heads = (text, level) => [...text.matchAll(new RegExp(`^${level} (.+?)\\s*$`, "gm"))].map((m) => m[1]).sort();
  const section = read(SKILL, "SKILL.md")
    .split(/^(?=## )/m)
    .find((s) => /^## \d+\. Platform concepts\s*$/m.test(s));
  const concepts = heads(section, "###");
  assert.ok(concepts.length > 0);
  for (const b of BINDINGS) assert.deepEqual(heads(read(SKILL, b), "##"), concepts, b);
});

test("no ${user_config.*} placeholder: it stays literal while the option is unset", () => {
  assert.deepEqual(
    filesOf(PLUGIN, ["tests", "vendor", "node_modules"]).filter((f) => /\.(md|mjs|ts|json)$/.test(f) && read(PLUGIN, f).includes("${user_config")),
    [],
  );
});

test("manifests carry NAME; the public marketplace points at the release branch, the local one at the directory", () => {
  assert.equal(JSON.parse(read(PLUGIN, ".claude-plugin", "plugin.json")).name, NAME);
  const repo = path.join(PLUGIN, "..", ".."),
    sources = { ".claude-plugin": { source: "git-subdir", url: `https://github.com/WavJaby/${NAME}.git`, path: `plugins/${NAME}`, ref: "release" }, "plugins/.claude-plugin": `./${NAME}` };
  for (const [dir, source] of Object.entries(sources)) {
    if (!fs.existsSync(path.join(repo, dir, "marketplace.json"))) continue; // only the plugin directory is installed
    const m = JSON.parse(read(repo, dir, "marketplace.json"));
    assert.deepEqual([m.name, m.plugins.map((p) => [p.name, p.source])], [NAME, [[NAME, source]]], dir); // one marketplace name: re-adding keeps the plugin's options
  }
});

test("the state directory spelled out in shell and JSON is NAME's", () => {
  for (const [file, text] of [
    ["lib/project-docs/gate-block.ts", `$HOME/.${NAME}/launch.mjs`],
    ["settings/snippets.json", `$HOME/.${NAME}/launch.mjs`],
    ["settings/snippets.json", `*${NAME}*/tools/config.mjs*)`],
    ["skills/project-docs/hooks/pre-commit", `~/.${NAME}/root`],
  ]) {
    assert.ok(read(PLUGIN, file).includes(text), `${file}: ${text}`);
  }
});

test("every agent frontmatter description is double-quoted", () => {
  const dir = path.join(PLUGIN, "agents"),
    files = fs.readdirSync(dir).filter((f) => f.endsWith(".md"));
  assert.ok(files.length > 0);
  for (const f of files) assert.match(read(dir, f), /^description:\s*"[^"]+"\r?$/m, f);
});
