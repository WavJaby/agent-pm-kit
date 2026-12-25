## Incremental layout migration

For a project whose docs are in an older layout and that has the line `migration: incremental` in `docs/.agent/.project-docs` ([adopting.md](adopting.md)). Each task brings the legacy docs it touches into the layout, in the same worker as the task. `T` = `<skill-dir>/tools`.

- Legacy doc: derived, never stored (`lib/project-docs/layout.ts`): a drift `kind`, `archive-mirror`, `plan-path`, `module-path` or `plan-closed` finding, no `one_line`, or no `kind` where its path states none.
- Progress: `docs_state.mjs show` carries one line `migration incremental: N legacy doc(s) left`; `show --filter migration` lists them with the reason.
- PM: the brief names the legacy docs of the item and of the docs the task will edit; the dispatch hook reminds after each dispatch. Worker: Retire and frontmatter, Placement, then Oversized docs below, for those docs only.
- End: the next `docs_state.mjs rec` with no legacy doc left and no module open (`drain next` none) removes the `migration:` line and says so; nothing else ends the mode.
- Own docs ([SKILL.md](../SKILL.md), "Own docs") are never migrated.

One tool at a time, each printed plan read before `--write`.

### Retire and frontmatter

Archive before any frontmatter rewrite: the rewrite erases the status that says what to archive.

1. A live doc with `status: stale`, `superseded` or `done` -> `docs_move.mjs --archive` (superseded keeps `superseded_by`). A `plan-closed` finding is a candidate, not proof: read the plan first; an unstarted slice gets a state row, a finished plan is archived after the module doc took its design.
2. One JSON map through `docs_frontmatter.mjs --write` (fields merge into the block, `null` deletes one, a refused entry is listed and the rest apply; it regenerates the READMEs listing what it wrote):
   - Status outside `live` / `superseded` / `unknown`: `active`, `design` and the like -> `"status": null` (live is the default); free text ("S1 landed, S2 open") -> `"status": null` plus the text kept as a body line under the title.
   - `kind` restating its path -> `"kind": null`; `run-evidence` -> `evidence`, `working-state` -> `state`; `kind: archive` -> the kind the doc had before (`git -C docs/.agent log -p` of the file), else dropped where the location states one.
3. `one_line`, a second map after the kinds: for docs with none, and those `docs_drift.mjs --only one-line` lists. Candidate = the existing `one_line` cut at its first separator (` -- `, `;`, `: `, ` (`), or the H1 title when there is none, kept only within the word limit. Read each candidate against the doc's title and first paragraph; where it does not state the whole doc, write one (a trial found ~7 of 18 mechanical ones too thin: a slug, an id, a bare topic word).

### Placement

- `archive/` content that mirrors no live directory (`archive-mirror`) -> `archive/legacy/`, as-is, never re-sorted (`docs_move.mjs` with explicit OLD NEW pairs).
- A plan in a topic directory that maps to no code (`plan-path`) -> its items split into `plan/<repo path>/`; a cross-module plan goes to the lowest common ancestor. A `reference/` doc whose code is gone or never was (`module-path`) -> the finding names the move target or the deleting commit.
- `report/R<n>.md`, by what it is: a problem of one subsystem -> an id'd item in that subsystem's plan (state `queued` accepted, `ask <do it?>` not yet); an action owed by the manager -> state `manager <action>` / `ask <question>` on the item that needs it, no file; a study -> conclusion to the module doc `reference/<repo path>/`, raw material to the working set's `evidence/`; no topic yet -> stays in `report/` with its state row; closed -> `docs_move.mjs --archive`, the closing commit or decision cited in it.
- A hand-typed table of measured values -> a `data:` block (`docs_data.mjs --write`), only where its evidence file already exists; no data file is reconstructed from a table.

### Oversized docs

Oversized = one `Read` call cannot take the doc whole: every later reader pages through it. `docs_graph.mjs candidates` nominates by size and by growth since the `one_line` last changed (`unmeasurable` = no history to judge growth). Size only nominates; decide in this order, by how the parts decay and are read, never by byte count:

1. Whole doc done (`retires_when` met, its item done) -> `docs_move.mjs --archive`; kind and status unchanged, the path is the retirement.
2. Decayed content inside a live doc (finished slices, superseded decisions, raw evidence, history) -> out to `archive/` or the doc's `evidence/`, a one-line pointer left behind. Often enough alone.
3. Split only at a real seam: a section with its own id'd item, or one readers cite or read without the rest (incoming `#id` citations show it). `docs_split.mjs` into a directory whose `README.md` keeps frontmatter, preamble and an index; ids and the ledger rows naming them move with their section; `#id` citations of a split section are repointed by hand.
4. No seam (parts that only make sense together) -> leave it whole and report its size and why: splitting it makes every reader open all the pieces.

A nominated doc whose `one_line` no longer states the whole content but holds one proposition -> rewrite the `one_line`. Splits and merges found on the way are listed in the report; only what the manager approves is applied.

### Gate

`docs_drift.mjs`: finding count by category unchanged except the categories this drains (`kind`, `one-line`, `archive-mirror`, `plan-path`, `module-path`, `plan-closed`, `data-table`). `docs_state.mjs show`: the same items (anchors may change).
