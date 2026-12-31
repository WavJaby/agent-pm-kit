// SPDX-License-Identifier: MIT
// setup: the rule set. backup, compare, apply, restore, remove on Claude homes; the rules link; rule modules and groups; kept and foreign files; sync; the own-rules scan and apply; the record's lock; the recorded answers; the shipped rules tree.
// Black-box through tests/tool.mjs on temp homes. Expected values are literals or worked out from the shipped files (setup_home.mjs), never a run of the tool.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { NAME } from "../../lib/paths.ts";
import { ANSWER_HOMES, openQuestions, questions } from "../../lib/setup-answers.ts";
import { canon } from "../../lib/setup-files.ts";
import { PLUGIN, PLUGIN_VERSION } from "../harness.mjs";
import { cases, CORE, dirLink, exists, fixtureModules, FRESH, FRESH_RULES, linkTarget, MANIFEST, MODULES, normal, NT, readRule, RULES, rulesSha, samePlace, sha, sharedOf, shippedRule, slash, STATE } from "../setup_home.mjs";

const IMPORT = ["apply", "--choice", "import"],
  SKIP = ["apply", "--choice", "skip"];
const on = (platform, [mode, ...rest]) => [mode, "--platform", platform, ...rest];
const LINK = `.claude/rules/${NAME}`;
const SHARED = `${STATE}/rules/shared`;
const md = (names) => names.map((n) => `${n}.md`).sort();
/** Installed rule files under <state>/rules, "shared/git.md". */
const installed = (h) =>
  Object.keys(h.tree(`${STATE}/rules`))
    .filter((n) => n.endsWith(".md"))
    .sort();
const statuses = (rows) => Object.fromEntries(rows.map((r) => [r.rule, r.status]));

// ---- one Claude home from backup to remove

const HOMES = {
  "an empty config dir": {
    files: {},
    compared: (rows) => assert.deepEqual([...new Set(rows.map((r) => r.status))], ["new"]),
  },
  // CRLF + BOM + own text: restore must give these bytes back
  "a CLAUDE.md that holds a kit rule": {
    files: { "CLAUDE.md": `\ufeff# Mine\r\n\r\nKeep this.\r\n\r\n${readRule("shared/git").replaceAll("\n", "\r\n")}`, "settings.json": '{\n  "permissions": {"deny": ["Bash(rm -rf /)"]}, "model": "x"\n}\n' },
    compared(rows) {
      const at = (rule, section) => rows.find((r) => r.rule === rule && r.section === section).status;
      assert.deepEqual([at("shared/git", "Git"), at("shared/roles", "Roles")], ["same", "new"]);
    },
    merged(_, now) {
      assert.equal(now.model, "x");
      assert.ok(now.permissions.deny.includes("Bash(rm -rf /)"));
    },
  },
  "a CLAUDE.md that contradicts a kit rule": {
    files: { "CLAUDE.md": "# Commits\n\n- Always add a Co-authored-by trailer naming the agent.\n", "settings.json": '{"attribution": {"commit": "Co-authored-by: bot", "pr": ""}}' },
    compared(rows) {
      const row = rows.find((r) => r.rule === "shared/commits" && r.section === "Commits");
      assert.deepEqual([row.status, row.module], ["differs", true]);
      assert.match(row.user_text, /Co-authored-by trailer naming/);
      assert.match(row.rule_text, /Never add/);
    },
    merged(s, now) {
      assert.deepEqual(s.conflicts, [{ path: "attribution.commit", current: "Co-authored-by: bot", snippet: "" }]);
      assert.equal(now.attribution.commit, "Co-authored-by: bot");
    },
    taken: "attribution.commit",
  },
};
const lifeCycle = (want) => async (h) => {
  const cfg = h.mkdir(".claude"),
    link = h.p(LINK),
    FILES = ["CLAUDE.md", "settings.json"];
  for (const [f, text] of Object.entries(want.files)) h.write(`.claude/${f}`, text);
  const now = () => Object.fromEntries(FILES.map((f) => [f, h.bytes(`.claude/${f}`)]));
  const mtimes = () => FILES.map((f) => fs.statSync(path.join(cfg, f), { throwIfNoEntry: false })?.mtimeMs);
  const orig = now(),
    settings = () => h.json(".claude/settings.json");
  const saved = (await h.run(["backup"])).trim();
  assert.ok(saved.startsWith(h.home) && fs.statSync(saved).isDirectory(), saved);
  want.compared(await h.run(["compare"]));

  const a = await h.run(IMPORT);
  assert.deepEqual([a.rules, a.linked, a.rules_sha], [FRESH_RULES, [link], rulesSha(FRESH)]);
  assert.equal(linkTarget(link), normal(h.p(SHARED)));
  if (NT) assert.match(spawnSync("cmd", ["/c", "dir", "/AL", path.dirname(link)], { encoding: "utf8" }).stdout, new RegExp(`<JUNCTION>\\s+${NAME} `)); // a symlink would need admin rights
  assert.deepEqual(h.names(LINK), md(sharedOf(FRESH_RULES)));
  assert.equal(now()["CLAUDE.md"], orig["CLAUDE.md"]);
  const rows = (await h.run(["compare"])).filter((r) => !r.module || FRESH.includes(r.rule.split("/")[1])); // a group member that was not chosen stays new
  assert.deepEqual([...new Set(rows.map((r) => r.status))], ["imported"]);
  const s = await h.run(["settings"]);
  want.merged?.(s, settings());

  const [files, times, tree] = [now(), mtimes(), h.tree()];
  assert.deepEqual((await h.run(IMPORT)).linked, []);
  const again = await h.run(["settings"]);
  assert.deepEqual([again.changed, again.added], [false, []]);
  assert.deepEqual([now(), mtimes(), h.tree()], [files, times, tree]); // a second run: no byte, no mtime, no link
  if (want.taken) {
    assert.equal((await h.run(["settings", "--take", want.taken])).taken.length, 1);
    assert.equal(settings().attribution.commit, "");
  }

  const skip = await h.run(SKIP);
  assert.deepEqual([skip.choice, skip.modules, exists(link), now()["CLAUDE.md"]], ["skip", FRESH, false, orig["CLAUDE.md"]]);
  await h.run(["apply", "--choice", "merge"], { rc: 2 });
  assert.deepEqual(installed(h), md(FRESH_RULES));
  await h.run(["restore", saved]);
  assert.deepEqual(now(), orig);
};
const removal = (want) => async (h) => {
  h.mkdir(".claude");
  for (const [f, text] of Object.entries(want.files)) h.write(`.claude/${f}`, text);
  const file = ".claude/settings.json",
    orig = h.bytes(file),
    claudeMd = h.bytes(".claude/CLAUDE.md");
  await h.run(IMPORT);
  await h.run(["settings"]);
  if (want.taken) await h.run(["settings", "--take", want.taken]);
  const r = await h.run(["remove"]);
  assert.deepEqual(r.rules_link, { removed: [h.p(LINK)], kept: [] });
  assert.ok(!exists(h.p(LINK)));
  assert.equal(h.bytes(".claude/CLAUDE.md"), claudeMd);
  assert.deepEqual(installed(h), md(FRESH_RULES)); // not deleted through the link
  assert.ok(r.settings.reverted.length);
  assert.deepEqual(r.settings.kept, []);
  if (orig === null)
    assert.ok(!exists(h.p(file))); // setup made it: gone again
  else assert.deepEqual(h.json(file), JSON.parse(orig));
  assert.ok(!("settings" in h.record()));
  assert.deepEqual((await h.run(["remove"])).settings, { reverted: [], kept: [] });
};

cases("one Claude home", {
  ...Object.fromEntries(Object.entries(HOMES).map(([name, want]) => [`${name}: backup, compare, import, settings, second run, skip, restore`, lifeCycle(want)])),
  ...Object.fromEntries(Object.entries(HOMES).map(([name, want]) => [`${name}: remove reverts the link and every setting`, removal(want)])),
  "remove: a value the user changed since stays": async (h) => {
    const file = ".claude/settings.json";
    h.mkdir(".claude");
    await h.run(["settings"]);
    const cur = h.json(file);
    cur.attribution.commit = "mine";
    h.write(file, cur);
    const { reverted, kept } = (await h.run(["remove"])).settings;
    assert.deepEqual([h.json(file), kept], [{ attribution: { commit: "mine", pr: "" } }, ["attribution"]]);
    assert.ok(reverted.length);
  },
  "the whole record of a skip": async (h) => {
    h.mkdir(".claude");
    await h.run(SKIP);
    assert.deepEqual(h.record(), { version: PLUGIN_VERSION, rules_sha: rulesSha(FRESH), choice: "skip", rules: "declined", modules: FRESH, offered: MODULES, installed: FRESH_RULES });
  },
});

// ---- the rules link <config>/rules/agent-pm-kit

const mirrored = (h) => {
  const dirs = [h.mkdir(".claude"), h.p(".claude-mirror")];
  h.write(".claude-mirror/.claude.json", "{}");
  h.write(`${STATE}/config-links.json`, { primary: dirs[0], mirrors: [dirs[1]], hardlinks: [], junctions: [] });
  return { mirror: ["--config-dir", dirs[1]], links: dirs.map((d) => path.join(d, "rules", NAME)) };
};
const linkConflict = (status, make) => async (h) => {
  h.mkdir(".claude");
  make(h);
  const before = h.tree(),
    at = { path: h.p(LINK), status };
  const [c] = (await h.run(IMPORT, { rc: 1 })).conflicts;
  assert.deepEqual({ path: c.path, status: c.status }, at);
  if (status === "foreign") for (const part of ["rules/shared/", "rules/pm/", "rules/worker/", "PMs and workers"]) assert.ok(c.detail.includes(part), c.detail);
  assert.deepEqual(h.tree(), before);
  assert.deepEqual((await h.run(["remove"])).rules_link, { removed: [], kept: [at] });
  assert.deepEqual(h.tree(), before);
};
cases("rules link", {
  "a real dir there: conflict, untouched by apply and remove": linkConflict("real", (h) => h.write(`${LINK}/mine.md`, "# my own rules\n")),
  "a link elsewhere: conflict with advice, untouched": linkConflict("foreign", (h) => dirLink(h.mkdir("elsewhere"), h.p(LINK))),
  "a broken link elsewhere: conflict, untouched": linkConflict("foreign", (h) => {
    dirLink(h.mkdir("elsewhere"), h.p(LINK));
    fs.rmdirSync(h.p("elsewhere"));
  }),
  "our link whose target is gone: repaired": async (h) => {
    dirLink(h.mkdir(SHARED), h.p(LINK));
    fs.rmdirSync(h.p(SHARED));
    assert.ok(!fs.existsSync(h.p(LINK)) && exists(h.p(LINK)));
    assert.ok(!(await h.run(IMPORT)).conflicts);
    assert.equal(linkTarget(h.p(LINK)), normal(h.p(SHARED)));
    assert.ok(h.names(LINK).includes("git.md"));
  },
  "a config-links group: import from the mirror links every dir, remove takes every link": async (h) => {
    const { mirror, links } = mirrored(h);
    assert.deepEqual((await h.run([...IMPORT, ...mirror])).linked.sort(), [...links].sort());
    for (const l of links) assert.ok(fs.existsSync(path.join(l, "git.md")), l);
    assert.deepEqual((await h.run(["remove"])).rules_link.removed.sort(), [...links].sort());
    assert.deepEqual(links.map(exists), [false, false]);
  },
  "a config-links group: skip takes every link": async (h) => {
    const { mirror, links } = mirrored(h);
    await h.run([...IMPORT, ...mirror]);
    assert.equal((await h.run([...SKIP, ...mirror])).choice, "skip");
    assert.deepEqual(links.map(exists), [false, false]);
  },
  "the second link cannot be made: the first goes again": async (h) => {
    const { mirror, links } = mirrored(h);
    await h.run([...IMPORT, ...mirror]);
    for (const l of links) for (const f of [l, `${l}-personal`]) fs.rmSync(f); // the links only
    fs.rmdirSync(h.p(".claude-mirror/rules"));
    h.write(".claude-mirror/rules", "not a dir\n");
    const tree = () => h.tree(".", { skip: [`${STATE}/setup.json`] }),
      before = tree();
    assert.match(await h.run(IMPORT, { rc: 1 }), /put back/);
    assert.deepEqual(tree(), before);
  },
});

// ---- rule modules and groups, on a fixture manifest

const ENTRY = { question: "Keep it tidy?", example: "tidy", binds: "all", settings_keys: [] };
const TIDY = "# Tidy\n\n- keep it tidy\n",
  TIDIER = "# Tidy\n\n- keep it tidier\n",
  LOUD = "# Loud\n\n- say it loud\n";
const TWO = [
  { tidy: ENTRY, loud: { ...ENTRY, binds: "pm" } },
  { tidy: TIDY, loud: LOUD },
]; // tidy -> shared/, loud -> pm/: never global
const CORE_SHARED = sharedOf(CORE);
const AGY_RULES = ".gemini/config/rules",
  agyNames = (rules) => rules.map((n) => `${NAME}-${n}.md`).sort();
const brokenManifest = (entries, files, want) => async (h) => {
  h.mkdir(".claude");
  h.write("fixture-mods/modules.json", entries);
  for (const n of files) h.write(`fixture-mods/modules/${n}.md`, "# X\n\n- x\n");
  const before = h.tree();
  for (const args of [["compare"], IMPORT]) assert.ok((await h.run([...args, "--fake-modules", h.p("fixture-mods")], { rc: 1 })).includes(want), args.join(" "));
  assert.deepEqual(h.tree(), before);
};
const BROKEN = {
  "a core rule's name": [{ git: ENTRY }, ["git"], "a core rule of its audience dir has this name"],
  "no module file": [{ ghost: ENTRY }, [], "module 'ghost': no "],
  "fields missing": [{ x: { question: "q" } }, ["x"], "fields example, binds, settings_keys missing"],
  "an unknown binds": [{ x: { ...ENTRY, binds: "everyone" } }, ["x"], "binds 'everyone' not one of pm, workers, all"],
  "not an object": [[], [], "not an object"],
};
const MEMBER = { group: "cs", question: "Which?", example: "e", binds: "pm", settings_keys: [] };
const GROUPED = { tidy: { ...ENTRY, binds: "pm" }, "cs-auto": { ...MEMBER, label: "Auto", default: true }, "cs-built": { ...MEMBER, label: "Built-in" } };
const grouped = (auto, built) => ({ ...GROUPED, "cs-auto": { ...GROUPED["cs-auto"], ...auto }, "cs-built": { ...GROUPED["cs-built"], ...built } });
const BROKEN_GROUPS = {
  "two defaults": [grouped({}, { default: true }), "group 'cs': 2 members with default true"],
  "no default": [grouped({ default: undefined }, {}), "group 'cs': 0 members with default true"],
  "different questions": [grouped({}, { question: "Other?" }), "group 'cs': members with different questions"],
  "a member without a label": [grouped({}, { label: undefined }), "group 'cs': members without a label: cs-built"],
  "a default without a group": [{ tidy: { ...ENTRY, default: true } }, "module 'tidy': default without group"],
};
/** [record, the modules it counts, the modules whose settings keys are merged]. Each fixture module owns one snippet key, so "skipped" names the modules that are off. */
const COUNTED = {
  "no record: the fresh-install default": [{}, ["tidy", "cs-auto"]],
  "a group never offered: its default member": [{ choice: "import", modules: ["tidy"], offered: ["tidy"] }, ["tidy", "cs-auto"]],
  "a group offered, no member chosen: none": [{ choice: "import", modules: ["tidy"], offered: ["tidy", "cs-built"] }, ["tidy"]],
  "the chosen member only": [{ choice: "import", modules: ["cs-built"], offered: ["tidy", "cs-auto", "cs-built"] }, ["cs-built"]],
  "rules declined": [{ choice: "skip", rules: "declined", modules: [], offered: ["tidy", "cs-auto", "cs-built"] }, []],
};
const OWNED = { tidy: "permissions", "cs-auto": "attribution", "cs-built": "statusLine" };

cases("rule modules", {
  "compare: a module's rows; --modules only with apply; an unknown name refused": async (h) => {
    const fake = fixtureModules(h, ...TWO);
    h.write(".claude/CLAUDE.md", "# Mine\n\n## Tidy\n\n- keep it tidy\n");
    assert.match(await h.run(["compare", "--modules", "tidy", ...fake], { rc: 2 }), /--modules goes with apply/);
    const rows = Object.fromEntries((await h.run(["compare", ...fake])).map((r) => [r.rule, r]));
    assert.deepEqual([rows["shared/tidy"].module, rows["shared/tidy"].status, rows["pm/loud"].status, "module" in rows["shared/git"]], [true, "same", "new", false]);
    const before = h.tree();
    assert.match(await h.run([...IMPORT, "--modules", "tidy,nope", ...fake], { rc: 1 }), /unknown module\(s\): nope; known: tidy, loud/);
    assert.deepEqual(h.tree(), before);
  },
  "the chosen set: files, record in manifest order, sha; narrowed; kept when --modules is omitted": async (h) => {
    const fake = fixtureModules(h, ...TWO),
      mods = h.p("fixture-mods"),
      both = [...CORE, "shared/tidy", "pm/loud"];
    h.mkdir(".claude");
    const a = await h.run([...IMPORT, "--modules", "loud,tidy", ...fake]);
    assert.deepEqual(installed(h), md(both));
    assert.deepEqual(h.names(LINK), md([...CORE_SHARED, "tidy"]));
    assert.equal(h.bytes(`${LINK}/tidy.md`), TIDY);
    assert.deepEqual([a.modules, h.record().modules, h.record().rules, h.record().rules_sha], [["tidy", "loud"], ["tidy", "loud"], both, rulesSha(["tidy", "loud"], mods)]);
    const cmp = statuses(await h.run(["compare", ...fake]));
    assert.deepEqual([cmp["shared/tidy"], cmp["pm/loud"]], ["imported", "imported"]);

    await h.run([...IMPORT, "--modules", "tidy", ...fake]);
    assert.deepEqual(installed(h), md([...CORE, "shared/tidy"]));
    const { rules_sha } = h.record();
    h.write("fixture-mods/modules/loud.md", "# Loud\n\n- say it louder\n");
    await h.run([...IMPORT, ...fake]);
    assert.deepEqual([h.record().modules, h.record().rules_sha], [["tidy"], rules_sha]); // an unchosen module's text is not in the sha
    assert.equal(rules_sha, rulesSha(["tidy"], mods));
  },
  "Antigravity and Codex install the same set; an unchosen module's file goes": async (h) => {
    const fake = fixtureModules(h, ...TWO);
    for (const d of [".claude", ".gemini", ".codex"]) h.mkdir(d);
    await h.run([...IMPORT, "--modules", "tidy", ...fake]);
    await h.run([...on("antigravity", IMPORT), ...fake]);
    assert.deepEqual(h.names(AGY_RULES), agyNames([...CORE_SHARED, "tidy", "personal"]));
    assert.equal(h.bytes(`${AGY_RULES}/${NAME}-tidy.md`), `---\ntrigger: always_on\n---\n\n@[tidy](${slash(h.p(SHARED, "tidy.md"))})\n`);
    await h.run([...on("codex", IMPORT), ...fake]);
    assert.ok(h.bytes(".codex/AGENTS.override.md").endsWith(`\n\n${TIDY}\n${h.bytes(`${STATE}/personal/index/INDEX.md`)}`));
    const s = await h.run([...SKIP, "--modules", "", ...fake]);
    assert.deepEqual([s.rules, s.modules, exists(h.p(SHARED, "tidy.md"))], ["declined", [], false]);
    await h.run([...on("antigravity", IMPORT), ...fake]);
    assert.deepEqual(h.names(AGY_RULES), agyNames([...CORE_SHARED, "personal"]));
  },
  ...Object.fromEntries(Object.entries(BROKEN).map(([name, args]) => [`a broken manifest, ${name}: refused, nothing written`, brokenManifest(...args)])),
});

cases("rule groups", {
  ...Object.fromEntries(Object.entries(BROKEN_GROUPS).map(([name, [entries, want]]) => [`a broken group, ${name}: refused, nothing written`, brokenManifest(entries, Object.keys(entries), want)])),
  "two members of one group are refused, one is recorded in manifest order": async (h) => {
    const fake = fixtureModules(h, GROUPED);
    h.mkdir(".claude");
    assert.match(await h.run([...IMPORT, "--modules", "cs-auto,cs-built", ...fake], { rc: 1 }), /group 'cs': two members chosen/);
    assert.deepEqual((await h.run([...IMPORT, "--modules", "cs-built,tidy", ...fake])).modules, ["tidy", "cs-built"]);
  },
  ...Object.fromEntries(
    Object.entries(COUNTED).map(([name, [record, counted]]) => [
      `which modules a record counts, ${name}`,
      async (h) => {
        const fake = fixtureModules(h, Object.fromEntries(Object.entries(GROUPED).map(([n, e]) => [n, { ...e, settings_keys: [OWNED[n]] }])));
        h.mkdir(".claude");
        h.write(`${STATE}/setup.json`, Object.keys(record).length ? { ...record, installed: CORE } : record);
        const skipped = ((await h.run(["settings", ...fake])).skipped ?? []).map((s) => s.module).sort();
        assert.deepEqual(
          skipped,
          Object.keys(OWNED)
            .filter((n) => !counted.includes(n))
            .sort(),
        );
        assert.deepEqual((await h.run([...SKIP, ...fake])).modules, counted);
      },
    ]),
  ),
  "sync: a group the record never offered installs its default member, the answers stay": async (h) => {
    fixtureModules(h, { tidy: GROUPED.tidy });
    h.mkdir(".claude");
    await h.run([...IMPORT, "--modules", "tidy", "--fake-modules", h.p("fixture-mods")]);
    const s = await h.run(["sync", ...fixtureModules(h, GROUPED)]);
    assert.ok(s.written.includes("pm/cs-auto"));
    const names = (all) => all.filter((n) => n.includes("cs-"));
    assert.deepEqual([names(h.record().installed), names(installed(h))], [["pm/cs-auto"], ["pm/cs-auto.md"]]);
    assert.deepEqual([h.record().offered, h.record().modules], [["tidy"], ["tidy"]]);
  },
});

// ---- the person's own files under <state>/rules

const MINE = "# Git\n\n- my own git line\n",
  KEEP_GIT = ["--keep", "shared/git"];
const GIT = `${SHARED}/git.md`,
  EXECUTION = `${SHARED}/execution.md`,
  OVERRIDE = ".codex/AGENTS.override.md";
/** A home with every platform and the shipped set imported on Claude. */
const everywhere = async (h) => {
  for (const d of [".claude", ".gemini", ".codex"]) h.mkdir(d);
  await h.run(IMPORT);
};
const keptRows = async (h) => [...new Set((await h.run(["compare"])).filter((r) => r.kept).map((r) => r.rule))];
/** [args, whether they install the rule set]: a platform's skip writes no rule file. */
const APPLIES = [
  [IMPORT, true],
  [SKIP, true],
  [on("codex", IMPORT), true],
  [on("antigravity", IMPORT), true],
  [on("antigravity", SKIP), false],
];

cases("kept and foreign files", {
  "--keep: only with apply; a name outside the set refused by every platform's apply, nothing written": async (h) => {
    await everywhere(h);
    h.write(GIT, MINE);
    const before = h.tree();
    for (const args of [IMPORT, on("codex", IMPORT), on("antigravity", SKIP)]) assert.match(await h.run([...args, "--keep", "shared/git,nope"], { rc: 1 }), /--keep: not in the installed rule set: nope/);
    assert.match(await h.run(["compare", ...KEEP_GIT], { rc: 2 }), /--keep goes with apply/);
    assert.deepEqual(h.tree(), before);
  },
  'a kept file survives every later apply and reaches the Codex override; "" brings the shipped text back': async (h) => {
    await everywhere(h);
    h.write(GIT, MINE);
    assert.deepEqual((await h.run([...IMPORT, "--keep", "shared/git.md"])).keep, ["shared/git"]);
    assert.deepEqual(await keptRows(h), ["shared/git"]);
    for (const [args, installs] of APPLIES) {
      h.write(EXECUTION, "# stale\n");
      await h.run(args);
      assert.deepEqual([h.bytes(GIT), h.bytes(EXECUTION), h.record().keep], [MINE, installs ? shippedRule("shared/execution") : "# stale\n", ["shared/git"]], args.join(" "));
    }
    assert.match(h.bytes(OVERRIDE), /- my own git line/);
    await h.run([...IMPORT, "--keep", ""]);
    assert.deepEqual([h.bytes(GIT), "keep" in h.record(), await keptRows(h)], [shippedRule("shared/git"), false, []]);
  },
  "a kept file over Antigravity's per-file cap is refused": async (h) => {
    await everywhere(h);
    h.write(GIT, `# Git\n\n${"x".repeat(24000)}\n`);
    await h.run([...IMPORT, ...KEEP_GIT]);
    assert.match(await h.run(on("antigravity", IMPORT), { rc: 1 }), /per-file cap.*git\.md \(/s);
  },
  "--keep through a platform's apply is recorded; a kept file that is missing is installed": async (h) => {
    await everywhere(h);
    fs.rmSync(h.p(GIT));
    await h.run([...on("codex", IMPORT), ...KEEP_GIT]);
    assert.deepEqual([h.bytes(GIT), h.record().keep], [shippedRule("shared/git"), ["shared/git"]]);
  },
  "a module that leaves the set takes its kept file and its record along": async (h) => {
    await everywhere(h);
    await h.run([...IMPORT, "--keep", `shared/${FRESH[0]}`]);
    await h.run([...IMPORT, "--modules", ""]);
    assert.deepEqual([exists(h.p(SHARED, `${FRESH[0]}.md`)), "keep" in h.record()], [false, false]);
  },
  ...Object.fromEntries(
    [IMPORT, on("codex", IMPORT), on("antigravity", IMPORT)].map((args) => [
      `${args.join(" ")}: a file setup never installed stays, a recorded one no longer in the set goes`,
      async (h) => {
        await everywhere(h);
        const mine = h.write(`${SHARED}/mine.md`, "# Mine\n"),
          olden = h.write(`${SHARED}/olden.md`, "# Olden\n");
        h.write(`${STATE}/setup.json`, { ...h.record(), installed: [...h.record().installed, "shared/olden"] });
        await h.run(args);
        assert.deepEqual([h.bytes(mine), exists(olden)], ["# Mine\n", false]);
        assert.deepEqual(
          (await h.run(["compare"])).filter((r) => r.status === "foreign"),
          [{ rule: "shared/mine", status: "foreign", path: mine }],
        );
      },
    ]),
  ),
  "a module no longer chosen goes, the user's file beside it stays": async (h) => {
    await everywhere(h);
    const mine = h.write(`${SHARED}/mine.md`, "# Mine\n"),
      last = FRESH.at(-1);
    assert.ok(exists(h.p(SHARED, `${last}.md`)));
    await h.run([...IMPORT, "--modules", FRESH.slice(0, -1).join(",")]);
    assert.deepEqual([exists(h.p(SHARED, `${last}.md`)), exists(mine)], [false, true]);
  },
  "the user's file under a kit name: every apply refuses naming it, --keep takes it": async (h) => {
    await everywhere(h);
    h.write(`${STATE}/setup.json`, { ...h.record(), installed: h.record().installed.filter((n) => n !== "shared/execution") });
    h.write(EXECUTION, "# Theirs\n");
    const before = h.tree();
    for (const args of [IMPORT, on("antigravity", IMPORT)]) assert.match(await h.run(args, { rc: 1 }), /shared\/execution/);
    assert.deepEqual(h.tree(), before);
    assert.deepEqual((await h.run([...IMPORT, "--keep", "shared/execution"])).keep, ["shared/execution"]);
    assert.equal(h.bytes(EXECUTION), "# Theirs\n");
  },
});

// ---- sync: the installed copies follow the plugin

cases("sync", {
  "before setup: nothing": async (h) => {
    assert.deepEqual(await h.run(["sync", ...fixtureModules(h, { tidy: ENTRY })]), { written: [], codex: [], recorded: false });
    assert.ok(!exists(h.p(STATE)));
  },
  "changed texts reach the copies and the Codex override, a kept file stays; the sha is recorded only for an unchanged, imported set": async (h) => {
    const fake = fixtureModules(h, { tidy: ENTRY }, { tidy: TIDY }),
      mods = h.p("fixture-mods");
    const sync = () => h.run(["sync", ...fake]),
      tidy = (text) => h.write("fixture-mods/modules/tidy.md", text);
    for (const d of [".claude", ".codex"]) h.mkdir(d);
    await h.run([...IMPORT, "--modules", "tidy", ...KEEP_GIT, ...fake]);
    await h.run([...on("codex", IMPORT), ...fake]);
    const old = rulesSha(["tidy"], mods),
      shas = () => [h.record().rules_sha, h.record().platforms.codex.rules_sha];
    assert.deepEqual(h.record().offered, ["tidy"]);
    assert.deepEqual(await sync(), { written: [], codex: [], recorded: true });
    assert.deepEqual(shas(), [old, old]);

    h.write(GIT, MINE);
    h.write(EXECUTION, "# stale\n");
    tidy(TIDIER);
    const s = await sync(),
      now = rulesSha(["tidy"], mods);
    assert.deepEqual([s.written.sort(), s.codex, s.recorded], [["shared/execution", "shared/tidy"], [h.p(OVERRIDE)], true]);
    assert.deepEqual([h.bytes(`${SHARED}/tidy.md`), h.bytes(GIT), h.bytes(EXECUTION)], [TIDIER, MINE, shippedRule("shared/execution")]);
    assert.match(h.bytes(OVERRIDE), /- my own git line[^]*- keep it tidier/);
    assert.notEqual(now, old);
    assert.deepEqual(shas(), [now, now]);

    await h.run([...SKIP, ...fake]); // declined on Claude: its sha stays, so the nudge asks again
    tidy(TIDY);
    assert.deepEqual((await sync()).written, ["shared/tidy"]);
    assert.deepEqual(shas(), [now, old]);

    const before = h.record(); // a new module in the manifest: texts synced, every sha kept
    fixtureModules(h, { tidy: ENTRY, loud: ENTRY }, { tidy: TIDIER });
    const more = await sync();
    assert.deepEqual([more.written, more.recorded, exists(h.p(SHARED, "loud.md"))], [["shared/tidy"], false, false]);
    delete before.platforms.codex.homes; // follows the regenerated override
    const after = h.record();
    delete after.platforms.codex.homes;
    assert.deepEqual(after, before);
  },
  "a new module whose file is the user's: left alone, not recorded, listed as shadowed until the bytes are the shipped ones": async (h) => {
    const fake = fixtureModules(h, { tidy: ENTRY });
    h.mkdir(".claude");
    await h.run([...IMPORT, "--modules", "tidy", ...fake]);
    const theirs = h.write(`${SHARED}/loud.md`, "# Mine loud\n");
    fixtureModules(h, { tidy: ENTRY, loud: { ...ENTRY, question: "Loud?", group: "volume", label: "loud", default: true } }, { loud: LOUD });
    assert.ok(!(await h.run(["sync", ...fake])).written.includes("shared/loud"));
    assert.deepEqual([h.bytes(theirs), h.record().installed.includes("shared/loud")], ["# Mine loud\n", false]);
    const shadowed = async () => (await h.run(["compare", ...fake])).filter((r) => r.status === "shadowed").map((r) => [r.rule, r.path]);
    assert.deepEqual(await shadowed(), [["shared/loud", theirs]]);
    h.write(theirs, LOUD);
    assert.deepEqual(await shadowed(), []);
  },
  "the user's own shared file reaches Antigravity and Codex, and leaves with it": async (h) => {
    await everywhere(h);
    await h.run(on("codex", IMPORT));
    await h.run(on("antigravity", IMPORT));
    const own = h.write(`${SHARED}/mine.md`, "# Mine rule\n\n- my own shared line\n"),
      agy = h.p(AGY_RULES, `${NAME}-mine.md`);
    await h.run(["sync"]);
    assert.equal(h.bytes(agy), `---\ntrigger: always_on\n---\n\n@[mine](${slash(own)})\n`);
    assert.match(h.bytes(OVERRIDE), /# Mine rule\n\n- my own shared line/);
    fs.rmSync(own);
    await h.run(["sync"]);
    assert.ok(!exists(agy));
    assert.doesNotMatch(h.bytes(OVERRIDE), /my own shared line/);
  },
  "write preconditions: copyRules keeps non-audience installed entries; syncRules and platform deliver skip without recording": async (h) => {
    await everywhere(h);
    await h.run(on("codex", IMPORT));
    await h.run(on("antigravity", IMPORT));
    const other = h.write(`${STATE}/rules/other/flat-old.md`, "# Flat\n");
    h.write(`${STATE}/setup.json`, { ...h.record(), installed: [...h.record().installed, "other/flat-old"] });
    const beforeSync = h.tree();
    assert.deepEqual(await h.run(["sync"]), { written: [], codex: [], recorded: false });
    assert.deepEqual(h.tree(), beforeSync);
    await h.run(IMPORT);
    assert.equal(h.bytes(other), "# Flat\n");
    assert.ok(!h.record().installed.includes("other/flat-old"));

    await h.run([...IMPORT, "--keep", "shared/git"]);
    const ovrBefore = h.bytes(OVERRIDE),
      agyFile = h.p(AGY_RULES, `${NAME}-git.md`),
      agyBefore = h.bytes(agyFile),
      gitPath = h.p(GIT),
      gitBytes = fs.readFileSync(gitPath),
      recBefore = h.record();
    fs.rmSync(gitPath);
    fs.rmSync(agyFile);
    h.write(OVERRIDE, `${ovrBefore}<!-- stale -->\n`);
    const staleOvr = h.bytes(OVERRIDE);
    assert.deepEqual(await h.run(["sync"]), { written: [], codex: [], recorded: true });
    assert.deepEqual([exists(agyFile), h.bytes(OVERRIDE)], [false, staleOvr]);
    assert.deepEqual(h.record().platforms, recBefore.platforms);

    fs.writeFileSync(gitPath, gitBytes);
    await h.run(["sync"]);
    assert.deepEqual([h.bytes(agyFile), h.bytes(OVERRIDE)], [agyBefore, ovrBefore]);
  },
});

// ---- own-rules scan

cases("own-rules scan", {
  "one row per section of the user's files: twins, rivals, signals, recorded answers; nothing written": async (h) => {
    const claude = h.write(".claude/CLAUDE.md", "# Shell\n\n- use pwsh for scripts and bash for pipes\n");
    h.write(".claude-b/.claude.json", "{}");
    const twin = h.p(".claude-b/CLAUDE.md");
    fs.linkSync(claude, twin);
    const mine = h.write(".claude/rules/mine.md", `Intro for Haiku.\n\n# Tools\n\n- patch with apply_patch, never \`Read\` ~/.gemini/GEMINI.md\n${readRule("shared/git")}`);
    const codex = h.write(".codex/AGENTS.md", "# Shell\n\n- use pwsh for scripts\n  and bash for pipes\n"); // the same text, wrapped
    const gemini = h.write(".gemini/AGENTS.md", "# Shell\n\n- use bash\n");
    for (const args of [IMPORT, on("codex", IMPORT), on("antigravity", IMPORT)]) await h.run(args);
    assert.ok(exists(h.p(OVERRIDE)) && h.names(AGY_RULES).length); // kit files the scan must leave out
    const key = (platform, file, title) => `${platform}:${normal(file)}#${title}`;
    const [ca, cx, ag] = [key("claude", claude, "shell"), key("codex", codex, "shell"), key("antigravity", gemini, "shell")];
    const [intro, tools, git] = ["", "tools", "git"].map((t) => key("claude", mine, t));
    const scan = async () => Object.fromEntries((await h.run(["own-rules", "scan"])).map((r) => [r.key, r]));
    const before = h.tree(),
      rows = await scan();
    assert.deepEqual(h.tree(), before);
    assert.deepEqual(Object.keys(rows).sort(), [ca, cx, ag, intro, tools, git].sort());
    const same = sha("use pwsh for scripts and bash for pipes");
    assert.deepEqual([rows[ca].sha, rows[cx].sha], [same, same]);
    assert.deepEqual(rows[ca].paths, [claude, twin]);
    assert.deepEqual([rows[ca].twins, rows[ca].rivals, rows[ag].twins, rows[ag].rivals.sort()], [[cx], [ag], [], [ca, cx].sort()]);
    assert.deepEqual([rows[ca].text, rows[ca].signals, rows[ca].state, rows[ca].recorded], ["# Shell\n\n- use pwsh for scripts and bash for pipes", [], "new", null]);
    assert.deepEqual(
      rows[tools].signals,
      [
        ["antigravity", ".gemini"],
        ["antigravity", "GEMINI.md"],
        ["codex", "apply_patch"],
      ].map(([platform, name]) => ({ kind: "platform", platform, name })),
    );
    assert.deepEqual(rows[intro].signals, [{ kind: "model", name: "haiku" }]);
    assert.deepEqual(
      rows[git].signals.filter((s) => s.kind === "kit").map((s) => s.rule),
      ["shared/git"],
    ); // pm/git has the same heading

    h.write(`${STATE}/setup.json`, { ...h.record(), own_rules: { [ca]: { sha: same, answer: "shared" }, [cx]: { sha: "stale", answer: "platform" } } });
    const later = await scan();
    assert.deepEqual(
      [ca, cx, ag].map((k) => [later[k].state, later[k].recorded]),
      [
        ["answered", "shared"],
        ["changed", "platform"],
        ["new", null],
      ],
    );
  },
});

// ---- own-rules apply

const OWN = [".claude/CLAUDE.md", ".codex/AGENTS.md", ".gemini/AGENTS.md"];
/** Two Claude dirs on one hard-linked CLAUDE.md (CRLF, BOM), Codex and Antigravity, every platform imported. */
async function ownHome(h, texts = ["\ufeff# Shell\r\n\r\n- use pwsh\r\n\r\n# Tone\r\n\r\n- short\r\n", "# Shell\n\n- use\n  pwsh\n", "# Shell\n\n- use bash\n"]) {
  OWN.forEach((f, i) => h.write(f, texts[i]));
  h.write(".claude-b/.claude.json", "{}");
  fs.linkSync(h.p(OWN[0]), h.p(".claude-b/CLAUDE.md"));
  h.write(`${STATE}/config-links.json`, { primary: h.p(".claude"), mirrors: [h.p(".claude-b")] });
  for (const args of [IMPORT, on("codex", IMPORT), on("antigravity", IMPORT)]) await h.run(args);
}
const ownKey = (h, i, title) => `${["claude", "codex", "antigravity"][i]}:${normal(h.p(OWN[i]))}#${title}`;
/** answers: {key: {answer, slug?, from?, sha?}}; the scan's sha unless given. */
async function ownApply(h, answers, args = ["--write"], opts = {}) {
  const shas = Object.fromEntries((await h.run(["own-rules", "scan"])).map((r) => [r.key, r.sha]));
  h.write("answers.json", Object.fromEntries(Object.entries(answers).map(([k, a]) => [k, { sha: shas[k] ?? "none", ...a }])));
  return h.run(["own-rules", "apply", "--answers", h.p("answers.json"), ...args], opts);
}
const recorded = (h) => Object.fromEntries(Object.entries(h.record().own_rules).map(([k, r]) => [k, r.answer]));
const AGY_SHELL = `${AGY_RULES}/${NAME}-shell.md`;

cases("own-rules apply", {
  "a hard-linked file is known by the name asked for, whichever was opened last": async (h) => {
    h.write("a/CLAUDE.md", "x\n");
    h.write("b/other", "");
    const [a, b] = ["a/CLAUDE.md", "b/CLAUDE.md"].map((f) => h.p(f));
    fs.linkSync(a, b);
    for (const opened of [a, b, a]) {
      fs.readFileSync(opened);
      assert.deepEqual(
        [a, b].map((f) => slash(canon(f)).slice(-12)),
        ["a/CLAUDE.md", "b/CLAUDE.md"].map((f) => (NT ? `/${f.toLowerCase()}` : `/${f}`)),
      );
    }
  },
  "a section moves to shared/ and reaches every platform; only answered ones are cut; the hard link stays; restore and sync undo it": async (h) => {
    await ownHome(h);
    const [ca, cx, ag, tone] = [ownKey(h, 0, "shell"), ownKey(h, 1, "shell"), ownKey(h, 2, "shell"), ownKey(h, 0, "tone")];
    const answers = { [ca]: { answer: "shared", slug: "shell" }, [cx]: { answer: "shared", slug: "shell" }, [tone]: { answer: "model" } };
    const orig = OWN.map((f) => h.bytes(f));
    h.write("answers.json", "{}");
    const before = h.tree(".", { skip: ["answers.json"] }),
      dry = await ownApply(h, answers, []);
    assert.deepEqual(h.tree(".", { skip: ["answers.json"] }), before);
    assert.deepEqual([dry.written, dry.moves[0].to, dry.moves[0].also_in, dry.stay], [false, h.p(SHARED, "shell.md"), [ag], [{ key: tone, answer: "model" }]]);

    const out = await ownApply(h, answers);
    assert.ok(out.written && out.agy_bytes > 0);
    assert.equal(h.bytes(`${SHARED}/shell.md`), "# Shell\n\n- use pwsh\n");
    assert.deepEqual(
      OWN.map((f) => h.bytes(f)),
      ["\ufeff# Tone\r\n\r\n- short\r\n", "", orig[2]],
    ); // Codex's file is left empty, not deleted
    assert.ok(samePlace(h.p(OWN[0]), h.p(".claude-b/CLAUDE.md")));
    assert.match(h.bytes(OVERRIDE), /# Shell\n\n- use pwsh\n/);
    assert.match(h.bytes(AGY_SHELL), /@\[shell\]/);
    assert.deepEqual((await h.run(["sync"])).codex, []); // the record knows the inputs of the override just written
    assert.deepEqual(recorded(h), { [tone]: "model" });
    await h.run(IMPORT);
    assert.deepEqual(recorded(h), { [tone]: "model" }); // a rules choice keeps the answers

    await h.run(["restore", out.backup]);
    await h.run(["sync"]);
    assert.deepEqual(
      OWN.map((f) => h.bytes(f)),
      orig,
    );
    assert.ok(samePlace(h.p(OWN[0]), h.p(".claude-b/CLAUDE.md")));
    assert.ok(!exists(h.p(SHARED, "shell.md")) && !exists(h.p(AGY_SHELL)));
  },
  "a contradiction settled with from: the winner's text moves, both sections go": async (h) => {
    await ownHome(h);
    const [ca, cx, ag] = [0, 1, 2].map((i) => ownKey(h, i, "shell"));
    await ownApply(h, { [ag]: { answer: "shared", slug: "shell" }, [ca]: { answer: "shared", from: ag }, [cx]: { answer: "contradicts" } });
    assert.equal(h.bytes(`${SHARED}/shell.md`), "# Shell\n\n- use bash\n");
    assert.deepEqual([h.bytes(OWN[1]), h.bytes(OWN[2])], ["# Shell\n\n- use\n  pwsh\n", ""]);
    assert.doesNotMatch(h.bytes(OWN[0]), /Shell/);
    assert.deepEqual(recorded(h), { [cx]: "contradicts" });
  },
  "answers that stay only write the record; a cut renumbers equal titles; sections of one slug keep file order; a heading in a fence is text": async (h) => {
    const fence = "# A\n\n~~~\n# no heading\n```\n~~~\n\n";
    await ownHome(h, [`${fence}# B\n\n- one\n\n# B\n\n- two\n`, "", ""]);
    const key = (t) => ownKey(h, 0, t),
      files = h.tree(".", { skip: ["answers.json", `${STATE}/setup.json`] });
    await ownApply(h, { [key("a")]: { answer: "platform" }, [key("b~2")]: { answer: "stays" } });
    assert.deepEqual(h.tree(".", { skip: ["answers.json", `${STATE}/setup.json`] }), files);
    assert.deepEqual(recorded(h), { [key("a")]: "platform", [key("b~2")]: "stays" });
    await ownApply(h, { [key("b")]: { answer: "worker", slug: "b" } });
    assert.deepEqual([h.bytes(`${STATE}/rules/worker/b.md`), h.bytes(OWN[0])], ["# B\n\n- one\n", `${fence}# B\n\n- two\n`]);
    assert.deepEqual(recorded(h), { [key("a")]: "platform", [key("b")]: "stays" });
    await ownApply(h, { [key("b")]: { answer: "shared", slug: "both" }, [key("a")]: { answer: "shared", slug: "both" } });
    assert.deepEqual([h.bytes(`${SHARED}/both.md`), h.bytes(OWN[0]), recorded(h)], [`${fence}# B\n\n- two\n`, "", {}]);
  },
  "refused, nothing written: a kit name, a taken file, an old text, an unknown key, two texts, a rule file that would not load": async (h) => {
    await ownHome(h);
    h.write(`${SHARED}/mine.md`, "# Mine\n");
    const [ca, cx, ag] = [0, 1, 2].map((i) => ownKey(h, i, "shell")),
      to = (slug, more) => ({ answer: "shared", slug, ...more });
    const refused = async (answers, why) => {
      h.write("answers.json", "{}");
      const before = h.tree(".", { skip: ["answers.json"] });
      assert.match(await ownApply(h, answers, ["--write"], { rc: 1 }), why);
      assert.deepEqual(h.tree(".", { skip: ["answers.json"] }), before);
    };
    await refused({ [ca]: to("git") }, /the kit uses this name/);
    await refused({ [ca]: to("personal") }, /the kit uses this name/);
    await refused({ [ca]: to("mine") }, /mine\.md exists/);
    await refused({ [ca]: to("../x") }, /needs a slug/);
    await refused({ [ca]: to("shell", { sha: "0" }) }, /not the text the answer was given for/);
    await refused({ [ca]: to("shell"), "claude:gone#x": { answer: "stays" } }, /no such section now/);
    await refused({ [ca]: { answer: "maybe" } }, /want one of/);
    await refused({ [ca]: to("shell"), [ag]: to("shell") }, /two texts under the heading/);
    await refused({ [ag]: { answer: "pm", slug: "shell" } }, /through the kit's hooks/);
    h.write(AGY_SHELL, "the person's own\n");
    await refused({ [ca]: to("shell") }, /not ours/);
    await h.run(on("codex", ["remove"]));
    await refused({ [cx]: to("shell") }, /not imported on codex/);
    await h.run(["remove"]);
    await refused({ [ca]: to("shell") }, /not linked into/);
    await h.run(["own-rules", "apply"], { rc: 2 });
  },
  ...Object.fromEntries(
    [[OWN[0]], [`${SHARED}/shell.md`], [OVERRIDE], [AGY_SHELL], [`${STATE}/setup.json`]].map(([file]) => [
      `a failed write of ${file} puts every file back`,
      async (h) => {
        await ownHome(h);
        h.write("answers.json", "{}");
        const before = h.tree(".", { skip: ["answers.json"] });
        const answers = { [ownKey(h, 0, "shell")]: { answer: "shared", slug: "shell" }, [ownKey(h, 1, "shell")]: { answer: "shared", slug: "shell" } };
        assert.match(await ownApply(h, answers, ["--write", "--fail-write", h.p(file)], { rc: 1 }), /put back as it was: .*--fail-write/);
        assert.deepEqual(h.tree(".", { skip: ["answers.json"] }), before);
        assert.ok(samePlace(h.p(OWN[0]), h.p(".claude-b/CLAUDE.md")));
      },
    ]),
  ),
});

// ---- the record's lock

const HOLD_MS = 3000; // how long the other writer sits between taking the lock and writing: a setup that takes no lock reads and writes inside it (a run takes about 1 s on a fully loaded host); below its 10 s lock wait
cases("concurrent record updates", {
  "setup waits for the holder of setup.json.lock, then keeps the holder's key, its own and the older one": async (h) => {
    const file = h.write(`${STATE}/setup.json`, { antigravity: false }),
      lock = h.write(`${file}.lock`, ""),
      before = h.bytes(file);
    const answer = h.run(["t3", "yes"]);
    await new Promise((resolve) => setTimeout(resolve, HOLD_MS));
    assert.equal(h.bytes(file), before);
    h.write(file, { antigravity: false, platforms: { codex: { choice: "skip" } } });
    fs.rmSync(lock);
    assert.deepEqual(await answer, { t3: true });
    assert.deepEqual(h.record(), { antigravity: false, t3: true, platforms: { codex: { choice: "skip" } } });
    assert.ok(!exists(lock));
  },
});

// ---- the answers to the setup skill's questions

const QUESTIONS = [...fs.readFileSync(path.join(PLUGIN, "skills", "setup", "SKILL.md"), "utf8").matchAll(/`([a-z0-9-]+)@(\d*)`/g)].map((m) => [m[1], m[2]]);
test("setup skill: every question id is there once, with a revision; every answer with a home has its question", () => {
  const ids = QUESTIONS.map(([id]) => id);
  assert.ok(ids.length > 0);
  assert.deepEqual(ids, [...new Set(ids)]);
  assert.deepEqual(
    QUESTIONS.filter(([, rev]) => !(Number(rev) >= 1)),
    [],
  );
  assert.deepEqual(questions(), Object.fromEntries(QUESTIONS.map(([id, rev]) => [id, Number(rev)])));
  assert.deepEqual(
    Object.keys(ANSWER_HOMES).filter((id) => !ids.includes(id)),
    [],
  );
});
test("open questions: unanswered, or answered to an earlier revision; an answer without a revision was given to revision 1", () => assert.deepEqual(openQuestions({ a: 1, b: 2, c: 2, d: 1, e: 2 }, { b: { rev: 1 }, c: { rev: 2 }, d: { rev: null }, e: { rev: null } }), ["a", "b", "e"]));
cases("recorded answers", {
  "yes and no: recorded with revision, date and version, no longer open, kept by a later apply": async (h) => {
    h.mkdir(".claude");
    const fresh = await h.run(["answers"]);
    assert.deepEqual([fresh.answers, fresh.setup_version, fresh.open], [{}, null, QUESTIONS.map(([id]) => id)]);
    assert.ok(!exists(h.p(STATE, "setup.json"))); // printing writes nothing
    const out = await h.run(["answers", "bench=no", "job-sample=yes"]);
    for (const [id, answer] of [
      ["bench", "no"],
      ["job-sample", "yes"],
    ]) {
      assert.match(out.answers[id].date, /^\d{4}-\d\d-\d\d$/);
      assert.deepEqual({ ...out.answers[id], date: "" }, { answer, rev: Number(Object.fromEntries(QUESTIONS)[id]), date: "", version: PLUGIN_VERSION });
      assert.ok(!out.open.includes(id));
    }
    await h.run(SKIP);
    assert.deepEqual(Object.keys(h.record().answers), ["bench", "job-sample"]);
  },
  "an answer to an earlier revision is open again until answered": async (h) => {
    h.write(`${STATE}/setup.json`, { answers: { bench: { rev: 0, answer: "no" } } });
    const old = await h.run(["answers"]);
    assert.equal(old.answers.bench.answer, "no");
    assert.ok(old.open.includes("bench"));
    assert.ok(!(await h.run(["answers", "bench=no"])).open.includes("bench"));
  },
  "an answer with a home: read there, never stored twice; a worker's no only once stamped": async (h) => {
    h.write(`${STATE}/setup.json`, { t3: false, platforms: { codex: { choice: "skip" } } });
    h.write(`${STATE}/delegation-orchestrator/config.json`, { "worker.headless_harnesses": ["codex"] });
    const seen = await h.run(["answers"]);
    assert.deepEqual(seen.answers, { "rules-codex": { rev: null, answer: "skip" }, t3: { rev: null, answer: "no" }, "worker-codex": { rev: null, answer: "yes" } });
    assert.ok(seen.open.includes("worker-claude"));
    assert.match(await h.run(["answers", "bench=yes", "t3=yes"], { rc: 1 }), /stored by `t3 yes\|no`/);
    assert.match(await h.run(["answers", "language"], { rc: 1 }), /no answer stored yet/);
    assert.equal(h.record().answers, undefined); // all or none
    const out = await h.run(["answers", "t3", "worker-claude"]);
    assert.deepEqual([out.answers.t3.answer, out.answers["worker-claude"].answer], ["no", "no"]);
    assert.deepEqual(Object.keys(h.record().answers.t3).sort(), ["date", "rev", "version"]);
    await h.run(["t3", "yes"]);
    assert.equal((await h.run(["answers"])).answers.t3.answer, "yes");
  },
  "an unknown id or another value than yes and no is refused": async (h) => {
    assert.match(await h.run(["answers", "benhc=yes"], { rc: 1 }), /no such question/);
    for (const item of ["bench", "bench=maybe", "bench=yes=no"]) assert.match(await h.run(["answers", item], { rc: 1 }), /want bench=yes or bench=no/);
    assert.ok(!exists(h.p(STATE, "setup.json")));
  },
  "new modules and changed rules are named": async (h) => {
    h.mkdir(".claude");
    const [first, ...rest] = MODULES;
    await h.run(IMPORT);
    const now = await h.run(["answers"]);
    assert.deepEqual([now.setup_version, now.rules_changed, now.new_modules], [PLUGIN_VERSION, false, []]);
    h.write(`${STATE}/setup.json`, { ...h.record(), offered: rest, rules_sha: "0" });
    const later = await h.run(["answers"]);
    assert.deepEqual([later.rules_changed, later.new_modules], [true, [first]]);
  },
  "a damaged setup.json or answers entry counts as no answer, and recording works": async (h) => {
    for (const damaged of ["{", { answers: [1] }, { answers: { bench: "no" } }]) {
      h.write(`${STATE}/setup.json`, damaged);
      const out = await h.run(["answers"]);
      assert.deepEqual([out.answers, out.open.includes("bench")], [{}, true]);
      assert.equal((await h.run(["answers", "bench=no"])).answers.bench.answer, "no");
    }
  },
  "recording waits for the lock and keeps the other writer's answer": async (h) => {
    const file = h.write(`${STATE}/setup.json`, {}),
      lock = h.write(`${file}.lock`, "");
    const mine = h.run(["answers", "bench=no"]);
    await new Promise((resolve) => setTimeout(resolve, HOLD_MS));
    h.write(file, { t3: true, answers: { linger: { rev: 1, answer: "no" } } });
    fs.rmSync(lock);
    await mine;
    assert.equal(h.record().t3, true);
    assert.deepEqual(Object.keys(h.record().answers), ["linger", "bench"]);
  },
});

// ---- the shipped rules tree

/** -> what is wrong with a rules tree; [] = sound. A module file without a manifest entry is never installed, an entry without a file breaks setup.
 *  Core is always installed and a module may be off: a core line that names a module (`name`, name.md, modules/name, its title) dangles.
 *  Each line with a letter or digit has one home; exempt: the members of one group (never installed together) and a heading shared by the audience parts of one core file. */
function treeProblems(root) {
  const entries = JSON.parse(fs.readFileSync(path.join(root, "modules.json"), "utf8")),
    out = [];
  const read = (dir) =>
    fs
      .readdirSync(path.join(root, dir))
      .filter((f) => f.endsWith(".md"))
      .sort()
      .map((f) => [`${dir}/${f}`, fs.readFileSync(path.join(root, dir, f), "utf8").split(/\r?\n/)]);
  const core = ["pm", "shared", "worker"].flatMap(read),
    modules = read("modules"),
    files = modules.map(([f]) => f);
  const nameOf = (f) => path.posix.basename(f, ".md");
  for (const f of files) if (!(nameOf(f) in entries)) out.push(`${f}: no modules.json entry`);
  for (const n of Object.keys(entries)) if (!files.includes(`modules/${n}.md`)) out.push(`modules.json: ${n}: no modules/${n}.md`);
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  for (const [f, lines] of modules) {
    const n = nameOf(f),
      title = lines
        .find((l) => l.startsWith("# "))
        ?.slice(2)
        .trim();
    const ref = new RegExp([`\`${esc(n)}\``, `\\b${esc(n)}\\.md\\b`, `\\bmodules/${esc(n)}\\b`, ...(title ? [`\\b${esc(title)}\\b`] : [])].join("|"));
    for (const [c, text] of core)
      text.forEach((l, i) => {
        if (ref.test(l)) out.push(`${c}:${i + 1}: names module ${n}`);
      });
  }
  const seen = new Map();
  for (const [f, lines] of [...core, ...modules])
    lines.forEach((l, i) => {
      if (/[\p{L}\p{N}]/u.test(l)) seen.set(l.trim(), [...(seen.get(l.trim()) ?? []), [f, i + 1]]);
    });
  for (const [line, at] of seen) {
    const from = at.map(([f]) => f),
      groups = new Set(from.map((f) => (f.startsWith("modules/") ? entries[nameOf(f)]?.group : undefined)));
    const alternatives = groups.size === 1 && !groups.has(undefined);
    const parts = line.startsWith("#") && new Set(from).size === from.length && from.every((f) => !f.startsWith("modules/")) && new Set(from.map(nameOf)).size === 1;
    if (at.length > 1 && !alternatives && !parts) out.push(`line in ${at.length} places (${at.map((a) => a.join(":")).join(", ")}): ${line.slice(0, 80)}`);
  }
  return out;
}

test("the shipped rules tree is sound", () => assert.deepEqual(treeProblems(RULES), []));

const linesOf = (name) => readRule(name).split("\n"),
  endOf = (name) => linesOf(name).length; // the line an appended one gets: each file ends with a line end
const FIRST = MODULES[0],
  LAST = MODULES.filter((n) => MANIFEST[n].group === undefined).at(-1); // a group member's title may be its alternatives' too
const MODULE_LINE = linesOf(`modules/${FIRST}`).find((l) => l.startsWith("- ")),
  GIT_LINE = linesOf("shared/git").find((l) => l.startsWith("- "));
const lineNo = (name, line) => linesOf(name).indexOf(line) + 1;
/** One broken invariant each: [file changed, line appended (null = the file removed), the one problem it must give]. */
const UNSOUND = {
  "a stray module file": ["modules/stray.md", "# Stray", "modules/stray.md: no modules.json entry"],
  "an entry without a file": [`modules/${FIRST}.md`, null, `modules.json: ${FIRST}: no modules/${FIRST}.md`],
  "core names a module": ["shared/git.md", `- see \`${FIRST}\``, `shared/git.md:${endOf("shared/git")}: names module ${FIRST}`],
  "core names a module's title": ["shared/git.md", `- see ${linesOf(`modules/${LAST}`)[0].slice(2)}`, `shared/git.md:${endOf("shared/git")}: names module ${LAST}`],
  "a line in two files": ["shared/git.md", MODULE_LINE, `line in 2 places (shared/git.md:${endOf("shared/git")}, modules/${FIRST}.md:${lineNo(`modules/${FIRST}`, MODULE_LINE)}): ${MODULE_LINE.slice(0, 80)}`],
  "a rule line in two audience parts": ["pm/git.md", GIT_LINE, `line in 2 places (pm/git.md:${endOf("pm/git")}, shared/git.md:${lineNo("shared/git", GIT_LINE)}): ${GIT_LINE.slice(0, 80)}`],
  "a heading of another core file": ["shared/git.md", "# Execution", `line in 3 places (pm/execution.md:1, shared/execution.md:1, shared/git.md:${endOf("shared/git")}): # Execution`],
};
cases(
  "rules tree check",
  Object.fromEntries(
    Object.entries(UNSOUND).map(([name, [file, line, want]]) => [
      `${name}: found, nothing else`,
      (h) => {
        fs.cpSync(RULES, h.p("rules"), { recursive: true });
        if (line === null) fs.rmSync(h.p("rules", file));
        else fs.appendFileSync(h.p("rules", file), `${line}\n`);
        assert.deepEqual(treeProblems(h.p("rules")), [want]);
      },
    ]),
  ),
);
