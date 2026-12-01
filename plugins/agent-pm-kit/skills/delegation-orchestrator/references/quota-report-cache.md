# quota_report cache

How the cache of the quota tools is keyed, what each kind of edit costs, and its limits. Gates: `quota_report_check.py --selftest` lines `cache key scope` and `cache memo`.

## Keys

- One file, `~/.agent-pm-kit/cache/quota-report/cache.bin`, shared by `quota_report.py`, `quota_series.py` and `quota_fit.py`.
- Transcript entries (`files` section): key = `PARSE_VER` = sha256 of `quota_parse.py`. `quota_parse.update(path, ent, size, mtime_ns)` returns the cached entry as is (same size and mtime), extends it by the appended complete lines (grown, mtime not moved back, 4 KiB head and tail fingerprints still match), or parses from byte 0. Entries hold $ priced per record, so the pricing table (`PRICE`, `PRICE_TIER`, `CACHE_WRITE_*_MULT`) lives in the same file.
- Fit and band memo (`memo`): `fit`, `boot_band` (LOWESS, time of day) and `ratio_band` (kernel ratio, hourly charts) are defined in `quota_numeric.py`; quota_lib wraps them with `memo(..., code=(quota_numeric.__file__,))`. Key = canonical exact arguments + sha256 of `quota_numeric.py` + numpy version. `code` is explicit: there is no implicit `__file__` of the decorating module.
- Not in any key: `quota_lib.py` loaders, query and interval code; `quota_pool.py` (report data model: pools, fits, flags, hourly series); `quota_report.py` (page template, strings, CSS, page script, `build`); `quota_fit.py`; `quota_series.py`. Edits there keep the cache warm.
- Why module files and not `inspect.getsource` of named functions: a name list misses default arguments (`fit(exclude=EXCLUDE)`), methods on the store object and module constants read at call time. A file hash cannot miss a definition inside its file; the import rule below keeps each file dependency-closed.
- Guard: selftest line `cache key scope` fails if `quota_parse.py` or `quota_numeric.py` imports anything but the standard library or numpy.
- Trap: `memo(code=...)` names a file, so a memoized function's source must live in that file; a numerics function left in `quota_report.py` but keyed on `quota_numeric.py` would return stale results after its edits. Keep presentation out of the two keyed files.

## Design

- Format: magic + sha256 + marshal, atomic replace; missing, corrupt or other schema = empty (a corrupt file prints a stderr note). Pruned on save: transcripts that no longer exist, memo entries unused for 30 days, cap 2000 entries.
- Transcript entries are one per file with byte offset; only complete lines are consumed. Dedup, `since` and attribution run at query time in file order, so the result does not depend on the cache.
- Memo results are marshalled and returned as fresh objects; arguments that are not plain data run uncached.
- `--no-cache` on quota_report, quota_series and quota_fit reads nothing and replaces the file: it always gives the cache-free path.
- Memo equality: `fit`, `boot_band` and `ratio_band` equal their cache-free results (selftest `cache memo`). The hourly fits are also re-derived independently by the check (`check_trend_fit`).

## Limits

- An edit inside `quota_parse.py` or `quota_numeric.py` is a cold miss of that part by design: the file is the key. Fit and band share one file, so any numeric edit re-runs all numerics; splitting them was not measured.
- A late or back-dated write into a completed interval invalidates the fits that cover it (the fit memo key is the interval input).
- A rewrite that grows a transcript and keeps its first and last 4 KiB unchanged is not detected. Shrinks and mtime moves back are detected. Transcripts are append-only.
- Open: a closed-form LOWESS or a vectorized bootstrap would cut the numeric part but changes the last bits of results.
