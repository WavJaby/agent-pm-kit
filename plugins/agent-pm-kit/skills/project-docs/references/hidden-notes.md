# Hidden notes

Source comments are for the human engineer. Everything written for *you* -- experiment data, measurements, traps, "tried it, reverted it, here is why" -- is a hidden note: a `@@` marker in the doc block of the symbol it concerns, moved by `notes.py extract --write` into `docs/.agent/hidden-note/<repo-relative path>.note` (`## <symbol>` sections, no signatures). The read hook injects a file's notes before an `Edit`/`Write` and after a `Read`. Off where `layout: off` (dispatch-only): write no `@@` marker; nothing extracts it there, so it would stay in the user's source.

Notes for the agent live in `docs/.agent/hidden-note/`, one `.note` file per annotated source file: the file's repo-relative path plus `.note` (`src/mypackage/audio/buffer.py` -> `docs/.agent/hidden-note/src/mypackage/audio/buffer.py.note`). Each file holds `## <symbol>` sections of note text. No signatures are stored. The hooks read and write the store; you write `@@` markers in source; `tools/notes.py` runs everything else.

## Which tree a fact goes in

- Where a fact goes: the table in [SKILL.md](../SKILL.md), "Where a fact goes". Hidden notes hold its row 2: a number, a measurement, a failed attempt, a trap (dies with one symbol).

Keep the conclusion in source ("window must be >= 4096"), the evidence in the note ("2048 drifts 3 cents"). Never restate the signature or what the code plainly does. Do not go looking for notes: the read hook delivers them. Use `query <substring>` only to search across files for a half-remembered symptom.

## Writing a note

A marker is `@@` at the start of a line inside a doc block: a Python module, class, function or attribute docstring (an attribute's docstring is the string literal on the line below it, at the attribute's own indent), a Java, C or JavaScript `/** */` block immediately before a declaration, or a Rust doc run (see language sections below). Text from the marker to the end of the block is the note; text above the marker stays as human documentation.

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
```

| form | effect |
|---|---|
| `@@ text` | append to the symbol's note (default; never destroys) |
| `@@replace text` | overwrite it |
| `@@drop` | delete it |
| `@@move src/old.py#Name` | re-home that note onto this symbol |
| `@@move src/old.py` | re-home every note of that file onto this file |
| `@@ok` | the code changed, the note still holds |

- Only a marker at the start of a line inside a doc block counts. `@@` mid-sentence, in a URL, or in a plain `#` / `//` comment is ignored. Rust reads `///` runs and `//!`, not `/** */`.
- A block may hold several markers. Each note runs to the next marker or to the trailing declaration block (Python `Reads:` / `Default:` lines).
- An unknown verb is refused with file and line.
- Java: a method is keyed by bare name unless its class overloads it, then by `name(Type,Type)`. Adding the first overload re-keys the note: it reads LOST with a proposal.
- Markers stay in source until extracted. A Python docstring prints in `--help`; a Javadoc is published by `javadoc`.
- Note already in context (injected before the Edit): write the marker in that edit. Note named by a stop-time report, file not in context: use the command.

## Store and keys

- Key path: the file's repo-relative path (`src/a/b.py`, `.agents/skills/q/run.py`).
- Note key: `<key path>#<symbol>` (`src/a/b.py#Picker.analyse`), the file's own note the bare key path: the grammar of a doc's code citation (SKILL.md), so a key can be pasted into a doc (a code-root key without its `@code/`). Keys never use line numbers. In a shell, single-quote a key: `$`, `<`, `(`, `[`, `!` are shell syntax.
- `.note` file: `## <symbol>` is the part of the key after `#`; `## <module>` is the file's own note. Symbols in source order; names the source no longer has go last. A note line that starts with `## ` is stored with one leading backslash.
- No notes: no file. A `.note` with text before its first heading, or a heading twice, is refused (`_parse_store`): repair it by hand. Never author a note in a `.note` file: write the marker.

### Code root and `@code/`

- `docs/.agent/.code-root` names a checkout the corpus cites: first non-comment line, absolute or relative to the project root. No file: the project is its own code root, and keys stay project-relative.
- Key rule (`_project.index_key`, `indexKey` in `plugins/agent-pm-kit/lib/paths.ts`; test_parity holds them equal). Identity is the git common dir, so a worktree of the code root counts and a clone does not.
  - File of the code root or of a worktree of it: key path `@code/<rel>`, note file `docs/.agent/hidden-note/@code/<rel>.note`.
  - Every other file: project-relative key, worktrees of the project included. The project's own checkout stays project-relative even when the code root is another worktree of the same repo; that code-root worktree keeps `@code/`.
- A project file or directory named `@code` is refused when a code root is declared.
- `extract` and `pending` started in a linked worktree of the project or of its code root read that worktree alone: its markers, its staged set. A worker needs no flag there.
- `extract --checkout DIR` and `pending --checkout DIR` read markers from a worktree of the code root (the project itself without `.code-root`) from outside it (`DIR` must be one, `_check_checkout`). Every other command reads the primary checkout only.
- Unreachable code root (path missing, or its gitdir unreadable): it costs only the files that need it. Files under it, and files in another checkout (their identity cannot be checked against the code root's), get `error:gitdir`. The project's own checkout never reads the code root's gitdir, and its worktrees keep project-relative keys.

### C (`.c`, `.h`)

- Use a `/** */` block immediately before a top-level function, prototype, struct, enum or typedef. A leading block before a preprocessor directive belongs to the file. In Java a leading block before `package` or `import` serves the same purpose.
- Use the declaration name as the key, including inside conditional and `extern "C"` blocks. For `typedef struct { ... } Name`, use `Name`. A declaration with several names gives its doc block to the first typedef or function, then the tag if neither exists.
- Repeated prototypes, forward tags and bodiless typedefs in the same conditional branch share one key. `around` points to the first declaration. Put the note in the first `/** */` block attached to any of the repeats.
- On a name collision, tag keys gain `[struct]` or `[enum]` when they share another namespace. A forward declaration sharing a definition gains `[decl]`. Conditional variants include the enclosing directives, e.g. `run[ifdef=FAST]` and `run[ifdef=FAST,else]`. Definitions still sharing a key raise an error naming both lines.
- A function with a body syntax error or an unrecognized attribute word keeps its key when its declarator identifies it and a lexical brace check confirms the end. `stale` reports `PARTIAL` only for skipped ranges, whose markers stay in source. Function-pointer variables, locals and macro definitions have no keys.

### Rust (`tools/_lang_rust.py`; full table in its module docstring)

| item | key |
|---|---|
| `//!` at file head | the bare key path (file note) |
| `mod m { }` | `m` |
| struct, enum, union, trait, type alias | `Name` |
| field | `Type.$field` (`$` occurs in no identifier) |
| enum variant | `Enum.Variant` |
| const, static | `NAME` (`const _` is not keyed) |
| free fn | `name` |
| inherent method | `Type.name` |
| trait impl method | `Type<Trait>.name` |
| trait member | `Trait.name` |
| `macro_rules! m` | `m!` |

- Doc block: the contiguous `///` run directly above the item; attributes between them are skipped. `r#` is dropped from names.
- Collision: generic arguments are added to the colliding members (`Foo<u32>.new`); then each `cfg` is appended (`Type.name[cfg(unix)]`; several: `[cfg(all(a,b))]`). Still equal: refused, naming both lines. Never an ordinal.
- Not keyed: macro invocations, `use`, items inside a function body, tuple-struct fields, fields of a struct-like variant, bodiless `mod m;`, anything inside an ERROR range.
- Partial parse: an ERROR range gets no keys; clean items outside it are keyed. `stale` prints `PARTIAL <path>` with the line ranges. A note inside such a range reads LOST, and the PARTIAL line above it says why.
- Every key shape of every backend is citable (`_project._SYMBOL`; selftest `citation_keys_leg`): a mention `` `path#Sym` `` and a link `[label](path#Sym)`, whose parentheses pair up. A symbol never starts with a digit (a line number) or `<` (a placeholder).

### JavaScript (`.js`, `.mjs`, `.cjs`; `tools/_lang_js.py`, full rules in its module docstring)

- Doc block: a `/** */` block (`/**/` is not one) immediately before a declaration. Before `import` or a directive string at file head it is the file's note.
- Keys: `name` for functions, classes, `const f = () =>`, `let` / `var`; `Class.method`, `Class.field`, `Class.#private`, `Class.[expr]` for a computed name; `default` for an anonymous `export default`.
- CommonJS: `exports.x` and `module.exports.x` key `x`; `module.exports = {...}` members key bare; `module.exports = function` keys `exports`; `X.prototype.m =` keys `X.m`; object literal members key `obj.member`.
- Collision: a getter/setter pair or a static and an instance member take `[get]` / `[set]` / `[static]` when the tags tell them apart; else `[2]`, `[3]` in source order. A repeat is never refused.
- Not keyed: statements inside bodies, destructured bindings, values wrapped in a call (`Object.freeze({...})`), IIFEs, `exports[expr]`, assignments to targets other than `exports`, `module.exports`, `X.prototype`.
- Damaged declaration: keyed only when its body braces close on their own and its header is error-free. Otherwise its lines are `PARTIAL` in `stale` and its marker stays in source. A damaged `export { x as null }` declares no key: only its line is partial.

### TypeScript (`.ts`, `.mts`, `.cts`, `.tsx`; `tools/_lang_ts.py`)

- Subclasses `JsBackend` (`_lang_js.py`) using `tree-sitter-typescript` (`language_typescript` for `.ts`/`.mts`/`.cts`, `language_tsx` for `.tsx`); shares JSDoc, CommonJS, collision and `PARTIAL` rules.
- TS-only declarations keyed: `interface` (`Interface.prop`, `Interface.method`), `type` alias, `enum` (`Enum.Member`), `namespace`/`module` (`Ns.member`), `abstract` classes and members, `public_field_definition`, and `.d.ts` ambient (`declare ...`) declarations.
- Overload signatures (`function_signature`, `method_signature`) are dropped when an implementation with the same `(owner, name, tags)` exists (inheriting the first overload's JSDoc when the implementation has none), and keyed normally when bodiless (interfaces, `.d.ts`).

## Lookup: which notes a file gets

Read hook (`hooks/notes-context-core.ts#record`; `notesProject` and `indexKey` in `lib/paths.ts`), per source file:

1. Project = the file's own corpus (nearest root holding `docs/.agent`). A worktree maps to its primary checkout's corpus when that holds one, unless its `docs/.agent` is a worktree of that corpus's repo: then it is its own.
2. Else the session's cwd corpus, when the file is in its code root (or a worktree of it) or under its tree.
3. Else `unmapped`.

Notes come from `docs/.agent/hidden-note/.notes-index.json`, which every `notes.py` write rebuilds. It is untracked: any `notes.py` command rebuilds it when it is missing or older than the newest `.note` (a clone, a pull or reset of the corpus), and the Stop hook runs `stale` then. It holds stored notes only: a marker in source is not injected until `extract --write`. Injected text is capped at 9,500 characters; symbols cut by the cap are listed at the end and their file logs `truncated`.

### `.hook-log`

`docs/.agent/.hook-log`: one JSON row per source file per hook call, plus one per corpus `.md` (under the project's `docs/`) that an `Edit`/`Write`/`MultiEdit` targets, `{time, session, transcript, event, tool, file, checkout, outcome}`. `transcript` is the session's transcript path; `tool` is the call's tool name: `Edit`, `Write` or `MultiEdit` (PreToolUse), `Read` (PostToolUse), `null` when the call has none. Written wherever the project has `docs/.agent/`; ignored by the corpus repo. Rotated to `.hook-log.1` at 1 MiB (one kept). Stop reads the edit rows from both generations: the session's own, for code-root markers (see Acting on a report), and every session's, for the latest writer of each file: a drift finding or `one_line` reminder on a file another session wrote last waits for that session's Stop while its transcript was written in the last 600 s.

| outcome | meaning |
|---|---|
| `hit` | notes injected |
| `no-notes` | the index holds no notes under this key |
| `no-index` | no `.notes-index.json` yet |
| `unmapped` | no corpus holds the file; the row goes to the cwd corpus, if any |
| `truncated` | notes cut by the 9,500-character cap |
| `error:gitdir` | a gitdir the key decision needs is unreadable: the file's own checkout, or the code root where the file's identity depends on it |
| `error:codeKey` | key computation threw: a bug |
| `error:index` | `.notes-index.json` unreadable or malformed |
| `doc` | a corpus `.md` an edit tool targets; no notes lookup |

A bug also writes one row to the hook-errors log (`lib/hook-errors.ts`); the hook output stays empty.

## Commit gate

- `hooks/pre-commit` runs `notes.py pending --staged`: a commit whose staged files hold unextracted `@@` markers fails; in a linked worktree it judges that worktree's staged files. The gate checks and fails; it never rewrites. `--no-verify` skips it.
- `git_hooks.py --init` adds a marked block to `.git/hooks/pre-commit` (it calls `node ~/.agent-pm-kit/launch.mjs pre-commit`); `--uninstall` removes only the block. Hooks are per clone: the Stop hook reports a missing or out-of-date gate.
- The gate sees git-tracked files only. Markers under a gitignored `scripts/`, `test/` or `docs/.agent/` are covered by the Stop hook's pending report and nothing else.

## Extraction

`extract --write` writes and reads back every `.note` file first, then strips the markers from source, then updates the digests. A source file whose code would change outside doc blocks is refused (`Backend.shape`); its notes are already in the store.

Run `extract --write` before a compact, before a commit, or at a stopping point. The Stop hook never extracts. Do not leave markers past the session: a marker in source is one `--no-verify` from shipping.

## Acting on a report

The Stop hook (`notesStop` in `hooks/notes-stop-core.ts`) runs `notes.py stale` when an annotated file's bytes changed or the index is outdated. A `stale` run that fails blocks once with its error and is not started again until something it reads changes. `STALE`, `STRANDED` and `LOST` block the turn once per distinct report, ever (`blockOnce`); after that they arrive as system messages. Pending markers and the gate status are reported without blocking. In a worker session the docs drift check runs after them (a drift block carries the notice); in a PM session it runs at the next prompt instead (skill project-docs, drift).

Code-root markers: the sweep covers the project's own checkout, plus the session's cwd when that is a linked worktree of the project or of its code root (not a UNC code root). A code root is a UNC walk, slow on WSL, so Stop checks code-root files only when this session edited them: its `Edit`/`Write`/`MultiEdit` targets in `.hook-log` (both generations) that key `@code/` and hold a marker. A code-root file changed by a shell command or by another session is not checked; `notes.py pending --checkout DIR` (the code root or one of its worktrees) lists its markers.

| report | means | do |
|---|---|---|
| `STALE <name>` | the symbol's source changed since its note was last affirmed (`stale` judges the primary checkout, so a note extracted on an unmerged branch stays STALE until the branch lands) | re-read it; `@@ok` or `@@replace` in the file; else `ok <name>... --write` |
| `LOST <name>` | symbol gone from a file that still exists: renamed in place, moved, deleted, or re-keyed by a first overload | `@@move <old>` in the new symbol's doc block, or `move <old> <new> --write`; gone for good: `drop <name>... --write` |
| `STRANDED <path>` | `.note` file whose source file is gone | renamed: `@@move <old path>` in the new file's module doc, or `rehome <old path> <new path> --write` (directories too); deleted: `query --all`, then delete the `.note` file (it may hold the only copy) |
| `PARTIAL <path>` | lines the grammar could not read; no keys there | informational; never blocks |
| `proposal:` | where a LOST note probably went | confirm, then `renames --accept --write` |
| `? <name>: N symbols share its digest` | identical bodies: no proposal | `move --stdin --write` with `OLD NEW` pairs from whatever knows the pairing |

- Proposals come from two signals and the tool never applies one. Digest: exactly one symbol in the tree has the note's affirmed body, byte for byte, signature excluded. Git: a file rename in a commit since the HEAD stamped at the last write (`heads` in `.notes-hashes.json`, kept while a note is stranded) or staged (`git diff --cached -M`), file-level, score shown. An unstaged move pairs with nothing.
- Reordering functions changes no digest and is not reported. Moving a function to another file reads LOST with a digest proposal.

Bulk, one call each: `ok --all --write` for many STALE after a sweep (read the list first); `drop <name>... --write` for notes on deleted symbols; `renames --accept --write` for renames with distinct bodies; `move --stdin --write` for renames with identical bodies.

`kept <name>` (any whole-file move: `move`, `@@move`, `renames --accept`): the new file lacks the symbol, or holds another note there. The note stays in the old `.note` file, STRANDED while the old source is gone: `move <name> <new name> --write` each, or delete the file when none is wanted.

## Commands

In `tools/`, beside `SKILL.md`; project root as in SKILL.md, Tools. Git not required.

```bash
N=<skill-dir>/tools/notes.py
uv run $N extract [--write] [--checkout DIR]    # markers -> .note files, then out of source
uv run $N pending [--staged] [--checkout DIR]   # unextracted markers; exit 1 if any
uv run $N stale                                 # STALE / LOST / STRANDED / PARTIAL, with proposals
uv run $N renames [--accept --write]            # proposals for LOST notes
uv run $N query [--all] [substring]             # substring: keys and note bodies; --all: every note, source gone included
uv run $N ok [--all | key...] --write           # affirm: the code moved, the note still holds
uv run $N drop <key>... --write
uv run $N move <old> <new> --write              # --stdin: OLD NEW pairs, one per line
uv run $N rehome <old> <new> --write            # a .note file or a subtree
uv run $N migrate-store [--json] [--write]      # retired stub tree -> .note files; stubs stay
```

Everything is read-only without `--write`. `--package` (top level: a repo-relative path such as `src/pkg`, `src/main/java/com/x`, or `@code/src/pkg`) is needed only by `query <substring>`, and only where no unambiguous default exists (`Backend.default_package`).

## Migration `0.1.19_notes_store`

A project whose notes tree still holds `.pyi` or `.java` stub files is pending (`plugins/agent-pm-kit/migrations/0.1.19_notes_store.py`). The migration copies the tree aside, runs `migrate-store --json` for the expected notes, runs `migrate-store --write`, requires `query --all` to list exactly the expected notes, then deletes the stubs and the directories they empty. Any failure restores the copy and raises. A `.note` file written before it runs is merged; a name both hold with different text is refused: merge by hand, then rerun. Until it runs, notes held only in stubs are invisible to `notes.py` and the hooks.

## Migration `0.1.20_note_keys`

A project whose `.notes-hashes.json` or index still holds dotted keys (`src.a.b.f`) is pending. The migration reads old -> new off the `.note` files (which name symbols only and stay as they are) and rewrites both files; a digest of no stored note is dropped. Until it runs, `notes.py` refuses `stale` and every write, so no old digest is lost; `query`, `pending` (the commit gate) and a dry `extract` work.

## Languages

`tools/_lang.py` is the `Backend` contract:

- `parse(text)`: symbols keyed by qualified name inside the file, the module under `""`; no whitespace or backtick in a key; raises on text that will not parse (C, Rust, JavaScript and TypeScript report skipped syntax through `partial`; JavaScript and TypeScript never raise).
- `partial(text)`: line ranges that `parse` skipped.
- `strip(text, cuts)`: removes the note half of each doc block, keeps the human half.
- `shape(text)`: the code with documentation set aside; `extract` requires it identical before and after.
- `skip(path)`, `default_package(repo)`, `declared` (trailing `Key:` lines another tool owns).

A new language: `tools/_lang_<name>.py`; one row in `_LANGUAGES` (`_lang.py`); its suffix in `SOURCE_SUFFIXES` (`lib/paths.ts`; `plugins/agent-pm-kit/tests/test_parity.py` holds it equal to `_lang.source_suffixes()`); a selftest leg in `tools/selftest.py`.
