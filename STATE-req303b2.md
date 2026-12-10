# STATE req303b2 (reword / split in rec)

Branch t3/reword-split-requests (merged t3/req303-ledger-decision-tests first).

Done
- Part 1 code: commit 2e5cf19 (docs_state.py grammar + validation + record output; docs_graph.py reword texts, split close `into` list, `parent` edges part -> source (source `split`), parts inherit msgs; selftest docs_request leg, 72 PASS: `uv run .../selftest.py --leg docs_request --tmp <abs>/leg --result <abs>/r`).

Next (part 2, not started)
1. hooks/project-state.mjs: REC_SHAPE + firstBlocks for ref+record, ref+text, at = section only, fold, from. Keep short.
2. skills/delegation-orchestrator/SKILL.md §7 bullets on rec + requests (§5 old form): one-request test, add / split / repeat / question rules, PM decides and names the request in one line, decision never closes a request.
3. Update tests pinning those texts (tests/test_project_state.mjs and any test matching REC_SHAPE / firstBlocks).
4. Merge main; `uv run tools/ci_local.py` in foreground, output to file, verdict lines.
5. Report: branch, commit(s), verdict lines, CHANGELOG lines, final REC_SHAPE text.

Traps
- `--tmp` for a leg must be absolute; a relative path makes HOME relative and the leg fails at rec.
- open count in the leg: count with ds.load_state (git-aware), not docs_graph json (rec counts with git).
- `ref` + `text` used to be refused (selftest "ref with text"); now a reword. The refusal case is now `ref` + `from`.
- Split reason and output join ids with "," (no space); around prints "split into req:a,req:b".
- Not run yet: the other legs (docs_graph around texts, migration tests) and ci_local.
- Not mine: similarity gate, CHANGELOG (lines in report). No apply, no rec on the real project.

Delete this file when the task lands.
