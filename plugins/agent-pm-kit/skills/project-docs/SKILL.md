---
name: project-docs
description: 'How a project''s `docs/` corpus is organised and kept honest: the decay-based split (HANDOFF / memory / report / plan / papers / reference / archive), the two frontmatter fields, section ids, the rule that an abstract is never evidence about a paper, the hidden engineering notes kept as annotated signatures-only stubs under docs/.agent/hidden-note/ (Python .pyi, Java skeletons), and the docstring shape a runnable tool needs so its inventory can be derived rather than maintained. Read this before creating a document or a directory under docs/, before writing or changing a command-line tool, before turning a repeated command sequence into a script or replacing/deleting an agent-only tool, before editing a project CLAUDE.md, before moving/splitting/renumbering one, before citing a paper found by keyword search, to write a `@@` note deliberately, or to act on a STALE / LOST / STRANDED / ORPHAN report.'
---

# Project docs

Agent working state, not product. The corpus is split by **how content decays**, not by topic: a fact goes where it stops being re-derived, has **one** home, and everywhere else carries a pointer.

**Prose in this corpus is unwrapped: one paragraph, one line, however long.** A line break is a display choice, not file content -- every editor already soft-wraps -- and a manual one can silently break a line-scoped tool (`stale-symbol`, below, is a measured case). Applies to every file under `docs/`, this file included. Exempt: code blocks, tables, frontmatter.

## Visibility = location

- `docs/.agent/` = the private corpus: gitignored, its own local git repo, no remote; the docs-snap hook commits it on Stop and PreCompact. Every path in this skill is under `docs/.agent/` unless it is written `docs/`.
- `docs/` outside `.agent/` = public dev docs, tracked. Only `kind` `reference` and `index` may live there.
- Leak gate: `docs_drift.py` checks `leak` (a public doc citing `.agent/` by path, or a section id defined only in a private doc) and `visibility` (`docs/.agent/` not gitignored, tracked or a gitlink; a public doc of another kind). The pre-commit gate runs it with `--staged`.
- Publish a reference: `docs_move.py --write .agent/reference/x.md:reference/x.md`, then `docs_drift.py --only leak`.

## Where a fact goes

Boundary tests, in order -- the first that answers decides:

- Stops being true if one symbol is deleted? -> hidden note.
- Tells the *next* action? -> `HANDOFF.md`.
- A decision or finding still true next month? -> `memory/`.
- Work not going to happen now? -> `report/`.
- Constrains how any future turn works? -> the project's `CLAUDE.md`.

Recall a memory tool injects (claude-mem, the harness auto-memory, any session-start summary of past work) is `history`-tier: it has no retraction, so it may hold a claim `docs/` already retired. On a conflict `docs/` wins; a recalled fact worth keeping is written to its home above, never left to the memory tool.

A superseded claim is retired inline, at the claim -- never only in frontmatter. See [references/memory.md](references/memory.md) for what each of `HANDOFF.md` / `memory/M<n>.md` / `report/R<n>.md` / `plan/<topic>/` holds, when one `memory/` entry should bundle more than one fact, and the `! RETRACTED` / `! UNKNOWN` markers.

## What a project `CLAUDE.md` holds

- A project `CLAUDE.md` (and its tracked `AGENTS.md`, when the project keeps one, for agents that do not load the global `CLAUDE.md`) holds what constrains how work is performed there: conventions, invariants, and the rules that apply before any document is opened. No run results, machine state, paths that rot, narrative history, or hand-written inventories of anything derivable from code. It changes when policy changes, not when work advances.
- Restate nothing of this skill in a project `CLAUDE.md`.
- Committed `docs/`, `CLAUDE.md` or agent-only tools (only when the manager says to) follow the global density rules like any shipped doc.

## Two axes, and neither encodes the other

The directory says what a document is *about*; `kind` in its frontmatter says what it is *for*. One topic directory holding four kinds at once is correct -- you read them together. **A directory named after a kind is the mistake.**

- **One topic, one directory, whatever the file count** -- the alternative is a later move, rewriting every reference in the same breath.
- **Evidence lives in the working set that produced it**: `plan/<topic>/evidence/`, `reference/<topic>/evidence/`. No top-level evidence directory.
- **The first level of `docs/.agent/` is fixed** -- `HANDOFF.md`, `README.md`, the directories in the tree below, and the tool dotfiles (`.index.json`, `.external-roots`, `.public-denylist`), nothing else. A new subject joins the section for how its content decays.
- **A working set's caveats travel with the working set**, at the head of the file -- never only in `CLAUDE.md`.

## Frontmatter: what cannot be derived, and nothing else

```yaml
---
kind: run-evidence          # one of the nine below
one_line: Verifies the quality-layer refactor is byte-identical   # <= 15 words
status: live                # live | stale | superseded | unknown
measured: <date>, this host, pre-refactor build   # the number's validity window
derived_from: plan/backfill/README.md          # where it was extracted from
superseded_by: M69          # required when status is superseded
retires_when: re-measured on a GPU host
parent: ../README.md        # only where the location default is wrong
relations:                  # typed edges to other docs; the one list field
  - {type: extends, to: ../other/README.md}
---
```

`kind` is one of `working-state` / `durable-decision` / `unscheduled-finding` / `plan` / `run-evidence` / `paper-study` / `archive` / `reference` / `index`. One value, not a list: mixed *content* is not mixed *purpose*.

**`kind` and `one_line` are required; the rest are optional, written only where they apply** -- every field here fails the derivability test, none recoverable from the document's own text. Everything that *can* be derived, is: dates, links, section ids, code citations (`docs_index.py`); directory listings, between `<!-- index:begin -->`/`<!-- index:end -->` (`docs_readme.py`). Hand-typing a derivable field just drifts stale.

**Flat scalars (except `relations`); the body must read correctly with the whole block stripped.** Frontmatter locates a document, never explains one.

Four decay fields, each optional and written only where it applies:

- **`status`** -- `live` still governs answers · `stale` was true then, archived not deleted, never quoted as current · `superseded` has a successor and must name it · `unknown` is known bad with no established replacement -- the state a corpus with only "live" and "struck through elsewhere" has nowhere to put.
- **`measured`** -- validity window: when, host, build. Exists because extraction drops the working set's "on this host" qualifier once the working set is deleted.
- **`derived_from`** -- source document, named: where to re-check after the set it came from closes. A graph edge when it names a doc, never a parent.
- **`retires_when`** -- the condition that ends the entry. Can't say what retires it -> never gets retired.

Two graph fields (see Graph): **`parent`** -- one doc path, only where the location default is wrong; **`relations`** -- `- {type: <word>, to: <doc>}` lines, free lowercase types, never one that has its own field (`superseded_by`, `derived_from`, `parent`).

One link field, written by a tool, never typed: **`code_at`** -- the code commit the body was last reviewed against (`docs_links.py affirm`, see Code citations).

! `docs_frontmatter.py` **rewrites the block wholesale**, so a mistyped field name is deleted rather than ignored. It refuses any key outside this set, refuses a `status` outside the four, and refuses `superseded` with no `superseded_by`.

A section that other documents cite carries an id in its heading -- `R<n>`, `T<n>`, `S<n>`, `D<n>-<n>`. Ids are the durable anchor; line numbers rot. An id must be unique within its file, or a reference to it is already ambiguous. **An id's namespace is its file**, so nothing is renumbered by pattern.

```
docs/
├── reference/<topic>/  published reference (public kind, see Visibility)
└── .agent/             private corpus: gitignored, own local git repo
    ├── HANDOFF.md      current mainline only, bounded
    ├── README.md       generated index of the sections below
    ├── memory/    M<n>.md  durable decisions and traps, one entry per file
    ├── report/    R<n>.md  found mid-task, not scheduled, one per file
    ├── plan/<topic>/        a plan, its design and index, + evidence/
    ├── papers/<paper>/      the paper's own source + our reading, + evidence/
    ├── reference/<topic>/   how a subsystem works, settled, + evidence/ (until published)
    ├── archive/<topic>/     closed or superseded, kept as history
    ├── hidden-note/         notes tree mirroring the repo -- the notes tool owns it
    └── data/                machine output; not documents, excluded from the index
```

## Links and names

Links to a file in the corpus are written relative to the file that contains them. A name outside the corpus (another repo, the harness memory, the skills directory) resolves only through a declared external root, root-relative: `project-docs/SKILL.md`, never a bare `SKILL.md`, as a link or in backticks. Roots are declared once per corpus in `docs/.agent/.external-roots` (one directory per line; a `#` line is a comment) or for one run with `docs_drift.py --external-root DIR`. No shorthand: `state/x.md` written from another directory is a dangling name, not an abbreviation.

### Code citations

A doc cites code root-relative: `[label](src/a.c)` for a file, `[label](src/m.py#Class.method)` for a symbol (the qualified name inside the file; a symbol survives edits elsewhere in the file). Line fragments (`src/a.c#12`) are refused: one inserted line shifts every later one. A backticked path with a `/` (`src/a.c`, `src/kb.c/.h`) counts as a mention: checked too, but a mention of a path that never existed is silent (a plan names files not yet built). `docs_links.py check` resolves each to `OK` / `CHANGED` (the path differs since the doc's `code_at`) / `GONE` (deleting commit) / `MOVED` (rename target) / `UNRESOLVED` (symbol not found by the Python/Java backend; C and others are path-level) / `LINE`. After reviewing a doc against the code: `docs_links.py affirm DOC` sets `code_at` to HEAD; it refuses while a citation is not OK, a cited path has uncommitted changes, or `--at REV` is not in HEAD's history (a doc is never ahead of the code). Done step of a code change: `docs_links.py check --since <base>` lists docs citing a path changed since `<base>`; edit and affirm each, silent when none. A corpus whose checkout lives elsewhere (docs on the host, code in WSL) names it in `docs/.agent/.code-root` (first non-`#` line) or `--code-root DIR`.

### Graph

`docs_graph.py` reads the corpus as one graph: nodes = docs, their section ids (`doc#R2`) and cited code (`path`, `path#Symbol`); edges = markdown links (to a doc or `doc#ID`), backticked doc paths (`mention`), code citations (`cites`, with the `docs_links` state), `relations` and `superseded_by`/`derived_from` (`relation`), and hierarchy (`parent`: a directory's `README.md` parents its docs and the sub-directory READMEs, nearest README above when a directory has none, never across `docs/.agent/`; frontmatter `parent:` overrides). Orient by walking it: `around NODE [--depth N]` prints the parent chain, children, neighbours and code status one line each; `path A B` the shortest edge path; `json` the whole graph for other tools. A bad edge (missing target, malformed `relations` entry, unknown section anchor, parent cycle) never stops the load: it is dropped and reported by `docs_drift.py --only graph`.

## Papers: an abstract is a search result, never evidence

A keyword, author or metadata search returns titles and abstracts only -- nothing from that result may be used for a judgment, a design decision, a measurement comparison, a protocol choice or a citation until the full text has been fetched and read. See [references/papers.md](references/papers.md) for the three-step workflow, where a paper-search MCP (Undermind and anything like it) fits, and how to recover a figure's numbers when the chart itself is a picture.

## Tools

Global, beside this file in `tools/`; run from anywhere inside the project -- root is the nearest `docs/.agent` inside the nearest git repo (else that repo's root); with no repo above, the nearest `docs/.agent`, else `pyproject.toml`. `uv` resolves each tool's own dependencies from inline PEP 723 metadata; nothing touches the project environment.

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
uv run $T/docs_frontmatter.py      # apply kind/one_line from a JSON map (--write)
uv run $T/docs_readme.py           # regenerate a directory listing (--write; the Stop hook runs it after a docs change)
uv run $T/docs_move.py             # move a doc or directory + rewrite every reference
uv run $T/docs_split.py            # cut one document into a file per section
uv run $T/docs_renumber.py         # renumber a section id + classify every mention
uv run $T/tool_inventory.py        # the runnable-tool listing, derived (--check, --json, --flags)
uv run $T/git_hooks.py --init      # install the pre-commit gate: a marked block in the shell pre-commit (another tool's hook stays; the block goes after it). Default: report its state; --uninstall removes the block
uv run $T/selftest.py              # the whole lifecycle in a throwaway repo; exits 1 on failure
```

- `paper.py` is the papers rule as a tool:
  - `fetch` -- downloads/unpacks the e-print; HTTP 403 -> no e-print, use the remote-reader fallback instead of failing.
  - `outline` -- follows `\input` order, not alphabetical `sections/`, so an appendix or commented-out section shows where it actually sits.
  - `tables` -- the inventory for a reading subagent: every float, not just "the main results".
  - `figures --extract` -- text layer, or a rendered PNG for `Read` (`Read` can't open a PDF without `pdftoppm`); PyMuPDF for both.
- `docs_drift.py`'s `paper-source` check is the gate under the papers rule: a `kind: paper-study` document whose directory holds no `source/*.tex` and no PDF cannot be re-checked. A paper with no e-print declares `no-source:` in its directory README -- visible, so it can be re-examined, rather than silently exempt.
- `docs_index.py` is the **single** extractor: dates, status markers, section ids, H2 spans, resolved code citations, inbound and outbound links, what each hand index claims. `docs_drift.py` consumes it, so there is no second route to the same quantity.
- `docs_drift.py` checks `leak`, `visibility`, `stale-date`, `index-vs-file`, `dangling`, `orphan`, `uncovered`, `duplicate-id`, `stale-symbol`, `graph` (`--only` selects, `--quiet` counts, `--symbol-limit` bounds). Also scans `CLAUDE.md`. A cited code path's fate is `docs_links.py`'s, not a drift check (Code citations).
- `docs_links.py check` with no doc named reads every live doc (not `kind: archive`, `status` not done/stale/superseded) plus `CLAUDE.md` / `AGENTS.md`; exit 1 when any citation is not OK. A doc without `code_at` is judged by existence only (never `CHANGED`), unless `--since` gives the baseline. `docs_index.py` records each doc's citations (`code`) and the reverse map code path -> docs (`cited_by`). Run by hand; the Stop hook does not run it.
  - `--source-root DIR` (repeatable) -- add a package root the corpus cites as its own, or its symbols read as deleted code. `kind: archive` documents are exempt from `stale-symbol`, `dangling` and `duplicate-id` (their own references and ids are not judged; links into them still resolve).
  - `--external-root DIR` (repeatable) and `docs/.agent/.external-roots` -- roots for `dangling`, see Links and names. Kept apart from `--source-root`: that one feeds the symbol set `stale-symbol` matches against, and merged, a root of scripts would make a deleted symbol that a script still defines read as live.
  - `stale-symbol` is **a list to read, not a number to drive to zero** -- a large residue is structural (telemetry keys, third-party APIs).
  - ! line-scoped: only reads a line containing `.py`. **A reflow that moves a symbol off its shared line drops it silently.** Never quote a `stale-symbol` delta across a reflowed edit.
  - `orphan` counts a *directory* reference (how an index names a working set); a document naming itself doesn't count.
- `tool_inventory.py` answers "is there already a tool for this" **without a stored list** -- any `.py` with `__main__` and an argparse parser counts, no matter its directory.
  - Path, purpose, flags, which mutate: all derived. `Reads:` and `Default: read-only|dry-run|mutating` are **declared** in the docstring -- not inferable from code.
  - `--check` exits 1 on what a human still owes. `--flags` shows the full flag surface (hidden by default: printing all of them buries the one line worth reading).
  - Traps don't go here -- hidden notes on the symbol, or the interim docstring exception in Hidden notes.
- `docs_move.py` also rewrites the moved file's **own** outbound links (they change when its depth does), and paths *inside* a moved directory. Refuses a move that also renames unless `--allow-basename-change` -- a bare mention in `PLAN.md`/`README.md`/`EVIDENCE.md`-style files can't be rewritten safely otherwise.
- `docs_split.py` refuses while any id in the file is duplicated: two files cannot share a name. It rewrites `.md` and `.json`; a match inside a `.py` is reported, not rewritten -- prose *about* the corpus is not a reference to follow.
- `docs_renumber.py` groups mentions by attribution strength and **refuses to write while any mention in the owning file is unclassified** -- `--ref` follows the renamed heading, `--keep` stays with the id. `--prefix` when substituting the token would make the heading false.
- `docs_frontmatter.py` rejects a `kind` outside the nine and a `one_line` over 15 words, and refuses to write while any entry is invalid. `parent` and `relations` are accepted (Graph); `parent` is expected to be rare -- the default is the `README.md` beside the file.
- `docs_readme.py` never touches prose outside the markers; a README with no markers is skipped and reported, so nothing inserts itself into a file that did not ask. A child with no frontmatter is listed as a gap, not omitted.

Everything is read-only without `--write` (`docs_index.py` writes only its own index; `docs_drift.py` never writes at all).

## Adopting an existing project

For a `docs/` that predates the skill. A wholly gitignored pre-0.1.18 `docs/` (flat: HANDOFF.md, plan/, memory/, ... at its top level) is adopted by migration `0.1.18_docs_private`, offered at session start: `tools/migrate.py plan 0.1.18_docs_private` previews, `apply` moves every first-level entry into `docs/.agent/` through `docs_move.py` (references rewritten) and gives `docs/.agent/` its own repo. It refuses with nothing moved when a file under `docs/` is tracked, `docs/.agent` exists, or a nested `.git` sits under `docs/`. Until it runs, docs hooks and tools see an empty corpus.

The Stop hook's drift check runs only in a project that opted in; elsewhere it starts no tool and writes nothing into the project. A project with `docs/.agent/*.md` that has not opted in gets one PM notice offering the check, once per project (recorded in `~/.agent-pm-kit/project-docs-asked.json`, keyed by repo root); the manager decides.

0. Opt in, after the manager agrees: create an empty `docs/.agent/.project-docs`. It lives in the private corpus, so it is local to this checkout. Deleting it opts out. The first Stop after that adopts the current findings as the baseline in `docs/.agent/.drift-state` without blocking; only findings that appear after that block.

   Several PM sessions on one docs tree: the marker may list areas, one `<docs-relative path prefix> <owner>` per line (`plan/ api-pm`, `reference/build.md ui-pm`; `#` comments; longest prefix wins). Empty file = opted in, nothing owned: every finding is this session's. A session's owner name is the `Owner: <name>` line in its `docs/.agent/HANDOFF.md` `## Now`, the HANDOFF nearest its cwd -- one per checkout, so each PM works in its own checkout; no env var or session id needed, which T3 threads and plain Claude Code alike lack. A new finding in an area another owner holds is a user-visible warning and does not block this Stop; unowned areas and the session's own still block. No `Owner:` line -> every owned area counts as another's.

1. Run `docs_drift.py` with no flags for the full list: one `=== check: N ===` block per check, every finding under it. The hook's notice gives only the count.
2. Group findings by fix, not by file. `dangling` -> repoint the link, or declare the outside name's root in `docs/.agent/.external-roots`. `docs_links.py` `GONE` / `MOVED` -> repoint to the rename target or successor, or mark the plan `status: superseded` / `stale` if the change it planned landed differently. `orphan` -> something in docs, scripts or `CLAUDE.md` names the file, or move it. `uncovered` -> the directory's README names it (`docs_readme.py --write` regenerates a README that carries the index markers). `index-vs-file` -> fix the index row or the file's `status`. `stale-date` -> update the header date. `duplicate-id` -> `docs_renumber.py`. `paper-source` -> `paper.py fetch`, or `no-source:` in the directory README.
3. Propose a plan to the manager, no edits yet: `kind` (one of the nine) and `one_line` per file as one JSON map for `docs_frontmatter.py`; moves into the decay directories (`docs_move.py OLD:NEW ...`); `docs_readme.py` for the indexes. Each tool prints its plan without `--write`.
4. After the manager agrees, apply one tool at a time, in this order: `docs_frontmatter.py --write`, `docs_move.py --write`, `docs_readme.py --write`. Read each printed plan before adding `--write`.
5. Re-run `docs_drift.py`. The baseline shrinks at the first Stop after the next `docs/` change, when the hook rewrites `.drift-state` with the findings that remain. Running `docs_drift.py` by hand never touches the baseline.

## Reusable scripts

- Turn repeated, high-return command sequences into maintained scripts: diagnostics, queries, validation, data transforms, synchronisation, benchmark orchestration, stable multi-step workflows. High-return = removes recurring command construction, prevents operator error, standardises evidence, or avoids repeated expensive discovery. Not a one-liner, not a one-off.
- Design for reuse: flags for inputs, scope, filters, output detail, optional checks, safe modes. Extend the existing script instead of writing a near-duplicate.
- Default output concise and task-focused; verbose output only behind a flag. Mutating or expensive modes are explicit; default read-only or dry-run where the workflow permits.
- Language: one the project's `CLAUDE.md` allows. If it names none, ask before adding a tool in a new language.
- No hand-written tool inventory in an instruction file: derive it from each tool's docstring and `--help` (`tool_inventory.py`); the instruction file names one command that lists them.
- A rule governing several tools goes where it is read when needed: the docstring of the shared function that defines the quantity; else each tool's own `--help`, repeated verbatim; else a memory or docs file, if it outlives every tool.
- Agent-only tools (`scripts/.agent/` in a project that uses it) are gitignored and not user-facing. Promote one to tracked code when users, CI or another checkout need it. Keep them thin: domain logic lives in the project package. Never store credentials, or the only copy of evidence, under an ignored tool directory.
- Before replacing or deleting an agent-only tool, search ignored paths too (`rg --hidden --no-ignore`, or `grep -rn` where `rg` is absent). Mutating tools need a dry-run default, exact target validation and explicit confirmation.
- The project's `CLAUDE.md` names its own `scripts/` layout (for example the `query/`, `runtime/`, `gates/`, `maintenance/` split of `scripts/.agent/`).

## How a runnable tool is written

`tool_inventory.py` derives this listing instead of maintaining one -- this is the shape that makes that possible. `Reads:` and `Default:` are the two new declared fields; the rest is already how tools here are written.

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
| **`Reads:`** | the shared data source it reads | the listing, an invocation-time hook | **no** -- only 7 of 36 tools name one anywhere in code; the rest go through a shared API |
| **`Default:`** | `read-only` / `dry-run` / `mutating` | the listing, anyone about to run it | **no** -- not inferable at all |

The three values answer "what happens if I run this with no flags", and the boundaries were each drawn against a real tool:

- **`read-only`** -- a bare run changes nothing. An optional `--report out.json` that writes where you told it to does not disqualify it: that is the output you asked for, and what else the tool *can* do is already in its flag list.
- **`dry-run`** -- it prints a plan and an explicit flag (`--execute`, `--write`, `--apply`, `--download`) makes it act. The common shape here.
- **`mutating`** -- a bare invocation already writes, deletes, downloads, **or takes the GPU** (some tools run inference with no gate, unlike peers behind `--execute`). Not free, so no fourth "expensive but changes nothing" value: `Default:` answers whether running it is free, not whether it writes.

Also required for discovery: `if __name__ == "__main__"` and at least one `add_argument`.

**Traps do not go here** (interim docstring exception: see Hidden notes). They are hidden notes on the symbol they concern, reached by opening the file, not by listing tools.

`Default:` deliberately prints in `--help`. Whether a command is about to change something is the first thing its user needs, and keeping it only in an agent-facing file made it invisible to the person actually running it.

Enforced by `tool_inventory.py --check`, which exits 1 on: no docstring, a first line over the limit, no `Default:`, or a `Default:` outside the three values. Everything else -- prose style, flag naming, whether `Reads:` applies -- is left alone.

### A flag the instruction file names and no tool has

`--check` also reads the project's `CLAUDE.md` / `AGENTS.md` and reports every `--flag` inside its **Script inventory** section that no tool defines. Measured on one corpus: 163 flags named, **4 defined nowhere** -- and every one of them sat in a gate or measurement entry, where a phantom flag reads as a check that runs. One of the four described a CUDA contract running every case on two prefill lines; the contract had only ever run one, and three separate snapshots going back three weeks showed the flag had never existed. Nothing reported that for weeks.

It is the same defect the inventory listing itself exists to prevent -- a hand-maintained description of derivable facts -- reaching the part of the entry the listing does not generate.

Kept from crying wolf without a hand-kept exception list, which would age exactly the way the entries do:

- **scope is the inventory section**, so `pytest --basetemp` under a heading about pytest state is not read as a claim about a tool;
- **a backtick span that opens with a command is a command**: `rg --hidden` names ripgrep's flag, not a tool's. Fenced blocks are dropped for the same reason;
- **a sentence saying the flag is gone is believed** -- recording that a flag was deleted and must not come back is the document working, not drifting.

The skill's own tools count as tools, since a project file legitimately names `docs_drift.py --source-root`. Skipped under `--staged`: the instruction file is one file, often gitignored, and a commit must not fail over drift in a document the author never touched. ⇒ **nothing runs this automatically** -- wire it into whatever the project already runs at review time.

## Hidden notes

Source comments are for the human engineer: relationships, flow, architecture, purpose. Everything written for *you* -- experiment data, measurements, traps, "tried it, reverted it, here is why" -- goes in a parallel tree of annotated, signatures-only stubs under `docs/.agent/hidden-note/`, gitignored and shipped nowhere -- `.pyi` with docstrings for Python, a `.java` skeleton with Javadoc for Java. The read hook injects a file's notes before an `Edit`/`Write` and after a `Read`, so you never go looking for them; commands exist for cross-file search, bulk repair, and acting on a report at Stop.

Interim, until the project's language has a hidden-notes backend (Rust and WSL do not yet, 2026-11-24): a trap may sit in the tool's docstring instead. Move it to a hidden note once the backend works, and delete the docstring copy in the same change.

See [references/hidden-notes.md](references/hidden-notes.md) for: which tree a fact belongs in, how to write a note (`@@`, `@@replace`, `@@drop`, `@@move`, `@@ok`), the three ways in, the commit gate that keeps notes out of the repository, why extraction is deferred, how to act on a `STALE` / `LOST` / `STRANDED` / `ORPHAN` report from the Stop hook, and what a new language backend has to provide.
