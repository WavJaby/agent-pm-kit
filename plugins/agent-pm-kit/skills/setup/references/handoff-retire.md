# Retire HANDOFF (migration 0.1.20_handoff_retire, guided)

PM playbook, one project at a time, run only after the manager approves it for that project (`update-protocol.md`). `migrate.py apply` prints this file's path and changes nothing.
A project's state is no longer a written `Now`: item state is a `State:` line on the item's heading, manager requests and commits are ledger rows (`docs/.agent/data/ledger.jsonl`), and `docs_state.py show` derives the rest from graph, ledger and git.
`T` = `<plugin>/skills/project-docs/tools`; run each tool as `uv run $T/docs_state.py ...` from inside the project. `H` = `<plugin>/hooks`. Large HANDOFF files (tens of KB): one worker per section, the PM merges the classification list.

1. Snapshot. `docs/.agent` is its own repo: `git -C docs/.agent status` clean, else commit; note the HEAD sha and tell the manager the restore command `git -C docs/.agent show <sha>:HANDOFF.md`.
2. Adopt: `uv run $T/docs_state.py adopt`. `rec` refuses before this row exists, so it comes first; from its timestamp the Stop hook (`H/project-state.mjs`) blocks a turn that ends with an unrecorded manager message. The message approving this migration predates the adopt row: the gate never checks it and `pending` prints no key for it, so what it asked for is recorded without `msgs` (the plan edit and `State:` lines carry it; cite the approval there), or run adopt before asking for the approval. A later message's key: `node $H/project-state.mjs pending <this session's transcript.jsonl>` (empty output = none unrecorded); `rec` puts that message's requests under it.
3. Classify every line of `docs/.agent/HANDOFF.md` (all sections, not only `Now`) into a list, one row per item, before editing anything:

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
| `Stamp:`, `Next:`, `Current stretch` | dropped | `Next:` is derived (`show` group `next`); manager-away decisions become `! AWAY <date>: what -- why -- evidence` at the claim |

4. Plan slices kept as table rows get an id'd heading each (`### S3 ...`) with a `State:` line (`queued` / `held <blocker>` / `ask <question>` / `manager <action>` / `dropped <date> <why>`); the hand-kept Status table goes once `docs_state.py show --plan <doc>` reproduces it. Batch the state writes into one `rec` call:

```
uv run $T/docs_state.py rec <<'EOF'
{"msgs": {"<key of a post-adopt message>": [{"text": "<request, one line>", "at": "plan/x/README.md#S3"}]},
 "state": {"plan/x/README.md#S3": "queued"},
 "commits": {"plan/x/README.md#S2": "<sha>"}}
EOF
```

5. Gate, every line checked by the PM: `uv run $T/docs_state.py show` lists each open item the HANDOFF named, under the group of its row in the classification list; no `!` line the classification does not explain. `uv run $T/docs_drift.py`: 0 new findings.
6. Delete `docs/.agent/HANDOFF.md` only after step 5 passes. The docs-snap hook commits the deletion; the restore command from step 1 stays valid. Then rewrite every backticked mention of the deleted file as plain text (`HANDOFF.md (retired)`: a backticked path is a citation, so each one now dangles) and run `uv run $T/docs_drift.py` again: 0 new findings against the step 5 run.
7. Oversized docs, one worker (judgment work, not a tool run; skill project-docs governs moves and splits). Oversized = a doc under `docs/` an agent cannot take in one `Read` call (the harness truncates or refuses it): the cost is every later reader paging through it. Walk the docs largest first (`find docs -name '*.md' -printf '%s %p\n' | sort -rn`) until one reads whole. Size only nominates a doc; the worker decides what it does, in this order, by how its parts decay and are read (skill project-docs), never by byte count:
   1. Whole doc done (`retires_when` met, its item done) -> `docs_move.py` to its mirrored path under `archive/` (`plan/x/a.md` -> `archive/plan/x/a.md`); kind and status unchanged, the path is the retirement.
   2. Decayed content inside a live doc (finished slices, superseded decisions, raw evidence, history) -> out to `archive/` or the doc's `evidence/`, a one-line pointer left behind. Often enough alone.
   3. Split only at a real seam: a section with its own id'd item or `State:` line, or one readers cite or read without the rest (incoming `#id` citations show it). Split into a directory whose `README.md` keeps frontmatter, preamble and an index; ids and `State:` lines move with their section.
   4. No seam (one cohesive module or design whose parts only make sense together): leave it whole and list it in the report with its size and why. Splitting it only moves the cost: every reader then opens all the pieces.
   Rewrite every citation of a moved anchor, ledger `node`/`at` fields included (`docs_move.py` does not touch the ledger). Gate: `docs_drift.py` finding count unchanged by category, `docs_state.py show` the same items (anchors may change).
8. Report to the manager: items moved per kind (counts), docs archived or split (step 7), `show` output size (`wc -c`, limit 6000), anything left unclassified. The injection of `show` at session start, and with it the end of reading HANDOFF, is `H/project-state.mjs` `session-start`, shipped in the same plugin version as this migration.
