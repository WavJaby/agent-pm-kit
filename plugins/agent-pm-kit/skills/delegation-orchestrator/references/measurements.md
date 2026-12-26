# Measurements behind the delegation rules

Read only when a threshold is questioned. Each figure: date, scope. All were measured on the maintainer's host, on one large multi-month project, with Claude Code subscriptions; re-fit them from your own log (`quota_fit.mjs`, `quota_series.mjs`) before trusting them elsewhere. Nothing here is a rule; the rules are in SKILL.md.

## Cost model

- Cache read is charged per API call and covers the whole prefix. Each tool round trip is a new call that re-reads the context, so cost ~ calls x context size. Parallel tool calls in one response share one call. Cache reads count against the subscription at roughly their API price.
- Counting usage from transcripts: one API response is stored as several JSONL lines with the same `message.id` and a duplicated `usage`. Sum once per id; summing lines overcounts 2-2.5x.
- All transcripts of one project, 2026-11-03 to 2026-11-04: workers 1.77 B cache-read tokens over 5,294 calls (average worker context ~335k, max 957k); the PM 1.11 B over 2,421 calls (max 967k). PM ~60 % of quota (estimate, API-price ratios).
- Startup floor per worker turn ~62k tokens (system prompt, tools, CLAUDE.md files). A brief is ~1k.
- Dispatch cost 2026-11-05: $0.13 per call at 268k context; 3-6 calls per round.
- PM polling (job `wait` / `status` / log peeks while a build ran) measured 22 % of PM spend on 2026-11-21: the reason for "no polling from the PM".

## Quota weights

- Per-model weights (% of a window per API-dollar at the standard rate, without the long-prompt tier: Codex above 272k and Haiku above 100k prompt tokens cost more money but no more quota) differ by plan and drift; the current values are whatever `quota_fit.mjs` prints from your log. Do not copy a weight from another account or plan.
- Sonnet starting point (2026-11-27, few intervals): 5 h %/$ sonnet 1.64 (10-90 % 1.24..11.6) vs opus 0.48 at PRICE sonnet = 1/2 opus per token -> ~1.7x Opus per token; 9 Sonnet tasks that day, 0 failed gates. Too few intervals to route by.

### Change of the limits (2026-12-25, `lib/quota/level.ts`)

A provider halved what counts against the limits from 2026-12-22 03:00 local on. A fit that pools the whole history still gave the old weights three days later. One factor per plan now follows such a change: older history is scaled to it, `fits.json` holds the weights of today, `level` in that file and one line of `quota_fit` and `quota_status` name the factor and its start.

| Opus, 5 h %/$ | before | after | pooled fit on 12-25 | with the factor | factor |
|---|---|---|---|---|---|
| max5x | 0.502 | 0.265 | 0.490 (+85 %) | 0.268 (+1 %) | 0.533 |
| pro | 2.472 | 1.256 | 2.371 (+89 %) | 1.261 (0 %) | 0.508 |

- One factor holds for both windows and every model: after / before, 5 h 0.529 and 0.510, 7 d 0.513 (10-90 % 0.44..0.63) and 0.531 (0.49..0.56) for max5x and pro; intervals mostly of Sonnet on pro 0.50 (n 13).
- Noise on ordinary days: the level of one day spans 0.89..1.12 on max5x (busy with other clients) and 0.98..1.09 on pro. Hence `STEP` 1.25.
- A change = 12 (rise) or 10 (drop) of the newest 14 intervals that predict >= 1 % lie beyond `STEP`, and that count has a chance below 1e-4 (`CHANCE`) under the share of the plan's own ordinary intervals beyond it. Shares below / above: max5x 0.18 / 0.18, pro 0.11 / 0.08, Codex 0.11 / 0.30 -> chance <= 3e-5; Antigravity's Gemini group 0.30 / 0.45 -> 2e-3. Without `CHANCE` that group read as x1.41 from 12-18 on, a false alarm; with it a change there is found only when nearly every interval agrees. Error of the stored weight before that: +89 % and +97 %.

| Walk forward, from the change to the find | max5x | pro | Codex |
|---|---|---|---|
| real halving | 11 h | 10 h | - |
| synthetic x0.5 at each earlier day: median (p90) | 4 h, 9 intervals (9 h) | 10 h, 10 (25 h) | 25 h, 10 (165 h) |
| synthetic x2: median (p90) | 6 h, 12 intervals (18 h) | 16 h, 12 (29 h) | 48 h, 14 (193 h) |
| never found, x0.5 / x2 | 0 / 0 of 26 | 0 / 0 of 10 | 3 / 1 of 26 |
| false alarms: real history before the change | 0 in 37 active days | 0 in 21 | 1 in 37 (first days of the log) |
| false alarms: days resampled in pairs | 0 in 2400 | 0 in 2400 | 1 in 2400 |

- Way back (rises doubled from 12-24 on): factor 1 again after 14 h on both plans, weights -5 % and -1 % off the old level.
- Limit: another machine that works all day beside this one looks like a rise. It adds to a reading where a limit scales it, so a rise that a constant explains as well is refused. Simulated 24 h of such use: still read as a change on at most 8 of 35 days (max5x) and 0 of 18 (pro); without the check 35 and 14.
- Cost: ~2 s more per `--write-fits` for 3000 intervals.

## Per-call and per-slice cost

- 2026-11-04, Opus-equivalent quota: Haiku $0.020, Sonnet $0.097, Opus low $0.127 per call.
- A long implementation slice took Haiku 6 rounds; with ~$2.5 of PM steering per round, that is about what a stronger model needs in 1-2 rounds.
- 2026-11-07, 20 Haiku max and 69 Opus low implementation rounds: per completed slice including PM dispatch, Haiku ~$3.0 and Opus ~$9.6 (API $, ~3.3x quota). Wall time 64 vs 72 min.

## Routing evidence

- 2026-11-07, file-count rule: about 12 files or fewer, design decided: Haiku max DONE 3/9; Opus 14/32. 13+ files: Opus DONE 13/37; Haiku 1/11. One-round DONE: Opus 39 %, Haiku 20 % (z ~1.8, small n). Untested predictors: runtime vs unit gates, root cause vs known design, build count.
- Break-even: a Haiku round ~$1.4 including the PM, against an Opus slice ~$9.6, so retrying matches Opus only after ~6-7 Haiku rounds. PM context growth and delay are not in that figure.
- Task-type rule (14 d to 2026-11-24, 5 h % per task, median, `quota_fit.mjs --by-task`): opus-only 2.45, haiku-only 1.09, Haiku escalated to Opus 4.81 (~2 Opus tasks) in 14 of 90 Haiku-started tasks -> expected Haiku-first cost ~1.69, ~1.45x the tasks per quota, biased toward Haiku (smaller tasks, PM review uncounted).
- Thresholds of the 2026-11-07 mode table (ratio, ahead, used7; the table is retired, room replaces it) were first guesses, to be re-fit from measured burn. The 7 d stop line is 100 % because quota left at reset is lost and running out only pauses work.
- 5 h : 7 d exchange rate (2026-11-21, two accounts): 7-11 points of 5 h per point of 7 d, varying by account and hour. Hence "measure it from the account's own log".

## Output per session (2026-11-02 to 2026-11-05, uncontrolled)

Haiku max n=12, 146 calls, 266k output tokens; Haiku xhigh n=16, 83 calls, 135k; Opus low n=10, 104 calls, 91k; Opus medium n=8, 186 calls, 134k. Sessions are cut by caps and differ in task mix. Do not convert to a published per-task chart.

## Context caps

- Caps are set by restart cost, not task size. A 150k implementation cap was tried on 2026-11-04: ~60k startup plus note re-reading left about one useful step per round. Too tight.
- Haiku max's own output fills about half its context, so 300k bought 24-40 calls where Opus low gets 150+; hence ~450k at first. Re-fit 2026-12-06 on cost (Haiku 5.5 prices x5 above a 100K prompt): optimum 100K (+5 % band 88-101K), 150K costs x2.8 per useful call, 450K x6.1. First shipped as a trial (native 150k, delegated 200k); then raised by the manager to native role agent 200k, delegated worker 250k (`worker.caps_k` `haiku:native` / `haiku`): wrap-up starts at 70 % of the cap and Haiku's measured first code edit is at a median 162K, range 109-238K (scenario-review P4a).
- Agents overshoot a target by 40-50 %: start wrapping up at ~70 % of the cap.
- PM bands (`context.bands_k`, read by `lib/context-usage.ts` `band`): absolute tokens, not fractions of the auto-compact window W, so they need no `autoCompactWindow` and do not scale with a large W (fractions fit at W = 350K put scope at ~690K for W = 967K, ~3x past the optimum). Measured on an Opus-class PM: cost optimum 230-260K, <= 5 % worse up to ~340-405K; one report cycle adds ~10-20K. Re-fit 2026-12-01 per family from all PM transcripts of the maintainer's three config dirs (model f(C) = cr(P+C)/2 + base + K(C) g/(C-P), K = summary out + C cr + post-compact cache write 2x in + recovery excess cr P): Opus 69k calls, 120 compactions, growth 1.47K/call (flat 100K-1M), restart prompt 74K, report cycle 13.6K mean -> optimum 233K, <= 1 % 208-268K, <= 5 % 178-333K (bracket 212-422K by how post-compact turns are charged); Fable 5.4k calls, 21 compactions, growth 1.60K/call, restart 85K, cycle 9.7K -> optimum 240K, <= 1 % 205-285K, <= 5 % 175-365K. Compacting at 967K costs 30-63 % more per call than at the optimum. Latency: Opus median 3.9 s/call under 50K vs 7.6 s above 600K, mostly longer output (fit 1.42 s + 0.14 s/100K ctx + 8.8 s/1K out); a compaction pauses ~58-81 s; time-only optimum is flat (540-860K) and worsens steeply below ~200K, so experience sets a floor of ~250K and cost the ceiling. Shipped bands: stop = top of the <= 5 % band (no report-cycle margin), land and scope shifted up by the same step (scope sits above the top of the <= 1 % plateau): `context.bands_k` in `config.defaults.json` (fit at the time). Not measured: answer quality vs context, Haiku/Sonnet PM compactions (Haiku's x5 price above 100K puts its optimum under 100K). Evidence: docs of the maintainer's working corpus (ctx-optimum note), not shipped.

## Cache TTL

- 5-minute cache TTL rejected 2026-11-04: ~120 gaps longer than 5 min (builds up to 30 min) would each rewrite ~350k context. Net loss ~4x.
- Keep-alive break-even (2026-11-17, Opus 5.5 $4 in / $20 out / $0.20 cache read / $8 1h write): a cold restart costs prefix x (8 - 0.20) more than a warm turn; a wake costs calls x prefix x 0.20 + its own writes/output. Prefix cancels -> N_wakes ~= 39 / calls_per_wake, nearly independent of context size. Measured 7 `[keepalive]` wakes over three sessions: 1-6 calls, mean 2.9, mean 2.0k cache write + 0.8k output. For 300k: 1-call wake ~$0.07 -> ~34 wakes; 2-call ~$0.15 -> ~15; mean ~$0.20 -> ~11-12. One wake per ~55 idle min -> keep-alive pays for ~10 h (mean) to ~30 h (1-call). Biggest lever: answer a wake with no tool call when nothing changed.

## Published figures (not checked this session)

- Terminal-Bench 4.0: Opus 66 % vs Haiku 39 % [recall].
- Haiku xhigh ties Opus low on the composite AA index; the gap in long agentic coding is not averaged out there [recall].
- Sonnet 5.5 published agentic-coding scores not found.

## Session mix and tool results (2026-11-03 to 2026-11-04)

- Workers: 14 M cache-write and 6.6 M output tokens over the same 5,294 calls; reads dominate.
- The PM's Read results were 1.8 MB, mostly HANDOFF's long lines: one reason to bound HANDOFF.
- Worker tool-result bytes: shell commands into a VM 6.5 MB, Read 4.4 MB, Grep 0.6 MB; 717 Write calls, many only to stage VM scripts.
- Haiku sessions run more turns: one Haiku max slice had 1,168 turns and 610 M cache reads.
- Share of the PM's estimate after dedup: PM ~60 %, Sonnet workers ~22 %, Opus workers ~15 %, Haiku workers ~4 % (estimate, API-price ratios).
- Dispatch estimate: context ~ 60k startup + calls x output per call (Haiku max 1.8k mean, 4-6k in thinking-heavy phases) + tool results.
- Haiku vs Opus low output is ~3x per session, not the ~12x of the AA tokens-per-task chart; AA publishes no per-task breakdown, so do not convert to it.

## Usage meter mechanics (2026-11-06)

- The status line (`lib/statusline.mjs`) writes `<config dir>/usage-now.json` {five_hour, seven_day, written_at, session_id} from Claude Code's `rate_limits` input (claude.ai subscriptions only, after a session's first API response).
- `usage_refresh.mjs` returns that cache if under 5 min old, else polls account-level `get_usage` through `claude -p` (no model call). `quota_sample.mjs` passes `--force`: the sampler polls every minute and never reads the cache. Measured: T3 and Agent SDK sessions and `claude -p` never refresh the status-line cache, only an interactive TUI does; hence the poll.
- Trust a reading only if `written_at` is recent and `resets_at` is in the future.

## Derivations behind code constants

Code keeps the derivation; each entry names its site.

- `lib/platform/claude-context.ts` `WINDOW` (auto-compact at ~97 % of the window): 2026-11-15, Opus 5.5 T3 session auto-compacted at preTokens 969,996 (~97 % of 1M).
- `context.warn_k` (compact cost): derivation = its `doc` in `config.defaults.json` (cost-based: ~50 further requests at 300K cost more than a compact on Opus 5.5); post-compact sizes measured 2026-11-15: 16-36K.
- `lib/quota/sample-codex.ts` `backfillRows` (file order is not time order): 2026-11-24, 80 backward steps across 318 files.
- `lib/quota/lib.ts` `RESET_JITTER_S` (reset timestamp flips): 2026-11-14, 34 flips in reset5, 42 in reset, 1 real reset5 change.
- `lib/quota/parse.ts` `CACHE_WRITE_1H_MULT`, cache-write pricing (1-hour TTL share): 2026-11-14, 12:08 interval, 1h writes = 44 % of its $.
- `lib/platform/codex-usage.ts` stored parses (cold parse cost, measured on the 0.1 parser): 2026-11-24, 1.7 s for 318 files, 468 MB.

### Quota report cache timings (2026-11-24, maintainer's host, the 0.1 report)

Live data: ~4,300 transcripts, 6.9 GB. Warm = all entries and memo hits. Measured before the move to `lib/quota/store.ts`: read the proportions, not the seconds.

| Run | Time |
|---|---|
| warm | 2.0-3.1 s |
| edit outside the parser and the numerics | 2.0 s, warm |
| parser changed (now `PARSER_VERSION`) | 12.5 s: parse misses, numerics hit |
| numerics changed (now `NUMERIC_VERSION`) | 15-31 s: numerics miss, parse hits (31 s with the hourly kernel-ratio band) |
| cold (all misses) | 25-40 s |

The cold run is two parts: parse (about 12.5 s here) and numerics. OS file-cache state moves the parse part most (22 s to 85 s seen with a cold disk).

Log format change (`QRC1` -> `QRC2`): full parse 67 s idle / 102 s under load, 97 MB for 240k records (all config dirs, since 0).

Why the cache key is module files, not `inspect.getsource` of named functions: a name list misses default arguments (`fit(exclude=EXCLUDE)`), methods on the store object and module constants read at call time. A file hash cannot miss a definition inside its file; the import rule below keeps each file dependency-closed.
