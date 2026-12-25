# Quota report cache

How the cache of the quota tools is keyed, what each kind of write costs, and its limits. Gate: `tests/test_quota_cache.py`.

## Keys

- `quota_report.mjs`, `quota_fit.mjs`, `quota_status.mjs` and `quota_series.mjs` share one store, `~/.agent-pm-kit/cache/quota-report/v3/` (`lib/quota/store.ts`): one file per transcript or rollout, one per fit or band result, keyed by the source or the exact arguments and `PARSER_VERSION` / `NUMERIC_VERSION`. Deleting it costs time only, so they have no `--no-cache`. The sample job sweeps it once a day (`sweep`): parses of deleted sources, results unused for 30 days, and a `cache.bin` untouched for a day.
- The rest of this file: the cache of the Python quota modules behind `quota_fit.py`, one file, `~/.agent-pm-kit/cache/quota-report/cache.bin`.
- Transcript entries (`files` section): key = `PARSE_VER` = sha256 of `quota_parse.py`. `quota_parse.update(path, ent, size, mtime_ns)` returns the cached entry as is (same size and mtime), extends it by the appended complete lines (grown, mtime not moved back, 4 KiB head and tail fingerprints still match), or parses from byte 0. Entries hold $ priced per record, so the pricing table (`PRICE`, `PRICE_TIER`, `CACHE_WRITE_*_MULT`) lives in the same file.
- Fit and band memo (`memo`): `fit`, `fit_by_hour` (hour-of-day factors), `boot_band` (LOWESS, time of day) and `ratio_band` (kernel ratio, hourly charts) are defined in `quota_numeric.py`; quota_lib wraps them with `memo(..., code=(quota_numeric.__file__,))`. Key = canonical exact arguments + sha256 of `quota_numeric.py` + numpy version. `code` is explicit: there is no implicit `__file__` of the decorating module.
- Not in any key: `quota_lib.py` loaders, query and interval code; `quota_pool.py` (pools, fits, flags, hourly series). Edits there keep the cache warm.
- Guard: `test_key_scope` fails if `quota_parse.py` or `quota_numeric.py` imports anything but the standard library or numpy.
- Trap: `memo(code=...)` names a file, so a memoized function's source must live in that file; a numerics function left in `quota_lib.py` but keyed on `quota_numeric.py` would return stale results after its edits.

## Design

- Format (`QRC2`): magic, then frames of u32 length + sha256 + marshal(op). First op = `snap` (the whole state). Then `put` (one section key -> value: a new or re-parsed transcript, a rollout, a memo result) and `ext` (a transcript extended by appended lines: changed scalar fields, new items of its `uses` / `results` dicts, the appended records; applied only on its base = records, offset, head fingerprint, else the entry is dropped and parsed again).
- Writes: a run queues one frame per change; save() appends them under `cache.bin.lock` (sidecar, as `append_rows`). Nothing changed = nothing written. A snapshot (whole state, atomic replace) only when the file is missing, unusable (corrupt, other schema or Python, parser changed), a torn tail is dropped, `configure(rebuild=True)` replaces it, or the log exceeds max(8 MB, 2 x last snapshot). Replay stops at the first bad frame (length, checksum, marshal); the next save rewrites the file.
- A snapshot prunes transcripts that no longer exist, memo entries unused for 30 days, and keeps 2000 memo entries (most recently used first).
- Transcript entries are one per file with byte offset; only complete lines are consumed. Dedup, `since` and attribution run at query time in file order, so the result does not depend on the cache.
- Memo results are marshalled and returned as fresh objects; arguments that are not plain data run uncached.
- `quota_lib.configure(rebuild=True)` reads nothing and replaces the file: it always gives the cache-free path.
- Memo equality: `fit`, `boot_band` and `ratio_band` equal their cache-free results (`test_equals_cold`); one hourly trend is worked out by hand in `tests/test_quota_fits.py`.

## Limits

- An edit inside `quota_parse.py` or `quota_numeric.py` is a cold miss of that part by design: the file is the key. Fit and band share one file, so any numeric edit re-runs all numerics; splitting them was not measured.
- A late or back-dated write into a completed interval invalidates the fits that cover it (the fit memo key is the interval input).
- A rewrite that grows a transcript and keeps its first and last 4 KiB unchanged is not detected. Shrinks and mtime moves back are detected. Transcripts are append-only.
- A log format change rebuilds the file: a full parse (cost: `references/measurements.md`, quota report cache).
- Between snapshots the log grows by the appended frames; compaction caps it at 2 x the snapshot, so a long-running machine rewrites the whole file once per such growth, not per run.
