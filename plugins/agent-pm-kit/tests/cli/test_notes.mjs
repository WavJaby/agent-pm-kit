// SPDX-License-Identifier: MIT
// notes: extract / pending / stale / ok / move / renames / query over real repositories, the .note store, a code root, linked worktrees. Black-box through tests/tool.mjs; languages are in test_languages.mjs, the commit gate in test_docs_gate.mjs.
import assert from "node:assert/strict";
import fs from "node:fs";
import { cases, NOTES, PRIVATE } from "../repo.mjs";
import { tool } from "../tool.mjs";

const CLEAN = "0 stale, 0 lost, 0 stranded";
const THING = "src/main/java/demo/Thing.java";
const THING_JAVA = "package demo;\n\npublic class Thing {\n    public int run() {\n        return 1;\n    }\n}\n";
const THING_MARKED = THING_JAVA.replace("    public int run", "    /** @@ the scheduler calls this without arguments */\n    public int run");
const HOST_JAVA = "package host;\n\npublic class Host {\n    public void go() {}\n}\n";
const hostMarked = (note) => HOST_JAVA.replace("    public void go", `    /** @@ ${note} */\n    public void go`);
const def = (name, note, body = "    return 1\n") => `def ${name}():\n${note ? `    """@@ ${note}"""\n` : ""}${body}`;
/** Keys an `extract` dry run would file, sorted. */
const appended = (out) =>
  out
    .split("\n")
    .filter((l) => l.startsWith("append"))
    .map((l) => l.split(/\s+/)[1])
    .sort();
const noteFiles = (at) =>
  fs
    .readdirSync(at(`proj/${NOTES}`), { recursive: true })
    .map((f) => f.replaceAll("\\", "/"))
    .filter((f) => f.endsWith(".note"))
    .sort();

const MODULE = `"""What the module does.

@@ module-level note: measured 41.2 ms on the reference host
"""

# Declared on purpose: a private function outside \`__all__\` still keys its note.
__all__ = ["WINDOW", "widen", "Reader", "Config"]

from dataclasses import dataclass

WINDOW: int = 4096
"""What the constant is.

@@ attribute note
"""


def widen(x: int) -> int:
    """Return the widened value.

    @@ first note about widen
    @@ second note about widen
    """
    return x * 2


def _private(x: int) -> int:
    """Internal helper.

    @@ a note on a private symbol
    """
    return x


class Reader:
    """Reads."""

    def read(self) -> int:
        """Read one.

        @@ a note on a method
        """
        return 1

    @property
    def size(self) -> int:
        """How many are readable.

        @@ a note on a property
        """
        return 2


@dataclass
class Config:
    """Settings."""

    flag: bool = False
    """Whether to flag.

    @@ a note on a defaulted field
    """
`;

cases("notes", {
  "python: every marker of every symbol kind is filed in source order; the source keeps its human docstrings and a tool's Default:": async ({ repo, run, ok, read }) => {
    const cli = '#!/usr/bin/env python\n"""A demo command-line tool.\n\n@@ a trap about this tool\n\nDefault: dry-run\n"""\n';
    await repo("proj", { "src/demo/thing.py": MODULE, "src/demo/cli.py": cli });
    const pending = await run("notes", "proj", "pending");
    assert.equal(pending.rc, 1, pending.all);
    assert.equal(appended(await ok("notes", "proj", "extract")).length, 9); // 8 in thing.py, two of them in one docstring, 1 in cli.py
    assert.equal(read("proj/src/demo/thing.py"), MODULE); // the dry run wrote nothing
    assert.match(await ok("notes", "proj", "extract", "--write"), /wrote 2 \.note files/);
    assert.equal(
      read(`proj/${NOTES}/src/demo/thing.py.note`),
      [
        "## <module>\nmodule-level note: measured 41.2 ms on the reference host\n",
        "## WINDOW\nattribute note\n",
        "## widen\nfirst note about widen\n\nsecond note about widen\n",
        "## _private\na note on a private symbol\n",
        "## Reader.read\na note on a method\n",
        "## Reader.size\na note on a property\n",
        "## Config.flag\na note on a defaulted field\n",
      ].join("\n"),
    );
    assert.equal(read(`proj/${NOTES}/src/demo/cli.py.note`), "## <module>\na trap about this tool\n");
    const source = read("proj/src/demo/thing.py");
    assert.ok(!source.includes("@@"), source);
    for (const kept of ["What the module does.", "What the constant is.", "Return the widened value.", "Internal helper.", "Read one.", "How many are readable.", "Whether to flag."]) assert.ok(source.includes(kept), kept);
    assert.match(read("proj/src/demo/cli.py"), /^"""A demo command-line tool\.\n\s*Default: dry-run\n"""$/m);
    await ok("notes", "proj", "pending");
  },

  "store: literal .note text with escaped headings, order for symbols the source lost, query --all, refusals": async ({ repo, put, run, ok, read, at }) => {
    const thing = (first) => `package demo;\n\npublic class Thing {\n${first}\n    /** @@ run trap\n     * ## not a heading\n     * \\## already escaped\n     */\n    public void run() {}\n\n    /** @@ stop trap */\n    public void stop() {}\n}\n`;
    put(`proj/${PRIVATE}/.code-root`, `${at("code")}\n`);
    await repo("code", { [THING]: thing("    /** @@ retry bound */\n    private int max = 3;\n") });
    put("proj/scripts/tool.py", '"""@@ module trap: cold start 3 s"""\ndef second() -> int:\n    """@@ second trap"""\n    return 2\n\n\ndef first() -> int:\n    """@@ first trap\n    ## not a heading\n    """\n    return 1\n');
    put("proj/src/main/java/host/Host.java", hostMarked("host trap"));
    await ok("notes", "proj", "extract", "--write");
    // max renamed in the source, its note rewritten with the file: it goes last. Host.java is gone.
    put(`code/${THING}`, "package demo;\n\npublic class Thing {\n    private int limit = 3;\n\n    public void run() {}\n\n    /** @@replace stop trap 2 */\n    public void stop() {}\n}\n");
    fs.rmSync(at("proj/src/main/java/host/Host.java"));
    await ok("notes", "proj", "extract", "--write");
    const host = `proj/${NOTES}/src/main/java/host/Host.java.note`;
    assert.equal(read(`proj/${NOTES}/@code/${THING}.note`), "## Thing.run\nrun trap\n\\## not a heading\n\\\\## already escaped\n\n## Thing.stop\nstop trap 2\n\n## Thing.max\nretry bound\n");
    assert.equal(read(`proj/${NOTES}/scripts/tool.py.note`), "## <module>\nmodule trap: cold start 3 s\n\n## second\nsecond trap\n\n## first\nfirst trap\n\\## not a heading\n");
    assert.equal(read(host), "## Host.go\nhost trap\n");
    assert.deepEqual(
      (await ok("notes", "proj", "query", "--all")).split(/^(?==== )/m).sort(),
      [
        `=== @code/${THING}#Thing.max ===\nretry bound\n\n`,
        `=== @code/${THING}#Thing.run ===\nrun trap\n## not a heading\n\\## already escaped\n\n`,
        `=== @code/${THING}#Thing.stop ===\nstop trap 2\n\n`,
        "=== scripts/tool.py ===\nmodule trap: cold start 3 s\n\n",
        "=== scripts/tool.py#first ===\nfirst trap\n## not a heading\n\n",
        "=== scripts/tool.py#second ===\nsecond trap\n\n",
        "=== src/main/java/host/Host.java#Host.go ===\nhost trap\n\n",
      ].sort(),
    );
    assert.match(await ok("notes", "proj", "stale"), /^STRANDED src\/main\/java\/host\/Host\.java/m);
    for (const [bad, message] of [
      ["## Host.go\na\n\n## Host.go\nb\n", /appears twice/],
      ["stray\n## Host.go\na\n", /before the first/],
    ]) {
      put(host, bad);
      const r = await run("notes", "proj", "query", "--all");
      assert.notEqual(r.rc, 0, r.all);
      assert.match(r.err, message);
    }
  },

  "same stem, two languages: each source keeps its own .note and keys": async ({ repo, ok, read }) => {
    await repo("proj", { "src/a.py": def("f", "python note"), "src/a.java": "class a {\n    /** @@ java note */\n    void g() {}\n}\n" });
    await ok("notes", "proj", "extract", "--write");
    assert.equal(read(`proj/${NOTES}/src/a.py.note`), "## f\npython note\n");
    assert.equal(read(`proj/${NOTES}/src/a.java.note`), "## a.g\njava note\n");
    assert.equal(await ok("notes", "proj", "query", "--all"), "=== src/a.java#a.g ===\njava note\n\n=== src/a.py#f ===\npython note\n\n");
  },

  "index: rebuilt when missing or older than a .note, digests untouched; a committed rename is proposed until the note moves": async ({ repo, put, ok, git, read, exists, at }) => {
    const body = "    a = 1\n    b = 2\n    c = 3\n    d = 4\n";
    await repo("proj", { "doc.md": "text\n" }, { commit: true });
    put("proj/src/old.py", def("f", "the note", `${body}    return 1\n`));
    await ok("notes", "proj", "extract", "--write"); // stamps a HEAD that does not hold old.py yet, as an extract before the commit does
    const index = `proj/${NOTES}/.notes-index.json`,
      hashes = `proj/${NOTES}/.notes-hashes.json`,
      note = `proj/${NOTES}/src/old.py.note`;
    fs.rmSync(at(index));
    assert.ok((await ok("notes", "proj", "stale")).includes(CLEAN));
    assert.ok(exists(index));
    put(note, "## f\nedited by a pull\n");
    const older = new Date(fs.statSync(at(note)).mtimeMs - 10_000);
    fs.utimesSync(at(index), older, older);
    const digests = read(hashes);
    await ok("notes", "proj", "query", "--all");
    assert.deepEqual(JSON.parse(read(index)), { "src/old.py": { "src/old.py#f": "edited by a pull" } });
    assert.equal(read(hashes), digests);
    await git("proj", "add", "src");
    await git("proj", "commit", "-qm", "add old");
    await git("proj", "mv", "src/old.py", "src/new.py");
    put("proj/src/new.py", def("f", "", `${body}    return 2\n`)); // edited too: no body digest can pair it
    await git("proj", "mv", "doc.md", "other.md");
    await git("proj", "commit", "-qam", "rename");
    await git("proj", "mv", "other.md", "third.md"); // staged non-source rename: once stopped the run
    assert.match(await ok("notes", "proj", "stale"), /proposal: src\/old\.py\n\s+-> src\/new\.py {2}\(git: file rename/);
    put("proj/src/x.py", def("h", "unrelated"));
    await ok("notes", "proj", "extract", "--write"); // a write while the note is stranded keeps the rename base
    assert.match(await ok("notes", "proj", "stale"), /-> src\/new\.py {2}\(git: file rename/);
  },

  "move of a whole file: a note whose symbol the new file lacks stays under the old key and is reported; the others go": async ({ repo, put, run, ok, read, exists, at }) => {
    await repo("proj", { "src/old.py": `"""@@ file note"""\n${def("kept", "kept note")}\n\n${def("gone", "only copy")}` });
    await ok("notes", "proj", "extract", "--write");
    fs.rmSync(at("proj/src/old.py"));
    put("proj/src/new.py", def("kept"));
    const old = `proj/${NOTES}/src/old.py.note`;
    assert.match(await ok("notes", "proj", "move", "src/old.py", "src/new.py", "--write"), /2 notes re-homed src\/old\.py -> src\/new\.py; 1 without a counterpart stay/);
    assert.equal(read(`proj/${NOTES}/src/new.py.note`), "## <module>\nfile note\n\n## kept\nkept note\n");
    assert.equal(read(old), "## gone\nonly copy\n");
    const stale = await ok("notes", "proj", "stale");
    assert.match(stale, /^STRANDED src\/old\.py .*\n\s+only copy$/m);
    assert.match(stale, /0 stale, 0 lost, 1 stranded/);
    // what the report leaves to decide: drop reaches a note whose file is gone, and the last note takes its .note file along
    const unknown = await run("notes", "proj", "drop", "src/old.py#kept", "--write");
    assert.equal(unknown.rc, 1, unknown.all);
    await ok("notes", "proj", "drop", "src/old.py#gone");
    assert.ok(exists(old)); // dry run
    await ok("notes", "proj", "drop", "src/old.py#gone", "--write");
    assert.ok(!exists(old));
    assert.ok((await ok("notes", "proj", "stale")).includes(CLEAN));
  },

  "move --stdin: pairs as UTF-8, non-ASCII symbol names included; an odd word count is refused": async ({ repo, put, ok, read, exec }) => {
    await repo("proj", { "src/m.py": `${def("größe", "note one")}\n\n${def("寬度", "note two")}` });
    await ok("notes", "proj", "extract", "--write");
    put("proj/src/m.py", `${def("höhe")}\n\n${def("高度")}`);
    const [cmd, ...pre] = tool("notes"),
      move = (input) => exec(cmd, [...pre, "move", "--stdin", "--write"], { cwd: "proj", input });
    const odd = await move("src/m.py#größe src/m.py#höhe src/m.py#寬度");
    assert.notEqual(odd.rc, 0, odd.all);
    assert.match(odd.err, /3 words/);
    const moved = await move("src/m.py#größe src/m.py#höhe\nsrc/m.py#寬度 src/m.py#高度\n");
    assert.equal(moved.rc, 0, moved.all);
    assert.equal(read(`proj/${NOTES}/src/m.py.note`), "## höhe\nnote one\n\n## 高度\nnote two\n");
  },

  "stale names a note without text": async ({ repo, put, ok }) => {
    await repo("proj", { "src/m.py": def("f", "a note") });
    await ok("notes", "proj", "extract", "--write");
    put(`proj/${NOTES}/src/m.py.note`, "## f\n");
    put("proj/src/m.py", def("f", "", "    return 2\n"));
    assert.match(await ok("notes", "proj", "stale"), /^STALE   src\/m\.py#f\n\s+\n[^]*1 stale, 0 lost, 0 stranded/m);
  },

  "code root: extract --checkout files a worktree's notes under @code/, the project's own beside them": async ({ repo, put, git, run, ok, read, at }) => {
    put(`proj/${PRIVATE}/.code-root`, `${at("code")}\n`); // no .git in the project: docs on the host, code in another repository
    put("proj/scripts/Host.java", hostMarked("host trap: the exit code is swallowed"));
    await repo("code", { [THING]: THING_JAVA, "scripts/Host.java": HOST_JAVA }, { commit: true }); // Host.java: the project's own relative path
    await git("code", "worktree", "add", "-q", at("wt"), "-b", "feature");
    put(`wt/${THING}`, THING_MARKED);
    assert.deepEqual(appended(await ok("notes", "proj", "extract", "--checkout", at("wt"))), [`@code/${THING}#Thing.run`, "scripts/Host.java#Host.go"]);
    const pending = await run("notes", "proj", "pending"); // no --checkout: the primary checkout, which holds no marker
    assert.equal(pending.rc, 1, pending.all);
    assert.ok(pending.out.includes("scripts/Host.java#Host.go") && !pending.out.includes("@code"), pending.out);
    await ok("notes", "proj", "extract", "--checkout", at("wt"), "--write");
    assert.deepEqual(noteFiles(at), [`@code/${THING}.note`, "scripts/Host.java.note"]);
    const index = () => JSON.parse(read(`proj/${NOTES}/.notes-index.json`));
    assert.deepEqual(Object.keys(index()).sort(), [`@code/${THING}`, "scripts/Host.java"]);
    assert.deepEqual([read(`wt/${THING}`), read(`code/${THING}`)], [THING_JAVA, THING_JAVA]);

    put("wt/scripts/Host.java", hostMarked("code-root note"));
    await git("wt", "add", "scripts/Host.java");
    put(`wt/${THING}`, THING_MARKED); // unstaged: --staged must not see it
    const staged = await run("notes", "proj", "pending", "--checkout", at("wt"), "--staged");
    assert.equal(staged.rc, 1, staged.all);
    assert.ok(staged.out.includes("@code/scripts/Host.java") && !staged.out.includes("Thing"), staged.out);
    put(`wt/${THING}`, THING_JAVA);
    await ok("notes", "proj", "extract", "--checkout", at("wt"), "--write");
    assert.deepEqual([index()["scripts/Host.java"], index()["@code/scripts/Host.java"]], [{ "scripts/Host.java#Host.go": "host trap: the exit code is swallowed" }, { "@code/scripts/Host.java#Host.go": "code-root note" }]);
  },

  "code root: stale judges the primary checkout only; a rename there is proposed and accepted under @code/": async ({ repo, put, git, ok, at }) => {
    put(`proj/${PRIVATE}/.code-root`, `${at("code")}\n`);
    await repo("code", { [THING]: THING_MARKED });
    await ok("notes", "proj", "extract", "--write");
    await git("code", "add", "-A");
    await git("code", "commit", "-qm", "base");
    await git("code", "worktree", "add", "-q", at("wt"), "-b", "feature");
    assert.ok((await ok("notes", "proj", "stale")).includes(CLEAN));
    put(`wt/${THING}`, THING_JAVA.replace("return 1", "return 2"));
    assert.ok((await ok("notes", "proj", "stale")).includes(CLEAN));
    put(`code/${THING}`, THING_JAVA.replace("return 1", "return 3"));
    assert.ok((await ok("notes", "proj", "stale")).includes(`STALE   @code/${THING}#Thing.run\n`));
    await ok("notes", "proj", "ok", "--all", "--write");
    await git("code", "mv", THING, THING.replace("Thing", "Thing2"));
    const moved = await ok("notes", "proj", "stale");
    assert.ok(moved.includes(`STRANDED @code/${THING}`) && moved.includes(`-> @code/${THING.replace("Thing", "Thing2")}`), moved);
    assert.match(await ok("notes", "proj", "renames", "--accept", "--write"), /1 notes re-homed/);
    assert.deepEqual(noteFiles(at), [`@code/${THING.replace("Thing", "Thing2")}.note`]);
  },

  "code root: a foreign checkout, a missing root and a project directory named @code are refused": async ({ repo, put, run, at }) => {
    const refused = async (pattern, ...args) => {
      const r = await run("notes", "proj", "pending", ...args);
      assert.notEqual(r.rc, 0, r.all);
      assert.match(r.all, pattern);
    };
    put(`proj/${PRIVATE}/.code-root`, `${at("code")}\n`);
    await repo("code", { "Host.java": HOST_JAVA });
    await repo("foreign", { "Other.java": HOST_JAVA });
    await refused(/not a worktree of the code root/, "--checkout", at("foreign"));
    put(`proj/${PRIVATE}/.code-root`, `${at("missing")}\n`);
    await refused(/is not a directory/);
    put(`proj/${PRIVATE}/.code-root`, `${at("code")}\n`);
    put("proj/@code/Bad.java", HOST_JAVA);
    await refused(/collides/);
  },

  "plain worktree: --checkout keys its markers project-relative, no @code/": async ({ repo, put, git, ok, at }) => {
    await repo("proj", { [THING]: THING_JAVA }, { commit: true });
    await git("proj", "worktree", "add", "-q", at("wt"), "-b", "feature");
    put(`wt/${THING}`, THING_MARKED);
    assert.deepEqual(appended(await ok("notes", "proj", "extract", "--checkout", at("wt"))), [`${THING}#Thing.run`]);
  },

  "pending --staged in a worktree: its own staged set, a staged rename, a path with a space": async ({ repo, put, git, run, at }) => {
    const body = Array.from({ length: 12 }, (_, i) => `    x${i} = ${i}\n`).join(""); // enough unchanged lines for git to pair the rename
    await repo("proj", { "src/m.py": def("f", "", body), "src/other.py": def("g") }, { commit: true });
    await git("proj", "worktree", "add", "-q", at("wt"), "-b", "feature");
    put("proj/src/other.py", def("g", "main checkout note"));
    await git("proj", "add", "src/other.py"); // the main checkout's staged marker: no business of a worktree commit
    const staged = async (key, ...absent) => {
      const r = await run("notes", "wt", "pending", "--staged");
      assert.equal(r.rc, 1, r.all);
      assert.ok(r.out.includes(key) && absent.every((a) => !r.out.includes(a)), r.out);
    };
    put("wt/src/m.py", def("f", "worktree note", body));
    await git("wt", "add", "src/m.py");
    await staged("src/m.py#f", "src/other.py");
    await git("wt", "reset", "-q", "--hard");
    await git("wt", "mv", "src/m.py", "src/renamed.py");
    put("wt/src/renamed.py", def("f", "note in a renamed file", body));
    await git("wt", "add", "src/renamed.py");
    assert.match(await git("wt", "diff", "--cached", "--name-status"), /^R/);
    await staged("src/renamed.py#f");
    await git("wt", "reset", "-q", "--hard");
    put("wt/src/two words.py", def("g", "note under a spaced name"));
    await git("wt", "add", "src/two words.py");
    await staged("src/two words.py#g");
  },
});
