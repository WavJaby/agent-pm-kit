# Retire HANDOFF (migration 0.1.20_handoff_retire, guided)

PM playbook, one project at a time, run only after the manager approves it for that project (`update-protocol.md`). `migrate.py apply` prints this file's path and changes nothing.
A project's state is no longer a written `Now`: item state is a `State:` line on the item's heading, manager requests and commits are ledger rows (`docs/.agent/data/ledger.jsonl`), and `docs_state.py show` derives the rest from graph, ledger and git.
`T` = `<plugin>/skills/project-docs/tools`; run each tool as `uv run $T/docs_state.py ...` from inside the project. `H` = `<plugin>/hooks`. Large HANDOFF files (tens of KB): one worker per section, the PM merges the classification list.

1. Snapshot. `docs/.agent` is its own repo: `git -C docs/.agent status` clean, else commit; note the HEAD sha and tell the manager the restore command `git -C docs/.agent show <sha>:HANDOFF.md`.
2. Adopt: `uv run $T/docs_state.py adopt`. `rec` refuses before this row exists, so it comes first; from its timestamp the Stop hook (`H/project-state.mjs`) blocks a turn that ends with an unrecorded manager message, which includes the message approving this migration. Key of that message: `node $H/project-state.mjs pending <this session's transcript.jsonl>` (empty output = none unrecorded). Every `rec` below puts its requests under that key.
3. Classify every line of `docs/.agent/HANDOFF.md` (all sections, not only `Now`) into a list, one row per item, before editing anything:

| HANDOFF item | Becomes | How |
|---|---|---|
| decision | plan or memory entry, `<date> [user]` | edit the plan section, or `memory/M<n>.md` |
| manager request not yet acted on | open request | `rec` `msgs` list under the step 2 key, `at` = the node it concerns when one exists |
| open question | `State: ask <question; options at X>` on the item | `rec` `state`; no fitting item -> `report/R<n>.md` |
| action owed by the manager | `State: manager <action>` | `rec` `state` |
| follow-up | `report/R<n>.md`, `kind: unscheduled-finding` | one file each |
| trap, precedent | `memory/M<n>.md`, or a hidden note when it concerns one symbol | per project-docs |
| machine, app, line facts | `reference/` | settled facts only |
| held or unmerged branch | ledger `commit` row | `rec` `commits`: item (or `req:<n>`) -> the branch head sha; add `State: held <why>` when the item says why |
| running worker, worktree, unpushed commit | dropped | only after `show` lists it (group `running` / `git`); if not, it is an anomaly to fix first |
| `Owner:` (several PMs on one docs tree) | `owner: <name>` line in `docs/.agent/.project-docs` | by hand |
| `Stamp:`, `Next:`, `Current stretch` | dropped | `Next:` is derived (`show` group `next`); manager-away decisions become `! AWAY <date>: what -- why -- evidence` at the claim |

4. Plan slices kept as table rows get an id'd heading each (`### S3 ...`) with a `State:` line (`queued` / `held <blocker>` / `ask <question>` / `manager <action>` / `dropped <date> <why>`); the hand-kept Status table goes once `docs_state.py show --plan <doc>` reproduces it. Batch the state writes into one `rec` call:

```
uv run $T/docs_state.py rec <<'EOF'
{"msgs": {"<key from step 2>": [{"text": "<request, one line>", "at": "plan/x/README.md#S3"}]},
 "state": {"plan/x/README.md#S3": "queued"},
 "commits": {"plan/x/README.md#S2": "<sha>"}}
EOF
```

5. Gate, every line checked by the PM: `uv run $T/docs_state.py show` lists each open item the HANDOFF named, under the group of its row in the classification list; no `!` line the classification does not explain. `uv run $T/docs_drift.py`: 0 new findings.
6. Delete `docs/.agent/HANDOFF.md` only after step 5 passes. The docs-snap hook commits the deletion; the restore command from step 1 stays valid.
7. Report to the manager: items moved per kind (counts), `show` output size (`wc -c`, limit 6000), anything left unclassified. The injection of `show` at session start, and with it the end of reading HANDOFF, is `H/project-state.mjs` `session-start`, shipped in the same plugin version as this migration.
