# dispatch-only S3: requests as items -- state

Done (I3, all five bullets, mode-free):
- `ledger_anomalies`: context ids judged by kind (`_context_problem`): doc#id / req -> graph; path -> doc node or file of code root / project, `path#Symbol` via `Symbols.lookup`; plain word not judged.
- `rec` msgs: `at` may be a request; `record` stored on the req row, closed at once (`closed_by: record`), edge `decides` new -> at.
- `rec close req:<n>`: `close` ledger row + closed report for running dispatches; unknown / already closed refused.
- `close_by_landing(g, gs, hold)`: `docs_state.unfinished_items` holds a request with a running or in-review dispatch.
- Docstrings (`docs_state` --help, `docs_graph`) updated. No State: path for requests (Q1 = A, S4).
- Selftest: `requests_as_items` (called from docs_request leg); fixture adds src/x.py (existing context id now judged).

Gate: `python tools/ci_local.py` -> `ci: 35/35 pass in 3m22s`.

Next: S4 (item state in the ledger).
Traps: `close` row on a request already closed by landing is accepted (rec builds the graph without landing closure); harmless, graph keeps the first closure.
