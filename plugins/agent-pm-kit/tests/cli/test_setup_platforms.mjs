// SPDX-License-Identifier: MIT
// setup on the other platforms: Antigravity's import files, Codex's generated override, deny rules and writable roots, the dispatcher hooks of both, the personal store every import creates.
// Black-box through tests/tool.mjs on temp homes. Expected values are literals or worked out from the shipped files (setup_home.mjs), never a run of the tool.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { NAME } from "../../lib/paths.ts";
import { at, cases, CORE, dirLink, exists, FRESH_RULES, isLink, linkTarget, normal, NT, omitKeys, PERSONAL_HEAD, readRule, sha, sharedOf, shippedRule, slash, STATE } from "../setup_home.mjs";
import { PLUGIN } from "../harness.mjs";
import { HOOKS as HANDLER_TABLE } from "../../lib/hook-handlers.ts";

const run = (h, platform, mode, more = [], opt) => h.run([mode, "--platform", platform, ...more], opt);
const applyOn =
  (platform) =>
  (h, choice = "import", more = [], opt) =>
    run(h, platform, "apply", ["--choice", choice, ...more], opt);
const agy = applyOn("antigravity"),
  codex = applyOn("codex");
const paths = (rows) => rows.map((r) => r.path);
/** The home without setup's own state. */
const outside = (h) => omitKeys(h.tree(), (k) => k.startsWith(STATE));
const GIT = readRule("shared/git"),
  INDEX = `${STATE}/personal/index/INDEX.md`;
const onPath = (cmd) => spawnSync(NT ? "where" : "which", [cmd]).status === 0;

// ---- Antigravity: ~/.gemini/config/rules/agent-pm-kit-<rule>.md importing the installed copy

const RULES_DIR = ".gemini/config/rules",
  FILES = [...sharedOf(FRESH_RULES), "personal"];
const agyFile = (rule) => `${RULES_DIR}/${NAME}-${rule}.md`,
  agyNames = (rules) => rules.map((r) => `${NAME}-${r}.md`).sort();
const importing = (label, file) => `---\ntrigger: always_on\n---\n\n@[${label}](${slash(file)})\n`; // the absolute form: the only one a live agy run loaded
const imported = async (h) => {
  h.mkdir(".gemini");
  return agy(h);
};
const dropRules = (h, keep) => {
  for (const f of h.names(RULES_DIR)) if (!agyNames(keep).includes(f)) fs.rmSync(h.p(RULES_DIR, f));
};

cases("Antigravity", {
  "no ~/.gemini: absent, nothing written": async (h) => {
    assert.deepEqual([await run(h, "antigravity", "compare"), await agy(h)], [{ present: false }, { present: false }]);
    assert.deepEqual(h.tree(), {});
  },
  "import: one file per shared rule + the personal index; rerun writes nothing": async (h) => {
    const a = await imported(h);
    assert.deepEqual(h.names(RULES_DIR), agyNames(FILES));
    assert.deepEqual([a.written.length, a.store_created], [FILES.length, true]);
    assert.equal(h.bytes(agyFile("git")), importing("git", h.p(STATE, "rules/shared/git.md")));
    assert.equal(h.bytes(agyFile("personal")), importing("personal", h.p(INDEX)));
    assert.deepEqual([h.bytes(`${STATE}/rules/shared/git.md`), h.bytes(INDEX)], [shippedRule("shared/git"), PERSONAL_HEAD]);
    const { files } = await run(h, "antigravity", "compare");
    assert.deepEqual([...new Set(files.filter((f) => FILES.includes(f.rule)).map((f) => f.status))], ["ours"]);
    const before = h.tree();
    assert.deepEqual((await agy(h)).written, []);
    assert.deepEqual(h.tree(), before);
  },
  "a file an earlier setup recorded in the ~/ form is rewritten": async (h) => {
    await imported(h);
    const before = h.tree(),
      old = "---\ntrigger: always_on\n---\n\n@[git](~/.agent-pm-kit/rules/git.md)\n",
      rec = h.record();
    h.write(agyFile("git"), old);
    rec.platforms.antigravity.files[`${NAME}-git.md`] = sha(old);
    h.write(`${STATE}/setup.json`, rec);
    assert.deepEqual((await agy(h)).written, [h.p(agyFile("git"))]);
    assert.deepEqual(h.tree(), before);
  },
  "skip: recorded, no file touched; --modules refused: the set is chosen once": async (h) => {
    await imported(h);
    const before = outside(h);
    assert.equal((await agy(h, "skip")).rules, "declined");
    assert.equal(h.record().platforms.antigravity.rules, "declined");
    assert.match(await agy(h, "import", ["--modules", ""], { rc: 1 }), /takes no --modules/);
    assert.deepEqual(outside(h), before);
  },
  "a write fails: the files written before it go again, the earlier ones stay": async (h) => {
    await imported(h);
    dropRules(h, ["git", "commits"]);
    assert.match(await agy(h, "import", ["--fail-write", h.p(agyFile("execution"))], { rc: 1 }), /put back/);
    assert.deepEqual(h.names(RULES_DIR), agyNames(["git", "commits"]));
  },
  "the user's file under our name: conflict, nothing written, kept by remove; restore of the backup": async (h) => {
    h.mkdir(".gemini");
    const saved = (await run(h, "antigravity", "backup")).trim();
    await agy(h);
    dropRules(h, ["git", "commits"]);
    const roles = h.write(agyFile("roles"), "# my roles\n"),
      before = h.tree();
    assert.deepEqual(paths((await agy(h, "import", [], { rc: 1 })).conflicts), [roles]);
    assert.deepEqual(h.tree(), before);
    const rm = await run(h, "antigravity", "remove");
    assert.deepEqual([h.names(RULES_DIR), rm.kept, rm.removed.length], [agyNames(["roles"]), [{ path: roles, status: "conflict" }], 2]);
    assert.ok(!("platforms" in h.record()));
    await h.run(["restore", saved]);
    assert.deepEqual(
      Object.values(outside(h)).filter((v) => v !== "dir"),
      [],
    ); // files as before the backup: none; dirs setup made stay
  },
  "older kit text in GEMINI.md: refused until drop-old took it": async (h) => {
    h.mkdir(".gemini");
    const file = h.write(".gemini/GEMINI.md", `# Mine\n\n${GIT}`);
    assert.match(await agy(h, "import", [], { rc: 1 }), /drop-old --platform antigravity/);
    assert.ok(!exists(h.p(agyFile("git"))));
    assert.deepEqual(await run(h, "antigravity", "drop-old"), { [file]: ["Git"] });
    assert.equal(h.bytes(file), "# Mine\n");
    await agy(h);
  },
  "the user's own shared file: in the override and an import file; gone -> its import file goes": async (h) => {
    for (const d of [".claude", ".gemini", ".codex"]) h.mkdir(d);
    await h.run(["apply", "--choice", "import"]);
    const own = h.write(`${STATE}/rules/shared/mine.md`, "# Mine rule\n\n- my own shared line\n"),
      file = h.p(agyFile("mine"));
    assert.deepEqual(
      (await run(h, "antigravity", "compare")).files.filter((f) => f.own),
      [{ rule: "mine", path: file, status: "absent", own: true }],
    );
    await codex(h);
    assert.match(h.bytes(".codex/AGENTS.override.md"), /# Mine rule\n\n- my own shared line/);
    await agy(h);
    assert.equal(h.bytes(file), importing("mine", own));
    fs.rmSync(own);
    await agy(h);
    assert.ok(!exists(file));
  },
  // agy's include pattern ends the path at the first ")"
  'a home path with spaces and "(" is imported whole; one with ")" is refused, nothing written': async (h) => {
    const open = at(h.mkdir("Jo Doe (work")),
      closed = at(h.mkdir("Jo Doe (work)"));
    await imported(open);
    const [, file] = /@\[[^\]]*\]\(([^)]+)\)/.exec(open.bytes(agyFile("git")));
    assert.equal(file, slash(open.p(STATE, "rules/shared/git.md")));
    closed.mkdir(".gemini");
    const before = closed.tree();
    assert.match(await agy(closed, "import", [], { rc: 1 }), /would end the path there/);
    assert.deepEqual(closed.tree(), before);
  },
});

// ---- Codex: <home>/AGENTS.override.md = AGENTS.md + the shared rules + the personal index

const HEAD = "<!-- agent-pm-kit:generated by /agent-pm-kit:setup = AGENTS.md + ~/.agent-pm-kit/rules; edit those, then rerun setup -->";
const AGENTS = ".codex/AGENTS.md",
  OVERRIDE = ".codex/AGENTS.override.md",
  DENY = ".codex/rules/agent-pm-kit.rules",
  CONFIG = ".codex/config.toml";
const SKILLS = ["delegation-orchestrator", "design-principles", "project-docs"];
const skillLink = (h, name) => h.p(".agents/skills", name),
  linksOf = (h) => SKILLS.map((n) => skillLink(h, n));
const ours = async (h) => (await run(h, "codex", "compare")).homes[0];
/** ~/.codex + a second home named by CODEX_HOME, the first one imported. */
const twoHomes = async (h) => {
  h.write(AGENTS, "# Mine\n");
  await codex(h);
  return { env: { CODEX_HOME: h.mkdir("codex-two") }, second: h.p("codex-two/AGENTS.override.md") };
};

cases("Codex", {
  "no Codex home: absent": async (h) => {
    for (const mode of ["compare", "settings"]) assert.deepEqual(await run(h, "codex", mode), { present: false });
  },
  "older kit text in AGENTS.md: listed, refused, dropped on request with BOM and CRLF kept, restored": async (h) => {
    const mine = "\ufeff# Mine\r\n\r\nKeep me.\r\n",
      eff = "\r\n# Efficiency\r\n\r\n- my own efficiency line\r\n",
      text = `${mine}\r\n${GIT.replaceAll("\n", "\r\n")}${eff.slice(2)}`;
    const file = h.write(AGENTS, text);
    assert.deepEqual(
      (await ours(h)).older_pm_kit.map((x) => [x.section, x.match]),
      [
        ["Git", "same"],
        ["Efficiency", "differs"],
      ],
    );
    assert.match(await codex(h, "import", [], { rc: 1 }), /drop-old --platform codex/);
    assert.ok(!exists(h.p(OVERRIDE)));
    const saved = (await run(h, "codex", "backup")).trim();
    assert.deepEqual(await run(h, "codex", "drop-old"), { [file]: ["Git"] });
    assert.equal(h.bytes(file), mine + eff);
    await h.run(["restore", saved]);
    assert.equal(h.bytes(file), text);
    assert.deepEqual(await run(h, "codex", "drop-old", ["--sections", "Efficiency"]), { [file]: ["Git", "Efficiency"] });
    assert.equal(h.bytes(file), mine);
  },
  "import: the override is header + AGENTS.md + rules + index; rerun, changed AGENTS.md, skip": async (h) => {
    const mine = "\ufeff# Mine\r\n\r\nKeep me.\r\n",
      rules = sharedOf(CORE);
    h.write(AGENTS, mine);
    assert.deepEqual((await codex(h)).written, [h.p(OVERRIDE)]);
    const text = h.bytes(OVERRIDE);
    assert.ok(text.startsWith(`${HEAD}\n\n# Mine\n\nKeep me.\n\n# Code search\n`), text.slice(0, 300));
    assert.ok(text.endsWith(`${readRule("modules/writing").trimEnd()}\n\n${PERSONAL_HEAD}`));
    assert.equal(text.split("# Personal memory index").length, 2);
    for (const r of sharedOf(FRESH_RULES)) assert.ok(text.includes(readRule(rules.includes(r) ? `shared/${r}` : `modules/${r}`).trim()), r);
    assert.equal(h.bytes(AGENTS), mine);
    const before = h.tree();
    assert.deepEqual((await codex(h)).written, []);
    assert.deepEqual(h.tree(), before);
    assert.equal((await ours(h)).inputs_changed, false);
    h.write(AGENTS, "# Mine\n\nNew line.\n");
    assert.equal((await ours(h)).inputs_changed, true);
    await codex(h);
    const next = h.bytes(OVERRIDE);
    assert.ok(next.startsWith(`${HEAD}\n\n# Mine\n\nNew line.\n\n# Code search\n`) && next.includes(GIT.trim()));
    assert.equal((await codex(h, "skip")).rules, "declined");
    assert.equal(h.bytes(OVERRIDE), next);
  },
  "settings: the deny rules file, checked by codex when it is on PATH; rerun writes nothing": async (h) => {
    h.mkdir(".codex");
    const s = await run(h, "codex", "settings"),
      text = h.bytes(DENY);
    assert.ok(text.startsWith('# agent-pm-kit:generated by /agent-pm-kit:setup from settings/snippets.json permissions.deny; rerun setup to update\n\nprefix_rule(\n    pattern = ["git", "commit", "--no-verify"],\n    decision = "forbidden",\n'), text.slice(0, 300));
    assert.equal(text.split("prefix_rule(").length - 1, 4);
    assert.equal(s.execpolicy, onPath("codex") ? "forbidden" : "codex not found");
    assert.deepEqual((await run(h, "codex", "settings")).written, []);
  },
  "two homes: a write that fails on the second puts the first back; then only the second is written": async (h) => {
    const { env, second } = await twoHomes(h);
    h.write(AGENTS, "# Mine\n\nNew line.\n"); // the first home's override is due too
    const before = outside(h);
    assert.match(await codex(h, "import", ["--fail-write", second], { rc: 1, env }), /put back/);
    assert.deepEqual(outside(h), before);
    await codex(h);
    assert.deepEqual((await codex(h, "import", [], { env })).written, [second]);
    assert.ok(h.bytes(second).startsWith(`${HEAD}\n\n# Code search\n`));
  },
  "an override setup did not write: conflict, nothing written; remove keeps it and takes setup's files": async (h) => {
    const { env, second } = await twoHomes(h);
    await run(h, "codex", "settings");
    h.write(second, "# hand written\n");
    const before = h.tree();
    assert.deepEqual(paths((await codex(h, "import", [], { rc: 1, env })).conflicts), [second]);
    assert.deepEqual(h.tree(), before);
    const rm = await run(h, "codex", "remove", [], { env });
    assert.deepEqual([rm.removed.sort(), rm.kept], [[h.p(OVERRIDE), h.p(DENY), ...linksOf(h)].sort(), [{ path: second, status: "conflict" }]]);
    assert.deepEqual([h.bytes(AGENTS), h.bytes(second)], ["# Mine\n", "# hand written\n"]);
    assert.ok(!("platforms" in h.record()));
  },
});

// ---- Codex: ~/.agents/skills/<name> -> <plugin root>/skills/<name>

const shippedSkill = (name) => path.join(PLUGIN, "skills", name);
const shippedTree = (h) => h.tree(path.join(PLUGIN, "skills"));
const skillStatus = async (h) => (await run(h, "codex", "compare")).skills.map((r) => r.status);
const pointAtKit = (h) => assert.deepEqual(linksOf(h).map(linkTarget), SKILLS.map(shippedSkill).map(normal));
const recordedSkills = (h) => h.record().platforms.codex.skills;
/** An imported home whose links setup made from an earlier plugin root. -> that root's skills dir. */
const fromOldRoot = async (h) => {
  h.mkdir(".codex");
  await h.run(["apply", "--choice", "import"]); // sync follows a chosen set only
  await codex(h);
  const rec = h.record();
  for (const n of SKILLS) {
    h.write(`old-root/skills/${n}/SKILL.md`, `old ${n}\n`);
    h.write(`old-root/skills/${n}/scripts/deep.mjs`, "// kept\n");
    fs.unlinkSync(skillLink(h, n));
    dirLink(h.p("old-root/skills", n), skillLink(h, n));
    rec.platforms.codex.skills[n] = linkTarget(skillLink(h, n));
  }
  h.write(`${STATE}/setup.json`, rec);
  return h.p("old-root/skills");
};

cases("Codex skill links", {
  "import makes one link per skill, recorded; a rerun and a sync write nothing; skip and remove take only the links": async (h) => {
    h.mkdir(".codex");
    const kit = shippedTree(h);
    await h.run(["apply", "--choice", "import"]);
    assert.deepEqual((await codex(h)).skill_links, { made: linksOf(h), repointed: [], adopted: [] });
    pointAtKit(h);
    assert.ok(linksOf(h).every(isLink));
    assert.deepEqual(h.names(".agents/skills"), SKILLS);
    assert.deepEqual(recordedSkills(h), Object.fromEntries(SKILLS.map((n) => [n, normal(shippedSkill(n))])));
    assert.deepEqual(await skillStatus(h), ["linked", "linked", "linked"]);
    const before = h.tree();
    assert.deepEqual((await codex(h)).skill_links, { made: [], repointed: [], adopted: [] });
    await h.run(["sync"]);
    assert.deepEqual(h.tree(), before);
    const skip = await codex(h, "skip");
    assert.deepEqual([skip.removed, skip.kept, h.names(".agents/skills")], [linksOf(h), [], []]);
    assert.ok(!("skills" in h.record().platforms.codex));
    await h.run(["sync"]);
    assert.deepEqual(h.names(".agents/skills"), []); // declined: sync makes none
    await codex(h);
    assert.deepEqual((await run(h, "codex", "remove")).removed.sort(), [h.p(OVERRIDE), ...linksOf(h)].sort());
    assert.deepEqual(h.names(".agents/skills"), []);
    assert.deepEqual(shippedTree(h), kit);
  },
  "links made by hand are adopted, also through another link and by sync alone; the user's other skills stay": async (h) => {
    h.mkdir(".codex");
    await h.run(["apply", "--choice", "import"]);
    dirLink(PLUGIN, h.p("alias"));
    dirLink(h.p("alias/skills", SKILLS[0]), skillLink(h, SKILLS[0]));
    for (const n of SKILLS.slice(1)) dirLink(shippedSkill(n), skillLink(h, n));
    const mine = h.write(".agents/skills/mine/SKILL.md", "mine\n"),
      links = h.tree(".agents");
    assert.deepEqual((await codex(h)).skill_links, { made: [], repointed: [], adopted: linksOf(h) });
    assert.deepEqual(h.tree(".agents"), links);
    const rec = h.record(),
      full = structuredClone(recordedSkills(h));
    delete rec.platforms.codex.skills; // an import from before setup kept the links
    h.write(`${STATE}/setup.json`, rec);
    await h.run(["sync"]);
    assert.deepEqual([recordedSkills(h), h.tree(".agents")], [full, links]);
    await run(h, "codex", "remove");
    assert.deepEqual([h.names(".agents/skills"), h.bytes(mine), exists(h.p("alias/skills", SKILLS[0], "SKILL.md"))], [["mine"], "mine\n", true]);
  },
  "an import from before the links: sync makes none, apply does": async (h) => {
    h.mkdir(".codex");
    await h.run(["apply", "--choice", "import"]);
    await codex(h);
    const rec = h.record();
    delete rec.platforms.codex.skills;
    h.write(`${STATE}/setup.json`, rec);
    for (const p of linksOf(h)) fs.unlinkSync(p);
    await h.run(["sync"]);
    assert.deepEqual(h.names(".agents/skills"), []);
    assert.deepEqual((await codex(h)).skill_links.made, linksOf(h));
  },
  "the plugin root moved: two syncs at once repoint, every file of both roots stays": async (h) => {
    const old = await fromOldRoot(h),
      trees = [h.tree(old), shippedTree(h)];
    assert.deepEqual(await skillStatus(h), ["moved", "moved", "moved"]);
    const runs = await Promise.all([h.spawn(["sync"]), h.spawn(["sync"]), h.spawn(["sync"])]);
    assert.deepEqual(
      runs.map((r) => [r.rc, r.err]),
      runs.map(() => [0, ""]),
    );
    pointAtKit(h);
    assert.deepEqual(await skillStatus(h), ["linked", "linked", "linked"]);
    assert.deepEqual([h.tree(old), shippedTree(h)], trees);
  },
  "the earlier root is deleted: apply repoints the dead links; a deleted link comes back by sync; remove works on dead ones": async (h) => {
    fs.rmSync(path.dirname(await fromOldRoot(h)), { recursive: true });
    assert.deepEqual((await codex(h)).skill_links, { made: [], repointed: linksOf(h), adopted: [] });
    pointAtKit(h);
    fs.unlinkSync(skillLink(h, SKILLS[1]));
    assert.deepEqual(await skillStatus(h), ["linked", "absent", "linked"]);
    await h.run(["sync"]);
    pointAtKit(h);
    fs.rmSync(path.dirname(await fromOldRoot(h)), { recursive: true });
    await run(h, "codex", "remove");
    assert.deepEqual(h.names(".agents/skills"), []);
  },
  "a real directory, a file or a link elsewhere under a skill's name: conflicts, nothing written": async (h) => {
    h.mkdir(".codex");
    h.write(".agents/skills/design-principles/SKILL.md", "mine\n");
    h.write(".agents/skills/project-docs", "a file\n");
    dirLink(h.mkdir("elsewhere"), skillLink(h, SKILLS[0]));
    const before = h.tree();
    assert.deepEqual(paths((await codex(h, "import", [], { rc: 1 })).conflicts), linksOf(h));
    assert.deepEqual(h.tree(), before);
  },
  "a recorded link the user pointed elsewhere or replaced: left by sync, kept by remove": async (h) => {
    const old = await fromOldRoot(h),
      [a, b, c] = linksOf(h);
    fs.unlinkSync(a);
    dirLink(h.mkdir("elsewhere"), a);
    fs.unlinkSync(b);
    h.write(".agents/skills/design-principles/SKILL.md", "mine\n");
    await h.run(["sync"]);
    assert.deepEqual([linkTarget(a), isLink(b), linkTarget(c)], [normal(h.p("elsewhere")), false, normal(shippedSkill(SKILLS[2]))]);
    const rm = await run(h, "codex", "remove");
    assert.deepEqual(
      rm.kept,
      [a, b].map((p) => ({ path: p, status: "conflict" })),
    );
    assert.deepEqual([isLink(a), h.bytes(".agents/skills/design-principles/SKILL.md"), exists(c), h.names(old).length], [true, "mine\n", false, 3]);
  },
  "the override fails: links made go again with their dirs, repointed ones point back": async (h) => {
    h.mkdir(".codex");
    const fail = ["--fail-write", h.p(OVERRIDE)];
    const fresh = outside(h);
    assert.match(await codex(h, "import", fail, { rc: 1 }), /put back/);
    assert.deepEqual(outside(h), fresh);
    await fromOldRoot(h);
    const before = outside(h);
    h.write(AGENTS, "# New\n");
    assert.match(await codex(h, "import", fail, { rc: 1 }), /put back/);
    assert.deepEqual(
      omitKeys(outside(h), (k) => k === AGENTS),
      before,
    );
  },
});

// ---- dispatcher hooks

const TIMEOUTS = Object.values(HANDLER_TABLE)
  .flat()
  .flatMap((g) => g.hooks.map((x) => x.timeoutS));
const TIMEOUT = Math.max(...TIMEOUTS) + Math.min(...TIMEOUTS); // the longest entry + the shortest as the margin for the dispatcher's start
const command = (h, event, platform) => ({ type: "command", command: `node "${slash(h.p(STATE))}/launch.mjs" hook ${event} --platform ${platform}`, timeout: TIMEOUT });
const foreign = (name, more = {}) => ({ ...more, hooks: [{ type: "command", command: name }] });
const hooks = (h, platform, more, opt) => run(h, platform, "hooks", more, opt);

const CODEX_EVENTS = ["SessionStart", "UserPromptSubmit", "PreToolUse", "PostToolUse", "PreCompact", "Stop"],
  LIMITED = CODEX_EVENTS.slice(0, 4); // the events Codex reads additionalContextLimit on
const HOOKS = ".codex/hooks.json";
const [A, B, C, D, P] = [foreign("foreign-a", { matcher: "startup" }), ...["b", "c", "d", "perm"].map((n) => foreign(`foreign-${n}`))];
const codexGroup = (h, e, limit = LIMITED.includes(e)) => ({ hooks: [{ ...command(h, e, "codex"), ...(limit ? { additionalContextLimit: 12000 } : {}) }] });
const hooked = async (h) => {
  h.write(HOOKS, { hooks: { SessionStart: [A], Stop: [B, C], PermissionRequest: [P] } });
  return hooks(h, "codex");
};
const withLater = (h) => {
  const d = h.json(HOOKS);
  d.hooks.Stop.push(D);
  h.write(HOOKS, d);
};

cases("Codex hooks", {
  "no Codex home: absent": async (h) => assert.deepEqual(await hooks(h, "codex"), { present: false }),
  "one group per event after the user's groups, recorded; rerun changes no byte; config.toml never written": async (h) => {
    const a = await hooked(h),
      mine = Object.fromEntries(CODEX_EVENTS.map((e) => [e, codexGroup(h, e)]));
    assert.deepEqual(h.json(HOOKS).hooks, { ...Object.fromEntries(CODEX_EVENTS.map((e) => [e, [mine[e]]])), SessionStart: [A, mine.SessionStart], Stop: [B, C, mine.Stop], PermissionRequest: [P] });
    assert.deepEqual(a.homes[0].added, CODEX_EVENTS);
    assert.match(a.next, /\/hooks/);
    assert.ok(fs.statSync(a.backup).isDirectory() && !exists(h.p(CONFIG)));
    assert.deepEqual(h.record().platforms["codex-hooks"], { [h.p(".codex")]: mine });
    const text = h.bytes(HOOKS);
    assert.deepEqual((await hooks(h, "codex")).homes[0].same, CODEX_EVENTS);
    assert.equal(h.bytes(HOOKS), text);
  },
  "a group the user added later keeps its place; an earlier install's groups are replaced in theirs": async (h) => {
    await hooked(h);
    withLater(h);
    await hooks(h, "codex");
    assert.deepEqual(h.json(HOOKS).hooks.Stop, [B, C, codexGroup(h, "Stop"), D]);
    const old = (e) => codexGroup(h, e, false),
      file = h.json(HOOKS),
      rec = h.record();
    for (const e of LIMITED) file.hooks[e] = file.hooks[e].map((g) => (g.hooks[0].command.startsWith("foreign") ? g : old(e)));
    rec.platforms["codex-hooks"] = { [h.p(".codex")]: Object.fromEntries(CODEX_EVENTS.map((e) => [e, old(e)])) };
    h.write(HOOKS, file);
    h.write(`${STATE}/setup.json`, rec);
    const [r] = (await hooks(h, "codex")).homes;
    assert.deepEqual([r.replaced, r.added], [LIMITED, []]);
    assert.deepEqual(
      [h.json(HOOKS).hooks.Stop, h.json(HOOKS).hooks.SessionStart],
      [
        [B, C, codexGroup(h, "Stop"), D],
        [A, codexGroup(h, "SessionStart")],
      ],
    );
  },
  "--remove takes only the recorded groups": async (h) => {
    await hooked(h);
    withLater(h);
    assert.deepEqual((await hooks(h, "codex", ["--remove"])).homes[0].removed, CODEX_EVENTS);
    assert.deepEqual(h.json(HOOKS).hooks, { SessionStart: [A], Stop: [B, C, D], PermissionRequest: [P] });
    assert.ok(!h.record().platforms?.["codex-hooks"]);
  },
  "a hooks.json that is no JSON: conflict, untouched": async (h) => {
    const file = h.write(HOOKS, "{not json");
    assert.deepEqual(paths((await hooks(h, "codex", [], { rc: 1 })).conflicts), [file]);
    assert.equal(h.bytes(HOOKS), "{not json");
  },
});

const AGY_EVENTS = ["SessionStart", "PreInvocation", "PreToolUse", "PostToolUse", "Stop"];
const T3 = ".t3/userdata/providers/antigravity/aaaa00000001",
  AGY_HOOKS = ".gemini/config/hooks.json",
  T3_HOOKS = `${T3}/config/hooks.json`;
const OTHER = { "other-hook": { SessionStart: [{ type: "command", command: "other-cmd" }] } };
const agyHooks = (h, more = {}) =>
  Object.fromEntries(
    AGY_EVENTS.map((e) => {
      const c = { ...command(h, e, "antigravity"), ...more };
      return [e, [e.endsWith("ToolUse") ? { matcher: "", hooks: [c] } : c]];
    }),
  );
const agyHooked = async (h) => {
  h.mkdir(`${T3}/config`);
  h.write(AGY_HOOKS, OTHER);
  return hooks(h, "antigravity");
};
const statuses = (r) => r.homes.map((x) => x.status);

cases("Antigravity hooks", {
  "no ~/.gemini: absent": async (h) => assert.deepEqual(await hooks(h, "antigravity"), { present: false }),
  "our key beside the user's, in ~/.gemini and each T3 instance, recorded; rerun changes no byte": async (h) => {
    const a = await agyHooked(h),
      mine = agyHooks(h);
    assert.deepEqual(statuses(a), ["added", "added"]);
    assert.ok(fs.statSync(a.backup).isDirectory());
    assert.deepEqual([h.json(AGY_HOOKS), h.json(T3_HOOKS)], [{ ...OTHER, [NAME]: mine }, { [NAME]: mine }]);
    assert.deepEqual(h.record().platforms["antigravity-hooks"], { [h.p(".gemini")]: mine, [h.p(T3)]: mine });
    const text = [h.bytes(AGY_HOOKS), h.bytes(T3_HOOKS)];
    assert.deepEqual(statuses(await hooks(h, "antigravity")), ["same", "same"]);
    assert.deepEqual([h.bytes(AGY_HOOKS), h.bytes(T3_HOOKS)], text);
  },
  "an earlier recorded definition is replaced; --remove takes only our key and a file it leaves empty": async (h) => {
    await agyHooked(h);
    const old = agyHooks(h, { timeout: 30 }),
      rec = h.record();
    rec.platforms["antigravity-hooks"][h.p(".gemini")] = old;
    h.write(AGY_HOOKS, { ...OTHER, [NAME]: old });
    h.write(`${STATE}/setup.json`, rec);
    assert.deepEqual(statuses(await hooks(h, "antigravity")), ["replaced", "same"]);
    assert.deepEqual(h.json(AGY_HOOKS), { ...OTHER, [NAME]: agyHooks(h) });
    assert.deepEqual(statuses(await hooks(h, "antigravity", ["--remove"])), ["removed", "removed"]);
    assert.deepEqual([h.json(AGY_HOOKS), exists(h.p(T3_HOOKS))], [OTHER, false]);
    assert.ok(!h.record().platforms?.["antigravity-hooks"]);
  },
  "no JSON, or our key not recorded by setup: conflicts, untouched": async (h) => {
    const files = [h.write(AGY_HOOKS, "{not json"), h.write(T3_HOOKS, { [NAME]: { SessionStart: [{ type: "command", command: "custom" }] } })],
      text = files.map(h.bytes);
    assert.deepEqual(paths((await hooks(h, "antigravity", [], { rc: 1 })).conflicts).sort(), [...files].sort());
    assert.deepEqual(files.map(h.bytes), text);
  },
});

// ---- Grok Build (T3 provider cursor): no rule files, ~/.cursor/hooks.json (version 1)

const GROK_CACHE = ".t3/caches/cursor.json",
  GROK_HOOKS = ".cursor/hooks.json",
  GROK_EVENTS = ["sessionStart", "beforeSubmitPrompt", "postToolUse", "stop"];
const grokEntry = (h, event, more = {}) => {
  const { command: cmd, timeout } = command(h, event, "grok");
  return { command: cmd, timeout, ...more };
};
const grokApply = applyOn("grok");

cases("Grok", {
  "no ~/.t3/caches/cursor.json: absent, nothing written": async (h) => {
    assert.deepEqual([await run(h, "grok", "compare"), await grokApply(h), await hooks(h, "grok")], [{ present: false }, { present: false }, { present: false }]);
    assert.deepEqual(h.tree(), {});
  },
  "import and skip record the choice without writing rule files": async (h) => {
    h.write(GROK_CACHE, "{}");
    const imp = await grokApply(h);
    assert.deepEqual(imp.written, []);
    assert.equal(h.record().platforms.grok.choice, "import");
    assert.equal((await run(h, "grok", "compare")).recorded.choice, "import");
    assert.equal((await grokApply(h, "skip")).rules, "declined");
    assert.equal(h.record().platforms.grok.choice, "skip");
    await run(h, "grok", "remove");
    assert.ok(!("platforms" in h.record()));
  },
  "hooks: version 1, bare handlers merged beside user's, recorded, replaced on update, removed cleanly": async (h) => {
    h.write(GROK_CACHE, "{}");
    const userEntry = { command: "echo mine", timeout: 10 };
    h.write(GROK_HOOKS, { version: 1, hooks: { sessionStart: [userEntry] } });
    const a = await hooks(h, "grok");
    assert.deepEqual(a.homes[0].added, GROK_EVENTS);
    const doc = h.json(GROK_HOOKS);
    assert.equal(doc.version, 1);
    assert.deepEqual(doc.hooks.sessionStart, [userEntry, grokEntry(h, "sessionStart")]);
    assert.deepEqual(doc.hooks.postToolUse, [grokEntry(h, "postToolUse")]);
    assert.deepEqual(h.record().platforms["grok-hooks"][h.p(".cursor")], Object.fromEntries(GROK_EVENTS.map((e) => [e, grokEntry(h, e)])));
    // Rerun is idempotent
    assert.deepEqual((await hooks(h, "grok")).homes[0].same, GROK_EVENTS);
    // Replace recorded older entry
    const oldStop = grokEntry(h, "stop", { timeout: 30 }),
      rec = h.record();
    rec.platforms["grok-hooks"][h.p(".cursor")].stop = oldStop;
    doc.hooks.stop = [oldStop];
    h.write(GROK_HOOKS, doc);
    h.write(`${STATE}/setup.json`, rec);
    assert.deepEqual((await hooks(h, "grok")).homes[0].replaced, ["stop"]);
    assert.deepEqual(h.json(GROK_HOOKS).hooks.stop, [grokEntry(h, "stop")]);
    // Remove takes only our entries and leaves the user's
    assert.deepEqual((await hooks(h, "grok", ["--remove"])).homes[0].removed, GROK_EVENTS);
    assert.deepEqual(h.json(GROK_HOOKS), { version: 1, hooks: { sessionStart: [userEntry] } });
    assert.ok(!h.record().platforms?.["grok-hooks"]);
  },
  "hooks: removing when only our hooks exist deletes hooks.json; non-v1 version is a conflict": async (h) => {
    h.write(GROK_CACHE, "{}");
    await hooks(h, "grok");
    assert.ok(exists(h.p(GROK_HOOKS)));
    await hooks(h, "grok", ["--remove"]);
    assert.ok(!exists(h.p(GROK_HOOKS)));
    const file = h.write(GROK_HOOKS, { version: 2, hooks: {} });
    assert.deepEqual(paths((await hooks(h, "grok", [], { rc: 1 })).conflicts), [file]);
  },
});

// ---- the personal store and Codex's right to write it

const STORE = `${STATE}/personal`,
  SECTION = "[sandbox_workspace_write]\n",
  TAIL = "network_access = true\n",
  ORIG = `model = "x"\n\n${SECTION}${TAIL}`;
const roots = (...dirs) => `model = "x"\n\n${SECTION}writable_roots = [${dirs.map((d) => `"${d}"`).join(", ")}]\n${TAIL}`;
const YES = ["--writable-root", "personal=yes"],
  NO = ["--writable-root", "personal=no"];
const dirsOf = (h) => ({ me: slash(h.p(STORE)), notes: slash(h.p(STATE, "state-notes")) }); // state-notes: a root an earlier setup granted
const recorded = (h, change) => {
  const rec = h.record();
  change(rec.platforms["codex-store-root"]);
  h.write(`${STATE}/setup.json`, rec);
};

cases("personal store", {
  "import creates and links it, a rerun writes nothing in it, remove takes only the link": async (h) => {
    h.mkdir(".claude");
    const link = h.p(`.claude/rules/${NAME}-personal`),
      apply = async () => (await h.run(["apply", "--choice", "import"])).personal;
    assert.deepEqual(await apply(), { store_created: true, linked: [link] });
    assert.deepEqual([h.names(link), h.bytes(path.join(link, "INDEX.md"))], [["INDEX.md"], PERSONAL_HEAD]);
    assert.ok(fs.statSync(h.p(STORE, "entries")).isDirectory());
    assert.equal(exists(h.p(STORE, ".git")), onPath("git"));
    h.write(`${STORE}/entries/who.md`, "---\nname: who\ndescription: the manager\ntype: user\n---\n\nfact\n");
    const before = h.tree(STORE);
    assert.deepEqual(await apply(), { store_created: false, linked: [] });
    assert.deepEqual((await h.run(["remove"])).personal_link, { removed: [link], kept: [] });
    assert.ok(!exists(link));
    assert.deepEqual(h.tree(STORE), before);
  },
  "a store the user made without index/: untouched, nothing linked": async (h) => {
    h.mkdir(".claude");
    h.write(`${STORE}/entries/x.md`, "mine\n");
    const before = h.tree(STORE);
    assert.deepEqual((await h.run(["apply", "--choice", "import"])).personal, { store_created: false, linked: [] });
    assert.deepEqual(h.tree(STORE), before);
  },
  "Codex writable root: yes adds it, rerun writes nothing, remove restores the bytes and keeps the store": async (h) => {
    const file = h.write(CONFIG, ORIG),
      { me } = dirsOf(h),
      wrote = { written: [file], conflicts: [] };
    assert.deepEqual((await codex(h, "import", YES)).writable_roots, wrote);
    assert.equal(h.bytes(CONFIG), roots(me));
    assert.ok(!exists(h.p(STATE, "state-notes")));
    assert.ok(h.bytes(OVERRIDE).endsWith(`\n\n${PERSONAL_HEAD}`));
    assert.deepEqual((await codex(h, "import", YES)).writable_roots.written, []);
    assert.deepEqual((await run(h, "codex", "remove")).writable_roots, wrote);
    assert.deepEqual([h.bytes(CONFIG), exists(h.p(STORE))], [ORIG, true]);
  },
  "Codex writable root: the user's own roots stay through yes and no": async (h) => {
    const { me, notes } = dirsOf(h),
      line = (...dirs) => `${SECTION}writable_roots = [${dirs.map((d) => `"${d}"`).join(", ")}]\n`;
    h.write(CONFIG, `${SECTION}writable_roots = ['C:/work', '${notes}']\n`);
    await codex(h, "import", YES);
    assert.equal(h.bytes(CONFIG), line("C:/work", notes, me));
    await codex(h, "import", NO);
    assert.equal(h.bytes(CONFIG), line("C:/work", notes));
  },
  "Codex writable root: a record without names is the store's": async (h) => {
    h.write(CONFIG, ORIG);
    await codex(h, "import", YES);
    recorded(h, (r) => {
      for (const e of Object.values(r)) delete e.added;
    });
    await codex(h, "import", NO);
    assert.equal(h.bytes(CONFIG), ORIG);
  },
  "Codex writable root: a multi-line list is a conflict that names the dir, untouched": async (h) => {
    const text = `${SECTION}writable_roots = [\n  'C:/work',\n]\n`,
      file = h.write(CONFIG, text);
    const { conflicts } = (await codex(h, "import", YES, { rc: 1 })).writable_roots;
    assert.deepEqual(paths(conflicts), [file]);
    assert.ok(conflicts[0].detail.includes(dirsOf(h).me));
    assert.equal(h.bytes(CONFIG), text);
  },
  "Codex writable root: a comment behind the table header or the list, CRLF, no final newline: the line is edited, the rest stays": async (h) => {
    const { me } = dirsOf(h),
      text = (list) => `[sandbox_workspace_write] # mine\r\nwritable_roots = ${list}\r\n\r\n[z]\r\nb = 1`;
    h.write(CONFIG, text("['C:/work',] # c"));
    await codex(h, "import", YES);
    assert.equal(h.bytes(CONFIG), text(`["C:/work", "${me}"]`));
  },
  "Codex writable root: the table written dotted or inline is a conflict, untouched": async (h) => {
    for (const text of ["sandbox_workspace_write.writable_roots = ['C:/work']\n", "sandbox_workspace_write = { writable_roots = ['C:/work'] }\n"]) {
      const file = h.write(CONFIG, text);
      assert.deepEqual(paths((await codex(h, "import", YES, { rc: 1 })).writable_roots.conflicts), [file]);
      assert.equal(h.bytes(CONFIG), text);
    }
  },
  "--writable-root: Codex only, known names only": async (h) => {
    for (const d of [".gemini", ".codex"]) h.mkdir(d);
    assert.match(await agy(h, "import", YES, { rc: 1 }), /--writable-root/);
    for (const name of ["other", "state-notes"]) assert.match(await codex(h, "import", ["--writable-root", `${name}=yes`], { rc: 1 }), /NAME=yes\|no/);
  },
});
