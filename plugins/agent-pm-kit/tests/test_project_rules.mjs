// SPDX-License-Identifier: MIT
// project_rules: golden outputs per trigger kind (.claude/CLAUDE.md, the Codex hook text), skill copies and their stale delete, --check drift, files it did not write.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { hook, PLUGIN, startPayload, withHome } from "./harness.mjs";

const CLI = path.join(PLUGIN, "tools", "project_rules.mjs");
const HEAD = "<!-- agent-pm-kit:generated from .agents by project_rules; edit the sources there, not this file -->";
const SKILL_A = "---\nname: alpha\ndescription: >-\n  Run it before\n  a release.\n---\n\nUse `.agents/skills/alpha/run.py`.\n";
const SKILL_B = "---\nname: beta\ndescription: 'Beta''s check'\n---\n";

// One rule per trigger kind; a-always is CRLF, the globs rules cover the plain, inline-list and block-list forms.
const RULES = {
  "a-always.md": "---\r\ntrigger: always_on\r\n---\r\n\r\n# Always\r\n\r\n- keep it\r\n",
  "b-model.md": '---\ntrigger: model_decision\ndescription: "touching the release"\n---\nbody b\n',
  "c-glob.md": "---\ntrigger: glob\nglobs: src/**/*.{ts,tsx}\n---\nbody c\n",
  "d-list.md": '---\ntrigger: glob\nglobs: ["*.py", "*.toml"]\n---\nbody d\n',
  "e-block.md": "---\ntrigger: glob\nglobs:\n  - '*.rs'\n  - Cargo.toml\n---\nbody e\n",
  "f-manual.md": "---\ntrigger: manual\n---\nbody manual\n",
};
const INDEX = ["- read .agents/rules/b-model.md when touching the release", "- read .agents/rules/c-glob.md when editing src/**/*.{ts,tsx}", "- read .agents/rules/d-list.md when editing *.py, *.toml", "- read .agents/rules/e-block.md when editing *.rs, Cargo.toml"].join("\n");
const CLAUDE_MD = `${HEAD}\n\n@../.agents/AGENTS.md\n\n@../.agents/rules/a-always.md\n\n${INDEX}\n`;

const fixture = (fn) => () =>
  withHome((h) => {
    const root = path.join(h.home, "proj");
    const at = (rel) => path.join(root, rel);
    const put = (rel, text) => h.write(path.join("proj", rel), text);
    const get = (rel) => fs.readFileSync(at(rel), "utf8");
    const cli = (...args) => h.run(CLI, [root, ...args], { cwd: h.home });
    const gen = (...args) => {
      const r = cli(...args);
      assert.equal(r.err, "");
      return { rc: r.rc, ...JSON.parse(r.out) };
    };
    put(".git", "gitdir: elsewhere\n");
    const sources = () => {
      put(".agents/AGENTS.md", "# Project\n\n- build with make\n");
      for (const [name, text] of Object.entries(RULES)) put(`.agents/rules/${name}`, text);
      put(".agents/skills/alpha/SKILL.md", SKILL_A);
      put(".agents/skills/beta/SKILL.md", SKILL_B);
      put(".agents/skills/loose/notes.txt", "no SKILL.md, no skill\n");
    };
    return fn({ ...h, root, at, put, get, cli, gen, sources });
  });

test(
  "generate: .claude/CLAUDE.md per trigger kind, skill copies byte for byte; a second run and --check are clean",
  fixture(({ at, get, gen, sources }) => {
    sources();
    const all = [".claude/CLAUDE.md", ".claude/skills/alpha/SKILL.md", ".claude/skills/beta/SKILL.md", ".claude/.project-rules.json"];
    assert.deepEqual(gen("--check"), { rc: 1, written: all, removed: [], problems: [] });
    assert.equal(fs.existsSync(at(".claude")), false);
    assert.deepEqual(gen(), { rc: 0, written: all, removed: [], problems: [] });
    assert.equal(get(".claude/CLAUDE.md"), CLAUDE_MD);
    assert.equal(get(".claude/skills/alpha/SKILL.md"), SKILL_A);
    assert.equal(get(".claude/skills/beta/SKILL.md"), SKILL_B);
    assert.equal(fs.existsSync(at(".claude/skills/loose")), false);
    assert.deepEqual(gen("--check"), { rc: 0, written: [], removed: [], problems: [] });
  }),
);

test(
  "--check: a rule added, a skill changed, a skill removed are drift; the run then deletes the stale copy and leaves added files",
  fixture(({ at, put, get, gen, sources }) => {
    sources();
    gen();
    put(".agents/rules/g-new.md", "---\ntrigger: always_on\n---\nnew\n");
    put(".agents/skills/alpha/SKILL.md", `${SKILL_A}more\n`);
    fs.rmSync(at(".agents/skills/beta"), { recursive: true });
    put(".claude/skills/beta/notes.txt", "by hand\n");
    const drift = { written: [".claude/CLAUDE.md", ".claude/skills/alpha/SKILL.md", ".claude/.project-rules.json"], removed: [".claude/skills/beta/SKILL.md"], problems: [] };
    assert.deepEqual(gen("--check"), { rc: 1, ...drift });
    assert.equal(get(".claude/skills/beta/SKILL.md"), SKILL_B);
    assert.deepEqual(gen(), { rc: 0, ...drift });
    assert.match(get(".claude/CLAUDE.md"), /a-always\.md\n@\.\.\/\.agents\/rules\/g-new\.md\n/);
    assert.equal(get(".claude/skills/alpha/SKILL.md"), `${SKILL_A}more\n`);
    assert.deepEqual(fs.readdirSync(at(".claude/skills/beta")), ["notes.txt"]);
    fs.rmSync(at(".agents/skills"), { recursive: true });
    assert.deepEqual(gen().removed, [".claude/skills/alpha/SKILL.md", ".claude/.project-rules.json"]);
    assert.equal(fs.existsSync(at(".claude/skills/alpha")), false);
  }),
);

test(
  "generate: a CRLF checkout of the outputs is no drift",
  fixture(({ put, gen, sources }) => {
    sources();
    gen();
    put(".claude/CLAUDE.md", CLAUDE_MD.replace(/\n/g, "\r\n"));
    put(".claude/skills/alpha/SKILL.md", SKILL_A.replace(/\n/g, "\r\n"));
    assert.deepEqual(gen("--check"), { rc: 0, written: [], removed: [], problems: [] });
  }),
);

test(
  "generate: files it did not write are never replaced or deleted, and are reported",
  fixture(({ put, get, gen, sources }) => {
    sources();
    put(".claude/CLAUDE.md", "my own\n");
    put(".claude/skills/alpha/SKILL.md", "my own skill\n");
    put(".claude/skills/mine/SKILL.md", "claude only\n");
    put(".claude/skills/beta/SKILL.md", SKILL_B); // equal to the source: taken over
    const out = gen();
    assert.equal(out.rc, 1);
    assert.deepEqual(out.written, [".claude/.project-rules.json"]);
    assert.deepEqual(
      out.problems.map((p) => p.split(" ")[0]),
      [".claude/CLAUDE.md", ".claude/skills/alpha/SKILL.md"],
    );
    assert.equal(get(".claude/CLAUDE.md"), "my own\n");
    assert.equal(get(".claude/skills/alpha/SKILL.md"), "my own skill\n");
    assert.equal(get(".claude/skills/mine/SKILL.md"), "claude only\n");
    assert.deepEqual(JSON.parse(get(".claude/.project-rules.json")), { skills: ["beta"] });
  }),
);

test(
  "a rule that cannot be mapped is reported and named in both outputs",
  fixture(({ put, get, gen, run }) => {
    put(".agents/rules/bare.md", "no frontmatter\n");
    put(".agents/rules/nodesc.md", "---\ntrigger: model_decision\n---\nx\n");
    put(".agents/rules/noglob.md", "---\ntrigger: glob\n---\nx\n");
    put(".agents/rules/typo.md", "---\ntrigger: alway_on\n---\nx\n");
    const problems = [".agents/rules/bare.md (no trigger)", ".agents/rules/nodesc.md (model_decision without description)", ".agents/rules/noglob.md (glob without globs)", ".agents/rules/typo.md (unknown trigger alway_on)"];
    const out = gen();
    assert.equal(out.rc, 1);
    assert.deepEqual(out.problems, problems);
    assert.equal(get(".claude/CLAUDE.md"), `${HEAD}\n\nProject rules not loaded, fix their frontmatter: ${problems.join(", ")}\n`);
  }),
);

test(
  "no .agents dir: nothing written or deleted; an emptied one drops the generated CLAUDE.md",
  fixture(({ at, put, get, gen }) => {
    put(".claude/CLAUDE.md", `${HEAD}\n\nold\n`);
    assert.deepEqual(gen(), { rc: 0, written: [], removed: [], problems: [] });
    assert.equal(get(".claude/CLAUDE.md"), `${HEAD}\n\nold\n`);
    fs.mkdirSync(at(".agents"));
    assert.deepEqual(gen().removed, [".claude/CLAUDE.md"]);
  }),
);

const codexHook = (h, cwd, extra = {}, platform = "codex") => {
  const r = h.run(hook("project-rules.mjs"), [], { input: startPayload(cwd, "startup", { cwd, ...extra }), platform });
  assert.equal(r.rc, 0, r.err);
  return r.out && JSON.parse(r.out).hookSpecificOutput.additionalContext;
};
const hookText = (root, role = "PM") =>
  [
    `[hook:project-rules -> ${role}; not from the Manager]`,
    `Project rules from .agents/ of this checkout; paths are relative to ${root.split(path.sep).join("/")}.`,
    "",
    "# Project\n\n- build with make",
    "",
    "# Always\n\n- keep it",
    "",
    INDEX,
    "",
    "Project skills, read the SKILL.md before the task it covers:",
    "- alpha: Run it before a release. (.agents/skills/alpha/SKILL.md)",
    "- beta: Beta's check (.agents/skills/beta/SKILL.md)",
  ].join("\n");

test(
  "Codex hook: the checkout's own rules, always_on inlined, PM and worker alike, from a subdirectory too; Claude gets nothing",
  fixture((h) => {
    const { root, at, sources, put } = h;
    sources();
    assert.equal(codexHook(h, root), hookText(root));
    put("src/deep/f", "x\n");
    assert.equal(codexHook(h, at("src/deep"), { prompt: "Role: implementer\nTask: t" }), hookText(root, "Worker"));
    assert.equal(codexHook(h, root, {}, "claude"), "");
    assert.equal(fs.existsSync(at(".claude")), false);
  }),
);

test(
  "Codex hook: a project without .agents injects nothing; a nested checkout does not read the one above",
  fixture((h) => {
    const { root, at, sources, put } = h;
    assert.equal(codexHook(h, root), "");
    sources();
    put("inner/.git", "gitdir: elsewhere\n");
    assert.equal(codexHook(h, at("inner")), "");
  }),
);

test(
  "Codex hook: rules past the note limit are named to be read first, never cut",
  fixture((h) => {
    const { root, put } = h;
    put(".agents/AGENTS.md", `${"long ".repeat(3000)}\n`);
    put(".agents/rules/a.md", "---\ntrigger: always_on\n---\nshort\n");
    const text = codexHook(h, root);
    assert.ok(text.length <= 9000, String(text.length));
    assert.match(text, /\n\nshort\n\nRules past the note limit, read first: \.agents\/AGENTS\.md$/);
  }),
);

test("non-git host folder: subdir and docs/.agent (with own .git) resolve to the project root via shared resolver", () =>
  withHome((h) => {
    const root = path.join(h.home, "host-proj");
    const at = (rel) => path.join(root, rel);
    const put = (rel, text) => h.write(path.join("host-proj", rel), text);
    put("CLAUDE.md", "# host\n");
    put("docs/.agent/.git/HEAD", "ref: refs/heads/main\n");
    put("docs/.agent/plan/a.md", "plan\n");
    put(".agents/AGENTS.md", "# Project\n\n- build with make\n");
    for (const [name, text] of Object.entries(RULES)) put(`.agents/rules/${name}`, text);
    put(".agents/skills/alpha/SKILL.md", SKILL_A);
    put(".agents/skills/beta/SKILL.md", SKILL_B);
    put("scripts/env/setup.ps1", "# env\n");

    assert.equal(codexHook(h, at("scripts/env")), hookText(root));
    assert.equal(codexHook(h, at("docs/.agent")), hookText(root));
    assert.equal(codexHook(h, at("docs/.agent/plan")), hookText(root));

    // CLI without explicit ROOT from a subdir or docs/.agent also targets the project root
    const r = h.run(CLI, ["--check"], { cwd: at("scripts/env") });
    assert.equal(r.rc, 1, r.err);
    assert.deepEqual(JSON.parse(r.out).written, [".claude/CLAUDE.md", ".claude/skills/alpha/SKILL.md", ".claude/skills/beta/SKILL.md", ".claude/.project-rules.json"]);
    const r2 = h.run(CLI, ["--check"], { cwd: at("docs/.agent/plan") });
    assert.equal(r2.rc, 1, r2.err);
    assert.deepEqual(JSON.parse(r2.out).written, [".claude/CLAUDE.md", ".claude/skills/alpha/SKILL.md", ".claude/skills/beta/SKILL.md", ".claude/.project-rules.json"]);
  }));

test(
  "git repo: cwd inside docs/.agent (own .git) still resolves to the outer checkout root",
  fixture((h) => {
    const { root, at, sources, put } = h;
    sources();
    put("docs/.agent/.git/HEAD", "ref: refs/heads/main\n");
    put("docs/.agent/plan/a.md", "plan\n");
    assert.equal(codexHook(h, at("docs/.agent")), hookText(root));
    assert.equal(codexHook(h, at("docs/.agent/plan")), hookText(root));
  }),
);
