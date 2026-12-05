# Where a fact goes, and how to retire one

Paths are under `docs/.agent/` (the private corpus) unless written `docs/`. The boundary tests are in SKILL.md, "Where a fact goes". A fact that seems to fit two is usually two facts: the conclusion (`memory/`) and the next step it implies (a `State:` line on the plan item).

- Item state -- no document of its own: a `State:` line right under the id'd heading of the plan item (`queued`, `held <blocker>`, `ask <question>`, `manager <action>`, `dropped <date> <why>`; grammar `STATE_VALUES` in `_project.py`). Manager requests, dispatch / report rows and recorded commits live in the ledger (`data/ledger.jsonl`); `docs_state.py show` derives the next step, running workers, merges owed and open requests. A conclusion that outlives the item moves to `memory/`; a state line is deleted when its item lands.
- `memory/M<n>.md` -- one durable decision, reusable finding, rejected approach or trap per entry (more than one: below). Append-mostly. Historical paths/versions/timings are *what was true then*, never quoted as current.
  - ! **fails at extraction, not at writing**: extraction copies a measurement's conclusion and drops its scope ("on this host", "pre-refactor build"); then the working set is deleted. ⇒ **an extracted measurement restates its own date/host/build in the first sentence of the entry**, not a reference back (`report/` has its `**Found <date>**` header).
- A finding found mid-task and too large for the active goal goes where its reader looks: a problem or improvement of one subsystem -> an id'd item in that subsystem's plan (`State: queued` accepted, `ask <do it?>` not yet); an action owed by the manager -> `State: manager <action>` / `ask <question>` on the item that needs it, no file; a study -> conclusion in `reference/<topic>/`, raw material in the working set's `evidence/`.
- `report/R<n>.md` -- **an inbox**, only for a finding with no topic yet: measurement, mechanism, recommendation with timing, under a `## R<n> ...` heading carrying `State:` like any item (none yet = open), so `docs_state.py show` lists only open ones. Once its topic is known it moves there as an item; closed -> `archive/report/R<n>.md` with the commit or decision that closed it. Not a backlog.
- `plan/<topic>/` -- one directory per plan. `plan/README.md` is the **only** home for status (`planning`/`progress`/`done`); status never appears in a path.

## One entry, more than one fact

Split by reader, not by mechanism: two files never read apart, cross-linking each other, are the fragmentation the id scheme exists to prevent.

**Find the candidate first**: scan `docs/.agent/memory/README.md`'s generated index (every entry's `one_line` in one table) for anything topically adjacent. No candidate -> new file. A candidate -> fold test:

**Try to rewrite that entry's `one_line` to cover both** (`one_line` is a declared field, kept in sync with the file's scope):

- Still <=15 words, still one thesis (no bare "and" stapling two unrelated conclusions) -> merge: add a `##` subsection to the existing file, no new id, commit the rewritten `one_line`.
- Doesn't fit the cap, or only by joining two conclusions nobody would cite as one idea -> new file.

An entry earns its id at the level a reader would cite it: "two Windows path-restore traps on this project's cache trees" (`M78`) is one citable idea told through two mechanisms. The day a `one_line` can't hold as one sentence, split the *last* fact folded in back out.

## Retiring a claim: mark it where it is claimed

Retrieval does not fix a superseded claim: the document is found and is wrong when read alone. A retraction recorded only in the retracting document leaves every stating document quotable.

**The marker goes inline, at the claim, not in frontmatter** -- status is per claim; one file often has a retired half and a live half. Fixed prefixes, so a plain string search finds every one: `! SUPERSEDED <date> by <id>` (true then, a later decision replaced it; follow with the current rule or the pointer), `! RETRACTED` (the claim was wrong), `! UNKNOWN` (known bad, no established replacement):

```markdown
! RETRACTED <date> -- "aggregate latency declines monotonically 2->16".
  Valid: measured <date>, this host, pre-refactor build.
  Superseded by: [[M69]]. Do not quote.
  Checked: the plan (already struck), [[M5]] (chain updated), [[M40]] (demoted).

! UNKNOWN <date> -- the 2.67 GiB figure is wrong (actual ~5.5 GiB); no
  re-measurement on the current build. Do not quote either number.
```

- `Valid:` -- the claim's own validity window (expiry, not error).
- `Superseded by:` -- the reader's next step.
- `Checked:` -- **load-bearing**: a retraction is finished only when every document that reasoned *from* the claim has been visited and marked; without it a completed closure looks like an abandoned one.

**A file carrying a retraction says so in its `one_line`**: the generated index is what a reader scans before opening anything.

! **when a claim is retracted, enumerate the dependent documents by hand; do not search for the retracted term.** The dangerous dependants have no lexical overlap -- a document that had quoted the number would already be citing its source.

! **a correction reaches the file it is written in, and no further.** Retracting a claim in a widely-cited document owes an explicit list of dependants, not a note.
