# Quota report cache

How the store of the quota tools is keyed, what a write costs, and its limits. Code: `lib/quota/store.ts`, `lib/quota/parse.ts#update`. Gate: `tests/test_quota_store.mjs`.

## Keys

- `quota_report.mjs`, `quota_fit.mjs`, `quota_status.mjs` and `quota_series.mjs` share one store, `~/.agent-pm-kit/cache/quota-report/v3/`. Deleting it costs time only, so they have no `--no-cache`.
- Parses: `<2 hex>/<32 hex>.json`, one file per transcript or rollout, named by the hash of its path. Valid for its parser and `PARSER_VERSION`. Same size and mtime: used as is. Grown, mtime not moved back, 4 KiB fingerprints at the head and before the consumed offset still match: only the appended complete lines are parsed. Anything else: parsed from byte 0.
- Results: `memo/<hash>.json`, one file per result, named by function name, version and exact arguments. `fit`, `bootBand` and `ratioBand` (`lib/quota/numeric.ts`) use `NUMERIC_VERSION`; the analysis of one transcript (`lib/quota/dispatch-cost.ts`) uses `TRANSCRIPT_VERSION` plus the file's size and mtime.
- Versions are constants, since a bundle has no source file to hash. `tests/test_quota_store.mjs` holds the hash of the code each one stands for and fails when the code moves without its number.
- Not in any key: loaders, query and interval code (`lib/quota/lib.ts`), pools and flags (`lib/quota/pool.ts`). Edits there keep the store warm.
- Trap: a function given to `memo` must be pure and its code must lie in the files its version stands for; elsewhere its edits return stale results.

## Design

- No index and no lock: the caller's listing of the sources is the index. An entry follows from its source alone, so the last of two writers is as right as the first. A torn, missing or foreign entry is a miss.
- Writes: atomic replace, only of entries that moved. A refused write says so once on stderr and the run goes on.
- Arguments or results JSON cannot hold (NaN, Infinity) run uncached.
- The sample job sweeps once a day (`sweep`): parses of deleted sources, results unused for 30 days, and a `cache.bin` (the one-file cache of 0.1) untouched for a day.

## Limits

- A raised version is a cold miss of everything it stands for: all parses, all numerics or all transcript analyses (cost: `references/measurements.md`, Quota report cache timings).
- Entries in `kept/` are the only copy of their usage and are read whatever version wrote them. One from before the model id was stored holds the family instead: it is priced at that family's current price.
- `fits.json` carries the `PARSER_VERSION` of its $; under another one the sample job fits again at once. The fit and the hourly history build never run side by side, so a raised version is parsed once.
- A late or back-dated write into a completed interval invalidates the fits that cover it: the interval input is the key.
- A rewrite that grows a transcript and keeps both fingerprinted ranges unchanged is not detected. Shrinks and mtime moves back are. Transcripts are append-only.
