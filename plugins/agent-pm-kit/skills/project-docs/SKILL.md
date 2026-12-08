---
name: project-docs
description: 'How a project''s `docs/` corpus is organised and kept honest: the decay-based split (memory / report / plan / papers / reference / archive; item state as ledger rows written by `docs_state.py rec`, derived by `docs_state.py show`), the two frontmatter fields, section ids, the rule that an abstract is never evidence about a paper, the hidden engineering notes kept as one `.note` file per source file under docs/.agent/hidden-note/ (Python, Java, Rust), and the docstring shape a runnable tool needs so its inventory can be derived rather than maintained. Read this before creating a document or a directory under docs/, before writing or changing a command-line tool, before turning a repeated command sequence into a script or replacing/deleting an agent-only tool, before editing a project CLAUDE.md, before moving/splitting/renumbering one, before citing a paper found by keyword search, to write a `@@` note deliberately, or to act on a STALE / LOST / STRANDED report.'
---

# Project docs

The corpus is split by **how content decays**, not by topic: a fact goes where it stops being re-derived, has **one** home, and everywhere else carries a pointer.

**Prose in this corpus is unwrapped: one paragraph, one line.** A manual break can silently break a line-scoped tool (`stale-symbol`, below, is a measured case). Applies to every file under `docs/`. Exempt: code blocks, tables, frontmatter.

## Visibility = location

- `docs/.agent/` = the private corpus: gitignored, its own local git repo, no remote; the docs-snap hook commits it on Stop and PreCompact. Every path in this skill is under `docs/.agent/` unless it is written `docs/`.
- `docs/` outside `.agent/` = public dev docs, tracked. Only `kind` `reference` and `index` may live there.
- Leak gate: `docs_drift.py` checks `leak` (a public doc citing `.agent/` by path, or a section id defined only in a private doc) and `visibility` (`docs/.agent/` not gitignored, tracked or a gitlink; a public doc of another kind). The pre-commit gate runs it with `--staged`.
- Publish a reference: `docs_move.py --write .agent/reference/x.md:reference/x.md`, then `docs_drift.py --only leak`.

## Where a fact goes

Ask in order; the first yes decides. The machine check column names the check that catches a misplaced fact.

| # | Test | Home | Machine check |
|---|---|---|---|
| 1 | Anyone changing this code needs it, and it is true as long as the code is (intent, invariant, derivation of a constant) | code comment / docstring | none (review) |
| 2 | Dies with one symbol: its measurement, trap, reverted attempt | hidden note (`@@` -> `.note`) | STALE / LOST / STRANDED |
| 3 | Module design or a decision scoped to one module, still true | module doc `reference/<repo path>/` (decision = one line + archive link) | `module-size`, `module-data`, `module-path` |
| 4 | Spans modules or projects | `memory/` | `memory-scope` |
| 5 | Raw data, log, study | `evidence/` beside the plan or module that produced it | `data-table`, `uncovered` |
| 6 | Open work | id'd item in `plan/<repo path>/` (its state: a ledger row, `rec state`); no module yet -> `report/` | `plan-closed`, `plan-path` |
| 7 | Done plan, rejected option, history, superseded design | `archive/` mirror | `archive-mirror` |
| 8 | Request, item state, away decision, dispatch, commit | ledger (tool-written) | `show` anomalies |
| -- | Constrains how any turn works | project `CLAUDE.md` (outside the order) | -- |

The conclusion goes up the order (the comment, or the module doc's decision line), the numbers down (note, evidence), linked.

Plan lifecycle: `plan/<repo path>/` exists only while an item there has an open item state or none yet. Done: the landing worker updates the module doc (how it works now) and adds its decision line; the plan doc moves to `archive/plan/<repo path>/` with its evidence. Rejected or obsolete: `rec` `state` `dropped <date> <why>`, then archive. Status is never a file or a doc line: existence = open, item state = the ledger row (`show`).

Recall a memory tool injects (claude-mem, platform memory, any session-start summary of past work) is `history`-tier: it has no retraction, so it may hold a claim `docs/` already retired. On a conflict `docs/` wins; a recalled fact worth keeping is written to its home above.

A superseded claim is retired inline, at the claim -- never only in frontmatter. [references/memory.md](references/memory.md): what each of `memory/M<n>.md` / `report/R<n>.md` / `plan/<topic>/` holds, when one `memory/` entry bundles more than one fact, the `! RETRACTED` / `! UNKNOWN` markers.

## What a project `CLAUDE.md` holds

- A project `CLAUDE.md` (and its tracked `AGENTS.md`, when the project keeps one, for agents that do not load the global `CLAUDE.md`) holds what constrains how work is performed there: conventions, invariants, and the rules that apply before any document is opened. No run results, machine state, paths that rot, narrative history, or hand-written inventories of anything derivable from code. It changes when policy changes, not when work advances.
- Restate nothing of this skill in a project `CLAUDE.md`.

## Location first; `kind` only where the location is silent

The directory says what a document is *about*, and where it already says what it is *for*, that is its kind: `memory/` = `durable-decision`, `report/` = `unscheduled-finding`, a doc directly in `reference/` = `reference`, `papers/<p>/README.md` = `paper-study`, a README carrying the index markers at `.agent/` or directly under a live top dir = `index` (`_project.location_kind`; a deeper README is a working set and writes its own kind). `kind` is written only inside a working set -- `plan/<topic>/`, `reference/<topic>/`, `papers/<p>/` -- where one directory legitimately holds several purposes, and in public docs. **A directory named after a kind is the mistake; a written kind that restates or contradicts its path is the same mistake in the other direction.**

**Retired = under `archive/`**, nothing else: no retired kind, no retired status. `archive/` mirrors the live tree -- a doc's archived path is its live path under `archive/` (`plan/x/s1.md` -> `archive/plan/x/s1.md`, `report/R20.md` -> `archive/report/R20.md`), so archiving and restoring are a prefix added or removed and links inside a moved subtree keep working. An archived doc keeps its kind. `archive/legacy/` holds anything from older layouts, as-is, never re-sorted. Never delete a doc by hand: `rm` leaves inbound links dangling until the Stop drift block catches it. `docs_move.py --archive DOC...` retires private docs and rewrites their inbound links under docs/; CLAUDE.md / AGENTS.md mentions are listed, not rewritten.

- **One topic, one directory, whatever the file count** -- else a later move rewrites every reference.
- **Evidence lives beside the plan or module that produced it**: `plan/<repo path>/evidence/`, `reference/<repo path>/evidence/`. No top-level evidence directory.
- **The first level of `docs/.agent/` is fixed** -- `README.md`, the directories in the tree below, and the tool dotfiles (`.index.json`, `.external-roots`, `.public-denylist`), nothing else. A new subject joins the section for how its content decays.
- **A working set's caveats travel with the working set**, at the head of the file -- never only in `CLAUDE.md`.

## Frontmatter: what cannot be derived, and nothing else

```yaml
---
kind: evidence              # only where the path states no kind (below)
one_line: Verifies the quality-layer refactor is byte-identical   # <= 15 words
status: live                # live | superseded | unknown
measured: <date>, this host, pre-refactor build   # the number's validity window
derived_from: plan/backfill/README.md          # where it was extracted from
superseded_by: M69          # required when status is superseded
retires_when: re-measured on a GPU host
parent: ../README.md        # only where the location default is wrong
relations:                  # typed edges to other docs; the one list field
  - {type: extends, to: ../other/README.md}
---
```

Written `kind` (working sets): `plan` / `evidence` (numbers from an actual run) / `state` (the current mainline) / `reference`, or any of the location kinds where a working-set file serves that purpose. One value, not a list: mixed *content* is not mixed *purpose*.

**`one_line` is required everywhere, `kind` only where the location states none; the rest only where they apply.** Never hand-type a derivable field: dates, links, section ids, code citations come from `docs_index.py`; directory listings, between `<!-- index:begin -->`/`<!-- index:end -->`, from `docs_readme.py`.

**Flat scalars (except `relations`); the body must read correctly with the whole block stripped.** Frontmatter locates a document, never explains one.

Four decay fields:

- **`status`** -- `live` (default, omitted) still governs answers · `superseded` has a successor and must name it (`superseded_by`, a pointer the location cannot carry) · `unknown` is known bad with no established replacement. No longer true and no successor -> move it to `archive/`.
- **`measured`** -- validity window: when, host, build (extraction drops the working set's "on this host" qualifier once the set is deleted).
- **`derived_from`** -- source document: where to re-check after the set it came from closes. A graph edge when it names a doc, never a parent.
- **`retires_when`** -- the condition that ends the entry. Can't say what retires it -> never gets retired.

Two graph fields (see Graph): **`parent`** -- one doc path, only where the location default is wrong; **`relations`** -- `- {type: <word>, to: <doc>}` lines, free lowercase types, never one that has its own field (`superseded_by`, `derived_from`, `parent`).

One link field, written by a tool, never typed: **`code_at`** -- the code commit the body was last reviewed against (`docs_links.py affirm`, see Code citations).

`docs_frontmatter.py` **merges** each map entry into the existing block: a named field is set, `null` deletes it, an unnamed field stays, unjudged. Judged per entry: the fields it names and the presence of the required ones; a failure refuses that entry (listed, file untouched) and the rest are applied, exit 1: a key outside this set in the map (a stray key already in the file is kept; null it to delete), a `status` outside the three, `superseded` with no `superseded_by`, a `kind` the path already states (restated or contradicted), a missing `kind` or an unknown one where the path states none, an empty `one_line`, and a named `one_line` over 15 words (`ONE_LINE_MAX_WORDS`; an existing over-long one is drift `one-line`). It regenerates the marked READMEs above each doc it writes.

A section that other documents cite carries an id in its heading -- `R<n>`, `T<n>`, `S<n>`, `D<n>-<n>`; line numbers rot. An id must be unique within its file. **An id's namespace is its file**, so nothing is renumbered by pattern.

```
docs/
├── reference/<repo path>/  published module docs (public kind, see Visibility)
└── .agent/             private corpus: gitignored, own local git repo
    ├── README.md       generated index of the sections below
    ├── memory/    M<n>.md  durable decisions and traps, one entry per file
    ├── report/    R<n>.md  inbox: a finding with no topic yet; `## R<n>` heading (item state: ledger)
    ├── plan/<repo path>/        open work only, absent when closed: id'd items (state in the ledger), + evidence/
    ├── papers/<paper>/      the paper's own source + our reading, + evidence/
    ├── reference/<repo path>/   one doc per code module (dir: README.md = its whole subtree; stem group: <stem>.md), + evidence/
    ├── archive/             retired: mirrors the live tree (archive/plan/..., archive/report/R<n>.md); legacy/ = older layouts
    ├── hidden-note/         notes tree mirroring the repo -- the notes tool owns it
    └── .ledger.jsonl        machine state: the ledger (requests, dispatch/report rows, commits); tracked, not a document
```

## Links and names

Links to a file in the corpus are written relative to the file that contains them. A name outside the corpus (another repo, the harness memory, the skills directory) resolves only through a declared external root, root-relative: `project-docs/SKILL.md`, never a bare `SKILL.md`, as a link or in backticks. Roots are declared once per corpus in `docs/.agent/.external-roots` (one directory per line, relative to the project root or absolute; `#` = comment) or for one run with `docs_drift.py --external-root DIR`. No shorthand: `state/x.md` written from another directory is a dangling name.

**Own docs.** A project's own, human-maintained documentation system (a docs site such as mkdocs or Docusaurus, an ADR folder, a wiki export) is not our corpus and is never migrated. Declared by location: an `.external-roots` line naming a directory inside `docs/` (`docs/site`, or `docs` for every public doc) makes it an own-docs root (`_project.own_roots`); a line at or inside `docs/.agent` is a `dangling` finding. Its files are read-only for every tool: drift does not walk or judge them, the graph has no node for them, `docs_move` / `docs_frontmatter` refuse them and never rewrite them, and migration 0.1.18 neither counts them as a hybrid layout nor moves them. They stay citable: root-relative like any external root, or by a relative link that lands on one of their files. Our items, ledger and notes stay in `docs/.agent` beside it. An agent-written corpus in public `docs/` is ours and is not declared.

### Code citations

A doc cites code root-relative: `[label](src/a.c)` for a file, `[label](src/m.py#Class.method)` for a symbol (qualified name inside the file). Line fragments (`src/a.c#12`) are refused. A backticked path with a `/` (`src/a.c`, `src/kb.c/.h`) counts as a mention: checked too, but a path that never existed is silent (a plan names files not yet built). `docs_links.py check` resolves each to `OK` / `CHANGED` (the path differs since the doc's `code_at`) / `GONE` (deleting commit) / `MOVED` (rename target) / `UNRESOLVED` (symbol not found by the Python/Java backend; C and others are path-level) / `LINE`. After reviewing a doc against the code: `docs_links.py affirm DOC` sets `code_at` to HEAD; it refuses while a citation is not OK, a cited path has uncommitted changes, or `--at REV` is not in HEAD's history. Done step of a code change: `docs_links.py check --since <base>` lists docs citing a path changed since `<base>`; edit and affirm each. A corpus whose checkout lives elsewhere (docs on the host, code in WSL) names it in `docs/.agent/.code-root` (first non-`#` line) or `--code-root DIR`.

### Graph

`docs_graph.py` reads the corpus as one graph: nodes = docs, their section ids (`doc#R2`) cited code (`path`, `path#Symbol`) and data files (`.csv`/`.jsonl`, Measurements); edges = markdown links, backticked doc paths (`mention`), code citations (`cites`), `relations` and `superseded_by`/`derived_from` (`relation`), and hierarchy (`parent`: a directory's `README.md` parents its docs and the sub-directory READMEs, nearest README above when a directory has none, never across `docs/.agent/`; frontmatter `parent:` overrides). Orient by walking it: `around NODE [--depth N]` (parent chain, children, neighbours, code status), `path A B` (shortest edge path), `json`. A bad edge never stops the load: `docs_drift.py --only graph` reports it.

### Measurements

A measurement is a data file (`.csv` / `.jsonl`, in the working set's `evidence/`) plus the command that produced it: a csv's first line `# <command>`, or `<stem>.cmd` beside the file. A table of measured values is never typed: it is generated between `<!-- data:begin evidence/x.csv [cols=a,b] [where=col=value] -->` and `<!-- data:end -->` by `docs_data.py --write` (path relative to the doc; a hand edit inside is overwritten). The graph holds the data file as a node with a `cites` edge from the section around the marker (or around a link to the file), `STALE` when the data changed after the doc. A hand-typed table that is mostly numbers is drift check `data-table`.

## Papers: an abstract is a search result, never evidence

A keyword, author or metadata search returns titles and abstracts only -- nothing from that result may be used for a judgment, a design decision, a measurement comparison, a protocol choice or a citation until the full text has been fetched and read. [references/papers.md](references/papers.md): the three-step workflow, paper-search MCPs (Undermind and the like), recovering a figure's numbers when the chart is a picture.

## Tools

Beside this file in `tools/`; run from anywhere inside the project -- root is the nearest `docs/.agent` inside the nearest git repo (else that repo's root); with no repo above, the nearest `docs/.agent`, else `pyproject.toml`. The corpus belongs to the repo: from a linked worktree the same rule runs in its main checkout (cwd mapped to the same relative dir), so a worktree shares the main checkout's corpus, ledger and `.project-docs`; a worktree's own `docs/.agent` is refused. `--code-root .` checks the worktree's own code.

```bash
T=<skill-dir>/tools   # <skill-dir>: the base directory the harness prints when this skill loads
uv run $T/paper.py fetch 2501.12345 --slug my-paper-slug   # e-print -> docs/.agent/papers/
uv run $T/paper.py outline <paper>                 # section tree, \input order, with labels
uv run $T/paper.py tables  <paper> --captions      # every table/figure/algorithm float
uv run $T/paper.py figures <paper> --extract       # tier 2 text, or render for tier 3
uv run $T/docs_index.py            # the single extractor -> docs/.agent/.index.json
uv run $T/docs_drift.py            # what the docs claim vs what is true (read-only)
uv run $T/docs_links.py check      # doc -> code citations vs git (--since BASE, --json); `affirm DOC` sets code_at
uv run $T/docs_graph.py around NODE  # parent chain, children, neighbours, code status (path A B, json)
uv run $T/docs_graph.py candidates # split nominations by size and growth, one line each (read-only: an agent judges, nothing is applied)
uv run $T/docs_landed.py plan/x.md#S3 --since 2026-11-20   # commits naming an item (id, backticked names, branches, feature words), ranked; code root + git external roots; the agent judges
uv run $T/docs_state.py show       # project state derived from graph, ledger (requests, item state, away), git (--clean, --filter, --plan); `rec` records a turn's requests, item state, commits; `adopt` starts enforcement; `init [--gate]` starts project-docs in a project (Starting or adopting)
uv run $T/docs_frontmatter.py      # merge fields from a JSON map into each block, null deletes (--write)
uv run $T/docs_readme.py           # regenerate a directory listing (--write); docs_move / docs_frontmatter / docs_split do it for what they change, run it after a hand-made doc; no hook writes it
uv run $T/docs_data.py             # regenerate tables between data: markers from their .csv/.jsonl (--write)
uv run $T/docs_move.py             # move a doc or directory + rewrite every reference
uv run $T/docs_split.py            # cut one document into a file per section
uv run $T/docs_renumber.py         # renumber a section id + classify every mention
uv run $T/tool_inventory.py        # the runnable-tool listing, derived (--check, --json, --flags)
uv run $T/git_hooks.py --init      # install the pre-commit gate: a marked block in the shell pre-commit (another tool's hook stays; the block goes after it). Default: report its state; --uninstall removes the block
uv run $T/selftest.py              # the whole lifecycle in a throwaway repo; exits 1 on failure
```

Everything is read-only without `--write` (`docs_index.py` writes only its own index; `docs_drift.py` never writes), except `docs_state.py`: `show` is read-only; `rec` and `adopt` write the ledger (`rec` also appends a decision line to a section for `record`, and removes a finished `migration:` line from `docs/.agent/.project-docs`), `init` creates the corpus.

- `docs_state.py`: the project's state is a view over the graph, git and the ledger (`.ledger.jsonl`, append-only), nothing a PM keeps by hand. `show` prints one line per item, groups `!` anomaly, running, review, request, held, ask, manager, away, next, report (a live `report/R<n>.md` whose `## R<n>` section has an open item state or none yet; `dropped` = closed), git; `--clean` is the clean-point check for compaction. `rec` = one call per turn, JSON on stdin: `msgs` (manager requests by message key: typed prompts, steers and AskUserQuestion answers; `null` only for a reply that decides nothing, an approval or a pick records `at` + `record`), `state` (item state rows, section or `req:<n>`; grammar `STATE_VALUES` in `_project.py`: `queued`, `held <blocker>`, `ask <question>`, `manager <action>`, `dropped <date> <why>`), `away` (manager-away decisions, delegation-orchestrator §8), `commits` (item -> hash, owed only where `show` cannot derive the landing from the branch a dispatch row recorded); `adopt` writes the ledger's `adopt` row, from which the Stop hook blocks a turn with an unrecorded manager message. Shapes and output: `--help`.

- `paper.py fetch`: HTTP 403 -> no e-print, use the remote-reader fallback. `outline` follows `\input` order, so an appendix or commented-out section shows where it sits. `tables` is the inventory for a reading subagent: every float. `figures --extract`: text layer, or a rendered PNG for `Read`.
- `docs_drift.py` checks `leak`, `visibility`, `stale-date`, `index-vs-file`, `dangling`, `orphan`, `uncovered`, `duplicate-id`, `stale-symbol`, `graph`, `kind`, `one-line`, `archive-mirror`, `data-table`, `generated-stale`, `paper-source` (`--only` selects, `--quiet` counts, `--symbol-limit` bounds). Also scans `CLAUDE.md`.
  - `paper-source`: a live paper-study document (derived or written kind) whose directory holds no `source/*.tex` and no PDF; a paper with no e-print declares `no-source:` in its directory README.
  - `--source-root DIR` (repeatable): a package root the corpus cites as its own, else its symbols read as deleted code. `--external-root DIR` (repeatable) and `docs/.agent/.external-roots`: roots for `dangling`. Keep the two apart. Documents under `archive/` are exempt from `stale-symbol`, `dangling`, `duplicate-id`, `kind`, `one-line`, `orphan` and `uncovered` (links into them still resolve); documents in an `evidence/` dir from `uncovered` only (found through the doc citing them: one nothing cites is still an `orphan`).
  - `kind`: a private doc whose written `kind` restates or contradicts its path, or is outside the vocabulary (retired names `archive`, `run-evidence`, `working-state` included), or whose `status` is outside `live`/`superseded`/`unknown` (`stale` -> move to `archive/`). Not judged under `archive/`: an archived doc keeps its kind and status as history.
  - `one-line`: a `one_line` over `ONE_LINE_MAX_WORDS` (the limit `docs_frontmatter.py` refuses on write). Existing ones sit in the baseline; fix one when its doc is touched.
  - `archive-mirror`: a doc under `archive/` outside `legacy/` whose first path part is not a live top-level dir (`memory`, `report`, `plan`, `papers`, `reference`).
  - `data-table`: a table outside `data:` markers whose body cells (first column excluded) are >= 50 % numbers (`DATA_TABLE_SHARE`, derivation in its docstring). Existing ones sit in the baseline; a new one is reported like any drift finding (below). Fix: data file + command, then `docs_data.py`.
  - `generated-stale`: an `index:` or `data:` block whose regeneration (the tools' own render, in-process) differs from the doc; a `data:` block `docs_data.py` refuses is its own finding. Archive exempt. Fix: `docs_readme.py --write` / `docs_data.py --write`; no hook auto-writes.
  - `stale-symbol` is **a list to read, not a number to drive to zero** (telemetry keys, third-party APIs). ! Line-scoped: reads only lines containing `.py`, so **a reflow that moves a symbol off its line drops it silently**; never quote a `stale-symbol` delta across a reflowed edit.
  - `orphan` counts a *directory* reference; a document naming itself doesn't count.
- `docs_graph.py candidates` nominates a live doc for a split by `size` (more than one `Read` takes: over 2000 lines or ~100 KB) and by `growth` (bytes added since its `one_line` took its current value, git of the repo holding it, threshold measured; derivations in `candidates()`); a doc whose history starts with its current `one_line`, or never committed, is listed `unmeasurable`. The `one_line` wording is never a signal. The judgement is the agent's: does the `one_line` still state the whole content, and is there a seam.
- Write-time `one_line` check: the notes-stop hook (opted-in projects; when, see drift below) reminds once per change, never blocks, when a turn created a doc, added a `##`/`###` heading to one, or added a top-level `def`/`class` to a Python module with a docstring: rewrite the `one_line` (docstring first line) or split at a seam while the content is in context. Snapshot under `oneLine` in `docs/.agent/.drift-state`; the first run seeds it silently.
- `docs_links.py check` with no doc named reads every live doc (not under `archive/`, `status` not done/superseded) plus `CLAUDE.md` / `AGENTS.md`; exit 1 when any citation is not OK. A doc without `code_at` is judged by existence only, unless `--since` gives the baseline. Run by hand; the Stop hook does not run it.
- `tool_inventory.py` answers "is there already a tool for this" without a stored list: any `.py` with `__main__` and an argparse parser counts. `--check` exits 1 on what a human still owes; `--flags` shows the full flag surface.
- Every tool that rewrites a doc keeps its line endings (`_project.read_doc` / `write_doc`).
- `docs_move.py` also rewrites the moved file's own outbound links and paths inside a moved directory. It rewrites `.md` / `.json` under `docs/` and the root `CLAUDE.md` / `AGENTS.md`; a match anywhere else (scripts, code) is listed for a hand check; so is `CLAUDE.md` / `AGENTS.md` when a doc moves into `archive/` (a rule naming a retired doc needs the manager's new text, not a pointer at history). Pairs: `OLD:NEW` or `OLD NEW` (two arguments; Git Bash mangles the colon form). `--archive DOC...` derives each target (its mirrored path under `archive/`). Every move regenerates the marked READMEs on the old and new parent chains (`docs_readme.refresh`, the one mechanism docs_frontmatter and docs_split share); it creates none (archive/ needs no listing). `--copied-from SRC DOC...` moves nothing: paths in text copied out of SRC (HANDOFF rows homed elsewhere) are respelled for DOC's location. Ledger `node` / `at` / `nodes` fields naming a moved doc or anchor (docs-relative or bare `report/R2.md` form) are rewritten too, under the ledger lock. Refuses a move that also renames unless `--allow-basename-change`.
- `docs_split.py` refuses while any id in the file is duplicated. Each section file gets stub frontmatter (`one_line` from its heading, the source's `kind` where the location states none); links inside moved sections follow the new depth; the preamble becomes the set README with index markers. INTO = the source's own directory keeps a `README.md` source in place as the set README. Rewrite scope as `docs_move.py`, ledger included: a row naming `<source>#<id>` of a split section -> `<into>/<id>.md#<id>`, the bare source -> the set README.
- `docs_renumber.py` refuses to write while any mention in the owning file is unclassified: `--ref` follows the renamed heading, `--keep` stays with the id. `--prefix` when substituting the token would make the heading false.
- `docs_data.py` refuses (doc untouched, exit 1) a data file with no provenance, a missing file, a path outside `docs/`, a suffix other than `.csv`/`.jsonl`, an unknown arg or column, malformed jsonl, an unclosed marker.
- `docs_readme.py` never touches prose outside the markers; a README with no markers is skipped and reported. A child with no frontmatter is listed as a gap.
- `docs_landed.py` lists candidates, never verdicts; recall is not promised (a rebased landing whose branch is gone and whose message names nothing of the section stays invisible). A term that matches more than half of the window's commits (and more than one) or is the default branch name is dropped: it cannot single out a commit. Candidates rank by the bits of their terms (log2 of window size over matches). A second code repo is searched when `.external-roots` names it (a git work tree outside `docs/`).

## Starting or adopting a project

The notes-stop hook's drift check runs only in a project that opted in with the layout on; elsewhere it starts no tool and writes nothing. A git project with no opt-in marker gets one PM question, once per project (`hooks/project-state.mjs` prompt, record `~/.agent-pm-kit/project-docs-asked.json`): full (state + project-docs, optional pre-commit gate), dispatch-only (request ledger, item state, Stop gate; `layout: off`), or neither; dispatch-only is recommended first when the project tracks Markdown under `docs/` or has a docs-site config.

0. After the manager's answer: full -> `docs_state.py init`, plus `--gate` on a yes to the gate; dispatch-only -> `docs_state.py init --layout off` (refuses `--gate`). The one entry, from no `docs/` at all or from an existing `docs/.agent`: it creates `docs/.agent/` as its own local git repo (no remote; its `.gitignore` keeps machine state out), adds `/docs/.agent/` to `$(git rev-parse --git-common-dir)/info/exclude` unless git already ignores it (never the tracked `.gitignore`; a fresh clone re-runs `init` or `git_hooks.py --init`), writes the opt-in marker `docs/.agent/.project-docs` (empty, or `layout: off`) and the ledger's `adopt` row (before it, `rec` refuses), and with `--gate` runs `git_hooks.py --init`'s install. It refuses, writing nothing, on a pre-0.1.18 layout (full only: private entries in public `docs/`, migration `0.1.18_docs_private` first) and on a pre-commit the gate cannot join; any later failure restores the project; a second run changes nothing. No gate now: `git_hooks.py --init` later. Deleting the marker opts out.
   Switching: `init` on a dispatch-only project removes `layout: off` and adds `docs` to `.external-roots` (the user's docs stay own docs; drop that line to let layout migrations act on them); `init --layout off` on a full project refuses while `docs/.agent` holds Markdown outside `archive/`. Ledger, requests and item state carry over.

   When it runs: in a PM session at the next prompt (UserPromptSubmit context riding the manager's next turn, never a Stop block); in a worker session at Stop, blocking (it gets one prompt, its brief, and fixes its own links before handing back). The opt-in notice reaches the PM the same way. Each finding is reported once.
   The first run after the marker adopts the current findings as the baseline in `docs/.agent/.drift-state` without blocking; only findings that appear after that block. Findings are compared without line numbers, by count per remaining text: an edit that only shifts lines re-fires nothing. Drift findings and `one_line` reminders go to the session that wrote the file last (Edit/Write/MultiEdit, logged in `docs/.agent/.hook-log`) while that session is live (transcript written in the last 600 s); a file no session logged, or whose writer went quiet, goes to whoever runs the check next. From the `adopt` row on, the Stop hook blocks a turn with an unrecorded manager message (`docs_state.py rec`).

   Several PM sessions on one docs tree: the marker may list areas, one `<docs-relative path prefix> <owner>` per line (`plan/ api-pm`, `reference/build.md ui-pm`; `#` comments; longest prefix wins). Empty file = opted in, nothing owned: every finding is this session's. Every checkout of the repo reads this one file. A session's owner name is the first `owner: <name> [<checkout>]` line whose checkout is the one at its cwd (absolute or relative to the project root; none = the project root's checkout), so each PM works in its own checkout or worktree and names it here. A new finding in another owner's area is a warning, never a block; unowned areas and the session's own are reported as findings. No `owner:` line -> every owned area counts as another's.

   `migration: incremental` in the same file: an incremental layout migration is under way (setup `references/handoff-retire.md`, option b); `docs_state.py show` reports the legacy docs left; the first `rec` after the flag ends removes the line. `migration-drain: on` in the same file (absent = off) adds one `drain next:` line to `show`: the module an idle slot drains next, the not-migrated module with the most commits in 30 days (`docs_graph.drain_next`); delegation-orchestrator §2 runs it as a low-priority docs-only worker. The flag ends only when no legacy doc is left and `drain next` is none: a stub module keeps it open. While the flag is on, every listing marks a legacy doc from that one rule (`docs_drift.legacy_marks`): `docs_graph.py around` node / up / down lines end ` legacy (<reason>)`, `docs_readme.py` index rows and `docs_state.py show` item lines carry `legacy`, and the dispatch reminder names only the brief's legacy nodes.

1. Run `docs_drift.py` with no flags for the full list (the hook's notice gives only the count).
2. Group findings by fix, not by file. `dangling` -> repoint the link, or declare the outside name's root in `docs/.agent/.external-roots`. `docs_links.py` `GONE` / `MOVED` -> repoint to the rename target or successor, or mark the plan `status: superseded` (with `superseded_by`), or move it to `archive/` if the change it planned landed differently. `orphan` -> something in docs, scripts or `CLAUDE.md` names the file, or move it. `uncovered` -> the directory's README names it (`docs_readme.py --write` regenerates a README that carries the index markers). `index-vs-file` -> fix the index row or the file's `status`. `stale-date` -> update the header date. `duplicate-id` -> `docs_renumber.py`. `paper-source` -> `paper.py fetch`, or `no-source:` in the directory README.
3. Propose a plan to the manager, no edits yet: `one_line` per file (`kind` only in working sets) as one JSON map for `docs_frontmatter.py`; moves into the decay directories (`docs_move.py OLD NEW ...`); `docs_readme.py` for the indexes.
4. After the manager agrees, apply one tool at a time, in this order: `docs_frontmatter.py --write`, `docs_move.py --write`, `docs_readme.py --write`. Read each printed plan before adding `--write`.
5. Re-run `docs_drift.py`. The baseline shrinks at the first check after the next `docs/` change; running `docs_drift.py` by hand never touches it.

## Reusable scripts

- Turn repeated, high-return command sequences into maintained scripts: diagnostics, queries, validation, data transforms, synchronisation, benchmark orchestration, stable multi-step workflows. High-return = removes recurring command construction, prevents operator error, standardises evidence, or avoids repeated expensive discovery. Not a one-liner, not a one-off. Extend the existing script instead of writing a near-duplicate.
- Flags for inputs, scope, filters, output detail; concise default output, verbose behind a flag. Mutating or expensive modes are explicit flags; default read-only or dry-run where the workflow permits; mutating modes validate exact targets.
- Language: one the project's `CLAUDE.md` allows. If it names none, ask before adding a tool in a new language.
- No hand-written tool inventory in an instruction file: it names one command that lists them (`tool_inventory.py`).
- A rule governing several tools goes where it is read when needed: the docstring of the shared function that defines the quantity; else each tool's own `--help`, repeated verbatim; else a memory or docs file, if it outlives every tool.
- Agent-only tools (`scripts/.agent/` in a project that uses it) are gitignored and not user-facing. Promote one to tracked code when users, CI or another checkout need it. Keep them thin: domain logic lives in the project package. Never store credentials, or the only copy of evidence, under an ignored tool directory.
- Before replacing or deleting an agent-only tool, search ignored paths too (`rg --hidden --no-ignore`, or `grep -rn` where `rg` is absent).
- The project's `CLAUDE.md` names its own `scripts/` layout (for example the `query/`, `runtime/`, `gates/`, `maintenance/` split of `scripts/.agent/`).

## How a runnable tool is written

The shape `tool_inventory.py` derives its listing from:

```python
#!/usr/bin/env python
"""Score a classifier on the held-out set with the paper's F1 protocol.

Longer human-facing prose: what it does, how to think about the arms, what the output
means. This is what `--help` prints, and it ships.

Reads: input/dataset/, output/*/runs/*/metadata.json
Default: read-only
"""
```

| where | what | who reads it | derived? |
|---|---|---|---|
| first line | the tool's purpose, **<= 15 words** | the listing, `--help` | yes |
| prose after a blank line | how to use it and how to think about it | people, `--help` | yes |
| **`Reads:`** | the shared data source it reads | the listing, an invocation-time hook | **no** -- most tools read through a shared API, not a path in code |
| **`Default:`** | `read-only` / `dry-run` / `mutating` | the listing, anyone about to run it | **no** -- not inferable at all |

`Default:` answers "what happens if I run this with no flags" -- whether running it is free, not whether it writes:

- **`read-only`** -- a bare run changes nothing. An optional `--report out.json` that writes where you told it to does not disqualify it.
- **`dry-run`** -- it prints a plan and an explicit flag (`--execute`, `--write`, `--apply`, `--download`) makes it act.
- **`mutating`** -- a bare invocation already writes, deletes, downloads, **or takes the GPU**. No fourth "expensive but changes nothing" value.

Also required for discovery: `if __name__ == "__main__"` and at least one `add_argument`. `Default:` prints in `--help`: the person running the command needs it first.

**Traps do not go here**: they are hidden notes on the symbol they concern.

Enforced by `tool_inventory.py --check`, which exits 1 on: no docstring, a first line over the limit, no `Default:`, or a `Default:` outside the three values. Prose style, flag naming and whether `Reads:` applies are left alone.

### A flag the instruction file names and no tool has

`--check` also reads the project's `CLAUDE.md` / `AGENTS.md` and reports every `--flag` inside its **Script inventory** section that no tool defines. A phantom flag reads as a check that runs.

No hand-kept exception list; instead:

- **scope is the inventory section**, so `pytest --basetemp` under a heading about pytest state is not read as a claim about a tool;
- **a backtick span that opens with a command is a command**: `rg --hidden` names ripgrep's flag, not a tool's. Fenced blocks are dropped for the same reason;
- **a sentence saying the flag is gone is believed**.

The skill's own tools count as tools (`docs_drift.py --source-root` is legitimate). Skipped under `--staged` (the instruction file is often gitignored and untouched by the commit). ⇒ **nothing runs this automatically** -- wire it into whatever the project already runs at review time.

## Hidden notes

Source comments are for the human engineer. Everything written for *you* -- experiment data, measurements, traps, "tried it, reverted it, here is why" -- is a hidden note: a `@@` marker in the doc block of the symbol it concerns, moved by `notes.py extract --write` into `docs/.agent/hidden-note/<repo-relative path>.note` (`## <symbol>` sections, no signatures). The read hook injects a file's notes before an `Edit`/`Write` and after a `Read`.
[references/hidden-notes.md](references/hidden-notes.md): where a fact goes, the `@@` forms, the store and key rules (`@code/`, Rust), the hook outcome log, the commit gate, how to act on a `STALE` / `LOST` / `STRANDED` report, the commands, the migration and the language backend contract.
