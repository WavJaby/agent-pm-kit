# dispatch-only S1 gates: state

Done: S1 of plan/dispatch-only/1-design.md (I1, I5, O2). Gate `python tools/ci_local.py`: 35/35 pass.
- `_project.py`: `LAYOUT_LINE`, `state_on(docs)`, `layout_on(docs)`; `own_roots` -> `[""]` when state on + layout off.
- `lib/paths.mjs`: `LAYOUT_LINE`, `stateOn(root)`, `layoutOn(root)`.
- stateOn: dispatch-log `ledgerWrite`, project-state `adoption` + `storeRoot` (was `corpusRoot`).
- layoutOn: bootstrap memory notice, notes-context (`record`, `docRecord`, `logOutcome`), notes-stop (drift after the offer, `oneLineCheck`, `notesCheck`).
- Dir-exists gate retired in those hooks, no fallback. Q5: bare docs/.agent gets no ledger rows (accepted).
- Tests: fixtures write the marker; new off-path tests per hook; `test_layer_gates_equal` in test_parity.py.

Next (not S1): S5 re-ask (Q5), offer move to project-state (I6), `init --layout off`.

Traps: `lib/paths.mjs` `hasCorpus` (dir exists) still locates a file's project in `notesProject`; locator only, every consumer now gates on layoutOn after it.
