# Hidden notes

Sections: which tree a fact goes in · writing a note · the three ways in · the selftest · the commit gate · why extraction is deferred · acting on a Stop-hook report · commands · languages.

Source comments are for the human engineer: relationships, flow, architecture, purpose. Everything written for *you* -- experiment data, measurements, traps, "tried it, reverted it, here is why" -- goes in a parallel tree of annotated, signatures-only stubs that is gitignored and ships nowhere.

`docs/.agent/hidden-note/` **mirrors the repository**, each stub in its language's own syntax, and every doc block in it was hand-written. Python: a `.pyi` whose docstrings are the notes. Java: a `.java` skeleton -- Javadoc's idea run backwards, an interface-shaped file whose `/** */` blocks are for the agent instead of the public -- whose Javadoc blocks are the notes. The hooks run everything below; the commands are for inspection and repair.

The mirror is repo-relative, so the path in the tree is the path in the repo:

| source | stub |
| --- | --- |
| `src/mypackage/audio/buffer.py` | `docs/.agent/hidden-note/src/mypackage/audio/buffer.pyi` |
| `scripts/.agent/query/run.py` | `docs/.agent/hidden-note/scripts/.agent/query/run.pyi` |
| `src/main/java/com/x/Foo.java` | `docs/.agent/hidden-note/src/main/java/com/x/Foo.java` |

Both `src/` and `scripts/` are swept (a flat project is swept from its root) -- `scripts/.agent` starts with a dot, the same reason ripgrep/ruff skip it by default. Notes are keyed by the file's identity -- its repo-relative path, dotted -- in both trees and every language (`scripts.agent.query.run.probe_function`, `src.main.java.com.x.Foo.Foo.run`), including for directories Python could never name. A Java class reads its file name twice; that is one naming rule for every language, not a bug.

! **`--package` is a top-level flag and selects the root**: `notes.py --package scripts drift`. It defaults to the single top-level Python package under `src/`, else to `src` when a Java tree is there, so `scripts/` is opt-in for the commands that take a package. `extract` and `stale` scan everything and need no flag.

## Which tree does this fact go in

Ask what the reader needs it for. First test that answers, decides:

- Does the next engineer need it to *use or change* this code correctly? -> source comment.
- Is it a number, a measurement, a failed attempt, or a trap? -> hidden note.
- Is it a decision that outlives this file? -> `docs/.agent/memory/`.

A source comment saying "window=2048 drifts 3 cents" is in the wrong tree: it dates, it bloats the diff, and it is not what a human reader needs to change the function. Keep the *conclusion* in source ("window must be >= 4096"), the *evidence* in the note. If the note would still make sense with the symbol deleted, it belongs in `docs/.agent/memory/`.

Do not restate the signature, the types, or what the code plainly does -- that is the one failure mode worth naming, because it produces notes that look useful and carry nothing. A note earns its place by recording something the code cannot say: a number, what was tried and reverted, why the obvious change is wrong.

**You do not go looking for notes.** They arrive on their own -- the read hook injects a file's notes before an `Edit`/`Write` and after a `Read`. Spend a call on `query` only to search *across* files for a symptom you half remember ("float64", "ghosting"), never to fetch notes for a file you are about to open.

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

**A note lives in the doc block of the thing it is about** -- the docstring in Python, the Javadoc `/** */` immediately before the declaration in Java. Everything above the marker is the human documentation and stays; everything from the marker to the end of the block is the note and moves to the stub. A block that was *only* a note is deleted outright rather than left empty.

| form | effect |
|---|---|
| `@@ text` | append to the symbol's note (default; never destroys) |
| `@@replace text` | overwrite it |
| `@@drop` | delete it |
| `@@move old.qualified.Name` | re-home that note onto this symbol |
| `@@move old.module` | re-home every note in that file onto this one |
| `@@ok` | the code changed, the note is still right |

**Marker or command? Whichever you already know.** The read hook injects a file's notes *before* the Edit, so when you change something and can already see that its note is now affirmed, wrong, obsolete or re-homed, say so in the same edit -- it costs no extra call and the Stop hook never has to interrupt at all. `ok` / `drop` / `move` exist as commands for the other case: a report told you at stop time, the file is not in context, and re-opening it to write one line is the expensive route. The commands are also the only way to touch N notes at once, or a note whose symbol is already deleted.

- Fires only at the **start of a line inside a doc block** (after the ` * ` leader in Javadoc) -- `@@` mid-sentence, in a URL, or in a pasted diff never triggers.
- **Doc blocks, never plain comments.** Ownership is the language's own: Python's module docstring = the file's note, a function's = that function's, an attribute's = the string literal at its own indent below; Java's `/** */` before `package` = the file's note, before a declaration = that declaration's, and a field with several declarators (`int a, b;`) gives it to `a`. **A doc block can't be re-homed by editing the code around it** -- the old comment form could (its fallback was "the next symbol below"), which let a left-behind marker silently drift onto the wrong symbol.
- Java keys a method by bare name unless the class overloads it, then by `name(Type,Type)` -- `Foo.run()` and `Foo.run(int,Map<String,T>)`. Adding the first overload re-keys the existing note; it comes back as `LOST` with a proposal.
- ! **the note is visible until it is extracted.** A docstring is a runtime object (`--help`, `__doc__`) and a Javadoc is what `javadoc` publishes. That is the cost of exact ownership, and it is why a commit is one of the boundaries extraction belongs at.
- Unknown verbs, and a `@@move` matching nothing, are refused with file and line.

## Three ways in, and only three

1. **Writing a note: `@@` inside the doc block of the thing it is about, while you are already changing that code.** A note is written where the fact was learned and lands in the stub instead of shipping. This is the only way to *create* a note — no command does it.
2. **Operating on notes that already exist: the CLI.** `ok` / `drop` / `move` / `rehome` touch the stubs and never open the source. They are also the only way to act on N notes at once, or on one whose symbol is already gone.
3. **Hand-editing a stub: repair only.** A stub that will not parse makes `notes.py` refuse outright ("exists but does not parse … refusing to regenerate over unreadable notes"), so no command can reach it and hand-editing is the way back. Put the doc block where the language expects one: a Python docstring inside the body for a function or class, or for an attribute a string literal on the line below **at the attribute's own indent**; a Javadoc on the lines immediately above the declaration. Hand-editing to *author* a note is off the path — it puts the note somewhere you were not looking when you learned the fact.

## The commit gate

**A hidden note must never reach the repository.** The whole point is that the source ships only what a human engineer needs -- what this function does, how it works, what it relates to -- while the experiments, the traps and the measurement that motivated a constant stay out of it. An unextracted `@@` is agent-facing text sitting in the source, so a commit is the one boundary where extraction stops being optional.

`hooks/pre-commit` refuses a commit whose **staged** files carry unextracted notes or an undeclared `Default:`. It checks and fails -- **it never rewrites** (a rewriting hook would strip markers from files the author never staged). Staged-only scope also means the check can't be walked around and never fails over a file the author didn't touch. `--no-verify` skips it deliberately.

Install with `git_hooks.py --init`, which adds a **marked block** (`# >>> project-docs pre-commit >>>` ... `# <<< project-docs pre-commit <<<`) to `pre-commit`, creating a `#!/bin/sh` file if there is none. The block calls the plugin launcher (`node ~/.agent-pm-kit/launch.mjs pre-commit`); the launcher runs the plugin root the last session start recorded, so the block survives a plugin upgrade (a copy would be a second version that ages). Another tool's shell hook is kept: the block goes after its body (above a trailing `exit`), and a failure there still stops the commit. A non-shell hook is refused, never rewritten. `--uninstall` removes only the block. It installs wherever git actually reads hooks from -- a project setting `core.hooksPath` makes `.git/hooks` invisible otherwise.

**The Stop hook reports when the gate is absent**, because git hooks are per-clone, never committed, and gone after a fresh clone -- the one thing standing between a note and the repository is also the easiest thing to be silently missing. That check is two file reads inline, not a `uv run`, so an ordinary turn still costs no Python.

! it only sees what git tracks -- everything under a gitignored `scripts/`, `test/` or `docs/.agent/` is covered by the Stop hook and by nothing else.

## Extraction is deferred, on purpose

The Stop hook **reports** unextracted markers; it does not extract. Extraction strips the marker out of the source, and that external write means the next edit of that file must re-read it first -- a real cost (median file ~2,000 tokens, largest measured **~70,000**), paid on a file you'd just finished editing yourself.

Deferring loses nothing: **an unextracted marker is already the note**, sitting in the source where any reader sees it — more visible than the stub, not less. Only automatic injection waits.

⇒ run `notes.py extract --write` at a boundary where the write is free or already paid: **before a compact** (the context is being discarded anyway), **before a commit**, or at any stopping point. A pre-commit hook can enforce it, but as a *check that fails*, never a rewrite — a hook that rewrites leaves the staged content out of step with the working tree. Note that in a repo where `scripts/` or `test/` is untracked, a pre-commit check cannot see markers there at all.

! **do not defer indefinitely.** Ownership no longer drifts (a doc block moves with its symbol), but an unextracted note is agent-facing text sitting in a human-facing doc block: it prints in `--help`, renders in `javadoc`, and is one `git commit --no-verify` from shipping. A session is fine; a month is not.

## Acting on a report

The Stop hook blocks the turn and hands you one of these. Blocking does not put you in a narrow fix-this-and-stop mode: the turn simply has not ended, so read files, follow the relations you just noticed, edit, run tests, and stop when the work is actually done. A report is one more thing on the list, not a detour that closes the list.

**`notes-stop.mjs` carries two checks.** Notes run first -- they're the half that can lose data; if they report nothing, `docs_drift.py` runs the seven gating checks (`dangling`, `orphan`, `uncovered`, `paper-source`, `duplicate-id`, `stale-date`, `index-vs-file`). `stale-symbol` is excluded: it's a list to read, not a number to drive to zero, and the only check that loads griffe (noticeably slower than the rest).

- **One hook, one block channel, one loop guard.** Two hooks would block twice and cap at six interruptions instead of three, and exactly one JSON object may reach stdout — a second write is malformed output, not a second report. The `MAX_BLOCKS` count is shared across both halves.
- **A baseline, not a gate.** The first run on a project *adopts* whatever findings already exist and stays silent; only what appears afterwards blocks. A finding raised and then declined joins the baseline, so it is reported once rather than on every document edit. Nothing is stored that `docs_drift.py` cannot recompute.
- **It only looks when a document moved**, keyed on an mtime/size fingerprint of `docs/**/*.md` plus `CLAUDE.md`/`AGENTS.md`. An unchanged tree costs ~0.15s and starts no Python. ! that fingerprint does **not** cover `scripts/`, which `orphan` and `uncovered` also read as referrers — a reference deleted only from a script is noticed at the next document edit, not immediately. Run `docs_drift.py` by hand when that is the change you just made.

A note's key encodes both the symbol and where its file sits, so each report says which half broke.

| report | means | do |
|---|---|---|
| `STALE` | symbol still there, its source moved since the note was affirmed | re-read it, then `@@ok` / `@@replace` if you are in the file, else `ok <name>... --write` |
| `LOST` | symbol gone, file is not -- renamed in place, moved to another file, or deleted | `@@move <old>` at the new symbol, or `move <old> <new> --write`; gone for good -> `drop <name> --write` |
| `STRANDED`, renamed | the file moved or was renamed | `@@move <old.module>` in the new file's **module docstring**, or `move <old.module> <new.module> --write` |
| `STRANDED`, deleted | the file is gone for good | read the notes, then delete the stub by hand; it is the only copy |
| `ORPHAN` | a note's symbol vanished during a sync | re-home it; `--accept-orphans` discards the text with it |
| `proposal:` | the tool found where it probably went | confirm, then `renames --accept --write` for all of them |

A **directory** move reports as several `STRANDED` and is the one case with no marker -- it edits no file's contents, so there is nowhere to put one. Use `notes.py rehome old.package new.package --write`.

Two signals produce a `proposal:` without you writing anything. Neither is fuzzy matching:

- **digest** -- exactly one symbol in the repo now has that note's old body, byte for byte, signature excluded. Binary, and required to be unique.
- **git** -- the move was staged, so `git diff --cached -M` pairs it and its own similarity score is carried through (`similarity 095%`). An *unstaged* move pairs with nothing.

Neither ever applies itself, and nothing here computes a similarity of its own.

**Bulk.** One mechanical change can put dozens of notes in one state at once, and the answer is never N calls:

| situation | one call |
|---|---|
| many notes stale after a sweep | `ok --all --write` (prints each; read them) |
| notes on symbols you deleted | `drop <name>... --write` |
| many renames, bodies distinct | `renames --accept --write` |
| many renames, bodies identical -> ambiguous | pipe the pairing into `notes.py move --stdin --write`, one `OLD NEW` pair per line |

Ambiguity is the case worth knowing: several symbols whose bodies are byte-identical produce `? N symbols share its digest` and no proposal, because nothing can tell them apart. The pairing has to come from whatever actually knows it -- the sed script that did the rename, a git diff, a loop over names -- and `--stdin` takes it.

**Pure movement never goes stale.** Reordering functions inside a file changes no digest at all -- spans hash content, not line numbers -- and is not reported. Moving one to another file is `LOST` with a proposal, since only the qualified name changed.

Fixing one report can uncover the next, and each is raised -- up to **3 interruptions per user message**. Past that they keep arriving as notes and the turn ends. Nothing is lost either way: unstripped `@@` markers stay in the source, stranded stubs stay on disk, and a digest is only re-stamped by an explicit affirmation, so whatever is still open is raised again on your next message.

## Commands

In `tools/`, beside `SKILL.md`. Run from anywhere inside the project -- the root is the nearest `docs/.agent` inside the nearest git repo (else that repo); with no repo, the nearest `docs/.agent`, else `pyproject.toml`, so git is not required. `uv` resolves its own dependencies from inline PEP 723 metadata, so nothing touches the project environment.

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

Everything is read-only without `--write`. `extract` takes no `--package` (it scans the source root itself); `sync`/`drift`/`query` do, and default to the repo's single top-level package -- name the subpackage, `--package src.mypackage.audio` or `--package src.main.java.com.x`. `--package` comes **before** the subcommand.

Two things it will not do: it never copies source documentation into this tree, and it cannot pair a symbol that was renamed *and* re-annotated -- that shows up as one orphan plus one unannotated symbol, and connecting them is your judgement.

## Languages

`notes.py` is a language-neutral core over one `Backend` per language: `tools/_lang.py` is the contract, `_lang_python.py` and `_lang_java.py` the two implementations. The core owns keys, digests, the index, every report and every command; a backend owns how its language spells a definition, a doc block and a stub.

A backend provides seven things -- `parse` (source *or* stub text -> symbols with their doc blocks; the same function for both, so a key is the same key in either tree), `stubs` (signatures-only text), `transplant` (put notes into stub text), `strip` (take the note half out of source doc blocks), `shape` (the code with documentation set aside, the invariant `extract` checks before it writes a source file), `skip`, `default_package` -- plus its suffixes. Java's is ~250 lines on tree-sitter; Python's wraps griffe and stubgen.

Adding a language: one `_lang_<name>.py`, one line in `backends()` in `_lang.py`, its suffix in the `SOURCE_SUFFIXES` list both hooks carry (they cannot import Python), and a leg in `selftest.py` -- the selftest is the gate, and a backend without one has not been shown to work.
