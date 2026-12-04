# Hidden notes

`docs/.agent/hidden-note/` **mirrors the repository**, each stub in its language's own syntax, every doc block in it hand-written. Python: a `.pyi` whose docstrings are the notes. Java: a `.java` skeleton whose Javadoc blocks are the notes. The hooks run everything below; the commands are for inspection and repair.

The mirror is repo-relative, so the path in the tree is the path in the repo:

| source | stub |
| --- | --- |
| `src/mypackage/audio/buffer.py` | `docs/.agent/hidden-note/src/mypackage/audio/buffer.pyi` |
| `scripts/.agent/query/run.py` | `docs/.agent/hidden-note/scripts/.agent/query/run.pyi` |
| `src/main/java/com/x/Foo.java` | `docs/.agent/hidden-note/src/main/java/com/x/Foo.java` |

Both `src/` and `scripts/` are swept (a flat project is swept from its root). Notes are keyed by the file's repo-relative path, dotted, in both trees and every language (`scripts.agent.query.run.probe_function`, `src.main.java.com.x.Foo.Foo.run`; a Java class reads its file name twice).

! **`--package` is a top-level flag and selects the root**: `notes.py --package scripts drift`. It defaults to the single top-level Python package under `src/`, else to `src` when a Java tree is there, so `scripts/` is opt-in for the commands that take a package. `extract` and `stale` scan everything and need no flag.

## Which tree does this fact go in

First test that answers, decides:

- Does the next engineer need it to *use or change* this code correctly? -> source comment.
- Is it a number, a measurement, a failed attempt, or a trap? -> hidden note.
- Is it a decision that outlives this file? -> `docs/.agent/memory/`.

Keep the *conclusion* in source ("window must be >= 4096"), the *evidence* in the note ("2048 drifts 3 cents"). If the note would still make sense with the symbol deleted, it belongs in `docs/.agent/memory/`.

Never restate the signature, the types, or what the code plainly does: such notes look useful and carry nothing. A note records what the code cannot say: a number, what was tried and reverted, why the obvious change is wrong.

**Do not go looking for notes**: the read hook injects a file's notes before an `Edit`/`Write` and after a `Read`. Spend a call on `query` only to search *across* files for a half-remembered symptom ("float64", "ghosting").

## Writing a note

Inline, in the edit you were already making. Nothing else.

```python
WINDOW: int = 4096
"""Window used by the picker.

@@ 2048 drifts 3 cents on the 440Hz probe (n=20)
"""


def analyse(self, hop: int) -> list[float]:
    """Return per-frame energy.

    @@ hop < window//4 makes the picker miss transients. Tried 512 and 256; both
    lose the snare onset. Do not lower this.
    """
```

```java
/**
 * Upper bound on retries.
 * @@ 3 chosen because 4 overflowed the request buffer
 */
private static final int MAX_RETRIES = 3;

/** @@ the no-arg overload is what the scheduler calls; do not remove it */
public void run() { ... }
```

**A note lives in the doc block of the thing it is about** -- the docstring in Python, the Javadoc `/** */` immediately before the declaration in Java. Above the marker = human documentation, stays; marker to end of block = the note, moves to the stub. A block that was *only* a note is deleted outright.

| form | effect |
|---|---|
| `@@ text` | append to the symbol's note (default; never destroys) |
| `@@replace text` | overwrite it |
| `@@drop` | delete it |
| `@@move old.qualified.Name` | re-home that note onto this symbol |
| `@@move old.module` | re-home every note in that file onto this one |
| `@@ok` | the code changed, the note is still right |

**Marker or command: whichever you already know.** In the file already (notes were injected before the Edit): say affirmed / wrong / obsolete / re-homed in the same edit, at no extra call. The `ok` / `drop` / `move` commands are for a stop-time report about a file not in context, for N notes at once, or for a note whose symbol is already deleted.

- Fires only at the **start of a line inside a doc block** (after the ` * ` leader in Javadoc) -- `@@` mid-sentence, in a URL, or in a pasted diff never triggers.
- **Doc blocks, never plain comments.** Ownership is the language's own: Python's module docstring = the file's note, a function's = that function's, an attribute's = the string literal at its own indent below; Java's `/** */` before `package` = the file's note, before a declaration = that declaration's, and a field with several declarators (`int a, b;`) gives it to `a`.
- Java keys a method by bare name unless the class overloads it, then by `name(Type,Type)` -- `Foo.run()` and `Foo.run(int,Map<String,T>)`. Adding the first overload re-keys the existing note; it comes back as `LOST` with a proposal.
- ! **the note is visible until it is extracted**: a docstring prints in `--help` / `__doc__`, a Javadoc is what `javadoc` publishes.
- Unknown verbs, and a `@@move` matching nothing, are refused with file and line.

## Three ways in, and only three

1. **Create: `@@` in the doc block, while changing that code.** No command creates a note.
2. **Operate on existing notes: the CLI** (`ok` / `drop` / `move` / `rehome`; stubs only, never the source).
3. **Hand-editing a stub: repair only**, when a stub will not parse (`notes.py` then refuses: "exists but does not parse … refusing to regenerate over unreadable notes"). Put the doc block where the language expects one: a Python docstring inside the body for a function or class, or for an attribute a string literal on the line below **at the attribute's own indent**; a Javadoc on the lines immediately above the declaration. Never hand-edit to *author* a note.

## The commit gate

**A hidden note must never reach the repository.**

`hooks/pre-commit` refuses a commit whose **staged** files carry unextracted notes or an undeclared `Default:`. It checks and fails, **never rewrites** (a rewriting hook would strip markers from files the author never staged). `--no-verify` skips it deliberately.

Install with `git_hooks.py --init`, which adds a **marked block** (`# >>> project-docs pre-commit >>>` ... `# <<< project-docs pre-commit <<<`) to `pre-commit`, creating a `#!/bin/sh` file if there is none. The block calls the plugin launcher (`node ~/.agent-pm-kit/launch.mjs pre-commit`), so it survives a plugin upgrade. Another tool's shell hook is kept: the block goes after its body (above a trailing `exit`), and a failure there still stops the commit. A non-shell hook is refused, never rewritten. `--uninstall` removes only the block. It installs wherever git reads hooks from (`core.hooksPath` included).

The Stop hook reports when the gate is absent: git hooks are per-clone and gone after a fresh clone.

! the gate only sees what git tracks -- everything under a gitignored `scripts/`, `test/` or `docs/.agent/` is covered by the Stop hook and by nothing else.

## Extraction is deferred, on purpose

The Stop hook **reports** unextracted markers; it does not extract: stripping the marker from source forces a re-read before the next edit of that file (median file ~2,000 tokens, largest measured **~70,000**). An unextracted marker is already the note; only automatic injection waits.

⇒ run `notes.py extract --write` where the write is free or already paid: **before a compact**, **before a commit**, or at any stopping point.

! **do not defer indefinitely**: an unextracted note prints in `--help`, renders in `javadoc`, and is one `git commit --no-verify` from shipping. A session is fine; a month is not.

## Acting on a report

The Stop hook blocks the turn and hands you one of these. The turn simply has not ended: keep working normally (read, follow relations, edit, test) and stop when the work is done.

`notes-stop.mjs` runs notes first; if they report nothing, `docs_drift.py` runs the seven gating checks (`dangling`, `orphan`, `uncovered`, `paper-source`, `duplicate-id`, `stale-date`, `index-vs-file`; not `stale-symbol`).

- A finding raised and then declined joins the baseline: reported once, not on every document edit.
- It only looks when a document moved (mtime/size fingerprint of `docs/**/*.md` plus `CLAUDE.md`/`AGENTS.md`). ! The fingerprint does **not** cover `scripts/`, which `orphan` and `uncovered` also read as referrers: after deleting a reference only from a script, run `docs_drift.py` by hand.

A note's key encodes both the symbol and where its file sits, so each report says which half broke.

| report | means | do |
|---|---|---|
| `STALE` | symbol still there, its source moved since the note was affirmed | re-read it, then `@@ok` / `@@replace` if you are in the file, else `ok <name>... --write` |
| `LOST` | symbol gone, file is not -- renamed in place, moved to another file, or deleted | `@@move <old>` at the new symbol, or `move <old> <new> --write`; gone for good -> `drop <name> --write` |
| `STRANDED`, renamed | the file moved or was renamed | `@@move <old.module>` in the new file's **module docstring**, or `move <old.module> <new.module> --write` |
| `STRANDED`, deleted | the file is gone for good | read the notes, then delete the stub by hand; it is the only copy |
| `ORPHAN` | a note's symbol vanished during a sync | re-home it; `--accept-orphans` discards the text with it |
| `proposal:` | the tool found where it probably went | confirm, then `renames --accept --write` for all of them |

A **directory** move reports as several `STRANDED` and has no marker form: `notes.py rehome old.package new.package --write`.

A `proposal:` comes from one of two exact signals, never fuzzy matching, and never applies itself:

- **digest** -- exactly one symbol in the repo now has that note's old body, byte for byte, signature excluded.
- **git** -- the move was staged, so `git diff --cached -M` pairs it (`similarity 095%`). An *unstaged* move pairs with nothing.

**Bulk**: one call, never N:

| situation | one call |
|---|---|
| many notes stale after a sweep | `ok --all --write` (prints each; read them) |
| notes on symbols you deleted | `drop <name>... --write` |
| many renames, bodies distinct | `renames --accept --write` |
| many renames, bodies identical -> ambiguous | pipe the pairing into `notes.py move --stdin --write`, one `OLD NEW` pair per line |

Byte-identical bodies produce `? N symbols share its digest` and no proposal: take the pairing from whatever knows it (the rename's sed script, a git diff, a loop over names) via `--stdin`.

Reordering functions inside a file changes no digest and is not reported. Moving one to another file is `LOST` with a proposal.

Up to **3 interruptions per user message**; past that they arrive as notes and the turn ends. Whatever is still open is raised again on your next message.

## Commands

In `tools/`, beside `SKILL.md`; project root as in SKILL.md, Tools (git not required).

```bash
N=<skill-dir>/tools/notes.py
uv run $N query <substring>   # matches qualified names AND note bodies
uv run $N stale               # stale + lost + stranded, with proposals
uv run $N renames             # just the rename proposals
uv run $N extract             # what the @@ markers would do
uv run $N extract --write     # markers -> stubs, then strip them from source
uv run $N ok --all            # --write affirms every stale note at once
uv run $N drop <name>...      # --write deletes notes, incl. ones whose symbol is gone
uv run $N move <old> <new>    # --write re-homes one note, source untouched
uv run $N move --stdin        # --write takes OLD NEW pairs from a pipe
uv run $N renames --accept    # --write applies every proposal at once
uv run $N rehome <old> <new>  # --write moves a stub subtree
uv run $N drift -v            # orphans + symbols with no note yet
uv run $N sync --write        # regenerate signatures, carry notes
```

Everything is read-only without `--write`. `extract` takes no `--package`; `sync`/`drift`/`query` do, and default to the repo's single top-level package -- name the subpackage, `--package src.mypackage.audio` or `--package src.main.java.com.x`. `--package` comes **before** the subcommand.

It never copies source documentation into this tree, and cannot pair a symbol that was renamed *and* re-annotated: that shows as one orphan plus one unannotated symbol; connecting them is your judgement.

## Languages

`notes.py` is a language-neutral core over one `Backend` per language: `tools/_lang.py` is the contract, `_lang_python.py` and `_lang_java.py` the implementations. The core owns keys, digests, the index, every report and every command; a backend owns how its language spells a definition, a doc block and a stub.

A backend provides `parse` (source *or* stub text -> symbols with their doc blocks; one function for both, so a key is the same in either tree), `stubs` (signatures-only text), `transplant` (notes into stub text), `strip` (note half out of source doc blocks), `shape` (the code with documentation set aside: the invariant `extract` checks before writing a source file), `skip`, `default_package`, plus its suffixes.

Adding a language: one `_lang_<name>.py`, one line in `backends()` in `_lang.py`, its suffix in the `SOURCE_SUFFIXES` list both hooks carry (they cannot import Python), and a leg in `selftest.py` -- a backend without one has not been shown to work.
