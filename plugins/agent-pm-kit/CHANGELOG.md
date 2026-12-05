# Changelog

Versions match `plugins/agent-pm-kit/.claude-plugin/plugin.json`. Format: Keep a Changelog. `Action needed` lists what a user must do after updating; the session-start notice relays those items to the PM.

## [Unreleased]

### Added
- Context band extension: `context_usage.py --extend K [--session ID]` (the manager's yes, after the PM asks for room) keeps a PM session's band normal below K thousand tokens, then the stop text (`extension <K>K reached:`); `--extend off` clears it; a main-thread compaction ends it; a K at or below the current context is refused (exit 2). Land and stop texts name the ask; the pace hook stays silent on an extended normal.
- project-docs `docs_links.py`: doc -> code citations (`[label](path)`, `[label](path#Symbol)`, backticked paths; line fragments refused) resolved against git as OK / CHANGED (since the doc's new `code_at` frontmatter field) / GONE (deleting commit) / MOVED (rename target) / UNRESOLVED (symbol not found by the Python/Java backend). `affirm DOC` sets `code_at` to HEAD, refused while a citation is not OK, a cited path is uncommitted, or the commit is not in HEAD's history; `check --since BASE` for a done step; `--json`; code root elsewhere via `docs/.agent/.code-root`. `docs_index.py` records each doc's citations and the reverse map code path -> docs.
- project-docs `docs_graph.py`: the corpus as one graph -- docs, section ids and cited code as nodes; links, doc mentions, code citations (with their `docs_links` state), frontmatter `relations:` / `superseded_by` / `derived_from` and hierarchy (directory `README.md` parents its docs, frontmatter `parent:` overrides) as edges. `around NODE [--depth N]` prints parent chain, children, neighbours and code status one line each; `path A B`; `json`. Bad edges never stop the load: `docs_drift.py --only graph` lists them.

- project-docs layout v2 (L1) generated data tables: `docs_data.py` regenerates a table between `<!-- data:begin <file> [cols=..] [where=col=value] -->` and `<!-- data:end -->` from a `.csv` / `.jsonl` (dry-run; `--write`), refusing a data file with no producing command (csv `# <command>` first line or `<stem>.cmd`). `docs_graph.py` adds data-file nodes with a `cites` edge from the citing section, `STALE` when the data changed after the doc. New drift check `data-table`: a hand table whose body cells are >= 50 % numbers; existing ones enter the baseline at the next Stop, new ones block.
- project-docs hidden notes read Rust: `_lang_rust.py` (tree-sitter-rust) keys `///` and `//!` doc runs per symbol (struct fields `Type.$field`, trait impl members `Type<Trait>.name`, cfg pairs `name[cfg(...)]`, macros `m!`); a file the grammar reads only in part keys every clean item and `stale` prints `PARTIAL` with the skipped lines instead of the parse failing. `.rs` joins `SOURCE_SUFFIXES`; the tools that load backends gain `tree-sitter-rust==0.24.*` in their PEP 723 header.

### Changed
- project-docs `docs_graph.py candidates` nominates splits by `size` (a doc one `Read` cannot take: over 2000 lines or ~100 KB) and `growth` (bytes added since the doc's `one_line` took its current value, from git; threshold from the measured gap), and lists `unmeasurable` docs (history starts with the current `one_line`, or never committed). The `one_line` wording split (conjunction / `;`), the `one_line` Jaccard merge and the module-docstring wording split are gone: 0 real of 78 nominations on the first migration. The Stop hook adds a write-time reminder, once per change and never a block, when a turn creates a doc, adds a `##`/`###` heading or adds a top-level symbol to a Python module with a docstring: does the `one_line` still state the whole content.
- project-docs layout v2 (L3/L4/L6): retired = under `docs/.agent/archive/`, which mirrors the live tree (`archive/legacy/` for older layouts); `kind: archive` and `status: stale` are gone. `kind` is derived from location (`memory/`, `report/`, top-level `reference/` docs, `papers/<p>/README.md`, index READMEs, and their archive mirrors) and written only in working sets; `run-evidence` -> `evidence`, `working-state` -> `state`. `docs_frontmatter.py` refuses a kind its path restates or contradicts; new drift checks `kind` and `archive-mirror`; archive exemptions key on the path. `docs_state.py show` lists a report only while its `## R<n>` section has an open `State:` or none yet. A corpus still carrying the old values shows them as `kind` drift findings until migrated.
- Frontmatter `part_of` renamed `parent` (no corpus used it); `relations` is the one list field.
- Rules: decision-gate 6 removes the old by default (no fallback, shim or dual path; a risky removal goes to the manager; docs retire the old inline; one main line per concept, a second path needs an accepted reason); writing.md adds `## Instruction files` (keep a line only if an agent would act differently without it; current design only, no transition text). Skills, rules and references cut to what changes behaviour; setup reports existing content (the user's own or an older pm-kit version's) with a proposed action and writes only the user's choice.
- docs_drift `deleted-path` check removed: its GONE / MOVED cases are `docs_links.py check`'s, one resolver for a cited path's fate.
- Shipped text (project-docs skill and references, delegation-orchestrator, setup, decision-gate rule) follows the 0.1.18 private layout: visibility = location; `docs/.agent/` holds HANDOFF, memory, report, plan, papers, reference, archive, hidden-note and the ledger (`.ledger.jsonl`), `docs/` outside it is public (reference, index kinds only).
- Account policy `catch-up` (retired) loses its read-time shim: `RETIRED` in quota_lib and config.mjs, the drop on write and quota_status's `note` line. Migration `0.1.19_catch_up_pace` (global) rewrites a stored `catch-up` to `pace` in `accounts.json`; until it runs, a stored `catch-up` is an unknown policy: the table row, shown as `policy catch-up`.
- project-docs hooks take the source suffix list from one JS constant, `lib/paths.mjs` `SOURCE_SUFFIXES`, instead of two literals.
- HANDOFF retired: project state is derived, never a file the PM keeps. `hooks/project-state.mjs` replaces `handoff-state.mjs`: SessionStart (`startup|resume|clear|compact`) injects `docs_state.py show` + `context_usage.py --state`; a PM in an adopted project must record every manager message with one `docs_state.py rec` call per turn (`msgs` / `state` / `commits`), and the Stop hook blocks until it has. Item state = `State:` lines on plan headings; manager requests, dispatch / report rows and commit hashes = the ledger (`docs/.agent/.ledger.jsonl`); landing = git. Briefs carry `Nodes: <item id> [<context ids>...]` as line 3; workers run `docs_graph.py around <id>` first and write no state. Compaction needs a clean point (`docs_state.py show --clean`), no `Now` write. Rules: `roles.md` PM line names `docs_state.py show`, `worker.md` gains the intake bullet; installed copies follow via setup. Migration `0.1.20_handoff_retire` is the first `guided` kind (`KIND = "guided"`, `PLAYBOOK`): the runner reports the playbook (`skills/setup/references/handoff-retire.md`) and runs nothing; the PM follows it per project with the manager's approval, then `docs_state.py adopt` starts enforcement. Removed: `handoff-state.mjs`, `handoff.now_max_kb` (a leftover user value is ignored and listed by `config.py show`), `DOCS_TABLE.HANDOFF`, `_project.HANDOFF`, the HANDOFF paragraphs of both skills and their bindings.
- Ledger `docs/.agent/data/ledger.jsonl` -> `docs/.agent/.ledger.jsonl` (machine state beside `.drift-state`), tracked by the docs/.agent repo: no `data/` ignore line, `.ledger.lock` ignored, so the docs-snap history holds the manager requests. `data/` is no longer a known directory. Migration `0.1.20_data_dotfile` (project) moves the ledger and removes `data/` once empty; it sorts before `0.1.20_handoff_retire`, whose probe reads the ledger.
- project-docs migration tools (V8a): `docs_frontmatter.py` merges each map entry into the existing block (`null` deletes a field, unnamed fields stay) and refuses per entry (listed, the rest applied, exit 1); every doc writer keeps the file's line endings (`_project.read_doc` / `write_doc`); `docs_split.py` rewrites links inside moved sections for the new depth, writes stub frontmatter, gives the set README index markers and keeps a `README.md` source in place when INTO is its own directory; `docs_move.py` takes `OLD NEW` as two arguments, rewrites bare ledger nodes (`report/R2.md`), lists instead of rewrites matches outside `docs/` (root `CLAUDE.md` / `AGENTS.md` excepted); `docs_readme.py` resolves a root-relative dir; `docs_state.py show` flags `State: queued` outside a live plan and a landed commit under any open state (`held`, `ask`, `manager` too).
- project-docs migration fixes (V8b1): `0.1.18_docs_private` also migrates a hybrid layout (docs/.agent exists while memory/report/plan/papers/archive, HANDOFF.md, hidden-note or .project-docs sit in public docs/) into the existing docs/.agent, committing into its repo when it is one and refusing an entry present on both sides; a host folder that is no git repo skips the .gitignore step; the .gitignore keeps its line endings; pre-0.1.18 `.drift-state` / `.codex-drift-state` are dropped (re-seeded on the first Stop). `0.1.20_data_dotfile` merges two ledgers by `ts` (refuses overlapping spans). The Stop drift baseline compares findings without line numbers, by count per key. `docs_drift.py`: archive/ exempt from `orphan` and `uncovered`, `evidence/` dirs from `uncovered`; `docs_move.py --archive` no longer creates archive READMEs. New `docs_landed.py`: code-root commits naming an item, for the migration's landed check. handoff-retire playbook: step 3 lists CLAUDE.md / AGENTS.md / scripts hits on HANDOFF, classifies only the open frontier and moves HANDOFF verbatim to archive/legacy/ (no row dropped), a status-vocabulary rule with archive before the frontmatter rewrite, and a landed check per open item.
- project-docs derived landing (V8b-2a): the dispatch hook records the worktree a worktree-isolated call created (`worktrees` [{path, branch, base}], matched by the admin entry's creation time between the call's tool_use record and the hook); `docs_state.py show` derives landed from that branch (merged into the default branch = landed, reported and unmerged = review) with no hand `rec commits`, lists a running dispatch's worktree `in use` instead of `removable`, splits `Nodes:` on commas (old ledger rows normalised on read), flags a dispatch node no doc defines, and flags a landing under an open `State:` only when the line was not rewritten after the merge (docs repo blame vs merge time). The dead anomaly copy in `docs_graph.py` is gone.
- project-docs incremental migration and own docs (V8b-3): migration `0.1.20_handoff_retire` offers the Manager three options (full now / incremental / later; `OPTIONS`, relayed by the migration notice; `migrate.py list` carries `options`). Incremental = `migration: incremental` in `docs/.agent/.project-docs`: `docs_state.py show` reports the legacy docs left (group `migration`, derived by `docs_drift.legacy_docs`, never stored) and removes the line when none is left; the dispatch hook reminds the PM to have each task migrate the legacy docs it touches. A project's own documentation system is declared read-only by an `.external-roots` line inside `docs/`: drift, graph, `docs_move`, `docs_frontmatter` and migration 0.1.18 leave it alone; its files stay citable.

### Removed
- Task attribution drops the older brief patterns (a backticked task name, a `state/<name>.md` path) and the `task_src` field. A worker brief without its `Task: <name>` line is untaskable: `quota_fit.py --by-task` counts it as untagged, `context_usage.py` shows `?`. `--by-task` loses its src column. Old sessions lose task attribution.
- Claude sessions with no session-acct row count as delegated only by an exact `delegate_task` brief: the prompt-shape fallback (`DELEGATED_RE`) is removed on that side. Codex keeps it, its only delegation signal.

### Fixed
- Windows: the migration runner a PM session start launches no longer opens a visible Windows Terminal window: `lib/detach.mjs` starts it through a detached node launcher that runs it with a hidden console its whole subtree inherits (a detached `uv` left its `python` child to allocate a new, shown console). keepalive, notes-stop and statusline child processes also start hidden.
- Migrations keyed a session started inside `docs/.agent` by that directory, not the project: one root walk (`findRoot` in `lib/paths.mjs`) serves project-docs and migrations, both skipping `docs/.agent`. A project may see its migration notice once more.
- docs-snap: a stale git lock (`index.lock`, `refs/heads/<branch>.lock`) stopped docs commits silently; now one hook-errors row per session names the lock (never removed).
- notes-stop: in a git worktree (`.git` is a file) the Stop gate check was skipped; it now reads the common git dir.
- docs_drift orphan check no longer flags `docs/.agent/README.md` (the private corpus's top index).
- Install report: an account name that is a common word (`user`) masked that word everywhere; the name is now masked only as a path segment or identity value.
- Project root is one key for every tool: the nearest `docs/.agent` inside the nearest git repo (a corpus above that repo is another project's), else that repo; with no repo, the nearest `docs/.agent`, else `pyproject.toml`. A monorepo package's `pyproject.toml` hid the repo's corpus (docs-snap committed nothing); a non-git project's migration key and PM handoff are its root, not the session's subdir.
- git over a UNC checkout (wsl.localhost share): every git call carries `safe.directory=<root>`, so a WSL checkout lists instead of falling back to a walk. A `.git` git cannot read is an error in `code_files`, `notes.py` (`pending --staged`, renames) and the Stop hook, never a silent walk or empty answer.
- `docs_state.py show` fits the SessionStart hook on a large code root behind a WSL share (was 27-43 s against the 20 s tool timeout: no state injected): the graph no longer reads every cited code file for line counts it does not print (drift neither); git state takes one ref listing, one batched existence check and one in-progress call, runs its probes concurrently, and caches the walks (landed, ahead of upstream) per code root under `~/.agent-pm-kit/cache/git-state/`, keyed by the ref tips they depend on (exact: recomputed when a tip moves). A queued report is listed in `next` (after the plans), no longer in `report`, where the 5-newest cap hid older ones; `next` prints the heading after its id instead of the id twice.
- `docs_state.py show` with a code root on WSL's UNC share (`\\wsl.localhost\<distro>\...`, `\\wsl$\...`): worktrees added inside WSL (listed by git as `/home/...`) read `unmerged` forever; their paths now map onto the root's share and distro, so `removable` / `dirty` / `in use` work.
- `docs_split.py` left ledger rows naming a split section (`commit`, `dispatch`, request `at`) pointing at the removed source: it now rewrites them as `docs_move.py` does, through one shared implementation under the ledger lock (`<source>#<id>` -> `<into>/<id>.md#<id>`, the bare source -> the set README).
- Migration `0.1.20_data_dotfile` commits the moved ledger and the corpus `.gitignore` in the docs/.agent repo (only those paths), as `0.1.18_docs_private` commits its merge; it left them uncommitted.

## [0.1.18] - 2026-12-04

### Added
- Per-version migrations: `migrations/<version>_<slug>.py` (state probe `pending`, `plan`, `apply` that restores on failure, `WHILE_PENDING` = what stays off until it runs) and the runner `tools/migrate.py list [--record] | plan ID|--all | apply ID|--all [--project DIR]`. The first PM session start in a project after a plugin update starts `migrate.py list --record` in the background (session start never waits on Python); the PM's next prompt or session start lists the pending migrations once for the Manager to approve; later starts at the same version spawn nothing. First migration: `0.1.18_docs_private`.
- project-docs tools and hooks: private paths come from one table (`_project.py`; the hooks read its JS mirror `DOCS_TABLE` in `lib/paths.mjs`; `test_parity.py` holds both equal). The private corpus is `docs/.agent/`, whose own `.git` never marks a project root; `docs/hidden-note` no longer marks one either (`docs/.agent/hidden-note` does). Notes and paper tools read `docs/.agent/hidden-note` and `docs/.agent/papers`; trees still under `docs/hidden-note` or `docs/papers` are not read. This change moves no files.
- project-docs leak gate: `docs_drift.py` checks `leak` (a public doc citing `docs/.agent/` by path, or a section id defined only in a private doc) and `visibility` (`docs/.agent/` not gitignored, tracked, or added as a gitlink; a public doc of a non-public kind). `--staged` judges the staged blobs and exits 1 on a finding; the pre-commit gate runs it. `tools/lint_public.py` applies the same predicate to `docs/`, also with `--history`.
- Docs history: a Stop and PreCompact hook (`hooks/docs-snap.mjs`) commits the private corpus `docs/.agent/` when `git status` shows changes; subject = session id + changed first-level names, no trailer; no-op without that repo; silent while a git lock is held (the next Stop retries).
- Migration `0.1.18_docs_private` (project): every first-level entry of a wholly gitignored `docs/` moves into `docs/.agent/` through `docs_move` (references rewritten), then the `.gitignore` line `docs/` becomes `/docs/.agent/`, then nothing under `docs/` may be visible to git (else line and files restored), then `docs/.agent` gets its own git repo (no remote, `.gitignore` for `data/` and derived state) and a baseline commit. Refuses with nothing moved when a file under `docs/` is tracked, `docs/.agent` exists, a nested `.git` sits under `docs/`, or the `.gitignore` line has another form. Until it runs, docs hooks and tools see an empty corpus. `docs_move.move` is importable.
- `tools/lint_public.py` reads the denylist from `docs/.agent/.public-denylist`.
- Setup: the install report's `## Other tools` names the enabled plugins and skill dirs of the config dir, followed by the agent's `Possible conflicts` view (marked as judgment); outside T3 Code, setup names what stays off from the one `Cannot:` list in `claude-code.md`. Step 7 lists pending migrations and applies each only on a yes.

### Fixed
- `docs_move` (and migration `0.1.18_docs_private` through it) rewrote tokens that were not citations: a prefix match without a segment boundary (`references/x.md` for a moved `reference`), bare words (`plan`), branch names, another repo's paths inside `kind: archive` copies -- 234 corrupted lines on one corpus. A token is now resolved before the move as `docs_drift` does (relative, docs-relative, root-relative) and rewritten only when it names an existing path and no longer resolves to that path's new place; the form it was written in is kept, a backticked single segment is never a citation, archive docs change only for targets that move, and line endings are kept. Several pairs in one call are one move; the migration moves every entry in one call, so links between entries stay as written (same corpus: 29 lines, all real citations).
- `context_usage --state` classifies workers by their session-acct thread, else by a brief behind the T3 sender line: delegated children are listed again (each unnamed one on its own line), and the parent pick skips them.
- History loads (no session-acct row) classify a delegated child behind its T3 sender line: delegated flag and task name, as a session-acct row does.
- pre-commit gate shares the hook file: a marked block (`# >>> project-docs pre-commit >>>`) in the shell pre-commit replaces the whole-file shim and its renamed chained hook. `--init` no longer erases another tool's block, and the gate no longer hides a block another tool appends (the shim's `exec` ended the hook); `--uninstall` removes only the block.

### Action needed
- Projects using project-docs: run migration `0.1.18_docs_private` (offered at session start). Preview first: `migrate.py plan 0.1.18_docs_private`, then `migrate.py apply 0.1.18_docs_private`. To publish a doc afterwards: `docs_move.py --write .agent/reference/x.md:reference/x.md`, then `docs_drift.py --only leak`.
- Migration `0.1.18_precommit_block`: listed at session start for a project that still has the old shim or a chained hook. Approve it, or run `migrate.py apply 0.1.18_precommit_block --project <repo>`; it converts the shim and folds the chained hook back into `pre-commit`.

## [0.1.17] - 2026-12-03

### Added
- handoff-state hook: a `## Now` over `handoff.now_max_kb` (new config key, default 3 KB = the SKILL §7 limit) puts a warning naming its size ahead of the post-compaction block, telling the PM to move old entries to `memory/` or the archive; before, it was only cut silently at 9,000 characters.
- delegation-orchestrator §5 step 4: a merged feature is recorded once in `memory/`, and overlapping live plan slices are marked `superseded by <id>`, found by concept.
- Rule decision-gate Communication: a plan slice is reported done / not done only after a concept check against `git log` (deleted and renamed paths too) and `memory/`, never by grepping the plan's proposed file names.
- `docs_drift.py` `deleted-path` check: a live plan or doc naming a repo path that is gone now but was deleted (or renamed) in git history is reported with the commit, date and rename target; a path never in history stays silent.

### Fixed
None.

### Action needed
None.

## [0.1.16] - 2026-12-03

### Added
None.

### Fixed
- `quota_report_check.py --selftest` no longer fails intermittently on Windows at "cache rebuild (--no-cache)": it proved the cache file was replaced by a changed mtime, which two saves within one Windows file-time tick leave equal; it now checks that the memo entries written before the rebuild are gone.

### Action needed
None.

## [0.1.15] - 2026-12-03

### Added
None.

### Fixed
- Pace hook: `ctx ?, band: context_usage gave no parent line` while the session's shell sat in a subdirectory of the project. `context_usage.py` now finds the session when the hook's `transcript_path` names a directory that does not exist (looks the session id up in every project dir) and resolves `--cwd` to its nearest ancestor with transcripts, so `--active` works from a subdirectory too.

### Action needed
None.

## [0.1.14] - 2026-12-03

### Added
- Account policy `stop` (`tools/config.py accounts NAME --policy stop`): no new worker on the account whatever its quota. Alone, it ends at the account's even rate (7 d use at or under its linear share) or its 7 d reset; `--until` / `--for` end it by time.

### Fixed
None.

### Action needed
None.

## [0.1.13] - 2026-12-02

### Added
None.

### Fixed
- Account lines name the account three ways at once: `quota_status.py` prints `<12-hex key> [<NAME>, <t3_provider>]` (and `--json` gains `name`), the pace hook keeps that label beside the hash, the session-start account policies show `NAME (<12-hex key>)`. A PM matching a NAME + provider from the session note against a hash-only pace line had routed workers to the wrong account.

### Action needed
None.

## [0.1.12] - 2026-12-02

### Added
- Worker rules: an unavailable external resource -> one bounded retry, then hand back `blocked on <X>`; secret-like values masked when printing config or env files; links into another checkout count as writing outside scope; toolchain env vars or a second toolchain count as an install / host-settings change.
- Several PMs on one repo: `docs/.project-docs` may list `<area> <owner>` lines and a session names itself with `Owner:` in its HANDOFF `## Now`; a new drift finding in another owner's area warns instead of blocking the Stop.
- `lease.py` (delegation-orchestrator): take / release / show a lease on a shared resource (device, build host, port) under `~/.agent-pm-kit/leases/`; skill section "Several PM sessions on one repo or resource".
- Settings snippet: `permissions.allow` rules for the plugin's `tools/config.py` (`uv run --no-project --quiet` and `python` forms), so auto mode no longer blocks a PM setting an account policy or a config key.
- `quota_fit.py --by-hour [--week] [--tz local|utc|pt]`: quota per $ by hour of day with the model mix held fixed (factor per hour, spend-weighted mean 1, per-hour and simultaneous 80 % bands, one verdict line). On the maintainer's data no hour differs beyond noise.
- Hook errors are logged: a hook that fails still exits 0 without blocking, and now also adds one row to `<state>/hook-errors.log` (newest 200 kept). The next PM session start reports the new rows once in its sticky note: count, hooks, newest message, log path.

### Changed
- Account policy `catch-up` is retired: a stored one reads `pace` (quota_status prints a note; the next `tools/config.py` write drops it). Policies are `pace`, `burn`, `unlimited`.
- Mode table: Sprint also when `ahead <= -mode.ahead_max_pts` (mirror of the Savings clause), with or without a 7 d rate; `keep` only without a rate and within `mode.ahead_max_pts` of the linear share. Order: Stop, Hold5h, Savings, Sprint, keep, Normal.
- `tools/config.py accounts NAME --reset-at WHEN`: the manager's early 7 d reset. While ahead, quota_status computes need, ratio, linear share and ahead toward it; it ends when WHEN passes or the 7 d window resets, and the pace hook says so once. A WHEN after the provider's own 7 d reset of the latest reading is refused (exit 2); set before any reading, it takes its reference reset from the next one.
- `pace` hook: a manager prompt gets a pace note only when something needs action -- an account whose applied mode is not Normal / keep (Stop / Hold5h: no new worker there; Savings: fewer workers, ahead / ratio shown; Sprint: dispatch more there), a stale reading, or a context band past normal. All quiet -> no note. `CHANGE` lines are unchanged.
- Account policy: `burn` and `unlimited` set without `--until` / `--for` end at the account's next 7 d reset (from its latest usage reading; none: 7 d from now), or earlier when the window resets first, and read `pace` after it. The usage sampler writes an end at a window reset into `accounts.json` within a minute of the reading, so every reader (quota_status, the report, `config.py accounts`, the session-start line) shows the same policy; the pace hook says so once (`CHANGE <name>: 7d reset at HH:MM -> policy burn ended, now pace`). Set it again after the reset to keep it, or pass `--until ""` for a permanent one.
- Quota report: a table whose row count grows with time or use (tasks, sessions, conversations, series, excluded periods, model-hours, samples) is folded by default, its summary showing the row count; fixed-set tables (models, accounts, windows, kinds, prices, fits) stay open.

### Fixed
- quota_lib usage-log loader: Antigravity window rows (`quota_antigravity_sample.py`) are validated by their own shape (`window_ok`) instead of counted as malformed, so `quota_status.py` no longer warns about thousands of valid rows; `load_windows` drops a bad window row instead of crashing `load_meters`.

### Action needed
- Rerun /agent-pm-kit:setup to review the changed worker rules.
- Policy `catch-up` is retired: set `--reset-at` for an early reset, `unlimited` for a rush.
- Run `/agent-pm-kit:setup` step 5 (settings snippets) to add the `tools/config.py` allow rules to your settings.json.
- A permanent `burn` / `unlimited` set before this version stays permanent; set it again to have it end at the next 7 d reset.

## [0.1.11] - 2026-12-02

### Added
None.

### Fixed
- The pace hook printed nothing since 0.1.9: a module constant was read before its declaration and the error was swallowed by the hook's fail-silent policy, so no quota, mode or context-band reminder reached any PM. A test now runs the hook with an account in the log.

### Action needed
None.

## [0.1.10] - 2026-12-02

### Added
- Routing log: `route_log.py` records each worker dispatch and its outcome in `<state>/routing/log.jsonl` (local only); a brief may carry a `Kind:` line; `quota_fit.py --by-task` shows the kind.
- Routing model (not yet used for dispatch): `route.py rank|pick|record|audit` scores each model chain by expected success minus priced quota cost, with public benchmark priors (`data/benchmarks.json`: LMArena and Epoch, with attribution) and the escalation history as down-weighted seeds; unscored candidates are listed but never picked; a `SUBSTITUTE` line explains a blocked best choice.
- `quota_status.py --json` for every platform, with a per-account `price`; config keys `route.pin`, `route.forbid`, `route.seed_weight_n`.

### Fixed
None.

### Action needed
None.

## [0.1.9] - 2026-12-02

### Added
- Account policy `unlimited` (`tools/config.py accounts NAME --policy unlimited`, with `--until` / `--for` like the others): no pacing at all; only the account's real limits (5 h or 7 d at 100 %) stop new workers.

### Changed
- `quota_status.py` applies each account's policy itself and prints the result as the account's mode; when the policy changed the table row, the reason names both (`Sprint (burn; table Savings: ...)`). The pace hook and the skill use that mode, so every PM reads the same policy the same way. `burn` now means Sprint unless the account is stopped or held, `catch-up` Sprint while the week is behind its even share.
- `quota_status.py` also prints the 5 h window's rate, need and ratio; the pace line shows a 5 h forecast that runs out.

### Fixed
- The 5 h window now changes the mode before it hits 100 %: a new row Hold5h (config key `mode.hold5h_early_h`) holds new workers on an account whose 5 h forecast runs out before its reset, until the forecast recovers or the window resets. Before, only 100 % counted, so workers started on such an account (even on `burn`) and hit the limit mid-task.
- The pace line no longer drops an account whose mode is `keep` (no 7 d rate yet).

### Action needed
None.

## [0.1.8] - 2026-12-02

### Added
- Antigravity quota sampler, opt-in: setup asks only when the Antigravity CLI (`agy`) is installed. On a yes the `sample` job runs the official `agy -p /usage` every 5 minutes (a slash command: no model turn, 0 tokens) and the Antigravity tab of the quota report and `quota_status.py --platform antigravity` show its 5 h and weekly limits per model group. It only runs the unmodified `agy`; it never reads or sends its sign-in.
- Antigravity worker binding (`skills/delegation-orchestrator/references/antigravity.md`, linked from the skill): how the PM starts a worker on T3 Code's `antigravity` provider, maps Claude model classes and effort to Antigravity models, routes there only when Claude accounts would wait or an Antigravity quota group would expire unused, which runtime mode to use, and the Antigravity terms limits as hard rules (official harness only, one user, never its tokens).

### Fixed
None.

### Action needed
None (the Antigravity sampler is opt-in: rerun `/agent-pm-kit:setup` to turn it on).

## [0.1.7] - 2026-12-01

### Added
- Quota report: one page with a tab row: All, then one tab per platform and plan (Claude Max 5x, Claude Pro, Codex, Antigravity). Every tab has the same sections in the same order, and the conversation date range (presets, from/to) works in every tab.

### Changed
- Quota report: every section shows every item. An item that cannot be computed, or lacks samples, shows its reason in place ("Cannot be computed", "Not enough data") instead of being left out; the availability table is removed.
- Quota report: Codex and Antigravity conversation % and quota estimates use Claude's weight rule (own weight, pooled weight, 5 h derived from the 5 h / 7 d ratio, band check). Their numbers change; a weight the band rejects shows an empty state.
- Quota report: a platform without a list price draws its conversation bars in MTok instead of $ bars at $0.00; the date range total shows MTok there too.

### Fixed
- Keep-alive test: timing bounds follow the measured elapsed time (no flaky failure on a slow host).
- Quota cache: a run writes only what changed. `cache.bin` is an append-only log (format `QRC2`); before, any run that changed a transcript or a fit input rewrote the whole 40-100 MB file. The first run after the update rebuilds the file once (one to two minutes).

### Action needed
- The first quota report after updating rebuilds its cache once (one to two minutes). Do not run 0.1.6 and 0.1.7 report tools side by side: each rebuilds the other's cache file.

## [0.1.6] - 2026-12-01

### Added
- Session start after an update tells the PM the Action needed items of the versions since the last recorded version, once. An install that predates the record uses the version its setup last saw; a fresh install only records.
- `CHANGELOG.md`; a pushed `v*` tag publishes its section as a GitHub Release.
- Quota report: Antigravity and other raster icons render (`<image>` with a base64 png/jpeg/webp data URL, signature-checked, rebuilt).
- project-docs: recall injected by memory tools (claude-mem, auto-memory) is history-tier; `docs/` wins on a conflict.

### Fixed
- Quota report: one pool data model (`quota_pool.py`); transcripts load once per run, warm run ~35 % faster, same output.
- Tools decide "worker brief" by the hooks' rule, so a prompt that only starts with "Act as the" is no longer taken for a worker.

### Action needed
None.

## [0.1.5] - 2026-12-01

### Added
- project-docs checks run only in projects that opt in with an empty `docs/.project-docs`; elsewhere no tool runs and no file is written. The PM is offered the opt-in once per project.
- Pre-commit gate chains an existing `pre-commit` hook and runs it first; `git_hooks.py --uninstall` restores it.
- Keep-alive stops after a maximum number of idle wakes or failed sends; `tick.log` rotates.

### Fixed
- Worker role is set only by the plugin's own dispatch signals: agent id, delegated-thread id, or the exact brief header. Other prompts count as PM.
- A config dir counts as an account only if it holds `.claude.json`; claude-mem directories are not taken for accounts.
- Tool headers declare `requires-python >=3.11`, so `uv run` stops early on older Python.
- `quota_status` and pace print full account keys.
- Pre-commit gate runs its tools with the launcher's `uv`.
- Hostname redaction matches whole tokens only.

### Action needed
- Projects that already used project-docs drift checks: create an empty `docs/.project-docs` to keep them checked.

## [0.1.4] - 2026-12-01

### Added
- `worker.caps_k`: per-family worker context caps in thousand tokens, `{default, <family>}`. Replaces the four `worker.cap_*` keys.
- `"off"` for one entry of `context.bands_k` or `worker.caps_k` removes that band or cap reminder.
- `config.py set KEY VALUE --for DURATION | --until WHEN`: temporary override of any config key. The permanent value returns when it expires; pace prints one "override expired" line.
- T3 Code PM sessions self-queue `/compact` at the land and stop rules. `setup.py t3 yes|no` records the answer; `no` keeps asking the manager.
- Config keys `pace.check_s` (pace throttle) and `pace.stale_min` (stale age).
- A config entry may list `choices`. `report.default_range` must name a quota-report preset; `config.py show` lists any other value, and it is ignored.
- `setup` records a declined rules import. The setup nudge returns only when the shipped rules change, and says so.

### Fixed
- Context bands ignore `autoCompactWindow`: it is not read and does not clamp them. Bands are pacing reminders only.

### Action needed
- `worker.cap_*` keys are replaced by `worker.caps_k` (thousand tokens, per model family). Old keys are ignored, so re-set any custom cap in `worker.caps_k`.

## [0.1.3] - 2026-12-01

### Added
- Per-family PM context bands in thousand tokens: `context.bands_k` `{default, <family>}` with `[scope, land, stop]`. Measured defaults: default and opus 270/300/320, fable 280/330/350.
- Config keys: dict values merge per entry, so an override replaces only the entries it names. `config.py set|get|unset KEY.SUB` addresses one entry.
- Keys moved to config: `context.warn_k`, `routing.sprint`, `routing.research`, `fit.min_intervals`, `report.default_range`.
- Account policy override can expire: `config.py accounts NAME --policy X --until WHEN | --for DURATION`. An expired override is dropped and pace prints one line.
- project-docs offers its tidying check once per project, at first seeding.

### Fixed
- project-docs: the one-time adopt nudge reaches the model as additional context. Stop notices no longer use `systemMessage`, a Stop field Claude Code does not document.

### Action needed
- `context.band_*` keys are replaced by `context.bands_k`, which takes thousand tokens per family as `[scope, land, stop]`, not fractions of the auto-compact window. Old keys are ignored, so re-set any custom band in `context.bands_k`.

## [0.1.2] - not released

Never tagged and never set in the manifest: its changes ship in 0.1.3.

### Added
None.

### Fixed
None.

### Action needed
None.

## [0.1.1] - 2026-12-01

### Added
None.

### Fixed
- Tools run on Python 3.11: 3.12-only f-string syntax is removed from the quota report modules.
- Windows: tools set stdout and stderr to UTF-8 at import; pipes no longer default to the ANSI code page.
- Quota report uses the first headless browser that passes a probe page.
- Report render failures exit with the browser's code and stderr. A corrupt stamp fails instead of raising.

### Action needed
None.

## [0.1.0] - 2026-12-01

### Added
- Rules and the `setup` skill: merges the PM and worker rules into CLAUDE.md on request, after backing up CLAUDE.md and settings.json.
- delegation-orchestrator skill: quota pacing across several accounts.
- Quota sampler, status line, tabbed HTML quota report, keep-alive, launcher.
- project-docs and design-principles skills.
- Platforms: Windows and Linux verified; macOS selftests run in CI only.

### Fixed
None.

### Action needed
None.
