# Retire HANDOFF (migration 0.1.20_handoff_retire, guided)

PM playbook, one project at a time, run only after the manager approves it for that project (`update-protocol.md`). `migrate.py apply` prints this file's path and changes nothing.
A project's state is no longer a written `Now`: item state is a `State:` line on the item's heading, manager requests and commits are ledger rows (`docs/.agent/.ledger.jsonl`), and `docs_state.py show` derives the rest from graph, ledger and git.
`T` = `<plugin>/skills/project-docs/tools`; run each tool as `uv run $T/docs_state.py ...` from inside the project. `H` = `<plugin>/hooks`.
Frontier only: a HANDOFF is often a log (hundreds of KB, many PMs' superseded entries) that no worker can read whole. Only its frontier is judged into items; the whole file then moves verbatim to `archive/legacy/` as history, so nothing is judged twice and nothing is lost.

Options (the migration notice relays them from the migration's `OPTIONS`; the manager picks one, the PM never picks for them; `migrate.py plan` prints the corpus size for the cost of a):
- a) full now: steps 1-9 in one pass. A large corpus may not fit one worker: split step 7 / 8 across workers by directory.
- b) incremental: steps 1-6 and 8.2 now (state gets its one home, older archives go to `archive/legacy/` as-is), then add the line `migration: incremental` to `docs/.agent/.project-docs` (creating the file opts the project into drift checks, which incremental mode needs: the Stop baseline holds legacy findings back, only new ones block). The judgment steps (7, 8.1, 8.3-8.6) then run per task, below.
- c) later: nothing changes; the project stays as the migration's "Until it runs" says and is asked again at the next plugin version.

Incremental (option b). Progress is derived, never stored: a legacy doc is a live private doc with a drift `kind` or `archive-mirror` finding, no `one_line`, or no `kind` where its path states none (`docs_drift.legacy_docs`). `docs_state.py show` (injected at session start) carries one line `migration incremental: N legacy doc(s) left`; `show --filter migration` lists them with the reason. Each task migrates the legacy docs it touches, by steps 7 and 8.1-8.6 restricted to those docs, in the same worker as the task; the dispatch hook reminds the PM after every dispatch to name them in the brief. The first `show` that finds none left removes the `migration:` line and says so; nothing else ends the mode.

The project's own documentation system (a docs site, an ADR folder, a wiki export, written by people) is never migrated: before step 1, declare its directory read-only in `docs/.agent/.external-roots` (skill project-docs, "Own docs"). Migration 0.1.18's `plan` names a doc-site config it finds; only the manager decides the declaration.

1. Snapshot. `docs/.agent` is its own repo: `git -C docs/.agent status` clean, else commit; note the HEAD sha and tell the manager the restore command `git -C docs/.agent show <sha>:HANDOFF.md`.
2. Adopt: `uv run $T/docs_state.py adopt`. `rec` refuses before this row exists, so it comes first; from its timestamp the Stop hook (`H/project-state.mjs`) blocks a turn that ends with an unrecorded manager message. The message approving this migration predates the adopt row: the gate never checks it and `pending` prints no key for it, so what it asked for is recorded without `msgs` (the plan edit and `State:` lines carry it; cite the approval there), or run adopt before asking for the approval. A later message's key: `node $H/project-state.mjs pending <this session's transcript.jsonl>` (empty output = none unrecorded); `rec` puts that message's requests under it.
3. Dependents, then the frontier, before editing anything.
   1. `grep -rn HANDOFF CLAUDE.md AGENTS.md scripts/` (plain `grep` reads ignored dirs such as `scripts/.agent/`; `rg` needs `--hidden --no-ignore`) and list each hit for the manager: a rule that says to read or log in HANDOFF, a tool that parses it. Each one breaks once step 6 moves the file; the manager decides how each is rewritten (state now comes from `docs_state.py show`) or retired.
   2. Frontier = what is still open: each PM's newest entry (one per PM or `Owner:`; one PM -> the `Now` section), the open `Next:` items of those entries, running workers and worktrees, held or unmerged branches, open manager requests and questions. Older entries, `Stamp:` lines and superseded `Next:` lists are not read: they move with the file in step 6, unjudged. Where the doc a frontier row points at holds newer state (a per-plan state note), the doc wins.
   3. Classify the frontier into a list, one row per item:

| HANDOFF item | Becomes | How |
|---|---|---|
| decision | plan or memory entry, `<date> [user]` | edit the plan section, or `memory/M<n>.md` |
| manager request not yet acted on | open request | `rec` `msgs` list under the key of a post-adopt message (step 2), `at` = the node it concerns when one exists; asked before adopt: no key, carry it as `State: queued` on its item |
| open question | `State: ask <question; options at X>` on the item | `rec` `state`; no fitting item -> `report/R<n>.md` |
| action owed by the manager | `State: manager <action>` | `rec` `state` |
| follow-up | an item in its subsystem's plan (`State: queued` / `ask`); no topic yet -> `report/R<n>.md` (kind from the path), `## R<n>` heading + `State:` | one item or file each |
| trap, precedent | `memory/M<n>.md`, or a hidden note when it concerns one symbol | per project-docs |
| machine, app, line facts | `reference/` | settled facts only |
| held or unmerged branch | ledger `commit` row | `rec` `commits`: item (or `req:<n>`) -> the branch head sha; add `State: held <why>` when the item says why |
| running worker, worktree, unpushed commit | dropped | only after `show` lists it (group `running` / `git`); if not, it is an anomaly to fix first |
| `Owner:` (several PMs on one docs tree) | `owner: <name>` line in `docs/.agent/.project-docs` | by hand |
| `Stamp:`, older entries, `Next:`, `Current stretch` | stay in the file, moved to `archive/legacy/` in step 6 | `Next:` is derived (`show` group `next`); manager-away decisions on the frontier become `! AWAY <date>: what -- why -- evidence` at the claim. A `Stamp:` without a doc pointer stays in `archive/legacy/`, never dropped: it may be the only record of a result |

4. Plan slices kept as table rows get an id'd heading each (`### S3 ...`) with a `State:` line (`queued` / `held <blocker>` / `ask <question>` / `manager <action>` / `dropped <date> <why>`); the hand-kept Status table goes once `docs_state.py show --plan <doc>` reproduces it. Batch the state writes into one `rec` call:

```
uv run $T/docs_state.py rec <<'EOF'
{"msgs": {"<key of a post-adopt message>": [{"text": "<request, one line>", "at": "plan/x/README.md#S3"}]},
 "state": {"plan/x/README.md#S3": "queued"},
 "commits": {"plan/x/README.md#S2": "<sha>"}}
EOF
```

   Then each open item against the code: `uv run $T/docs_landed.py <doc>#<id> --since <date of its source note's last state line>` lists code-root commits naming it (its id, backticked names, branches its section names). Read each candidate: landed -> `rec` `commits` (item -> sha) and correct or drop the `State:` line; not it -> nothing. A landing made outside the PM leaves no ledger row, so neither the note nor `show` knows of it.

5. Gate, every line checked by the PM: `uv run $T/docs_state.py show` lists each open item of the frontier, under the group of its row in the classification list; no `!` line the classification does not explain. `uv run $T/docs_drift.py`: 0 new findings.
6. Only after step 5 passes, move the whole file verbatim: `uv run $T/docs_move.py --write .agent/HANDOFF.md .agent/archive/legacy/HANDOFF.md`. Every citation follows it (nothing dangles); it is history from now on, never edited. Run `uv run $T/docs_drift.py` again: 0 new findings against the step 5 run.
7. Oversized docs, one worker (judgment work, not a tool run; skill project-docs governs moves and splits). Oversized = a doc under `docs/` an agent cannot take in one `Read` call (the harness truncates or refuses it): the cost is every later reader paging through it. Walk the docs largest first (`find docs -name '*.md' -printf '%s %p\n' | sort -rn`) until one reads whole. Size only nominates a doc; the worker decides what it does, in this order, by how its parts decay and are read (skill project-docs), never by byte count:
   1. Whole doc done (`retires_when` met, its item done) -> `docs_move.py --archive` (target = its mirrored path under `archive/`, plan/x/a.md -> archive/plan/x/a.md); kind and status unchanged, the path is the retirement.
   2. Decayed content inside a live doc (finished slices, superseded decisions, raw evidence, history) -> out to `archive/` or the doc's `evidence/`, a one-line pointer left behind. Often enough alone.
   3. Split only at a real seam: a section with its own id'd item or `State:` line, or one readers cite or read without the rest (incoming `#id` citations show it). Split into a directory whose `README.md` keeps frontmatter, preamble and an index; ids and `State:` lines move with their section.
   4. No seam (one cohesive module or design whose parts only make sense together): leave it whole and list it in the report with its size and why. Splitting it only moves the cost: every reader then opens all the pieces.
   `docs_move.py` rewrites every citation of a moved doc or anchor, ledger `node` / `at` / `nodes` fields included; a split's new anchors (`docs_split.py`) are not moves, so their ledger and `#id` citations are repointed by hand. Gate: `docs_drift.py` finding count unchanged by category, `docs_state.py show` the same items (anchors may change).
8. Layout v2, same worker, after step 7, one tool at a time with each printed plan read before `--write` (skill project-docs governs every target):
   1. Retired by path, archive before any frontmatter rewrite (the rewrite erases the status that says what to archive): each live doc with `status: stale`, `superseded` or `done` -> `docs_move.py --archive` (superseded keeps `superseded_by`). Other values outside `live` / `superseded` / `unknown`: `active`, `design` and the like -> `"status": null` (live is the default); free text ("S1 landed, S2 open") -> `"status": null` plus the text kept as a body line under the title. Each `kind: archive` is replaced by the kind the doc had before (`git -C docs/.agent log -p` of the file), else dropped where the location states one; `kind` restating its path, `run-evidence` -> `evidence`, `working-state` -> `state`: one JSON map through `docs_frontmatter.py --write` (fields merge into the block, `null` deletes one -- a restated kind is `"kind": null`; a refused entry is listed, the rest apply).
   2. Existing `archive/` content from older layouts -> `archive/legacy/`, as-is, never re-sorted (`docs_move.py` with explicit OLD NEW pairs; `archive-mirror` lists what is left).
   3. `report/`, each R<n> by what it is: a problem of one subsystem -> an id'd item in that subsystem's plan (`State: queued` accepted, `ask <do it?>` not yet); an action owed by the manager -> `State: manager <action>` / `ask <question>` on the item that needs it, no file; a study -> conclusion to `reference/<topic>/`, raw material to the working set's `evidence/`; no topic yet -> stays in `report/` with a `State:` line; closed -> `docs_move.py --archive` (to `archive/report/`), the closing commit or decision cited in it.
   4. `memory/` entries about one subsystem -> that subsystem's `reference/<topic>/` or its plan's decisions section; `memory/` keeps the cross-cutting ones.
   5. A hand-typed table of measured values -> a `data:` block (`docs_data.py --write`), only where its evidence file already exists; no data file is reconstructed from a table.
   6. `docs_graph.py candidates` (size, growth since the `one_line` last changed; `unmeasurable` = no history to judge growth): read each nominated doc and judge whether its `one_line` still states the whole content; if not, split at a real seam as in step 7.3, or rewrite the `one_line` where the content is one proposition. List the accepted splits in the report for the manager, apply only the approved list. Merges have no nominator (link overlap measured 0 real); one found while reading is listed the same way.
   Gate, once for the step: `docs_drift.py` finding count by category unchanged except the categories this step drains (`kind`, `archive-mirror`, `data-table`), `docs_state.py show` the same items (anchors may change).
9. Report to the manager: items moved per kind (counts), docs archived or split (step 7), layout v2 moves per sub-step and the step 8.6 list awaiting approval, `show` output size (`wc -c`, limit 6000), anything left unclassified. The injection of `show` at session start, and with it the end of reading HANDOFF, is `H/project-state.mjs` `session-start`, shipped in the same plugin version as this migration.
