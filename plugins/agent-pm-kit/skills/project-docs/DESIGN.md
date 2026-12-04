# project-docs: design record

Not loaded with the skill. Read before changing the skill itself, not before using it -- nothing here is needed to follow SKILL.md or its references.

Per-mechanism rationale for the hidden-notes tool lives in the code comments, at the site it constrains -- `MARKER` and `_strip` and `_bodies` and `blockOnce` each carry their own. This file holds what no single code site owns: measurements, rejected alternatives, and cross-cutting rules that apply to the skill as a whole rather than to one tool.

## Why prose is unwrapped

Applies to every file under `docs/` and to this skill's own files (`SKILL.md`, `references/*.md`) -- the actionable rule is stated once, in [SKILL.md](SKILL.md); this section is the derivation, kept here rather than in SKILL.md because the rule doesn't need re-arguing on every load, only on the rare occasion someone questions or changes it.

No official Anthropic guidance says hard-wrapping input text helps or hurts a model reading it -- what Claude's own docs cover is the opposite direction, how a prompt's markdown style leans the model's *output* style. Absent that, the case here is mechanical, not measured: a newline is a token like any other, so a wrap inserted only for a human's line width changes the token sequence for no reason the model needs, the same way any other incidental formatting change can shift output (documented elsewhere as measurable, e.g. accuracy deltas from adding whitespace around operators in code). The concrete cost we *have* measured is downstream of that same fact, not a restatement of it: any tool that reads this corpus by line -- grep, a diff, `stale-symbol` -- treats a wrap as a content boundary, so reflowing a paragraph can silently move a match across it (2026-09-10: one rewrap dropped six `stale-symbol` findings and read as an improvement). Unwrapping removes a variable neither the model nor these tools should have had to deal with; it is a simplification, not a tuned parameter.

## SKILL.md and references: measurements and rejected designs

Everything in this section is why a rule elsewhere in the skill reads the way it does. The rule itself is stated once, where it applies; this is the evidence, kept out of the load path.

### Paper readers and figure text layers (2026-09-09)

Three papers: the two readers failed in opposite directions (papers.md). Two papers: 24 of 31 figure PDFs carried their values as text, including the one chart whose values appear nowhere in that paper's prose. `paper.py` text-share cutoff: 0.96-1.10 for figures with a text layer, 0.0 without; the ambiguous band has never fired.

### Why `status` borrows STALE's vocabulary

`status` was a prose cell in a hand-written table before 2026-09-09, recovered by substring-matching a hardcoded word list; that check saw **45%** of rows, and the row named as the next step ("**P0, the next step**") was invisible to it. The four-value vocabulary (`live`/`stale`/`superseded`/`unknown`) is **borrowed, not invented**: STALE's CUPMem adjudicates every write into `{KEEP, STALE, REPLACE, UNKNOWN}` and measured **8.7% -> 68.0%** doing so.

### Why `paper.py figures --extract` uses PyMuPDF, not `pdftotext`

Tried `pdftotext -layout` first. It returned one diagram as interleaved single characters that read as unusable, while PyMuPDF ordered the same file correctly. A second extractor is a second answer to "what does this figure say," so `figures --extract` uses PyMuPDF for both the text-layer path and the render-and-look fallback.

### Why `Default:` has three values, not four

An earlier draft said "no mutating path at all" for `read-only`, which forced a scoring tool that prints a table into `dry-run` and made the label mean something no reader expects. Redrawn so an optional `--report out.json` that writes only where you told it to doesn't disqualify a tool from `read-only`: that's the output you asked for.

### Why traps don't go in the tool inventory

One corpus kept 26 traps inside a 531-line inventory that was loaded on every single turn. Traps are hidden notes on the symbol they concern instead, reached by opening the file, not by listing tools -- that difference is most of the size saved.

### Evidence behind the `memory/` and retraction rules

Two measurements on one corpus back the rules in `references/memory.md`: every unqualified figure a sweep found in `memory/` had lost its qualifier at extraction, not at writing, and the missing qualifier was still sitting in the source document -- the basis for restating a measurement's date/host/build in the entry itself rather than referencing it. Separately, of 27 hand-written cross-references to a retracted claim, 24 shared no identifier and no measurement at all with the retraction -- the basis for enumerating dependants by hand instead of searching for the retracted term.

## Hidden notes: measurements, rejected designs, guards, traps

Everything below this point is specific to the hidden-notes mechanism (`notes.py`, the hooks) -- read it before changing that tool, not before using it as documented in [references/hidden-notes.md](references/hidden-notes.md).

### Measurements

Taken 2026-09-07 on a sample project (123 `.py` files under `src/`) unless noted. Numbers date; the conclusions they support are what matters.

**Marker collision sweep**, `rg -F -c` over `src scripts test`:

| candidate | hits | verdict |
|---|---|---|
| `@@` | 0 | chosen |
| `@docs`, `@note`, `#%%` | 0 | fine, but no better |
| `#!` | 4 | shebang |
| `::` | 7 | |
| `#:` | **85** | Sphinx attribute doc comments -- disqualified |

Also owned by the ecosystem and unavailable: `>>>` (doctest), and the `type`, `fmt`, `noqa`, `pragma` comment directives.

**Stop hook's git-tracked blind spot**, measured on one project: 109 of 289 `.py` files, and 1 of 11 note-bearing files, were untracked -- i.e. everything under a gitignored `scripts/`, `test/` or `docs/` is invisible to the gate.

**Hook cost:**

| path | cost |
|---|---|
| Stop, no marker and nothing moved | 0.096s |
| Stop, something moved -> `stale` | 0.45s |
| Stop, a marker to extract -> `uv run` | 1.4s |
| read side (`PreToolUse`/`PostToolUse`) | ~0.1s, never starts Python |
| `extract` read-only sweep of 123 files | 0.27s |
| `docs_drift.py`, seven gating checks | 0.95s |
| `docs_drift.py`, `stale-symbol` too (loads griffe) | 2.5s |

The 1.4s is `uv` startup, not work. Both hooks answer a cheap question first -- "does any `.py` contain `@@`", "did any annotated file's bytes move" -- so a turn where neither is true never reaches Python at all. Without the prescan every turn cost 1.4s.

**git rename detection**, measured on a fixture:

| situation | `git diff --cached -M --name-status` |
|---|---|
| move, unstaged | nothing -- ` D old` + `?? new`; an untracked file is not a rename candidate |
| move, staged | `R100 old new` |
| move **+ symbol renamed**, 30-line file | `R095` -- still pairs |
| same, 2-line file | `A` + `D` |

The 2-line result is a similarity artifact, not a limitation: one changed line out of two is under the 50% default. Do not cite it as "git loses the pairing when a symbol is renamed".

### Rejected

**Keeping `docs/.agent/hidden-note` synchronised in real time.** The goal itself is wrong. A rename is a delete plus a create, and nothing can pair the resulting orphan with the new symbol automatically, so an automatic sync either refuses forever or silently discards the note. The invariant to hold is **never silently wrong**, not *always in sync*: a stale tree that says so is safe. Everything reports; nothing re-homes itself.

**Git as the sole project-root marker.** `git rev-parse --show-toplevel` was the original root finder, and it refused outright in a non-git checkout that had a complete `docs/.agent/hidden-note` sitting in it. Version control says nothing about whether a directory is a Python project. Replaced by one walk over `ROOT_MARKERS` = `docs/.agent`, `.git`, `pyproject.toml` (corpus, repo, project; the repo bounds the corpus search) -- strongest first, because a project that already has the notes tree is unambiguous. Both hooks walk the same list; all three must agree or a file resolves to notes in one place and not the other. A submodule with its own `pyproject.toml` still resolves to itself, as it did under git.

**`FileChanged` as the watcher.** Its matcher is literal filenames only -- `src/**/*.py` cannot be expressed. Dead end.

**`PostToolUse` on `Edit`/`Write` as the sync trigger.** A bulk rename or `sed -i` through Bash produces no Edit event, so a per-edit hook misses exactly the case it most needs to catch. `Stop` sees the filesystem after everything settles.

**A backslash-delimited marker (`\DOCS:APPEND\`).** Measured in docstrings: single backslash is an invalid escape (`SyntaxWarning`), doubled is legal, and a marker *ending* in a backslash before the closing quotes is a hard `SyntaxError`. Two spelling rules by location, one of them fatal. Confining the marker to `#` comments deletes the whole problem class, and this project's ruff selection has no `W`, so the warning form would have passed its own gate silently.

**`--include-docstrings` on stubgen.** Copies source docstrings into the notes tree: the same text maintained twice, and the copy never updates. Every docstring under `docs/.agent/hidden-note` is hand-written by construction instead.

**Span digests for rename matching.** A span includes the signature line, which is precisely what a rename changes -- the digest can never match across the thing it exists to detect. Body digests (signature excluded) are stored separately for matching; spans still include it, because for *staleness* a changed signature is a real change.

**Keying the Stop-block loop guard on the report text.** A problem declined once then went silent forever, across sessions, from a stamp file on disk -- the exact failure the mechanism exists to prevent. Keyed on `prompt_id` instead: blocks once per user message, and a report left unfixed returns next turn.

**A marker as the only way to re-home.** `@@move` costs a Read plus an Edit, then a second write pass to strip what it just wrote. But a re-home is decided from a *report*, at stop time, with the file usually nowhere near context -- so `move <old> <new> --write` is one call and leaves the source alone, and `renames --accept --write` takes every proposal at once. Both funnel through the same `_move`; the marker is now the convenience for when you happen to be editing that file already, not the primary route.

**An unbounded block chain.** Rounds are wanted -- fixing one report uncovers the next -- but not without end. Capped at 3 interruptions per `prompt_id`; past that reports arrive as systemMessage and the turn ends. Safe because the block never held state: markers stay unstripped, stubs stay stranded, digests are only re-stamped by an explicit affirmation.

**Retiring `@@ok` / `@@drop` / `@@move` in favour of the commands.** Tried and reverted in the same session. The argument was that a state change is always an answer to a report, so the marker only ever costs a Read plus an Edit plus a strip pass -- but that premise is false: the read hook injects a file's notes *before* the Edit, so at the moment of changing code the answer is usually already known, the marker folds into an edit being made anyway at no extra call, and it lands before the Stop hook has anything to report. A marker written in time prevents the interruption; a command can only ever follow one. They are complements chosen by *when you know*, not duplicates -- both entry points funnel through the same `_move` and the same override map, so there is one implementation, not two. The commands remain the only route for N notes at once, and for a note whose symbol is already deleted (`@@drop` has nowhere to be written).

**Auto-applying a rename proposal.** A wrong auto-move files a measurement under the wrong function. Silently wrong beats loudly broken only for people who do not have to trust the result later.

**N calls for a bulk change.** Measured on a 6-note fixture: a sweep that edits every body put all 6 in STALE, and `@@ok` on each would have been 6 Edits. `ok --all --write` is one call, and `move --stdin` takes the ambiguous rename case -- where identical bodies make every digest non-unique -- as piped pairs. Affirmation only re-stamps digests and never touches note text, so the worst case of a wrong bulk affirm is the state the note was already in.

### The selftest

`selftest.py` builds a fresh git project in a temp directory and drives the real entry points -- `uv run notes.py`, `git commit`, the installed shim -- through the whole lifecycle: install, a note refused at commit, extraction, the source keeping only its human half, the stub tree staying out of git, and the refusals (`--no-verify`, a foreign hook, an unignored notes tree). Nothing outside the temp directory is touched. Run it before shipping a change to `notes.py` or the hooks.

**Every case in it is a defect that was found by hand and would have shipped silently**: markers after the first swallowed by the first one, a tool's `Default:` deleted by the strip that removed the note above it, a note on a private symbol returning as an orphan and blocking the write, the stub tree itself landing in a new project's first commit. A mechanism whose failures are all quiet needs a suite more than a noisy one does.

! **it was shown to respond before being trusted.** Reverting each of three fixes was measured to turn the corresponding checks red -- dropping `--include-private` fails six, reading only the first marker fails one, letting the strip eat the declaration fails four -- and restoring them returns it to green. A suite that has only ever passed has proved nothing.

### Guards, and the evidence each one fires

Every one of these has been made to fire deliberately. A guard nobody has seen fire is not known to work.

| guard | shown by |
|---|---|
| stripping markers must leave `ast.dump` identical | sabotaged `_strip` twice -- once breaking syntax, once staying valid but changing a literal. Both refused; source byte-identical after. A parse-only check passes the second. |
| the AST check's own parse is guarded | before it, a strip that broke syntax surfaced as a raw `IndentationError` from inside the check -- reads like a bug in the user's code, not a refusal |
| stub written and verified *before* source is stripped | a failure between them duplicates the note, which is recoverable; the reverse order loses it |
| orphans block the write | fired for real during testing on a leftover note; write refused, marker left in source, nothing lost |
| a block owned by no symbol is left in source | stripping it would delete the only copy of a note that reached no stub |
| unparseable stub is fatal, never "no notes" | regenerating over it would destroy every note it holds and look like a clean run |
| digest proposal must be unique | two bodies of `return None` share a digest; the report says so and proposes nothing |
| `rehome` refuses a nested move | destination inside the source means files get moved into themselves and a partial run looks finished |
| griffe `KeyError` -> a sentence | a directory with no `__init__.py` (PEP 420) otherwise reports as `KeyError: 'audio'` |

### Traps hit while building this

- griffe reports a **decorated** symbol's `lineno` at its first decorator. Anchoring a docstring there wedges it between `@classmethod` and `def` -- invalid syntax, and the file then fails to parse on the next run, which is how notes get lost.
- An **attribute** docstring must sit at the attribute's own indent, not the body indent, and attributes have no `:`/`...` terminator to scan to.
- `@dataclass` synthesises `__init__`, which otherwise appears as a new unannotated symbol on every run and trains you to ignore the list.
- mypy ships compiled, so `python -m mypy.stubgen` has no code object; call `generate_stubs(parse_options([...]))` directly.
- `sed` on these files under Git Bash injected a NUL byte and silently applied neither replacement. Use the editing tools.
