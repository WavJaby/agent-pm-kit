// SPDX-License-Identifier: MIT
// tool_inventory: which Python and JS/TS files count as tools, what is derived and declared, --check, --skill, linked worktrees. Black-box through tests/tool.mjs.
import assert from "node:assert/strict";
import { cases, has, lacks } from "../repo.mjs";

const py = (purpose, { fields = "Default: read-only\n", args = '"--value"', head = "" } = {}) => `#!/usr/bin/env python\n${head}"""${purpose}\n\n${fields}"""\nimport argparse\n\nif __name__ == "__main__":\n    p = argparse.ArgumentParser()\n    p.add_argument(${args})\n    p.parse_args()\n`;
const HEADER = "// Counts rows.\n//\n// Reads: data/*.csv\n// Default: read-only\n";
const list = async (r, dir = "proj") => JSON.parse(await r.ok("tool_inventory", dir, "--json"));
const byPath = async (r) => Object.fromEntries((await list(r)).map((t) => [t.path, t]));
const check = async (r, rc, ...args) => {
  const c = await r.run("tool_inventory", "proj", "--check", ...args);
  assert.equal(c.rc, rc, c.all);
  return c.out;
};

cases("tool inventory", {
  "Python: __main__ and an argument make a tool; purpose, options, runner and the trailing fields are read": async (r) => {
    await r.repo("proj", {
      "s/full.py": py("Scores a run.", { fields: "Note: this line is prose.\n\nReads: runs/\nDefault: dry-run\n", args: '"-n", "--num" "ber", help="--not-this"' }),
      "s/own.py": py("Runs alone.", { args: '"url"', head: "# /// script\n# dependencies = []\n# ///\n" }),
      "s/lib.py": py("No entry.").replace("__main__", "main"),
      "s/bare.py": '"""No arguments."""\nif __name__ == "__main__":\n    pass\n',
      "s/broken.py": `${py("Broken.")}def (:\n`,
      "s/bytes.py": py("Odd literals.", { args: 'b"--bytes", f"--f{1}"' }),
    });
    assert.deepEqual(await list(r), [
      { path: "s/full.py", category: "s", one_line: "Scores a run.", flags: ["--number"], positional: [], runner: "uv run python s/full.py", reads: "runs/", default: "dry-run" },
      { path: "s/own.py", category: "s", one_line: "Runs alone.", flags: [], positional: ["url"], runner: "uv run s/own.py", reads: "", default: "read-only" },
    ]);
  },

  "JS/TS: a file that reads its arguments and is run directly is a tool, a library, a hook entry or a test is not": async (r) => {
    await r.repo("proj", {
      "t/plain.mjs": `${HEADER}const file = process.argv[2];\nconsole.log(file);\n`,
      "t/shebang.js": `#!/usr/bin/env -S deno run -A\n${HEADER}export const x = Deno.args;\n`,
      "t/guard.ts": `${HEADER}import { parseArgs } from "node:util";\nexport function main(): void { parseArgs({ options: { "dry-run": { type: "boolean" } } }); }\nif (import.meta.main) main();\n`,
      "t/common.cjs": `${HEADER}const { program } = require("commander");\nmodule.exports = {};\nif (require.main === module) program.option("--depth <n>").parse(process.argv);\n`,
      "lib/opts.ts": 'export const main = (argv: string[]) => argv.includes("--from-lib");\n',
      "t/entry.mjs": `#!/usr/bin/env node\n${HEADER}import { main } from "../lib/opts.ts";\nmain(process.argv.slice(2));\n`,
      "no/lib.ts": 'export const verbose = () => process.argv.includes("--verbose");\n',
      "no/hook.mjs": '#!/usr/bin/env node\nimport { run } from "./lib.ts";\nrun(process.argv);\n',
      "no/self.mjs": "#!/usr/bin/env node\nconsole.log(process.argv[1]);\n",
      "no/text.mjs": "// process.argv.slice(2)\nconst s = 'process.argv[2]';\nconsole.log(s);\n",
      "no/config.js": 'export default { mode: process.argv.includes("--prod") };\n',
    });
    const tools = await byPath(r);
    assert.deepEqual(Object.keys(tools), ["t/common.cjs", "t/entry.mjs", "t/guard.ts", "t/plain.mjs", "t/shebang.js"]);
    for (const t of Object.values(tools)) assert.deepEqual([t.one_line, t.reads, t.default], ["Counts rows.", "data/*.csv", "read-only"], t.path);
    assert.deepEqual(
      Object.values(tools).map((t) => t.flags),
      [["--depth"], ["--from-lib"], ["--dry-run"], [], []],
    );
    assert.deepEqual([tools["t/plain.mjs"].runner, tools["t/shebang.js"].runner], ["node t/plain.mjs", "deno run -A t/shebang.js"]);
  },

  "JS/TS options: parseArgs keys and compared or looked-up literals, never another program's": async (r) => {
    await r.repo("proj", { "a.mjs": `${HEADER}const args = process.argv.slice(2);\nconst options = { all: { type: "boolean" }, size: { type: "number" } };\nif (args.includes("--check") || args[0] === "--fast") run("git", ["diff", "--cached"]);\nswitch (args[1]) { case "--slow": break; }\n` });
    assert.deepEqual((await list(r))[0].flags, ["--all", "--check", "--fast", "--slow"]);
    has(await r.ok("tool_inventory", "proj", "--flags"), "- `a.mjs` — Counts rows. · **read-only** · reads `data/*.csv`\n  `--all` `--check` `--fast` `--slow`\n");
  },

  "JS/TS header: a block comment or // lines, after the #! and licence lines, before any code": async (r) => {
    const body = "console.log(process.argv[2]);\n";
    await r.repo("proj", {
      "block.mjs": `#!/usr/bin/env node\n/* Copyright 2026 Someone */\n\n/**\n * @file Draws a map.\n *\n * Default: mutating\n */\n${body}`,
      "spdx.mjs": `// SPDX-License-Identifier: MIT\n// @ts-check\n// Draws a line.\n// Default: dry-run\n\n// Another remark.\n${body}`,
      "late.mjs": `${body}// Not a header.\n// Default: read-only\n`,
    });
    const t = await byPath(r);
    assert.deepEqual(
      ["block.mjs", "spdx.mjs", "late.mjs"].map((f) => [t[f].one_line, t[f].default]),
      [
        ["Draws a map.", "mutating"],
        ["Draws a line.", "dry-run"],
        ["", ""],
      ],
    );
  },

  "--check: what a human still owes, in both languages; --staged judges the staged files alone": async (r) => {
    await r.repo(
      "proj",
      {
        "ok.py": py("Fine."),
        "none.py": py("X.", { fields: "" }).replace(/"""[^]*?"""\n/, ""),
        "word.py": py("Fine.", { fields: "Default: safe\n" }),
        "long.py": py(`${"word ".repeat(16)}end.`),
        "none.mjs": "console.log(process.argv[2]);\n",
      },
      { commit: true },
    );
    const out = await check(r, 1);
    has(out, "5 tools; 6 need a declaration", "none.py: no module docstring", "none.py: declares no `Default:`", "word.py: Default: 'safe' is not one of", "long.py: first docstring line is 17 words, over 15", "none.mjs: no header comment", "none.mjs: declares no `Default:`");
    lacks(out, "ok.py");
    has(await check(r, 0, "--staged"), "0 tools; 0 need");
    r.put("proj/naïve.ts", "console.log(process.argv[2]);\n"); // git quotes such a name without -z
    await r.git("proj", "add", "-A");
    has(await check(r, 1, "--staged"), "1 tools; 2 need", "naïve.ts: declares no `Default:`");
  },

  "--check: a flag the inventory section claims and no tool has is reported, nothing else": async (r) => {
    await r.repo("proj", { "src/cli.py": py("A demo.", { args: '"--execute"' }) });
    await check(r, 0);
    r.put(
      "proj/CLAUDE.md",
      "# Demo\n\n## Script inventory\n\nSearch it first (`rg --hidden --files scripts`) before writing a command.\n\n" +
        "- `cli.py` - demo tool. `--execute` runs it; `--imaginary` narrows it. The kit's own `--external-root` and `--captions` are real.\n\n`--gone` was deleted in stage 2 and must not come back.\n\n" +
        "```\ncli.py --fenced\n```\n\n## Something else\n\n`--elsewhere` belongs to pytest, not to a tool.\n",
    );
    r.put("proj/.agents/AGENTS.md", "## Script inventory\nSupports --ghost-agents.\n");
    r.put("proj/.agents/rules/r.md", "### Script inventory\nSupports --ghost-rule.\n");
    r.put("proj/.claude/CLAUDE.md", "## Script inventory\nSupports --ghost-generated.\n"); // generated: not read
    const out = await check(r, 1);
    assert.deepEqual(
      out
        .split("\n")
        .filter((l) => l.includes("is named here"))
        .map((l) => l.trim().split(" is named")[0]),
      [".agents/AGENTS.md: `--ghost-agents`", ".agents/rules/r.md: `--ghost-rule`", "CLAUDE.md: `--imaginary`"],
    );
    lacks(await check(r, 0, "--staged"), "--imaginary");
  },

  "a linked worktree: the code is its own, the instruction files are the main checkout's": async (r) => {
    await r.repo("proj", { "AGENTS.md": "## Script inventory\nSupports `--value`.\n", "main_only.py": py("Main.", { fields: "" }) }, { commit: true });
    await r.git("proj", "worktree", "add", "-q", "-b", "side", r.at("wt"));
    await r.git("wt", "rm", "-q", "main_only.py");
    r.put("wt/worktree_only.py", py("Side."));
    r.put("wt/AGENTS.md", "## Script inventory\nSupports --missing.\n");
    has(await r.ok("tool_inventory", "wt", "--check"), "1 tools; 0 need a declaration");
    has(await check(r, 1), "main_only.py: declares no `Default:`");
  },

  "--skill writes SKILL.md from the dir's tools; --check follows every drift from it": async (r) => {
    const demo = ".agents/skills/demo",
      file = `proj/${demo}/SKILL.md`;
    await r.repo("proj", {
      ".gitignore": ".agents/\n",
      [`${demo}/ctx_extract.py`]: py("Extracts rows."),
      [`${demo}/ctx_fit.py`]: py("Fits curves."),
      [`${demo}/find-docs.mjs`]: "// Ranks docs.\n// Default: read-only\nconsole.log(process.argv[2]);\n",
      [`${demo}/node_modules/x/cli.js`]: "console.log(process.argv[2]);\n",
    });
    has(await check(r, 1), `${demo}: tools but no SKILL.md`);
    await r.ok("tool_inventory", "proj", "--skill", demo);
    const text = r.read(file),
      front = text.split("\n")[2];
    assert.equal(front, 'description: "ctx_*: Extracts rows / Fits curves. find-docs: Ranks docs."');
    has(text, `- \`${demo}/ctx_fit.py\` -- Fits curves.\n`, `- \`${demo}/find-docs.mjs\` -- Ranks docs.\n`);
    lacks(text, "node_modules");
    await check(r, 0);
    const finds = async (changed, ...needles) => {
      r.put(file, changed);
      has(await check(r, 1), ...needles);
    };
    await finds(text.replace("Fits curves.\n", "Fits.\n"), "tool listing is stale");
    await finds(`${text}\nRun \`find-docs.mjs\` or \`scripts/ctx_fit.py\`.\n`, "`find-docs.mjs` is not named by its root-relative path", "`ctx_fit.py` is not named by its root-relative path");
    await finds(text.replace(front, 'description: "ctx_extract.py, find-docs.mjs"'), "list of file names");
    await finds(text.replace(front, "description:"), "no frontmatter description");
    r.put(file, text.replace(front, 'description: "Node.js and Vue.js"')); // words, no files of this skill
    await check(r, 0);
    r.put(file, text.replace(front, `name: demo\n${front}\nlicense: x`).replace("\n# demo", "\nMy own text.\n").replaceAll("\n", "\r\n"));
    await r.ok("tool_inventory", "proj", "--skill", demo);
    has(r.read(file), "My own text.\r\n", "license: x\r\n");
  },

  "--skill works outside a project; every other call refuses there": async (r) => {
    r.put("bare/.agents/skills/demo/helper.py", py("Demo helper."));
    await r.ok("tool_inventory", "bare", "--skill", ".agents/skills/demo");
    has(r.read("bare/.agents/skills/demo/SKILL.md"), ".agents/skills/demo/helper.py");
    assert.equal((await r.run("tool_inventory", "bare")).rc, 1);
    assert.equal((await r.run("tool_inventory", "bare", "--nope")).rc, 2);
  },

  "--skill caps description at 1,536 chars at word boundaries while keeping every group label; empty tool set keeps existing description": async (r) => {
    const demo = ".agents/skills/many",
      files = { ".gitignore": ".agents/\n" };
    const words = "Processes recorded telemetry packets across staging shards validating checksums before archiving";
    for (let i = 1; i <= 25; i++) {
      const id = String(i).padStart(2, "0");
      files[`${demo}/g${id}_run.py`] = py(`${words} batch${id}.`);
    }
    await r.repo("proj", files);
    await r.ok("tool_inventory", "proj", "--skill", demo);
    const front = r.read(`proj/${demo}/SKILL.md`).split("\n")[2];
    const desc = JSON.parse(front.replace(/^description:\s*/, ""));
    assert.ok(desc.length <= 1536, `length ${desc.length} exceeds 1536`);
    for (let i = 1; i <= 25; i++) {
      const label = `g${String(i).padStart(2, "0")}_run`;
      assert.ok(desc.includes(`${label}:`), `missing label ${label}`);
    }
    // Every shortened purpose ends at a word boundary (subset of original words)
    const allowed = new Set(words.split(" "));
    for (const part of desc.split(/g\d\d_run:\s*/).slice(1)) {
      const body = part.replace(/\.\s*$/, "");
      for (const w of body.split(" ")) assert.ok(allowed.has(w) || /^batch\d\d$/.test(w), `cut mid-word: ${w}`);
    }

    // Empty tool set keeps existing description instead of writing an empty one
    const empty = ".agents/skills/empty";
    r.put(`proj/${empty}/SKILL.md`, '---\nname: empty\ndescription: "Keep this description"\n---\n\n# empty\n\n<!-- agent-pm-kit:tools:begin -->\n- old\n<!-- agent-pm-kit:tools:end -->\n');
    await r.ok("tool_inventory", "proj", "--skill", empty);
    const kept = r.read(`proj/${empty}/SKILL.md`);
    has(kept, 'description: "Keep this description"', "<!-- agent-pm-kit:tools:begin -->\n<!-- agent-pm-kit:tools:end -->");
  },

  "--skill keeps the line of a listed script it does not recognise while the file exists, and drops it with the file": async (r) => {
    const demo = ".agents/skills/mixed",
      line = `- \`${demo}/spot.ps1\` -- Restart the hotspot.`;
    await r.repo("proj", {
      ".gitignore": ".agents/\n",
      [`${demo}/run.py`]: py("Runs."),
      [`${demo}/spot.ps1`]: "restart\n",
      [`${demo}/SKILL.md`]: `---\nname: mixed\n---\n\n<!-- agent-pm-kit:tools:begin -->\n${line}\n- \`${demo}/gone.ps1\` -- Gone.\n<!-- agent-pm-kit:tools:end -->\n`,
    });
    await r.ok("tool_inventory", "proj", "--skill", demo);
    const text = r.read(`proj/${demo}/SKILL.md`);
    has(text, line, "run: Runs.", "spot: Restart the hotspot.");
    assert.ok(!text.includes("gone.ps1"));
  },
});
