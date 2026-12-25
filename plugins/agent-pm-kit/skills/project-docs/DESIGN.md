# project-docs: design record

Not loaded with the skill: read before changing the skill itself. Holds what no single code site owns (per-mechanism rationale lives at its code site: `MARKER`, `_strip`, `_bodies`, `blockOnce`): measurements, rejected alternatives, cross-cutting rules.

## Why prose is unwrapped

Rule in [SKILL.md](SKILL.md); this is the derivation. No official Anthropic guidance says hard-wrapping input helps or hurts a model reading it; the model-side case is mechanical, not measured (a wrap changes the token sequence for no reason the model needs). Measured cost: any tool reading the corpus by line -- grep, a diff -- treats a wrap as a content boundary, so a reflow can silently move a match across it (2026-09-10: one rewrap dropped six findings of a line-scoped symbol check, since removed, and read as an improvement). A simplification, not a tuned parameter.

## SKILL.md and references: measurements and rejected designs

### Paper readers and figure text layers (2026-09-09)

Three papers: the two readers failed in opposite directions (papers.md). Two papers: 24 of 31 figure PDFs carried their values as text, including the one chart whose values appear nowhere in that paper's prose. `paper.mjs` text-share cutoff: 0.96-1.10 for figures with a text layer, 0.0 without; the ambiguous band has never fired.

### Why `status` borrows STALE's vocabulary

`status` was a prose cell in a hand-written table before 2026-09-09, recovered by substring-matching a hardcoded word list; that check saw **45%** of rows, and the row named as the next step ("**P0, the next step**") was invisible to it. The four-value vocabulary (`live`/`stale`/`superseded`/`unknown`) is **borrowed, not invented**: STALE's CUPMem adjudicates every write into `{KEEP, STALE, REPLACE, UNKNOWN}` and measured **8.7% -> 68.0%** doing so.

### Why `paper.mjs figures` uses the machine's PDF tools

No PDF library fits a Node plugin: `mupdf` is AGPL-3.0-or-later, `pdfjs-dist` weighs 37.6 MB. So `pdftotext` reads the text layer and `pdftoppm` renders; where one is missing, the tool prints an on-demand `uv` command with PyMuPDF. `pdftotext` runs without `-layout`: with it, one diagram came back as interleaved single characters that PyMuPDF ordered correctly. A layer it still shatters is caught by the text share and rendered.

### Why `Default:` has three values, not four

An earlier draft said "no mutating path at all" for `read-only`, which forced a scoring tool that prints a table into `dry-run` and made the label mean something no reader expects. Redrawn so an optional `--report out.json` that writes only where you told it to doesn't disqualify a tool from `read-only`: that's the output you asked for.

### Why traps don't go in the tool inventory

One corpus kept 26 traps inside a 531-line inventory that was loaded on every single turn. Traps are hidden notes on the symbol they concern instead, reached by opening the file, not by listing tools -- that difference is most of the size saved.

### Evidence behind the extraction and retraction rules

Two measurements on one corpus back the rules in `references/retraction.md`: every unqualified figure a sweep found in extracted entries had lost its qualifier at extraction, not at writing, and the missing qualifier was still sitting in the source document -- the basis for restating a measurement's date/host/build in the entry itself rather than referencing it. Separately, of 27 hand-written cross-references to a retracted claim, 24 shared no identifier and no measurement at all with the retraction -- the basis for enumerating dependants by hand instead of searching for the retracted term.

## Hidden notes: decisions, measurements, rejected designs

Specific to the hidden-notes mechanism (`notes.py`, the hooks); usage is in [references/hidden-notes.md](references/hidden-notes.md). Mechanism-level rationale sits at its code site (`MARKER`, `_doc_notes`, `cmd_extract`, `_write_index`, `blockOnce`); this section holds what spans them.

### Decisions

**Notes only, never stubs.** One `.note` file per source file: `## <symbol>` sections of note text, no signatures. Rejected: signatures-only stubs beside every source file, carrying the notes. A stub is a second copy of the code: it must be regenerated (`sync`) and reconciled (`transplant`; an orphan state that blocked writes), it needs stub generators (stubgen, mypy), and it conflicts whenever branches disagree on signatures. A store of notes holds no code, so branches that disagree on code never conflict on it, and a symbol that disappears keeps its note as LOST for a decision instead of blocking the write (`notes.py` module docstring, `_store_write`).

**Keys are qualified names, never line numbers.** A note follows its symbol, not its position. A renamed symbol usually still needs its note, so re-homing it is a decision, not a cleanup (`_lost_notes`, `cmd_stale`).

**One key, the citation's.** `<key path>#<symbol>` (`_lang.note_key`), the form a doc cites code in: a second spelling of the same symbol (a dotted module name) is lossy (`.agents/x` and `agents/x` meet), cannot tell `a.py` from `a.java`, and needs its own grammar. Paths move; the answer is a rename signal that survives a commit (`_git_renames`), not an id: a stable id would have to live in source, and a content hash changes with every edit.

**`@code/` keeps two trees apart, by repo identity.** A declared code root's checkouts and their worktrees take the reserved prefix; the project's own files keep project-relative keys (`_project.index_key`, `indexKey`). Identity is the git common dir, so a worktree of the code root counts and a clone of it does not. When the code root is another worktree of the project's own repo, that worktree keeps the prefix and the project's checkout stays project-relative.

**An unreachable code root costs only the files that need it.** A missing `.code-root` target used to fail every file of a git-checkout project: the key decision read the code root's gitdir first. Now the project's own checkout never reads it, and the project's worktrees resolve by common dir, so only files under the code root or in another checkout fail. Those still fail visibly (`error:gitdir`), not as `unmapped`: a silent miss would hide a file the code root may own. One resolver, `placeOf` in `lib/paths.ts` and `_place` in `_project.py`, decides both keys.

**The read hooks answer from a JSON index.** `.notes-index.json` is rebuilt wholesale by every write, so it cannot hold a stale entry, and the hooks never start Python or uv (`notes-context-core.ts` header). Measured: a `uv` start costs ~1.4 s per call, which the index read avoids.

**Digests merge; they are not rebuilt.** `.notes-hashes.json` records each symbol's source as it stood when its note was last affirmed (written, edited, `@@ok`). A later change flags STALE. Rebuilding on every write would re-stamp every note, and STALE could never fire (`_write_index`).

**Two digests, two questions.** Staleness compares span digests: the signature is included, so a changed signature is a real change. Renames compare body digests: the signature is excluded, so a renamed function with the same body matches exactly. A span contains the name, so it can never match across a rename (`_spans`, `_bodies`).

**Renames are proposals; the tool never applies one.** Two exact signals: a unique byte-identical body, or a staged git rename with its similarity score. An automatic move that is wrong files a note under the wrong symbol with no report (`cmd_renames`).

**Writes are ordered by what a failure costs.** Store write and read-back, then the marker leaves the source, then the digests. A failure between the first two duplicates a note, which is recoverable; the reverse order loses it (`cmd_extract`).

**Extraction is deferred; the Stop hook reports, never extracts.** Stripping a marker forces a re-read of the file before its next edit: median file ~2,000 tokens, largest ~70,000 (measured). An unextracted marker is already the note, in plain view in the source (`notesCheck`).

**Doc blocks, not plain comments.** A note moves with its symbol because the language owns the doc block. A marker in a plain comment is attributed by position, and a marker left unextracted while code is inserted above its target re-homed onto the wrong symbol (`_doc_notes`).

**Markers and commands are complements, chosen by when you know.** The marker folds into the edit already being made, because the note was injected before the Edit. The command serves a stop-time report, where the file is out of context; it also covers N notes at once and a note whose symbol is already deleted. Both go through `_move` (`OPS`).

**The store never copies source documentation.** A copy would be maintained twice and would never update; the store holds notes only (`_store_write`).

**Project root by marker set.** `docs/.agent`, `.git`, `pyproject.toml`, strongest first (`ROOT_MARKERS`); both hooks walk the same list. Rejected: git alone, which refuses a non-git checkout that holds a complete notes tree.

### Rejected

**Real-time sync of the notes tree.** A rename is a delete plus a create, and nothing pairs them automatically, so a sync either refuses forever or silently discards the note. The invariant is never silently wrong, not always in sync: every state is reported, nothing re-homes itself.

**`FileChanged` as the watcher.** Its matcher takes literal filenames only; `src/**/*.py` cannot be expressed.

**`PostToolUse` on Edit/Write as the sync trigger.** A bulk rename through Bash fires no Edit event. The Stop hook sees the settled filesystem.

**Extraction on every Stop.** See Extraction: the cost lands on files the turn has just finished.

**Repeated Stop blocks.** ! SUPERSEDED 2026-12-07 by req:95: the per-message guard (at most 3 blocks per user message, a declined report re-raised on the next message). Now each report blocks once, ever, keyed on its text: a report may wait on a manager decision, a repeat only burns turns; afterwards it arrives as systemMessage on every Stop (`blockOnce`).

**Backslash-delimited marker.** A trailing backslash before the closing quotes is a SyntaxError; a single one is a SyntaxWarning. `@@` was chosen by a collision sweep on a sample project: 0 hits, where `#:` had 85 (Sphinx attribute docs), `::` 7 and `#!` 4 (shebang) (`MARKER`).

### Measurements

- Git-tracked blind spot: on one project 109 of 289 `.py` files and 1 of 11 note-bearing files were tracked. The Stop hook therefore covers gitignored trees; the gate cannot (`hooks/pre-commit` header).
- Hook prescan: both hooks answer a cheap question first (any `@@` in a source file; any annotated file's digest moved). Without it every turn paid the ~1.4 s `uv` start.
- Git rename detection: `diff --cached -M` pairs a staged move (`R100`; `R095` for a move plus a renamed symbol in a 30-line file). An unstaged move reads as delete plus untracked and pairs with nothing. A 2-line file reads as `A` + `D` because one changed line of two is under git's 50% default: similarity decides, not the rename.

### Tests

The tools have black-box tests in `plugins/agent-pm-kit/tests/cli/`: `test_notes.mjs` (extraction, the store, STALE / LOST / STRANDED, code root, worktrees), `test_languages.mjs`, `test_docs_gate.mjs` (the commit gate), `test_tool_inventory.mjs`, `test_paper.mjs`, `test_docs_tools.mjs` and `test_docs_drift.mjs` (the tools that write or check documents), `test_docs_graph.mjs`, `test_docs_state.mjs`, `test_docs_requests.mjs`. They drive the real entry points in temp homes and touch nothing else. Run them all before shipping a change to a tool or the hooks.

## Tool docstring: measurements

- `Reads:` is not derivable: only 7 of 36 tools named their data source anywhere in code; the rest go through a shared API.
- Phantom flags (`--check` on the Script inventory): one corpus named 163 flags, 4 defined nowhere, each in a gate or measurement entry; one had never existed across three weeks of snapshots.

## Hidden notes: languages

`notes.py` is a language-neutral core over one `Backend` per language. `tools/_lang.py` is the contract (its docstring holds the identity rule and what each method owes the core); `_LANGUAGES` lists the implementations. The core owns keys, digests, the index, every report and every command; a backend owns how its language spells a definition and a doc block.

Parsers: Python reads with the stdlib `ast`, so the tool needs no third-party parser; its symbol model is written out in the `_lang_python.py` header. Java, Rust, C and JavaScript use tree-sitter: `javalang` stops at Java 8 (`_lang_java.py` header).

Adding a language: one `_lang_<name>.py`, one row in `_LANGUAGES` (`_lang.py`), its suffix in `SOURCE_SUFFIXES` (`lib/paths.ts`; the hooks cannot import Python, and `test_parity.py` holds the two equal), and a case in `tests/cli/test_languages.mjs`. A backend without a case has not been shown to work.
