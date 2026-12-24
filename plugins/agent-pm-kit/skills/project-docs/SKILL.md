---
name: project-docs
description: 'How a project''s `docs/` corpus is organised and kept honest: the decay-based split (report / plan / papers / reference / archive; item state as ledger rows written by `docs_state.py rec`, derived by `docs_state.py show`), the two frontmatter fields, section ids, the rule that an abstract is never evidence about a paper, the hidden engineering notes kept as one `.note` file per source file under docs/.agent/hidden-note/ (Python, Java, Rust, C, JavaScript), and the docstring shape a runnable tool needs so its inventory can be derived rather than maintained. Read this before creating a document or a directory under docs/, before writing or changing a command-line tool, before turning a repeated command sequence into a script or replacing/deleting an agent-only tool, before editing a project CLAUDE.md, before moving/splitting/renumbering one, before citing a paper found by keyword search, to write a `@@` note deliberately, or to act on a STALE / LOST / STRANDED report.'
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
| 0 | Holds across projects: who the manager is, how to work, a tool or host trap that recurs elsewhere | personal store (rule personal-memory) | `personal.py check` |
| 1 | Anyone changing this code needs it, and it is true as long as the code is (intent, invariant, derivation of a constant) | code comment / docstring | none (review) |
| 2 | Dies with one symbol: its measurement, trap, reverted attempt | hidden note (`@@` -> `.note`) | STALE / LOST / STRANDED |
| 3 | Module design or a decision scoped to modules, still true; spanning modules -> their common-ancestor module doc below the root (a dir `README.md` covers its subtree) | module doc `reference/<repo path>/` (decision = one line + archive link) | `module-size`, `module-data`, `module-path` |
| 4 | Constrains how work is done in this project (process, landing, release, conventions) | private project rule `.agents/rules/<topic>.md` (rule Project rules); one a public contributor must follow: the tracked `AGENTS.md` / `DEVELOPMENT.md` | none (review; changed after the manager's yes) |
| 5 | Raw data, log, study | `evidence/` beside the plan or module that produced it | `data-table`, `uncovered` |
| 6 | Open work | id'd item in `plan/<repo path>/` (its state: a ledger row, `rec state`); no module yet -> `report/` | `plan-closed`, `plan-path` |
| 7 | Done plan, rejected option, history, superseded design | `archive/` mirror | `archive-mirror` |
| 8 | Request and its decision (`rec` item `record`, read by `docs_graph.py around req:<n>`), item state, away decision, dispatch, commit | ledger (tool-written) | `show` anomalies |

The conclusion goes up the order (the comment, or the module doc's decision line), the numbers down (note, evidence), linked.

Plan lifecycle: `plan/<repo path>/` exists only while an item there has an open item state or none yet. Done: the item's implementer updates the module doc (how it works now) and adds its decision line; when the PM lands the plan's last open item, the PM moves the plan doc to `archive/plan/<repo path>/` with its evidence (landing is the PM's). Rejected or obsolete: `rec` `state` `dropped <date> <why>`, then archive. Status is never a file or a doc line: existence = open, item state = the ledger row (`show`).

Recall a memory tool injects: rule Decision gate (`history` tier); a recalled fact worth keeping is written to its home above.

A superseded claim is retired inline, at the claim -- never only in frontmatter. [references/retraction.md](references/retraction.md): the `! SUPERSEDED` / `! RETRACTED` / `! UNKNOWN` markers, linked (markers, dependants, an extracted measurement's scope).

## Location first; `kind` only where the location is silent

The directory says what a document is *about*, and where it already says what it is *for*, that is its kind: `report/` = `unscheduled-finding`, a doc directly in `reference/` = `reference`, `papers/<p>/README.md` = `paper-study`, a README carrying the index markers at `.agent/` or directly under a live top dir = `index` (`_project.location_kind`; a deeper README is a working set and writes its own kind). `kind` is written only inside a working set -- `plan/<topic>/`, `reference/<topic>/`, `papers/<p>/` -- where one directory legitimately holds several purposes, and in public docs. **A directory named after a kind is the mistake; a written kind that restates or contradicts its path is the same mistake in the other direction.**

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
superseded_by: reference/route/README.md          # required when status is superseded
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
    ├── report/    R<n>.md  inbox: a finding with no topic yet; `## R<n>` heading (item state: ledger)
    ├── plan/<repo path>/        open work only, absent when closed: id'd items (state in the ledger), + evidence/
    ├── papers/<paper>/      the paper's own source + our reading, + evidence/
    ├── reference/<repo path>/   one doc per code module (dir: README.md = its whole subtree; stem group: <stem>.md), + evidence/
    ├── archive/             retired: mirrors the live tree (archive/plan/..., archive/report/R<n>.md); legacy/ = older layouts
    ├── hidden-note/         notes tree mirroring the repo -- the notes tool owns it
    └── .ledger.jsonl        machine state: the ledger (requests, dispatch/report rows, commits); tracked, not a document
```

## Links and names

Links to a file in the corpus are written relative to the file that contains them. A name outside the corpus (another repo, the harness memory, the skills directory) resolves only through a declared external root, root-relative: `project-docs/SKILL.md`, never a bare `SKILL.md`, as a link or in backticks. Roots are declared once per corpus in `docs/.agent/.external-roots` (one directory per line, relative to the project root or absolute; `#` = comment) or for one run with `docs_drift.py --external-root DIR`; `docs_links.py check` reads the same file: a cited code path absent from the code root but present under a declared root is not reported. No shorthand: `state/x.md` written from another directory is a dangling name.

**Own docs.** A project's own, human-maintained documentation system (a docs site such as mkdocs or Docusaurus, an ADR folder, a wiki export) is not our corpus and is never moved or rewritten. Declared by location: an `.external-roots` line naming a directory inside `docs/` (`docs/site`, or `docs` for every public doc) makes it an own-docs root (`_project.own_roots`); a line at or inside `docs/.agent` is a `dangling` finding. Its files are read-only for every tool: drift does not walk or judge them, the graph has no node for them, `docs_move` / `docs_frontmatter` refuse them and never rewrite them. They stay citable: root-relative like any external root, or by a relative link that lands on one of their files. Our items, ledger and notes stay in `docs/.agent` beside it. An agent-written corpus in public `docs/` is ours and is not declared.

### Code citations

A doc cites code root-relative: `[label](src/a.c)` for a file, `[label](src/m.py#Class.method)` for a symbol (qualified name inside the file). Line fragments (`src/a.c#12`) are refused. A backticked path with a `/` (`src/a.c`, `src/kb.c/.h`) counts as a mention: checked too, but a path that never existed is silent (a plan names files not yet built). `docs_links.py check` resolves each to `OK` / `CHANGED` (the path differs since the doc's `code_at`) / `GONE` (deleting commit) / `MOVED` (rename target) / `UNRESOLVED` (symbol absent from a file with a registered language backend) / `LINE`. After reviewing a doc against the code: `docs_links.py affirm DOC` sets `code_at` to HEAD; it refuses while a citation is not OK, a cited path has uncommitted changes, or `--at REV` is not in HEAD's history. Done step of a code change: `docs_links.py check --since <base>` lists docs citing a path changed since `<base>`; edit and affirm each. A corpus whose checkout lives elsewhere (docs on the host, code in WSL) names it in `docs/.agent/.code-root` (first non-`#` line) or `--code-root DIR`.

### Graph

`docs_graph.py` reads the corpus as one graph: nodes = docs, their section ids (`doc#R2`) cited code (`path`, `path#Symbol`) and data files (`.csv`/`.jsonl`, Measurements); edges = markdown links, backticked doc paths (`mention`), code citations (`cites`), `relations` and `superseded_by`/`derived_from` (`relation`), and hierarchy (`parent`: a directory's `README.md` parents its docs and the sub-directory READMEs, nearest README above when a directory has none, never across `docs/.agent/`; frontmatter `parent:` overrides). Orient by walking it: `around NODE [--depth N]` (parent chain, children, neighbours, code status), `path A B` (shortest edge path), `json`. A bad edge never stops the load: `docs_drift.py --only graph` reports it.

### Measurements

A measurement is a data file (`.csv` / `.jsonl`, in the working set's `evidence/`) plus the command that produced it: a csv's first line `# <command>`, or `<stem>.cmd` beside the file. A table of measured values is never typed: it is generated between `<!-- data:begin evidence/x.csv [cols=a,b] [where=col=value] -->` and `<!-- data:end -->` by `docs_data.py --write` (path relative to the doc; a hand edit inside is overwritten). The graph holds the data file as a node with a `cites` edge from the section around the marker (or around a link to the file), `STALE` when the data changed after the doc. A hand-typed table that is mostly numbers is drift check `data-table`.

Before citing a paper: an abstract is never evidence; read the full text first. [references/papers.md](references/papers.md).

## Tools

Beside this file in `tools/`; run from anywhere inside the project -- root is the nearest `docs/.agent` inside the nearest git repo (else that repo's root); with no repo above, the nearest `docs/.agent`, else `pyproject.toml`. The corpus belongs to the repo: from a linked worktree the same rule runs in its main checkout (cwd mapped to the same relative dir), so a worktree shares the main checkout's corpus, ledger and `.project-docs`. Except a worktree whose `docs/.agent` is itself a git worktree of the main `docs/.agent` repo: the worktree is the root (its own corpus, `.project-docs`, derived state and hook log), while the ledger and its lock stay in the main checkout; any other `docs/.agent` in a linked worktree is refused. `--code-root .` checks the worktree's own code. A worktree set's `docs/.agent` leaves paper sources (`papers/*/source/`) out: `paper.py` and `docs_move.py` check a paper's source out on their first call; a grep over `papers/` there finds no source and says nothing, so read a `.tex` by hand only after `paper.py outline <paper>`, or search sources in the main checkout.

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
uv run $T/docs_state.py show       # the state store (ledger, requests, item state, git): delegation-orchestrator §7
uv run $T/docs_frontmatter.py      # merge fields from a JSON map into each block, null deletes (--write)
uv run $T/docs_readme.py           # regenerate a directory listing (--write); docs_move / docs_frontmatter / docs_split do it for what they change, run it after a hand-made doc; no hook writes it
uv run $T/docs_data.py             # regenerate tables between data: markers from their .csv/.jsonl (--write)
uv run $T/docs_move.py             # move a doc or directory + rewrite every reference
uv run $T/docs_split.py            # cut one document into a file per section
uv run $T/docs_renumber.py         # renumber a section id + classify every mention
uv run $T/tool_inventory.py        # the runnable-tool listing, derived (--check, --json, --flags; --skill DIR rewrites a `.agents/skills/<name>/SKILL.md` listing + description)
uv run $T/git_hooks.py --init      # install the pre-commit gate: a marked block in the shell pre-commit (another tool's hook stays; the block goes after it). Default: report its state; --uninstall removes the block
uv run $T/selftest.py              # docs, graph and state tools in throwaway projects; exits 1 on failure
```

Everything is read-only without `--write` (`docs_index.py` writes only its own index; `docs_drift.py` never writes); `docs_state.py` writes only through `rec` and `init` (delegation-orchestrator §7).

For less used tools (`paper.py`, `docs_split.py`, `docs_renumber.py`, `docs_landed.py`): [references/tools.md](references/tools.md).

- `docs_state.py`: the state store (ledger, `show`, `rec`, `init`); its contract is delegation-orchestrator §7. This file keeps the layout.

- `docs_drift.py` checks `leak`, `visibility`, `stale-date`, `index-vs-file`, `dangling`, `orphan`, `uncovered`, `duplicate-id`, `stale-symbol`, `graph`, `kind`, `one-line`, `archive-mirror`, `data-table`, `generated-stale`, `paper-source` (`--only` selects, `--quiet` counts, `--symbol-limit` bounds). Also scans `CLAUDE.md`.
  - `paper-source`: a live paper-study document (derived or written kind) whose directory holds no `source/*.tex` and no PDF; a paper with no e-print declares `no-source:` in its directory README.
  - `--source-root DIR` (repeatable): a package root the corpus cites as its own, else its symbols read as deleted code. `--external-root DIR` (repeatable) and `docs/.agent/.external-roots`: roots for `dangling` (the file also feeds `docs_links.py check`). Keep the two apart. Documents under `archive/` are exempt from `stale-symbol`, `dangling`, `duplicate-id`, `kind`, `one-line`, `orphan` and `uncovered` (links into them still resolve); documents in an `evidence/` dir from `uncovered` only (found through the doc citing them: one nothing cites is still an `orphan`).
  - `kind`: a private doc whose written `kind` restates or contradicts its path, or is outside the vocabulary (retired names `archive`, `run-evidence`, `working-state` included), or whose `status` is outside `live`/`superseded`/`unknown` (`stale` -> move to `archive/`). Not judged under `archive/`: an archived doc keeps its kind and status as history.
  - `one-line`: a `one_line` over `ONE_LINE_MAX_WORDS` (the limit `docs_frontmatter.py` refuses on write). Existing ones sit in the baseline; fix one when its doc is touched.
  - `archive-mirror`: a doc under `archive/` outside `legacy/` whose first path part is not a live top-level dir (`report`, `plan`, `papers`, `reference`).
  - `data-table`: a table outside `data:` markers whose body cells (first column excluded) are >= 50 % numbers (`DATA_TABLE_SHARE`, derivation in its docstring). Existing ones sit in the baseline; a new one is reported like any drift finding ([references/adopting.md](references/adopting.md)). Fix: data file + command, then `docs_data.py`.
  - `generated-stale`: an `index:` or `data:` block whose regeneration (the tools' own render, in-process) differs from the doc; a `data:` block `docs_data.py` refuses is its own finding. Archive exempt. Fix: `docs_readme.py --write` / `docs_data.py --write`; no hook auto-writes.
  - `stale-symbol` is **a list to read, not a number to drive to zero** (telemetry keys, third-party APIs). ! Line-scoped: reads only lines containing `.py`, so **a reflow that moves a symbol off its line drops it silently**; never quote a `stale-symbol` delta across a reflowed edit.
  - `orphan` counts a *directory* reference; a document naming itself doesn't count.
- `docs_graph.py candidates` nominates a live doc for a split by `size` (more than one `Read` takes: over 2000 lines or ~100 KB) and by `growth` (bytes added since its `one_line` took its current value, git of the repo holding it, threshold measured; derivations in `candidates()`); a doc whose history starts with its current `one_line`, or never committed, is listed `unmeasurable`. The `one_line` wording is never a signal. The judgement is the agent's: does the `one_line` still state the whole content, and is there a seam.
- Write-time `one_line` check: the notes-stop hook (opted-in projects; when, see [starting or adopting a project](references/adopting.md)) reminds once per change, never blocks, when a turn created a doc, added a `##`/`###` heading to one, or added a top-level `def`/`class` to a Python module with a docstring: rewrite the `one_line` (docstring first line) or split at a seam while the content is in context. Snapshot under `oneLine` in `docs/.agent/.drift-state`; the first run seeds it silently.
- `docs_links.py check` with no doc named reads every live doc (not under `archive/`, `status` not done/superseded) plus `CLAUDE.md` / `AGENTS.md`; exit 1 when any citation is not OK. A doc without `code_at` is judged by existence only, unless `--since` gives the baseline. Run by hand; the Stop hook does not run it.
- `tool_inventory.py` answers "is there already a tool for this" without a stored list: any `.py` with `__main__` and an argparse parser counts. `--check` exits 1 on what a human still owes; `--flags` shows the full flag surface.
- Every tool that rewrites a doc keeps its line endings (`_project.read_doc` / `write_doc`).
- `docs_move.py` also rewrites the moved file's own outbound links and paths inside a moved directory. It rewrites `.md` / `.json` under `docs/` and the root `CLAUDE.md` / `AGENTS.md`; a match anywhere else (scripts, code) is listed for a hand check; so is `CLAUDE.md` / `AGENTS.md` when a doc moves into `archive/` (a rule naming a retired doc needs the manager's new text, not a pointer at history). Pairs: `OLD:NEW` or `OLD NEW` (two arguments; Git Bash mangles the colon form). `--archive DOC...` derives each target (its mirrored path under `archive/`). Every move regenerates the marked READMEs on the old and new parent chains (`docs_readme.refresh`, the one mechanism docs_frontmatter and docs_split share); it creates none (archive/ needs no listing). `--copied-from SRC DOC...` moves nothing: paths in text copied out of SRC (HANDOFF rows homed elsewhere) are respelled for DOC's location. Ledger `node` / `at` / `nodes` fields naming a moved doc or anchor (docs-relative or bare `report/R2.md` form) are rewritten too, under the ledger lock. Refuses a move that also renames unless `--allow-basename-change`.
- `docs_data.py` refuses (doc untouched, exit 1) a data file with no provenance, a missing file, a path outside `docs/`, a suffix other than `.csv`/`.jsonl`, an unknown arg or column, malformed jsonl, an unclosed marker.
- `docs_readme.py` never touches prose outside the markers; a README with no markers is skipped and reported. A child with no frontmatter is listed as a gap.

Before starting or adopting a project: [references/adopting.md](references/adopting.md).

Before migrating a legacy doc (`migration: incremental`, a `legacy` mark in a listing): [references/incremental-migration.md](references/incremental-migration.md).

Before writing or changing a runnable tool, or turning repeated commands into a script: [references/tools.md](references/tools.md).

Before writing a hidden note or acting on a `STALE` / `LOST` / `STRANDED` report: [references/hidden-notes.md](references/hidden-notes.md).
