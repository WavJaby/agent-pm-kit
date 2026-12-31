// SPDX-License-Identifier: MIT
// docs_drift: which name dangles, external roots and own docs, archive exemption, orphans, leaks, visibility, layout, stale generated blocks. Black-box through tests/tool.mjs.
import assert from "node:assert/strict";
import fs from "node:fs";
import { cases, has, lacks, PRIVATE } from "../repo.mjs";

const A = `proj/${PRIVATE}`;
const MARKER = "<!-- index:begin -->\n<!-- index:end -->\n";
/** A document with frontmatter lines. */
const doc = (front, body = "# x\n") => `---\n${front}\n---\n\n${body}`;
/** Files of project proj, no git: { "docs/a.md": text }. */
const seed = (r, files) => {
  for (const [rel, text] of Object.entries({ "pyproject.toml": '[project]\nname = "demo"\n', ...files })) r.put(`proj/${rel}`, text);
};
/** docs_drift with only these checks -> its output; each check's header must be there, so a silent run is no pass. */
const drift = async (r, checks, ...args) => {
  const d = await r.run("docs_drift", "proj", ...checks.flatMap((c) => ["--only", c]), ...args);
  assert.ok(d.rc === 0 || d.rc === 1, d.all);
  has(d.all, ...checks.map((c) => `=== ${c}: `));
  return d.all;
};

cases("docs_drift", {
  "orphan: a folder or data file directly in a live evidence/ that no doc, script or instruction file outside it names": async (r) => {
    const E = `${PRIVATE}/plan/x/evidence`;
    seed(r, {
      [`${PRIVATE}/plan/x/README.md`]: "# x\n\nSee [doc](evidence/byname/a.md), `evidence/bare/`, evidence/slashed, `gates-0175-*` and `evidence/pair-{a,b}.jsonl`, run.csv, `*.log`.\n",
      "scripts/gate.sh": "cat docs/.agent/plan/x/evidence/scripted.json\n",
      [`${E}/byname/a.md`]: "# a\n",
      [`${E}/byname/raw.log`]: "1\n",
      [`${E}/bare/raw.log`]: "1\n",
      [`${E}/slashed/raw.log`]: "1\n",
      [`${E}/gates-0175-one/raw.log`]: "1\n",
      [`${E}/pair-a.jsonl`]: "1\n",
      [`${E}/pair-b.jsonl`]: "1\n",
      [`${E}/run.csv`]: "1\n",
      [`${E}/run.cmd`]: "1\n",
      [`${E}/scripted.json`]: "1\n",
      [`${E}/lost/one.log`]: "1\n",
      [`${E}/lost/two.log`]: "1\n",
      [`${E}/selfish/README.md`]: "# selfish\n\n`evidence/selfish/` and `selfish/raw.log`.\n",
      [`${E}/selfish/raw.log`]: "1\n",
      [`${E}/quiet/notes.log`]: "names lost and alone.log\n",
      [`${E}/alone.log`]: "1\n",
      [`${E}/alone.cmd`]: "1\n",
      [`${PRIVATE}/archive/plan/y/evidence/old.log`]: "1\n",
      [`${PRIVATE}/papers/p/evidence/paper.log`]: "1\n",
    });
    const out = await drift(r, ["orphan"]);
    has(out, "plan/x/evidence/lost/: nothing", "plan/x/evidence/alone.log: nothing", "plan/x/evidence/alone.cmd: nothing", "plan/x/evidence/quiet/: nothing", "plan/x/evidence/selfish/README.md: nothing");
    lacks(out, "byname/", "bare/", "slashed/", "gates-0175", "pair-", "run.c", "scripted", "lost/one", "old.log", "paper.log", "evidence/selfish/:");
    has(out, "=== orphan: 6 ==="); // the five above and plan/x/README.md
  },

  "a link resolves from the citing file's directory and dangles outside the repo; a bare name is judged in the corpus; a public link into docs/.agent is a leak, not a dangling one": async (r) => {
    r.put("outside.md", "beside the repo, not in it\n");
    seed(r, {
      "plugins/skill/references/guide.md": "guide\n",
      [`${PRIVATE}/plan/x/M1.md`]: "Link [guide](../../../../plugins/skill/references/guide.md) and [gone](../../../../plugins/skill/references/gone.md).\n" + "Link [out](../../../../../outside.md) leaves the repo.\nMention `plugins/skill/references/guide.md`, bare `guide.md`, and `nowhere.md`.\n",
      "docs/pub/cite.md": "See [the plan](../.agent/plan/x/M1.md).\n",
    });
    const out = await drift(r, ["dangling", "leak"]);
    has(
      out,
      "links to `../../../../plugins/skill/references/gone.md`, which does not exist",
      "links to `../../../../../outside.md`, which does not exist",
      "names `guide.md`, and no file of that name in the corpus or a declared root",
      "names `nowhere.md`",
      "=== dangling: 4 ===",
      "=== leak: 1 ===",
      "pub/cite.md:1: cites private `.agent/plan/x/M1.md`",
    );
    lacks(out, "links to `../../../../plugins/skill/references/guide.md`", "names `plugins/skill/references/guide.md`", "pub/cite.md: ");
  },

  "external roots: a root-relative name resolves from a declared root, by flag or file; a bare name is not searched for; a root that is no directory is reported": async (r) => {
    r.put("ext/AGENTS.md", "rules\n");
    r.put("ext/tooling/flaky.md", "flaky\n");
    r.put("other/only-flag.md", "flag\n");
    seed(r, { [`${PRIVATE}/report/R1.md`]: "Rules in `AGENTS.md`. Link [flaky](tooling/flaky.md) and mention `tooling/flaky.md`.\n" + "Bare `flaky.md` is not searched for under a root. Shorthand `state/x.md`, a file nowhere `nowhere.md`,\nand a flag-only name `only-flag.md`.\n" });
    const bare = await drift(r, ["dangling"]);
    has(bare, "names `AGENTS.md`", "names `tooling/flaky.md`", "names `only-flag.md`");
    const flagged = await drift(r, ["dangling"], "--external-root", r.at("ext"));
    lacks(flagged, "AGENTS.md", "tooling/flaky.md");
    has(flagged, "names `flaky.md`", "`state/x.md`", "`nowhere.md`");
    r.put(`${A}/.external-roots`, `# declared once for the corpus\n\n${r.at("ext")}\n`);
    lacks(await drift(r, ["dangling"]), "AGENTS.md", "tooling/flaky.md");
    lacks(await drift(r, ["dangling"], "--external-root", r.at("other")), "AGENTS.md", "only-flag.md"); // a flag adds to the declared roots
    has((await r.run("docs_drift", "proj", "--only", "dangling", "--external-root", r.at("no-such-root"))).all, "is not a directory");
  },

  "own docs declared in .external-roots are neither walked nor judged and stay citable; a root inside docs/.agent is a finding": async (r) => {
    seed(r, {
      // human-written: a private kind in public docs/, a dangling link, a repeated id, no README; nothing cites other.md
      "docs/site/guide.md": doc("kind: plan", "# Guide\n\n[gone](nowhere.md)\n\n## S1 one\n\n## S1 again\n"),
      "docs/site/other.md": "# Other\n",
      [`${PRIVATE}/plan/t/README.md`]: doc("kind: plan\none_line: set", "# t\n\n[a](a.md)\n"),
      [`${PRIVATE}/plan/t/a.md`]: doc("kind: plan\none_line: cites the own docs", "# A\n\nSee [guide](../../../site/guide.md) and `other.md`.\n"),
    });
    await r.git("proj", "init", "-q");
    const checks = ["dangling", "orphan", "uncovered", "visibility", "duplicate-id", "kind", "graph"];
    has(await drift(r, checks), "site/guide.md: links to `nowhere.md`", "site/guide.md: kind `plan` outside", "site/guide.md: section id `S1`", "site/other.md");
    r.put(`${A}/.external-roots`, "# the project's own docs site\ndocs/site\n");
    lacks(await drift(r, checks), "site/", "`other.md`");
    r.put(`${A}/.external-roots`, "docs/site\ndocs/.agent/plan\n");
    has(await drift(r, checks), "external root `docs/.agent/plan` is inside docs/.agent");
  },

  "an archived document reports no dangling name and no repeated id; a live copy of its text does, and its link into the archive resolves": async (r) => {
    const body = "Names `gone.md`, links [gone](gone-link.md).\n\n## R1 first\n\n## R1 second\n";
    seed(r, {
      [`${PRIVATE}/archive/plan/old.md`]: doc("kind: plan\none_line: Retired plan kept as history", body),
      [`${PRIVATE}/live.md`]: doc("kind: state\none_line: Live copy of the same text", `${body}A live link into the archive still resolves: [old](archive/plan/old.md).\n`),
    });
    const out = await drift(r, ["dangling", "duplicate-id"]);
    has(out, ".agent/live.md: names `gone.md`", ".agent/live.md: links to `gone-link.md`", ".agent/live.md: section id `R1`");
    lacks(out, "archive/plan/old.md");
  },

  "a corpus-root README is no orphan, an unnamed document is; an evidence doc is exempt from uncovered only; .agents/rules cites, .claude/CLAUDE.md does not": async (r) => {
    seed(r, { "docs/README.md": "# Public index\n", [`${PRIVATE}/README.md`]: "# Private index\n", [`${PRIVATE}/lone.md`]: "# Nothing names this\n", [`${PRIVATE}/plan/t/evidence/run.md`]: "# Uncited run\n" });
    const before = await drift(r, ["orphan", "uncovered"]);
    has(before, "  .agent/lone.md: nothing in docs", "evidence/run.md: nothing in docs");
    lacks(before, "  .agent/README.md:", "  README.md:", "evidence/run.md: no README");
    r.put("proj/.agents/rules/r.md", "See `.agent/lone.md` and [nope](.agent/nope.md).\n");
    r.put("proj/.claude/CLAUDE.md", "See `.agent/plan/t/evidence/run.md` and [nope](.agent/nope2.md).\n");
    const after = await drift(r, ["orphan", "dangling"]);
    has(after, ".agents/rules/r.md: links to `.agent/nope.md`", "evidence/run.md: nothing in docs");
    lacks(after, "  .agent/lone.md:", ".claude/CLAUDE.md");
  },

  "leak: a public doc citing the private corpus by link, backticked path or private-only section id; a private doc citing public is none": async (r) => {
    const ref = (body) => doc("kind: reference", body);
    await r.repo("proj", {
      "pyproject.toml": '[project]\nname = "demo"\n',
      [`${PRIVATE}/STATUS.md`]: "# Status\n",
      [`${PRIVATE}/plan/x.md`]: doc("kind: plan", "## M3 private finding\n\n## R2 shared id\n\nPublic side: [guide](../../link.md), `docs/link.md`, R2. Own side: `docs/.agent/STATUS.md`, M3.\n"),
      "docs/link.md": ref("## R2 public id\n\nSee [the plan](.agent/plan/x.md).\n"),
      "docs/tick.md": ref("Status: `docs/.agent/STATUS.md`.\n"),
      "docs/cite.md": ref("Measured in M3; R2 is public.\n"),
    });
    const out = await drift(r, ["leak"]);
    has(out, "link.md:7: cites private `.agent/plan/x.md`", "tick.md:5: cites private `docs/.agent/STATUS.md`", "cite.md:5: cites private `M3`", "=== leak: 3 ===");
    lacks(out, "`R2`", "x.md:");
    const staged = await r.run("docs_drift", "proj", "--only", "leak", "--staged");
    assert.equal(staged.rc, 0, staged.all); // nothing staged
    has(staged.all, "=== leak: 0 ===");
    await r.git("proj", "add", "docs/tick.md");
    r.put("proj/docs/tick.md", ref("clean on disk\n"));
    const gated = await r.run("docs_drift", "proj", "--only", "leak", "--staged"); // judged as staged, not as on disk
    assert.equal(gated.rc, 1, gated.all);
    has(gated.all, "=== leak: 1 ===", "tick.md:5: cites private");
  },

  "visibility: the private corpus not ignored, a tracked private file, a private kind outside it, the corpus as a gitlink": async (r) => {
    const one = async (needle) => has(await drift(r, ["visibility"]), "=== visibility: 1 ", needle);
    await r.repo("proj", { "pyproject.toml": '[project]\nname = "demo"\n', [`${PRIVATE}/STATUS.md`]: "# Status\n" });
    await one("docs/.agent/: not gitignored");
    r.put("proj/.gitignore", "/docs/.agent/\n");
    has(await drift(r, ["visibility"]), "=== visibility: 0 ");
    await r.git("proj", "add", "-f", `${PRIVATE}/STATUS.md`);
    await one("docs/.agent/STATUS.md: private file is tracked");
    await r.git("proj", "rm", "-q", "--cached", `${PRIVATE}/STATUS.md`);
    r.put("proj/docs/plan.md", doc("kind: plan", "A plan outside .agent.\n"));
    await one("plan.md: kind `plan` outside .agent/");
    fs.rmSync(r.at("proj/docs/plan.md"));
    await r.git(A, "init", "-q", ".");
    await r.git(A, "commit", "-q", "--allow-empty", "-m", "base");
    await r.git("proj", "add", "-f", PRIVATE);
    await one("docs/.agent: staged or tracked as a gitlink");
  },

  "kind: restated, contradicted and retired kinds and a retired status, once each; an archived doc mirroring no live directory; clean docs silent": async (r) => {
    const docs = {
      "report/R2.md": "one_line: derived, nothing written",
      "report/R3.md": "kind: unscheduled-finding\none_line: restated",
      "report/R1.md": "kind: plan\none_line: contradicted",
      "report/R4.md": "kind: plan\none_line: both fields refused\nstatus: done",
      "plan/t/a.md": "kind: run-evidence\none_line: retired kind name",
      "plan/t/b.md": "kind: evidence\none_line: new name\nstatus: stale",
      "plan/t/c.md": "kind: state\none_line: clean working-set kind",
      "reference/t/evidence/e.md": "kind: evidence\none_line: working set\nmeasured: 2026-01-02 on host", // evidence/ under the module mirror writes its kind
      "papers/p/README.md": "kind: paper-study\none_line: restated",
      "archive/plan/t/old.md": "kind: plan\none_line: mirrored, clean",
      "archive/scratch/x.md": "one_line: mirrors nothing",
      "archive/legacy/scratch/y.md": "kind: archive\none_line: legacy", // legacy/: no mirror needed, old kind kept
    };
    seed(r, Object.fromEntries(Object.entries(docs).map(([rel, front]) => [`${PRIVATE}/${rel}`, doc(front)])));
    r.put(`${A}/plan/t/README.md`, doc("kind: plan\none_line: working-set README", `# t\n\n${MARKER}`)); // markers, but below a live top dir: writes its own kind
    const out = await drift(r, ["kind", "archive-mirror"]);
    has(
      out,
      "=== kind: 7 ===",
      ".agent/report/R3.md: kind `unscheduled-finding` restates its path",
      ".agent/report/R1.md: kind `plan` contradicts its path (`unscheduled-finding`)",
      ".agent/report/R4.md: kind `plan` contradicts",
      ".agent/report/R4.md: status `done` is not one of",
      ".agent/plan/t/a.md: kind `run-evidence` is not one of",
      ".agent/plan/t/b.md: status `stale`",
      ".agent/papers/p/README.md: kind `paper-study` restates",
      "=== archive-mirror: 1 ===",
      ".agent/archive/scratch/x.md",
    );
    lacks(out, ...["report/R2.md", "plan/t/c.md", "reference/t/evidence/e.md", "archive/plan/t/old.md", "archive/legacy/scratch/y.md"].map((f) => `.agent/${f}:`), ".agent/plan/t/README.md");
  },

  "generated-stale: a stale index block, a stale data block and a refused one; fresh blocks and the archive silent; --write clears the stale two": async (r) => {
    const block = (rows, file = "evidence/runs.csv") => `# S\n\n<!-- data:begin ${file} -->\n${rows}\n<!-- data:end -->\n`;
    seed(r, {
      "docs/reference/README.md": `# Ref\n\n${MARKER}`,
      "docs/reference/a/README.md": doc("kind: reference\none_line: A", MARKER),
      "docs/reference/a/n.md": doc("one_line: N", "# N\n"),
      [`${PRIVATE}/plan/p/evidence/runs.csv`]: "# uv run bench.py\narm,ms\na,1\n",
      [`${PRIVATE}/plan/p/stale.md`]: block("| old |"),
      [`${PRIVATE}/plan/p/fresh.md`]: block("| arm | ms |\n| --- | --- |\n| a | 1 |"),
      [`${PRIVATE}/plan/p/refused.md`]: block("| keep |", "evidence/none.csv"),
      [`${PRIVATE}/archive/plan/old.md`]: block("| keep |", "x.csv"),
    });
    await r.ok("docs_readme", "proj", "--write", "reference"); // reference/a stays stale
    const out = await drift(r, ["generated-stale"]);
    has(out, "reference/a/README.md: index block stale", ".agent/plan/p/stale.md: data block stale", ".agent/plan/p/refused.md:3:", "data block refused", "=== generated-stale: 3 ===");
    lacks(out, "reference/README.md:", "fresh.md", "archive");
    await r.ok("docs_readme", "proj", "--write");
    await r.ok("docs_data", "proj", "--write", ".agent/plan/p/stale.md");
    has(await drift(r, ["generated-stale"]), "=== generated-stale: 1 ===", "refused.md");
  },

  "one-line: a one_line one word over the limit is a finding, one at the limit is not": async (r) => {
    const words = (n) => Array(n).fill("word").join(" ");
    seed(r, { [`${PRIVATE}/plan/t/long.md`]: doc(`kind: state\none_line: ${words(16)}`), [`${PRIVATE}/plan/t/full.md`]: doc(`kind: state\none_line: ${words(15)}`) });
    has(await drift(r, ["one-line"]), "=== one-line: 1 ===", ".agent/plan/t/long.md: one_line is 16 words, over 15");
  },

  "an unreadable directory among the sources: a dangling link does not end the run": async (r) => {
    seed(r, { "docs/a.md": "# A\n", "scripts/tool.py": "def kept(): pass\n" });
    fs.mkdirSync(r.at("proj/gone"));
    fs.symlinkSync(r.at("proj/gone"), r.at("proj/scripts/broken"), "junction"); // the type counts on Windows only, where a junction needs no privilege
    fs.rmdirSync(r.at("proj/gone"));
    assert.ok(fs.lstatSync(r.at("proj/scripts/broken")).isSymbolicLink());
    const out = await r.run("docs_drift", "proj", "--only", "orphan");
    assert.ok(out.rc === 0 || out.rc === 1, out.all);
    has(out.all, "=== orphan: 1 ===");
    assert.equal(out.err, "");
  },

  "stale-date, paper-source, module-size, module-data, module-path, plan-path: one finding each, a clean neighbour silent; an unknown check is refused": async (r) => {
    const big = "x".repeat(400);
    await r.repo(
      "proj",
      {
        "pyproject.toml": '[project]\nname = "demo"\n',
        "src/a/one.py": `one = 1  # ${"y".repeat(150)}\n`,
        "src/b/two.py": `two = "${"z".repeat(900)}"\n`,
        [`${PRIVATE}/reference/src/a/README.md`]: doc("one_line: a", `${big}\n`),
        [`${PRIVATE}/reference/src/b/README.md`]: doc("one_line: b\nmeasured: 2026-12-01", "# b\n"),
        [`${PRIVATE}/reference/src/gone/README.md`]: doc("one_line: gone", "# g\n"),
        [`${PRIVATE}/plan/src/a/p.md`]: doc("kind: plan", "Updated: 2026-12-01\n\n- 2026-12-05 later\n"),
        [`${PRIVATE}/plan/topic/p.md`]: doc("kind: plan", "Updated: 2026-12-05\n\n- 2026-12-01 earlier\n"),
        [`${PRIVATE}/papers/none/README.md`]: "# n\n",
        [`${PRIVATE}/papers/said/README.md`]: "no-source: paywalled\n",
        [`${PRIVATE}/papers/has/README.md`]: "# h\n",
        [`${PRIVATE}/papers/has/source/main.tex`]: "x\n",
      },
      { commit: true },
    );
    const out = await drift(r, ["stale-date", "paper-source", "module-size", "module-data", "module-path", "plan-path"]);
    has(
      out,
      ...["stale-date", "paper-source", "module-size", "module-data", "module-path", "plan-path"].map((c) => `=== ${c}: 1 ===`),
      "docs/.agent/plan/src/a/p.md: header says 2026-12-01, body has 2026-12-05",
      ".agent/papers/none/README.md: paper-study with no source",
      "chars of its code `src/a/`",
      ".agent/reference/src/b/README.md: `measured:` field",
      ".agent/reference/src/gone/README.md: no code `src/gone/` at HEAD, never deleted",
      ".agent/plan/topic/p.md: `topic/` is no code path",
    );
    const unknown = await r.run("docs_drift", "proj", "--only", "nope");
    assert.notEqual(unknown.rc, 0);
    has(unknown.err, "unknown check(s): nope; known: stale-date, dangling");
  },

  "plan-closed names an archive candidate without asking any worktree for its status": async (r) => {
    await r.repo("proj", { "pyproject.toml": '[project]\nname = "demo"\n', [`${PRIVATE}/plan/t/a.md`]: doc("kind: plan", "# a\n") }, { commit: true });
    await r.git("proj", "worktree", "add", "-q", "../linked");
    const d = await r.traced("docs_drift", "proj", "--only", "plan-closed", "--only", "plan-path"); // plan-path reads HEAD: a run without any git call would prove nothing
    has(d.all, "=== plan-closed: 1 ===", ".agent/plan/t/a.md: candidate");
    assert.ok(d.gits.length > 0);
    assert.deepEqual(
      d.gits.filter((argv) => argv.includes("status")),
      [],
    );
  },
});
