// SPDX-License-Identifier: MIT
// setup: settings snippets and the module that owns a key, config links between Claude config dirs, project memory switches, the recorded answers. Black-box through tests/tool.mjs on temp homes.
// Expected values are literals or worked out from the shipped files, never a run of the tool.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { NAME } from "../../lib/paths.ts";
import { PLUGIN } from "../harness.mjs";
import { cases, dirLink, exists, normal, samePlace, STATE } from "../setup_home.mjs";

const CFG = ".claude/settings.json";

// Shipped stop bands: opus and default 333, fable 365. Claude Code compacts 33K before the window.
cases("auto-compact", {
  "unset, above and below the stop band, per config dir and model; nothing written": async (h) => {
    h.write(CFG, "{}");
    for (const d of ["above", "below"]) h.write(`.claude-${d}/.claude.json`, "{}");
    h.write(".claude-above/settings.json", { autoCompactWindow: 398_000, modelSettings: { "claude-opus-5-5": { autoCompactWindow: "auto" }, "claude-sonnet-5-5": { effortLevel: "high" } } });
    h.write(".claude-below/settings.json", { autoCompactWindow: 380_000, modelSettings: { "claude-opus-5-5": { autoCompactWindow: 200_000 } } });
    const before = h.tree(),
      { dirs } = await h.run(["auto-compact"]);
    assert.deepEqual(h.tree(), before);
    assert.deepEqual(Object.fromEntries(dirs.map((d) => [path.basename(d.dir), d.windows])), {
      ".claude": [{ model: null, window_k: "auto", below: {} }],
      ".claude-above": [
        { model: null, window_k: 398, below: {} },
        { model: "claude-opus-5-5", window_k: "auto", below: {} },
      ],
      ".claude-below": [
        { model: null, window_k: 380, below: { fable: { stop_k: 365, window_k: 398 } } },
        { model: "claude-opus-5-5", window_k: 200, below: { opus: { stop_k: 333, window_k: 366 } } },
      ],
    });
  },
});

cases("settings", {
  // attribution belongs to the module commits: the key follows it, every other key stays
  "a module's key: skipped while off, merged while on, setup's own value reverted when switched off": async (h) => {
    h.mkdir(".claude");
    const off = [{ key: "attribution", module: "commits" }];
    await h.run(["apply", "--choice", "import", "--modules", "language"]);
    assert.deepEqual((await h.run(["settings"])).skipped, off);
    assert.ok(!("attribution" in h.json(CFG)) && "permissions" in h.json(CFG));
    await h.run(["apply", "--choice", "import", "--modules", "language,commits"]);
    assert.ok(!("skipped" in (await h.run(["settings"]))));
    assert.deepEqual(h.json(CFG).attribution, { commit: "", pr: "" });
    await h.run(["apply", "--choice", "import", "--modules", "language"]);
    const s = await h.run(["settings", "--keys", "attribution"]);
    assert.deepEqual([s.skipped, s.off_reverted.reverted], [off, ["attribution"]]);
    assert.ok(!("attribution" in h.json(CFG)));
    const { ops } = h.record().settings[normal(h.p(".claude"))];
    assert.deepEqual([...new Set(ops.map((o) => o.path[0]))].sort(), ["permissions", "statusLine"]);
    assert.deepEqual((await h.run(["settings"])).off_reverted, { reverted: [], kept: [] });
  },
  "rules declined: a chosen module's key is skipped too": async (h) => {
    h.mkdir(".claude");
    await h.run(["apply", "--choice", "skip", "--modules", "commits"]);
    assert.deepEqual((await h.run(["settings"])).skipped, [{ key: "attribution", module: "commits" }]);
  },
});

cases("answers", {
  "t3: recorded, kept by a later apply": async (h) => {
    h.mkdir(".claude");
    await h.run(["apply", "--choice", "skip"]);
    assert.deepEqual(await h.run(["t3", "no"]), { t3: false });
    assert.equal(h.record().rules, "declined");
    await h.run(["apply", "--choice", "skip"]);
    assert.equal(h.record().t3, false);
    assert.deepEqual(await h.run(["t3", "yes"]), { t3: true });
    assert.equal(h.record().t3, true);
  },
  "language: set, show, none": async (h) => {
    const opts = `${STATE}/options.json`;
    assert.deepEqual(await h.run(["language", "zh-TW"]), { reply_language: "zh-TW" });
    assert.deepEqual(h.json(opts), { reply_language: "zh-TW" });
    assert.deepEqual(await h.run(["language"]), { reply_language: "zh-TW" });
    assert.deepEqual(await h.run(["language", ""]), { reply_language: "" });
    assert.deepEqual(h.json(opts), { reply_language: "" });
  },
  "antigravity: detect, yes, no; kept by a later apply": async (h) => {
    h.mkdir(".claude");
    const agy = h.write("fake-agy.exe", "");
    h.write(`${STATE}/tools.json`, { uv: "kept", agy }); // the stored path wins over PATH: the host may have a real agy
    assert.deepEqual(await h.run(["antigravity"]), { agy });
    assert.deepEqual(await h.run(["antigravity", "yes"]), { antigravity: true, agy });
    assert.deepEqual(h.json(`${STATE}/tools.json`), { uv: "kept", agy });
    await h.run(["apply", "--choice", "skip"]);
    assert.equal(h.record().antigravity, true);
    assert.deepEqual(await h.run(["antigravity", "no"]), { antigravity: false, agy: null });
    assert.equal(h.record().antigravity, false);
    await h.run(["antigravity", "maybe"], { rc: 2 });
  },
});

// ---- config links: primary ~/.claude, mirror ~/.claude-mirror

const OWN = { "CLAUDE.md": "# Shared\n", "settings.json": '{"model": "x"}\n', "plugins/installed.json": "{}\n", "skills/a/SKILL.md": "skill a\n", "agents/x.md": "agent x\n" };
function linksHome(h) {
  for (const [rel, text] of Object.entries(OWN)) h.write(`.claude/${rel}`, text);
  h.write(`${STATE}/root`, PLUGIN); // with launch.mjs: what a session start leaves, links apply runs its relink through it
  fs.copyFileSync(path.join(PLUGIN, "lib", "launch.mjs"), h.p(STATE, "launch.mjs"));
  h.write(".claude-mirror/.claude.json", "{}"); // makes a ~/.claude-* sibling a config dir
  return [h.p(".claude"), h.p(".claude-mirror")];
}
const under = (tree, key) => Object.fromEntries(Object.entries(tree).filter(([k]) => k === key || k.startsWith(`${key}/`)));
const NEW = { "CLAUDE.md": "new", "settings.json": "new", plugins: "new", skills: "new", agents: "new", commands: "absent" };
const LINKED = { "CLAUDE.md": "linked", "settings.json": "linked", plugins: "linked", skills: "linked", agents: "linked", commands: "absent" };
const UNTOUCHED = { "CLAUDE.md": "absent", "settings.json": "absent", plugins: "absent", skills: "absent", agents: "absent", commands: "absent" };
const LINK_CASES = {
  "a fresh mirror": { status: NEW, rc: 0, after: LINKED, mirrored: true },
  "differing settings": {
    make(h) {
      h.write(".claude-mirror/CLAUDE.md", OWN["CLAUDE.md"]);
      h.write(".claude-mirror/settings.json", '{"model": "y"}\n');
      h.mkdir(".claude-mirror/agents");
    },
    status: { ...NEW, "CLAUDE.md": "identical", "settings.json": "differs", agents: "empty-dir" },
    rc: 1,
    after: { ...LINKED, "settings.json": "kept" },
    mirrored: true,
  },
  "a real skills dir": {
    make(h) {
      h.write(".claude-mirror/skills/own.md", "own\n");
      h.write(".claude-mirror/commands/c.md", "cmd\n"); // the primary has no commands dir
    },
    status: { ...NEW, skills: "real-dir", commands: "primary-lacks" },
    rc: 1,
    after: { ...LINKED, skills: "kept", commands: "kept" },
    mirrored: true,
  },
  "a link of the user's": {
    make(h) {
      h.write("other-agents/o.md", "o\n");
      dirLink(h.p("other-agents"), h.p(".claude-mirror/agents"));
    },
    status: { ...NEW, agents: "foreign-link" },
    rc: 0,
    after: { ...UNTOUCHED, agents: "kept" },
    mirrored: false,
  },
  "a mirror on another volume": { status: NEW, rc: 0, after: UNTOUCHED, mirrored: false, otherVolume: true },
};
const linkCase = (want) => async (h) => {
  const [primary, mirror] = linksHome(h);
  want.make?.(h);
  const links = (step, opt) => h.run(["links", step, "--primary", primary, ...(want.otherVolume ? ["--fake-volume", mirror] : [])], opt);
  const before = h.tree();
  const plan = await links("plan");
  assert.equal(plan.needed, true);
  const [m] = plan.mirrors;
  assert.deepEqual(Object.fromEntries(m.items.map((r) => [r.item, r.status])), want.status);
  assert.equal(Boolean(m.excluded), !want.mirrored);
  const differs = m.items.find((r) => r.status === "differs");
  if (differs) assert.deepEqual([differs.primary_text, differs.mirror_text], ['{"model": "x"}\n', '{"model": "y"}\n']);
  assert.deepEqual(h.tree(), before);

  const first = await links("apply", { rc: want.rc });
  const after = h.tree();
  assert.ok(first.backup.startsWith(h.home), first.backup);
  assert.deepEqual(under(after, ".claude"), under(before, ".claude")); // the primary never changes
  for (const [item, how] of Object.entries(want.after)) {
    const key = `.claude-mirror/${item}`;
    if (how === "linked") assert.ok(samePlace(path.join(primary, item), path.join(mirror, item)), `${item} not linked`);
    else assert.deepEqual(under(after, key), how === "absent" ? {} : under(before, key), `${item} not ${how}`);
  }
  const man = h.json(`${STATE}/config-links.json`);
  assert.deepEqual(man.mirrors.map(normal), want.mirrored ? [normal(mirror)] : []);
  assert.deepEqual(
    [man.hardlinks, man.junctions],
    [
      ["CLAUDE.md", "settings.json"],
      ["plugins", "skills", "agents"],
    ],
  );

  const second = await links("apply", { rc: want.rc });
  assert.deepEqual([second.backup, second.manifest_changed], [null, false]);
  assert.deepEqual(h.tree(), after);
  await h.run(["restore", first.backup]);
  assert.deepEqual(h.tree(), before);
};

cases("config links", {
  ...Object.fromEntries(Object.entries(LINK_CASES).map(([name, want]) => [`${name}: plan, apply, second apply, restore`, linkCase(want)])),
  "a backup from before the link: its restore does not write through the hard link": async (h) => {
    const [primary, mirror] = linksHome(h);
    LINK_CASES["differing settings"].make(h);
    const old = (await h.run(["backup", "--config-dir", mirror])).trim();
    await h.run(["links", "apply", "--primary", primary], { rc: 1 });
    fs.writeFileSync(h.p(".claude/CLAUDE.md"), "# Edited after linking\n"); // in place: the file both dirs share
    assert.equal(h.bytes(".claude-mirror/CLAUDE.md"), "# Edited after linking\n");
    await h.run(["restore", old]);
    assert.equal(h.bytes(".claude/CLAUDE.md"), "# Edited after linking\n");
  },
  "login state is never shared; apply needs --primary": async (h) => {
    const [primary] = linksHome(h);
    assert.match(await h.run(["links", "plan", "--primary", primary, "--share", ".credentials.json"], { rc: 2 }), /not shareable: \.credentials\.json/);
    assert.match(await h.run(["links", "apply"], { rc: 2 }), /needs --primary/);
  },
  "one config dir: nothing to link": async (h) => {
    assert.equal((await h.run(["links", "apply", "--primary", h.mkdir(".claude")])).needed, false);
  },
});

// ---- a failed write puts everything back

const failing = (h, args, rel) => h.run([...args, "--fail-write", h.p(rel)], { rc: 1 });
const memoryOff = (platform) => ["memory", "off", "--platform", platform];
/** A step that fails at its last file: [prepare, arguments, the file whose write fails]. */
const FAILURES = {
  "memory off, Claude: the first dir's file is written, the second fails": [
    (h) => {
      for (const d of ["a", "b"]) h.write(`${d}/settings.json`, `{"model":"${d}"}`);
      h.write(`${STATE}/config-links.json`, { primary: h.p("a"), mirrors: [h.p("b")], hardlinks: [], junctions: [] });
      return [...memoryOff("claude"), "--config-dir", h.p("a")];
    },
    "b/settings.json",
  ],
  "memory off, Codex: the second home fails": [
    (h) => {
      h.write(".codex/config.toml", "# mine\r\nmodel = 'x'\r\n");
      h.write(".codex-two/config.toml", "[features]\nmemories = true # why\n");
      return memoryOff("codex");
    },
    ".codex-two/config.toml",
  ],
  "memory off, Antigravity: the new dirs go again": [(h) => [...memoryOff("antigravity"), "--project", h.mkdir("proj")], `proj/.agents/rules/${NAME}-memory.md`],
  "language: the options stay": [
    (h) => {
      h.write(`${STATE}/options.json`, { reply_language: "en", mine: 1 });
      return ["language", "zh-TW"];
    },
    `${STATE}/options.json`,
  ],
  "antigravity yes: the tool paths and the answer stay": [
    (h) => {
      h.write(`${STATE}/tools.json`, { uv: "kept", agy: h.write("fake-agy.exe", "") });
      return ["antigravity", "yes"];
    },
    `${STATE}/tools.json`,
  ],
  "links apply: the empty dir it removed is back": [
    (h) => {
      const [primary] = linksHome(h);
      h.mkdir(".claude-mirror/agents");
      return ["links", "apply", "--primary", primary];
    },
    `${STATE}/config-links.json`,
  ],
};
cases("a failed write", {
  ...Object.fromEntries(
    Object.entries(FAILURES).map(([name, [make, file]]) => [
      name,
      async (h) => {
        h.mkdir(STATE); // holds the backup, which stays
        const args = make(h),
          before = h.tree();
        assert.match(await failing(h, args, file), /put back as it was: .*--fail-write/);
        assert.deepEqual(h.tree(), before);
        await h.run(args); // the same step succeeds without the failure
        assert.notDeepEqual(h.tree(), before);
      },
    ]),
  ),
  "memory remove and delete: every file stays": async (h) => {
    for (const d of [".codex", ".codex-two"]) h.write(`${d}/config.toml`, "model = 'x'\n");
    await h.run(memoryOff("codex"));
    const off = h.tree();
    await failing(h, ["memory", "remove"], ".codex-two/config.toml");
    assert.deepEqual(h.tree(), off);
    const root = h.mkdir("proj"),
      store = `.claude/projects/${root.replace(/[^A-Za-z0-9]/g, "-")}/memory`,
      files = ["a.md", "b.md"].map((n) => h.write(`${store}/${n}`, n)),
      before = h.tree();
    await failing(h, ["memory", "delete", "--project", root, "--files", files.join(",")], `${store}/b.md`);
    assert.deepEqual(h.tree(), before);
  },
});

// ---- project memory

const OFF_ONLY = '{\n  "autoMemoryEnabled": false\n}\n';
const claudeOff = (h, dir, opt) => h.run(["memory", "off", "--platform", "claude", "--config-dir", h.p(dir)], opt);
/** settings.json before -> after `memory off`: members, order, indent and line ends kept. */
const FORMATS = {
  "nested, indented": ['{\n  "model": "x",\n  "permissions": {\n    "deny": ["Bash(rm -rf /)"]\n  }\n}\n', '{\n  "model": "x",\n  "permissions": {\n    "deny": ["Bash(rm -rf /)"]\n  },\n  "autoMemoryEnabled": false\n}\n'],
  "one line": ['{"model":"x"}', '{"model":"x","autoMemoryEnabled":false}'],
  "empty object": ["{\n}\n", OFF_ONLY],
  CRLF: ['{\r\n  "model": "x"\r\n}\r\n', '{\r\n  "model": "x",\r\n  "autoMemoryEnabled": false\r\n}\r\n'],
};
const MEMORIES = "[memories]\ngenerate_memories = false\nuse_memories = false\n";
/** config.toml before -> after. */
const TOMLS = {
  "empty file": ["", `[features]\nmemories = false\n\n${MEMORIES}`],
  "no line end at the end": ["model = 'x'", `model = 'x'\n\n[features]\nmemories = false\n\n${MEMORIES}`],
  "the table is there": ["[features]\nother = 1\n[x]\n", `[features]\nmemories = false\nother = 1\n[x]\n\n${MEMORIES}`],
  "the key is there, CRLF": ["[features]\r\nmemories = true\r\n", `[features]\nmemories = false\n\n${MEMORIES}`.replaceAll("\n", "\r\n")],
  "the key is there": ["[features]\nmemories = true\n", `[features]\nmemories = false\n\n${MEMORIES}`],
};

cases("memory", {
  "status, list, delete: the project's Claude store and its settings layers": async (h) => {
    const root = h.mkdir("proj");
    const fact = h.write(`.claude/projects/${root.replace(/[^A-Za-z0-9]/g, "-")}/memory/fact.md`, "x\n"); // Claude Code's dir name for a project
    const memory = (mode, ...more) => h.run(["memory", mode, "--project", root, ...more]);
    assert.deepEqual(
      (await memory("status")).claude.map((e) => [e.on, e.files]),
      [[true, [fact]]],
    );
    h.write("proj/.claude/settings.local.json", '{"autoMemoryEnabled": false}\n');
    assert.deepEqual(
      (await memory("status")).claude.map((e) => e.on),
      [false],
    );
    assert.deepEqual((await memory("list")).claude, [fact]);
    const other = h.write("other.md", "y\n");
    assert.match(await h.run(["memory", "delete", "--project", root, "--files", other], { rc: 1 }), /not a file of this project/);
    assert.ok(exists(other) && exists(fact));
    const { backup } = await memory("delete", "--files", fact);
    assert.ok(!exists(fact) && fs.statSync(backup).isDirectory());
  },
  "Claude off: settings.json created in the config dir, not in the project; rerun writes nothing; remove deletes it": async (h) => {
    const root = h.mkdir("proj");
    h.mkdir(".claude");
    const off = () => h.run(["memory", "off", "--platform", "claude", "--project", root]);
    const first = await off();
    assert.deepEqual([first.written, first.conflicts], [[h.p(CFG)], []]);
    assert.equal(h.bytes(CFG), OFF_ONLY);
    assert.deepEqual(h.names("proj"), []);
    assert.deepEqual((await off()).written, []);
    assert.deepEqual((await h.run(["memory", "remove"])).reverted, [normal(h.p(CFG))]);
    assert.ok(!exists(h.p(CFG)));
  },
  "Claude off: the user's true is a conflict and stays; invalid JSON is refused": async (h) => {
    const text = '{\n  "autoMemoryEnabled": true,\n  "model": "x"\n}\n';
    const file = h.write("cfg-true/settings.json", text);
    assert.deepEqual((await claudeOff(h, "cfg-true", { rc: 1 })).conflicts, [{ path: file, autoMemoryEnabled: true }]);
    h.write("cfg-bad/settings.json", "{,\n");
    assert.match(await claudeOff(h, "cfg-bad", { rc: 1 }), /not valid JSON/);
    await h.run(["memory", "remove"]);
    assert.deepEqual([h.bytes("cfg-true/settings.json"), h.bytes("cfg-bad/settings.json")], [text, "{,\n"]);
  },
  ...Object.fromEntries(
    Object.entries(FORMATS).map(([name, [before, after]]) => [
      `Claude off, ${name}: format kept, no file left beside it; remove restores the bytes`,
      async (h) => {
        const file = h.write("cfg/settings.json", before);
        await claudeOff(h, "cfg");
        assert.equal(h.bytes(file), after);
        assert.deepEqual(h.names("cfg"), ["settings.json"]);
        assert.deepEqual((await h.run(["memory", "remove"])).reverted, [normal(file)]);
        assert.equal(h.bytes(file), before);
      },
    ]),
  ),
  // the hard-linked twin is written in place: a replaced file would break the link
  "Claude off in a config-links group: every dir written, the hard link kept both ways": async (h) => {
    const one = h.write("grp/settings.json", '{"model":"x"}'),
      own = h.write("grp-own/settings.json", '{"model":"y"}');
    h.mkdir("grp-linked");
    const twin = h.p("grp-linked/settings.json");
    fs.linkSync(one, twin);
    h.write(`${STATE}/config-links.json`, { primary: h.p("grp"), mirrors: [h.p("grp-linked"), h.p("grp-own")], hardlinks: ["settings.json"], junctions: [] });
    assert.deepEqual((await claudeOff(h, "grp")).written, [one, own]);
    assert.ok(samePlace(one, twin));
    assert.deepEqual([h.bytes(twin), h.bytes(own)], ['{"model":"x","autoMemoryEnabled":false}', '{"model":"y","autoMemoryEnabled":false}']);
    assert.deepEqual((await h.run(["memory", "remove"])).kept, []);
    assert.ok(samePlace(one, twin));
    assert.deepEqual([h.bytes(twin), h.bytes(own)], ['{"model":"x"}', '{"model":"y"}']);
  },
  ...Object.fromEntries(
    Object.entries(TOMLS).map(([name, [before, after]]) => [
      `Codex off, ${name}: the global keys, other lines kept; remove restores the bytes`,
      async (h) => {
        const root = h.mkdir("proj"),
          file = h.write(".codex/config.toml", before);
        const memory = (mode) => h.run(["memory", mode, "--platform", "codex", "--project", root]);
        assert.deepEqual(
          (await memory("status")).codex.homes.map((x) => x.on),
          [before.includes("memories = true")],
        );
        assert.deepEqual((await memory("off")).written, [file]);
        assert.equal(h.bytes(file), after);
        assert.deepEqual(h.names("proj"), []);
        assert.deepEqual(
          (await memory("status")).codex.homes.map((x) => x.on),
          [false],
        );
        assert.deepEqual((await memory("off")).written, []);
        assert.deepEqual((await h.run(["memory", "remove"])).reverted, [normal(file)]);
        assert.equal(h.bytes(file), before);
      },
    ]),
  ),
  // a second [features] or a second key would make the file invalid for Codex
  "Codex off: keys in a form that line edits cannot change are a conflict, the file stays": async (h) => {
    const odd = ["features.memories = true\n", "features = { memories = true }\n", '["features"]\nmemories = true\n', '[features]\n"memories" = true\n'];
    const files = odd.map((text, k) => h.write(`.codex-${k}/config.toml`, text)),
      plain = h.write(".codex-plain/config.toml", "[features.other]\nmemories = 1\n");
    const out = await h.run(["memory", "off", "--platform", "codex"], { rc: 1 });
    assert.deepEqual([out.conflicts.map((c) => c.path), out.written], [files, [plain]]);
    assert.deepEqual(
      files.map((f) => h.bytes(f)),
      odd,
    );
  },
  "Codex off: bytes that are no UTF-8 are refused": async (h) => {
    const bytes = Buffer.from([0x23, 0xff, 0x0a]);
    h.mkdir(".codex");
    fs.writeFileSync(h.p(".codex/config.toml"), bytes);
    assert.match(await h.run(["memory", "off", "--platform", "codex"], { rc: 1 }), /config\.toml.*nothing written/);
    assert.deepEqual(fs.readFileSync(h.p(".codex/config.toml")), bytes);
  },
  "remove: a file edited after off stays and is listed": async (h) => {
    const file = h.write("cfg/settings.json", '{"model":"x"}');
    await claudeOff(h, "cfg");
    h.write("cfg/settings.json", '{"model":"y","autoMemoryEnabled":false}');
    assert.deepEqual(await h.run(["memory", "remove"]), { reverted: [], kept: [normal(file)] });
    assert.equal(h.bytes("cfg/settings.json"), '{"model":"y","autoMemoryEnabled":false}');
  },
  "a symlinked settings.json (a dotfiles repo): written through the link": async (h) => {
    const real = h.write("dotfiles/settings.json", '{"model":"x"}'),
      link = path.join(h.mkdir("cfg"), "settings.json");
    try {
      fs.symlinkSync(real, link, "file");
    } catch (e) {
      if (e.code === "EPERM") return; // Windows without the symlink privilege
      throw e;
    }
    await claudeOff(h, "cfg");
    assert.ok(fs.lstatSync(link).isSymbolicLink());
    assert.deepEqual(JSON.parse(h.bytes("dotfiles/settings.json")), { model: "x", autoMemoryEnabled: false });
  },
  "Antigravity off: the workspace rule; remove deletes it": async (h) => {
    const root = h.mkdir("proj"),
      rule = h.p("proj/.agents/rules", `${NAME}-memory.md`);
    assert.deepEqual((await h.run(["memory", "off", "--platform", "antigravity", "--project", root])).written, [rule]);
    assert.equal(h.bytes(rule), "---\ntrigger: always_on\n---\n\nDo not store facts about this project in Antigravity's native memory (Knowledge Items, the memory_write tool, MEMORY.md): they live in docs/.agent of this project, where every platform's agent reads them.\n");
    assert.deepEqual((await h.run(["memory", "remove"])).reverted, [normal(rule)]);
    assert.ok(!exists(rule));
  },
});
