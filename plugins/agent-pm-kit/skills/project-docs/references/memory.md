# Where a fact goes, and how to retire one

Paths are under `docs/.agent/` (the private corpus) unless written `docs/`.

## Where a fact goes

Boundary tests, in order -- the first that answers decides:

- Would it stop being true if one symbol were deleted? -> hidden note on that symbol.
- Does it tell the *next* action? -> `HANDOFF.md`.
- Is it a decision or finding that will still be true next month? -> `memory/`.
- Is it work that is *not* going to happen now? -> `report/`.
- Does it constrain how any future turn works? -> the project's `CLAUDE.md`.

A fact that seems to fit two is usually two facts: the conclusion (`memory/`) and the next step it implies (`HANDOFF.md`).

- `HANDOFF.md` -- current mainline only: accepted evidence, open decisions, the exact next step. Highest churn; a superseded stop point is **deleted** once its durable conclusion has moved to `memory/`. Growth-only means it's being used as a log.
- `memory/M<n>.md` -- one durable decision, reusable finding, rejected approach or trap per entry -- see "One entry, more than one fact" below for when an entry holds more than one. Append-mostly. Historical paths/versions/timings are *what was true then*, never quoted as current.
  - ! **fails at extraction, not at writing.** A measurement is qualified in the working set ("on this host", "pre-refactor build") -- extraction copies the conclusion and drops the scope, then the working set is deleted and the validity window is gone.
  - ⇒ **an extracted measurement restates its own date/host/build in the entry**, not a reference back. `report/` doesn't have this defect (its `**Found <date>**` header covers it); `memory/` has no equivalent, so **put the qualifier in the first sentence**.
- `report/R<n>.md` -- one finding per file, mid-task and too large for the active goal: measurement, mechanism, what the plan covers, recommendation with timing. **Nothing here is scheduled** -- once scheduled it moves to its own working set and leaves a pointer. Not a backlog: superseded + uncited -> deleted; superseded + cited -> retired in place. Each entry states what would retire it.
- `plan/<topic>/` -- one directory per plan. `plan/README.md` is the **only** home for status (`planning`/`progress`/`done`) -- status never appears in a path, since it changes and a path encoding it forces a breaking rename.

## One entry, more than one fact

The boundary test above answers *whether* something belongs in `memory/`; it says nothing about *how many files*. Splitting by mechanism instead of by reader produces exactly the fragmentation the id scheme exists to prevent: two files that are never read apart, cross-linking each other, existing only because two different mechanisms happened to surface in the same investigation.

**Find the candidate before testing it.** `docs/.agent/memory/README.md`'s generated index is every entry's `one_line` in one table -- scan that, not the files, for anything topically adjacent to the new fact. That table is the whole candidate set; nothing else in the corpus is cheap enough to scan first. No candidate -> new file, no test needed. A candidate -> run the fold test below on it.

**The `one_line` field is the test, not just a label for one.** It isn't frozen at creation -- it's a declared field, not a derived one (see the frontmatter rules), so it stays in sync with the file's current scope the same way any hand-written field does. When a new fact looks like it belongs beside an existing entry, don't reason about it in the abstract -- try to rewrite that entry's `one_line` to cover both:

- Still <=15 words, still one thesis (no bare "and" stapling two unrelated conclusions together) -> it passes. Merge: add a `##` subsection to the existing file, no new id, and commit the rewritten `one_line`.
- Doesn't fit without breaking the cap, or only fits by joining two conclusions nobody would cite as one idea -> it fails on its own. That failure *is* the signal to open a new file -- not a separate judgment call.

`docs_frontmatter.py` already enforces the 15-word ceiling, so this is the existing gate doing double duty as the dry run, not a new mechanism. An entry earns its id at the level a reader would cite it: "two Windows path-restore traps on this project's cache trees" (`M78`) is one citable idea told through two mechanisms, folded into one `one_line` on the second fact's arrival. A `one_line` that keeps holding as one sentence across several folds is doing its job; the day it can't is the entry telling you it drifted from one idea into a grab-bag -- split the *last* fact folded in back out, not an arbitrary one.

## Retiring a claim: mark it where it is claimed

A superseded claim is the corpus's characteristic defect, and retrieval does not fix it: the document is found perfectly and is wrong when read alone. Recording the retraction only in the document that *does* the retracting leaves every stating document intact and quotable.

**The marker goes inline, at the claim, not in frontmatter** -- status is per claim, and one file routinely has a retired half and a live half. Three markers, fixed prefixes so a plain string search finds every one (`! SUPERSEDED <date> by <id>` -- the claim was true and a later decision replaced it; follow it with the current rule or the pointer; use `! RETRACTED` when the claim was wrong):

```markdown
! RETRACTED <date> -- "aggregate latency declines monotonically 2->16".
  Valid: measured <date>, this host, pre-refactor build.
  Superseded by: [[M69]]. Do not quote.
  Checked: HANDOFF (already struck), [[M5]] (chain updated), [[M40]] (demoted).

! UNKNOWN <date> -- the 2.67 GiB figure is wrong (actual ~5.5 GiB); no
  re-measurement on the current build. Do not quote either number.
```

Each line earns its place:

- `Valid:` -- the claim's own validity window; true then, so this is expiry, not error, and the reason a reader shouldn't discard the whole file.
- `Superseded by:` -- the reader's next step.
- `Checked:` -- **the load-bearing one**: a retraction isn't finished until every document that reasoned *from* the claim has been visited and marked. Without it, nobody can tell a completed closure from an abandoned one.

`! UNKNOWN` exists because the alternative is worse. A value known bad with no established replacement otherwise stays unmarked and keeps being quoted; a corpus with only "live" and "struck through elsewhere" has nowhere to put it.

**A file carrying a retraction says so in its `one_line`.** The generated index table is what a reader scans before opening anything, so a `one_line` that still advertises a retired claim misleads at the cheapest point in the path.

! **when a claim is retracted, enumerate the dependent documents by hand; do not search for the retracted term.** The dangerous dependants are precisely the ones with no lexical overlap -- a document that had quoted the number would already be citing its source.

! **a correction reaches the file it is written in, and no further.** Downstream documents that composed the claim into a further conclusion are left unrepaired, merely uncertain. Retracting a claim in a widely-cited document therefore owes an explicit list of dependants, not a note.
