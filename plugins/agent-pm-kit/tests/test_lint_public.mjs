// SPDX-License-Identifier: MIT
// tools/lint_public.ts in throwaway repos: every pattern, the allowed values, the denylist, leaks out of public docs, a history that holds what the tree no longer does, usage errors.
// Values that look personal are joined at run time: the check reads this file too.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { main } from "../../../tools/lint_public.ts";
import { SID } from "./harness.mjs";

const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "lint-public-")));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
for (const k of Object.keys(process.env)) if (/^GIT_/i.test(k)) delete process.env[k]; // a hook's GIT_DIR would redirect every git call

const EMAIL = ["ab", "corp-test.invalid"].join("@");
let repos = 0;
/** A fresh repo: { git, put, commit -> short sha, lint -> { rc, out } }. */
function repo() {
  const root = path.join(tmp, `r${repos++}`);
  const git = (...args) => {
    const r = spawnSync("git", ["-c", "commit.gpgsign=false", "-c", "core.autocrlf=false", "-c", "user.name=fixture", "-c", "user.email=fixture@example.invalid", ...args], { cwd: root, encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  /** rel -> text; null deletes the file. */
  const put = (files) => {
    for (const [rel, text] of Object.entries(files)) {
      const file = path.join(root, rel);
      if (text === null) {
        fs.rmSync(file);
        continue;
      }
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, text);
    }
  };
  const commit = (files) => {
    put(files);
    git("add", "-A");
    git("commit", "-q", "-m", "c");
    return git("rev-parse", "HEAD").slice(0, 7);
  };
  const lint = (...args) => {
    const out = [];
    const rc = main(args, root, (line) => out.push(line));
    return { rc, out };
  };
  fs.mkdirSync(root);
  git("init", "-q", "-b", "main");
  return { root, git, put, commit, lint };
}
const verdict = (hits, rest) => `lint_public: ${hits ? "FAIL" : "PASS"} ${hits} hits, ${rest}`;

const hex = ["012345", "6789ab"].join("");
const CASES = [
  ["home path", ["C:", "Users", "someone"].join("\\"), ["C:", "Users", "Public"].join("\\")],
  ["home path", ["", "home", "someone"].join("/"), ["", "home", "runner"].join("/")],
  ["home path", ["", "Users", "someone"].join("/"), ["x", "Users", "someone"].join("/")],
  ["email", EMAIL, ["ab", "example.com"].join("@")],
  ["uuid", [hex.slice(0, 8), "0000", "4000", "8000", hex].join("-"), SID],
  ["account hash", hex, "7bc0261905eb"],
  ["token", ["ghp", "a".repeat(10)].join("_"), ["ghp", "a".repeat(9)].join("_")],
];
test("every pattern: the value is a hit, its clean neighbour is not", () => {
  const r = repo();
  r.put(Object.fromEntries(CASES.map(([, value, clean], i) => [`${i}.txt`, `x ${clean} y\nx ${value} y\n`])));
  assert.deepEqual(r.lint(), { rc: 1, out: [...CASES.map(([kind, value], i) => `${i}.txt:2: ${kind}: ${value}`), verdict(CASES.length, `${CASES.length} files, denylist absent`)] });
});

test("a file name is scanned as line 0; an ignored file is not scanned", () => {
  const r = repo();
  r.put({ [`${EMAIL}.txt`]: "", ".gitignore": "*.log\n", "x.log": EMAIL });
  assert.deepEqual(r.lint().out, [`${EMAIL}.txt:0: email: ${EMAIL}.txt`, verdict(1, "2 files, denylist absent")]);
});

test("a letter of any script before a value joins it", () => {
  const r = repo();
  r.put({ "a.txt": `\u4e2d${hex}\n` });
  assert.equal(r.lint().rc, 0);
});

test("nothing to scan fails", () => assert.deepEqual(repo().lint(), { rc: 1, out: [verdict(0, "0 files, denylist absent")] }));

test("denylist: default file, --denylist, comments, a pattern that does not compile", () => {
  const r = repo();
  r.put({ ".gitignore": "docs/.agent/\n", "a.txt": "The Quux and the zork\n", "docs/.agent/.public-denylist": "# words\n\nquux\n", "other": "zork\n", "bad": "ok\n(secret\n" });
  assert.deepEqual(r.lint().out, ["a.txt:1: denylist line 3: Quux", verdict(1, "4 files, denylist read")]);
  assert.deepEqual(r.lint("--denylist", path.join(r.root, "other")).out, ["a.txt:1: denylist line 1: zork", "other:1: denylist line 1: zork", verdict(2, "4 files, denylist read")]);
  assert.throws(
    () => r.lint("--denylist", path.join(r.root, "bad")),
    (e) => e.message.includes("denylist line 2") && !e.message.includes("secret"),
  );
});

test("a public doc citing the private corpus, by path or by an id only a private doc defines", () => {
  const r = repo();
  r.put({
    ".gitignore": "docs/.agent/\n",
    "docs/.agent/plan/x.md": "## R7 Private\n## R8 Both\n",
    "docs/own.md": "## R8 Public\n",
    "docs/guide.md": "# Guide\nSee [plan](.agent/plan/x.md).\nPer R7 and R8.\n",
    "src.md": "docs/.agent/plan/x.md, R7\n",
  });
  assert.deepEqual(r.lint().out, ["docs/guide.md:2: private ref: .agent/plan/x.md", "docs/guide.md:3: private ref: R7", verdict(2, "4 files, denylist absent")]);
});

test("a tracked private file, and the private repo as a gitlink", () => {
  const file = repo();
  file.commit({ "docs/.agent/HANDOFF.md": "# handoff\n" });
  assert.deepEqual(file.lint().out, ["docs/.agent/HANDOFF.md:0: private path: docs/.agent/HANDOFF.md", verdict(1, "1 files, denylist absent")]);
  const link = repo();
  const head = link.commit({ "a.txt": "clean\n" });
  link.git("update-index", "--add", "--cacheinfo", `160000,${link.git("rev-parse", "HEAD")},docs/.agent`);
  link.git("commit", "-q", "-m", "link");
  fs.mkdirSync(path.join(link.root, "docs", ".agent"), { recursive: true });
  assert.deepEqual(link.lint().out, ["docs/.agent:0: private gitlink: docs/.agent", verdict(1, "1 files, denylist absent")]);
  assert.match(link.lint("--history").out[0], /^[0-9a-f]{7} docs\/\.agent:0: private gitlink: docs\/\.agent$/);
  assert.equal(link.lint("--history", head).rc, 0);
});

test("--history finds what a later commit removed, at the commit that brought it", () => {
  const r = repo();
  const first = r.commit({ "notes.txt": `contact ${EMAIL}\n`, "docs/guide.md": "See .agent/plan/x.md\n" });
  r.commit({ "notes.txt": "clean\n", "docs/guide.md": null });
  assert.equal(r.lint().rc, 0);
  const out = [`${first} docs/guide.md:1: private ref: .agent/plan/x.md`, `${first} notes.txt:1: email: ${EMAIL}`];
  assert.deepEqual(r.lint("--history"), { rc: 1, out: [...out, "lint_public --history HEAD: FAIL 2 hits, 2 commits, 3 blobs, denylist absent"] });
  assert.deepEqual(r.lint("--history", first).out, [...out, `lint_public --history ${first}: FAIL 2 hits, 1 commits, 2 blobs, denylist absent`]);
  assert.throws(() => r.lint("--history", "no-such-rev"), /git rev-list/);
});

test("--history covers a merged branch and content only the merge commit holds", () => {
  const r = repo();
  r.commit({ "a.txt": "base\n" });
  r.git("checkout", "-q", "-b", "side");
  const side = r.commit({ "side.txt": `${EMAIL}\n` });
  r.commit({ "side.txt": "clean\n" });
  r.git("checkout", "-q", "main");
  r.commit({ "b.txt": "main\n" });
  r.git("merge", "-q", "--no-ff", "--no-commit", "side");
  const merge = r.commit({ "evil.txt": `${hex}\n` });
  r.commit({ "evil.txt": null });
  assert.deepEqual(r.lint("--history").out, [`${side} side.txt:1: email: ${EMAIL}`, `${merge} evil.txt:1: account hash: ${hex}`, "lint_public --history HEAD: FAIL 2 hits, 6 commits, 5 blobs, denylist absent"]);
});

test("command line: an unknown option exits 2, --help 0", () => {
  const cli = (...args) => spawnSync(process.execPath, [path.join(import.meta.dirname, "../../../tools/lint_public.ts"), ...args], { encoding: "utf8" });
  const bad = cli("--nope"),
    help = cli("--help");
  assert.deepEqual([bad.status, bad.stdout, help.status], [2, "", 0]);
  assert.match(help.stdout, /--history \[REV\]/);
});
