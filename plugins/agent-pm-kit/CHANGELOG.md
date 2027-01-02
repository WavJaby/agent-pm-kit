# Changelog

Versions match `plugins/agent-pm-kit/.claude-plugin/plugin.json`. Format: Keep a Changelog. `Action needed` lists what a user must do after updating; the session-start notice relays those items to the PM.

## [Unreleased]
### Added
- Routing and quota know Grok (T3's Grok Build provider): its dispatches are logged, its models are offered with the effort levels the plan lists (used only after a trial or a config change), and its weekly pool is read every 30 minutes when the `grok` command is installed.
- Grok workers started through T3 get the shared, worker and project rules, the brief's intake and the state note: `setup.mjs apply --platform grok --choice import`, then `setup.mjs hooks --platform grok`, which adds four entries to `~/.cursor/hooks.json`. Grok works as a worker only, not as the PM.
- `worker_run start --harness grok`: a Grok worker through the `grok` command, for use without T3 Code. Off until `worker.headless_harnesses` names `grok`.

### Fixed
- The check at the end of each PM reply reads only the new part of a Claude transcript instead of the whole file, which reaches hundreds of MB in long sessions.
- `context_usage.mjs --help` names every platform `--platform` takes.
- A headless worker no longer inherits the session id of a PM on another platform.

## [0.2.10] - 2027-01-01
### Action needed
- Nothing by hand.

### Added
- Docs check `orphan` also reports data files and folders in `evidence/` that no document names. `docs_state.mjs show` counts them, with the plans ready to archive, in one `backlog` line.
- `docs_graph.mjs around` shows the date written in each doc, section and data file name, and lists newer neighbours first. Without one it says `undated`; a file or commit date is never used.
- Rule: a measured number quoted from a doc comes with its date, after a look for a newer measurement.
- `/agent-pm-kit:setup` starts with a choice. First install: Recommended (one list and one yes; what reads credentials, uses the network, writes into another platform or runs in the background is ticked separately) or Advanced (every question). Rerun: keep the settings and ask only what is new, go through everything, or change named items.
- `setup.mjs answers` records every answer, a no included, and lists the questions still open. A question comes back only when its effect or consent text changes.

### Changed
- `docs_graph.mjs around req:<n>` prints the request's decisions ahead of its messages, newest first, so a cut output still shows them.
- `docs_state.mjs rec` lists the request's earlier decisions under a new one, with a reminder to tell the Manager which one it changes. It refuses nothing.
- Docs under `evidence/` need a `measured:` field with an ISO date: `docs_frontmatter.mjs` refuses an entry without one, and the docs check reports a new hand-written one. Existing docs stay silent until edited.
- The docs check at the end of a turn also reports new bad `kind` and `status` values.
- A rerun asks once about the quota job when no answer to its present text is recorded: the job was installed on some machines before that text named the sign-in token it reads.

### Fixed
- Nothing.

## [0.2.9] - 2026-12-31
### Action needed
- Nothing by hand.

### Added
- Nothing new.

### Fixed
- `route.mjs rank`, with quota to spare: a model whose time was only an estimate could win as "the fastest" over one that passes more often and costs less. Estimates no longer decide between models: the cheapest of them competes with the measured ones.
- `route.mjs`: the cost of a model that only Arena prices is put on the scale of the per-task benchmark, so it no longer looks cheaper than it is beside other models.

## [0.2.8] - 2026-12-31
### Action needed
- Nothing by hand.

### Added
- Nothing new.

### Fixed
- Claude: the hook that runs when you send a message read the whole transcript twice, so a long session (150 MB and more) waited seconds and could hit its 10 s limit. It now reads the current turn only.

## [0.2.7] - 2026-12-30
### Action needed
- Requests can carry a title for the Manager. Open ones have none: the PM of each project adds them with `docs_state.mjs rec` (`{"title": {"req:<n>": "..."}}`, several in one call), about 20 full-width characters in the reply language. Until then readers show the text.

### Added
- `docs_state.mjs rec` takes a `title` for a request beside its English `text`, and names each new or reworded request that has none.
- `docs_state.mjs show --json` gives `items`: every open request and every section with a state, with title, whole text, state, times, latest decision, section and message keys as fields. `--messages` adds the words of those messages. The finished lines in `groups` stay.

### Fixed
- macOS: setup could take one name of a hard-linked `CLAUDE.md` (several Claude config dirs) for another, ask again about sections already answered, and cut a moved section under one name only.

## [0.2.6] - 2026-12-30
### Action needed
- Nothing by hand.

### Added
- The cost block a PM gets with each worker report says where the time went: per stage and in total, with the part spent waiting for commands, and the slowest commands with how often they ran.
- A command that ran longer than `cost.slow_cmd_min` (10 minutes) adds a reminder to the block. `cost.slow_cmd_min_project` sets another limit for one project; the reminder prints the command for it.
- `references/slow-checks.md` of the delegation skill: what to do about a slow check, from fewer runs to a separate landing check and landing several finished branches as one batch. The rule on the definition of done allows a project to name two checks, one for the worker and one for the landing.

### Fixed
- Antigravity model calls get their real time. They were dated too early, by up to the length of the conversation, in the cost block and the quota report. The first report after the update takes longer: it reads all kept usage again.

## [0.2.5] - 2026-12-29
### Action needed
- Nothing by hand.

### Added
- Nothing.

### Fixed
- Sending a prompt no longer waits for a sweep of the project files for unextracted notes. The sweep runs at the end of the turn and the next prompt shows its result. Since 0.2.4 a large project outside git (16,304 files) waited about 12 s per prompt, and the project state, dispatch and quota notes of that prompt timed out.

## [0.2.4] - 2026-12-29
### Action needed
- Nothing by hand. Update before 2027-01-12, or the report prices Gemini 4 calls from that day too low until you do. The first report after the update takes longer: it reads all kept usage again.

### Added
- Each row of `hook-errors.log` names its project, and the session-start note tells the PM which one; issue reports leave it out.

### Changed
- Every worker report ends with a `Reusable:` line that names each script another task would need, or `none`, so the PM sees when the same script is written twice and can make it a project tool.
- The report prices Gemini 4 cache writes from 2027-01-12, when Google starts to charge them (1.25 x the input price). Antigravity records no cache-write count, so the uncached input of a call with 4,096 or more input tokens counts as written: at most about $0.0015 per call too high on Neon.

### Fixed
- The project-docs notices "no pre-commit hook is installed" and "files carry unextracted notes" reach the PM with the next prompt, once per session. On Antigravity they were dropped at the end of every turn and logged as hook errors. Workers no longer get the first one.

## [0.2.3] - 2026-12-29
### Action needed
- Nothing by hand. Sessions open during the update take the new rules and worker definitions after a restart.

### Added
- A project can have a limit of agents: its PMs and workers together (`worker.limit`, off by default), checked before each dispatch; the refusal names the running workers.
- The quota chart as an SVG: a download button in the report's timeline layout, and `quota_report.mjs --svg board|full` for other programs (size, light or dark, language, account). `board` is a small overview readable at 384 x 256. Page, download and command draw with the same code.
- Quota windows of any length: a plan whose long window is not 7 days (Codex Free: 30 days) or that has no 5-hour window is read, paced, routed and shown on the report by its own length. A change of plan starts a new series, so the weights of the earlier plan are kept and used again when it returns.

### Changed
- The report's quota charts join readings with a sloped, filled line instead of steps.
- Dispatch: one ranking call covers every platform and gives one pick; a worker started off that pick always carries its reason in the brief.
- The PM says when quota holds work back, also while quota is left but used too fast: which items wait, which account limits them, when work goes on and what you can do. With no open account it does what it can itself instead of only waiting.
- Two rules (when a PM uses a worker; editing tools or Bash for one file) are worded as additions to the platform's own instructions instead of overriding them. What they ask for is unchanged.
- Claude: native implementer, tester and researcher subagents keep their prompt cache for 1 hour instead of 5 minutes, so a wait for a build or test no longer makes them write their context again (Claude Code 2.1.248 or later). `CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL` still overrides it.
- Rules checked against the system text of Claude Code, Codex and Antigravity; one text still serves all three. Programs are stopped by PID or task id only, never by name. A refused request is neither repeated nor worked around; a transient error may be retried. The text an edit replaces must occur once (Antigravity replaces every match). Platform scratch and artifact directories are not used. Commits and landing are named as the user's standing request, a push is not; the context cap holds where a platform says otherwise.

### Fixed
- Antigravity workers no longer ask for approval file by file when they read files in WSL: the PM's brief names the command to read them with, and a project's own command form wins over the kit's default.
- Routing no longer ranks or picks a model whose family is missing from the platform's own model list, such as `gpt-6.2-sol` on Codex Free. A platform without a readable list stays unfiltered.
- The report's Advanced page names a plan's long window by its real length instead of always "7-day".
- Worktrees T3 Code made at a location set in its settings (current or former) are no longer reported as unlocked by the doctor and `worktree_set prune`.
- The T3 registration notice names the two files that keep paper sources out of T3's worktrees when a project's `docs/.agent` holds some and has no `t3.json`.
- Antigravity's used % no longer jumps back and forth: its readings step back inside one window, so the highest one since the last reset or refill counts. Its burn rate and forecast no longer vanish after such a step. On every platform a drop inside a window counts as a refill only above 7 points.

## [0.2.2] - 2026-12-27

### Added
- The quota report is a live page: open it once and it updates itself, quota and today's spend each minute, history each hour, both written by the sample job. Three layouts of the same figures (board, timeline, table; the page remembers the choice), light and dark, English and Traditional Chinese.
- An Advanced page answers from your own log: how much quota each model uses compared with another one, for the same spend and for a typical task; at which hours quota lasts longer; whether the plan's limits changed and when; which token types cost quota; how sure these estimates are. A question without enough data says what is missing.
- History over any range, spend per model, conversations with their share of the quota, and what each stage of a dispatch costs, over the ledgers of all your projects.
- The conversation list of the quota report shows what each session used of the 5-hour and 7-day quota in the chosen range, one line per account, sortable, with the largest as bars. A day counts at the limits in force that day. `Today` and `Yesterday` are ranges.
- Saved (banked) resets of Claude and Codex are shown beside the 7-day reset: how many, the first expiry, when to use one.
- The doctor's report carries what a bug usually needs: the last failure of each background job, settings that differ from the defaults, tool versions and the plugin version before the update, the newest hook errors and routing picks. Account names are replaced by numbers. The quota sampler check names the stored reason of a failure.
- An issue filed by the doctor is followed up: a later session start says once when the maintainer replied, asks for information, or closed it, and what to do. `doctor track-issue <URL>` follows one filed by hand. GitHub's public API is asked at most every 6 hours, in the background, and only while such an issue is open; text written on GitHub never enters the session.
- In the plugin's own repository, a session of a maintainer names new issues and new replies (needs `gh` with push permission).
- `dispatch_cost.mjs` covers Codex and Antigravity: their workers get turn 1, intake and stages from the platform's own records, and dispatches of their PMs are kept. What a platform does not record is named as a gap.

### Changed
- `quota_report.mjs` installs the page at `~/.agent-pm-kit/reports/quota/index.html`, makes sure its data is fresh and prints the path. `--refresh` recomputes everything.
- Antigravity usage is read from Antigravity's own conversation records, so it no longer needs T3 Code and covers calls T3 had no token counts for.
- Quota weights (% of the quota per $) are fitted on standard-rate $: the quota does not follow the higher long-prompt prices of Haiku (above 100k tokens) and Codex (above 272k). Their weights rise, their shares no longer depend on how long the prompts were. $ shown as cost stay list prices. After the update the transcripts are read once more in the background (measured: about 130 MB per second) and the weights are made again; until then Haiku and Codex shares are off.
- Gemini prices follow their date: Gemini 3.8 Flash costs twice as much from 2027-01-01.
- A project's tool skills (`.agents/skills/<name>/SKILL.md` with the `agent-pm-kit:tools` markers) get a current tool list and description by themselves, when a session's changes are saved and when a worktree set lands. A `SKILL.md` without the markers is never touched.
- A generated skill description stays within the 1,536 characters Claude shows, with every tool group named. A script the list generator does not recognise (such as a `.ps1`) keeps its line while the file exists.
- Agents put a script that other tasks would need into the project's tool skills, or name it when they hand back.
- Usage that was read once stays in the quota report after the platform deletes the conversation (Claude Code does after 30 days unless `cleanupPeriodDays` says otherwise). The kept counts are in `cache/quota-report/v3/kept/` under the state directory: that folder is no cache, keep it.

### Removed
- `quota_report`: `--lang`, `--since`, `--out`, `--ledger`, `--rate`, `--top`, `--window`, `--fetch-icons` (the page holds every range and follows the reply language). `quota_report_check.mjs` and the setting `report.default_range`, which belonged to the old page; a config file that still has the setting loads, with the key ignored.

### Fixed
- A worker started in a folder without a project no longer writes an intake error to the hook error log.
- A Claude CLI that is not signed in is reported as such by the quota sampler, with what to do, instead of `unexpected reply: no rate_limits windows`. The doctor names a missing sign-in as a possible cause when an account has no recent sample.
- When a kind's fallback model cannot be used on an account, the replacement model runs at the kind's own fallback effort, at most its cap in `route.trust`. It used to run at the cap, `max` as shipped, however simple the work.
- The descriptions in `agents/*.md` are quoted: older Claude CLIs (seen on 2.1.287) refused them in `claude plugin validate`.
- Codex and Antigravity PMs get their workers and quota in the state shown at session start and by `context_usage --state`, as Claude PMs do.
- Older Claude versions count at their own list price (Opus 5 and 4.8, Fable 5 and 5.1, Sonnet 5); they had their family's current price, which showed Opus 5 at half its cost.
- Quota report: `gpt-6.2-astra` and the Claude and GPT models used through Antigravity have a price, so their use counts. The notes name the real reading intervals.

### Action needed
- Only if a script or saved command of yours calls `quota_report.mjs` with one of the removed options, or `quota_report_check.mjs`: drop the option or the call. Everything else happens by itself.

## [0.2.1] - 2026-12-26

### Added
- Built command-line tools are supported and tested under Bun (1.4.3) as well as Node; hooks still run on Node.
- A PM that has made 4 edits over 2 or more source files by itself is told once, with the model and account to hand the rest to. `pace.own_edits` changes the limit or turns it off.

### Changed
- A PM hands decided changes to a worker without being asked, once they take 4 edits over 2 or more source files; below that, and for docs, landing and one-off scripts, it does the work itself.
- After a compaction the PM is told to load a skill again only when its text is no longer in context.

### Fixed
- With a long home path, rules that fit the start note were named by path instead of shown. Only rules that do not fit are named now, the largest first.
- The rule sync at session start could empty the kit's part of the Codex `AGENTS.override.md` when installed rule files were missing. It now leaves the file as it is until they are back. Setup deletes only rule files it manages.

### Removed
- Every check for old `0.1.x` layouts: `tools/migrate.mjs`, the doctor check `migrations`, the session-start notice, the write refusals and the conversion of the pre-commit shim of 0.1.17. Your agent handles what is left of them (see Action needed).

### Action needed
- Updating from `0.1.x` (signs: flat `~/.agent-pm-kit/rules/*.md`, `<!-- agent-pm-kit:begin -->` in `CLAUDE.md`, `setup.json` without `modules` or with flat rule names, private dirs or `HANDOFF.md` in public `docs/`, `docs/.agent/data/ledger.jsonl`, `scripts/.agent/`): clone `https://github.com/WavJaby/agent-pm-kit.git` (`--depth 1 --branch 0.1.x`) to a temp dir, run `uv run --no-project --quiet "<clone>/plugins/agent-pm-kit/tools/migrate.py" list [--project DIR]`, `plan` and `apply` the approved ids after declining `0.1.22_req_citations` and `0.1.33_req_record_retire` (they close unfinished requests a plan merely cites, and `apply ID` runs earlier non-declined migrations), then delete the temp clone.
- A pre-commit gate last installed by `0.1.17` or older (starts with `# project-docs:pre-commit-shim`, optionally with `pre-commit.project-docs-chained`) is no longer converted automatically: remove the old shim (and restore any chained hook), then run `git_hooks.mjs --init`.

## [0.2.0] - 2026-12-25

The whole plugin now runs on Node.js: no Python and no `uv`. Read "Action needed" before updating.

### Added
- Setup sorts the sections of your own global instruction files, on every account and platform: one you choose moves to `~/.agent-pm-kit/rules/` and loads everywhere. Nothing moves without your answer, every edited file is backed up first, and a session start says once when there are new or changed sections you have not answered for.
- Importing the rules for Codex also links the kit skills Codex can use (`delegation-orchestrator`, `design-principles`, `project-docs`) into `~/.agents/skills` and keeps the links on the installed version. Links already there are taken over; anything else under those names is reported and never replaced. Skip and remove take out only the links. The doctor warns when a link is missing or points elsewhere.
- Setup shows each Claude config dir's auto-compact window beside the PM's context bands.
- The stored quota weights follow a sudden change of a plan's limits, such as a provider doubling them for a while, usually within a day of normal use. `quota_fit` and `quota_status` name the factor and since when.
- `config.mjs accounts NAME ends YYYY-MM-DD` records the last day of an account's subscription. The listing and the PM's session start show it, and the day after it the sampler sets the account to policy `stop`, once.
- A worker that fails because the subscription ended, a payment is due or credit ran out puts its account on policy `stop` and tells the PM once, with the command that undoes it (Claude and Codex).
- The PM learns the cost of a worker when it ends or is cancelled: cost by stage (intake, edit, test, gate, wrap), the largest tool results and anomalies. The ledger `report` row keeps it as `cost`.

### Changed
- Every tool runs on Node 22 or newer. Each `<name>.py` is now `<name>.mjs`, run with `node`, with the same commands and output except as listed here. Setup, the doctor and the scheduled jobs no longer look for Python or `uv`. The one exception is the conversion of an old 0.1.x layout (see Action needed).
- Options take their full names only (`--pol` for `--policy` no longer works).
- Each hook event starts one Node process instead of up to nine; a Claude Code session start uses three and a subagent start two, because Claude Code limits the text of one process. A part that fails or hangs loses only its own output and leaves one row in the hook error log. Sessions already open keep working; Codex and Antigravity need no new setup.
- A session start takes about 2 s instead of 5, a context check about 0.3 s instead of 1.0-1.3 s, and the worker intake about half its former time. A prompt no longer waits for `quota_status`; the hook's used % can be up to half a point off that tool's.
- The quota report takes about 6 s when nothing changed and under 30 s after new readings; the first one after the update refits everything once. Past spend is scaled to a plan's current limits.
- `quota_report_check.mjs` renders every tab of a report in a headless browser and fails on a script error or a chart that is neither drawn nor explained; it no longer compares the figures with the usage log.
- The sample job cleans the quota cache once a day: parses of deleted transcripts, fits unused for 30 days, and the old `cache.bin`.
- The quota lines of the session start show each account's state, policy, room and early reset, and the Antigravity groups. `quota_status` says when Antigravity usage cannot be read because Node is older than 22.13.
- The Codex plan is read from Codex itself; a `plan` in `accounts.json` still wins. Codex cost weights are kept apart from a Claude plan of the same name.
- `config.mjs` and `schedule.mjs`: `--until` and `--reset-at` take `HH:MM`, `YYYY-MM-DD` or `YYYY-MM-DDTHH:MM[:SS]` with an optional `Z` or `+-hh:mm`; compact dates (`20261202`) and week dates are refused.
- `export_usage.mjs` is one self-contained file: pipe it to another machine over ssh (`--help` prints the command); that machine needs Node 22 or newer. `--since` accepts a datetime with a zone; without one it is local time.
- `docs_state.mjs show --clean` requires `--session <id>` and finds the session's unrecorded manager messages itself. A check it cannot make exits 1 with the reason instead of passing.
- The language parsers for hidden notes (Python, Java, Rust, C, JavaScript) are WebAssembly grammars shipped with the plugin (about 6 MB more per release).
- Moving the notes of a whole file keeps a note whose symbol the new file lacks under its old key and reports it; it used to be deleted. Hidden notes shown at one tool call are capped at 8,500 characters (was 9,500).
- `tool_inventory.mjs` also lists JavaScript and TypeScript tools: a file that parses its arguments and is run directly. `--check`, and so the pre-commit gate for staged files, asks them for a purpose line and `Default:` in their first comment (project-docs `references/tools.md`).
- `paper.mjs figures` uses `pdftotext` and `pdftoppm` from PATH in place of PyMuPDF, and prints a `uv` command where one is missing. `fetch` refuses an archive with links, devices, absolute paths or `..` before it writes anything, and a failed `--force` keeps the existing source. An old-style arXiv id (`hep-th/9901001`) is stored as `hep-th_9901001`.
- `docs_data` and `docs_links affirm` treat the project's own docs (an own-docs root in `.external-roots`) as read-only, as `docs_move` and `docs_frontmatter` do. `docs_links affirm` no longer refuses over uncommitted changes in files the document does not cite.
- `docs_split` points a link to a section's anchor (`](big.md#S1)`) at that section's file and keeps the anchor. `docs_readme` writes an empty listing for a directory with nothing left to list, and `docs_drift` reports a row left there. A link that leaves `docs/` and re-enters it (`../docs/x.md`) resolves. An unknown `docs_drift --only` check exits 2.
- `docs_graph around req:<n>` alone lists the code its sections cite. The outline of an unknown symbol lists overloads with varargs and members of generic types.
- Every step of `setup.mjs` that fails while writing puts all files of that step back. `memory off --platform codex` leaves a `config.toml` it cannot edit safely unchanged and says so.
- `personal.mjs check` and `sync` name an entry they cannot read, and accept a file with a byte order mark.
- `dispatch_cost.mjs --json` adds routing kind, candidate and outcome; `--id` still works from the stored cost once the transcript is gone.

### Removed
- Support for 0.1.x layouts, including the flat rules folder `~/.agent-pm-kit/rules`, and with it the migration runner `tools/migrate.py`, its session-start notice and the decline. On an old layout, session start, setup, personal sync and import, and ledger writes refuse and print one command; reads keep working, and the doctor warns.
- project-docs `docs_index.py` with `docs/.agent/.index.json`, the `docs_drift` checks `stale-symbol` and `index-vs-file` and the options `--symbol-limit` and `--source-root`. A bare backticked name without a path is no longer checked; `docs_links check` judges path citations. Each project's drift baseline is re-seeded once.
- `quota_fit`: the modes `--by-hour`, `--tz`, `--variants`, `--lsq` and `--backfill`. `quota_report`: `--series-window`. `quota_report_check`: `--lang` and `--no-browser`. All quota tools: `--no-cache`. `route`: `--state`.
- `docs_state show --messages` and `project-state.mjs pending`: `show --clean --session <id>` covers both.
- `--selftest` of the setup, personal, accounts, lease and export tools, `project-docs/tools/selftest.py`, and the doctor checks that ran them.
- `notes.py migrate-store` and the check for dotted-key note digests.
- The setup playbooks for HANDOFF retirement, personal memory migration and platform memory retirement. What `migration: incremental` still needs is now `project-docs/references/incremental-migration.md`.

### Fixed
- The time-of-day cost trend of the quota report could show a false spike where only one clock hour had data nearby. It now leaves a gap there.
- `git_hooks --uninstall` joined two lines of the pre-commit hook when another tool had appended text after a gate block that `--init` had put in a new file or below a last line without a newline; the hook then no longer ran.
- `git_hooks --init` in a project that is no git checkout, or one git cannot read, made a `.git/hooks` directory and then refused; it now refuses first and writes nothing.
- A tooltip of the quota report shows its text as text; markup in a conversation title could run as a script in the opened report.
- `notes stale` no longer stops with an error at a note that has no text.
- Two sessions changing skill config at the same moment could lose one of the changes; writes now take a lock.
- A worker that T3 reported as finished could stay listed as running and block a new dispatch of its task; workers that end together are now all recorded.
- Two tools writing the routing log at the same moment could lose a row.
- `export_usage.mjs --since` read month 13 as January of the next year; it is refused now.
- `own-rules scan` of the setup tool names the right rule when two kit rules share a heading.
- `docs_state show` no longer crashes when a WSL share does not answer (WinError 64).
- The doctor said `rules link lost` when a release had added a core rule; it now names the rule that setup has yet to install.
- Setup replaced a symlinked `settings.json` (kept in a dotfiles repository, for example) with a plain file; it now writes through the link.
- `setup.mjs restore` of a files backup keeps hard links, and `~~~` code fences are recognised when an instruction file is split into sections.

### Action needed
- In your own scripts, notes, project instructions and permission rules, replace every kit tool name `<name>.py` with `<name>.mjs` and call it with `node` instead of `uv run`; remove the options listed under "Removed". Jobs already installed keep running; no reinstall.
- Run `/agent-pm-kit:setup` once: step 5 adds the allow rule for `tools/config.mjs` (without it auto mode may stop the PM's config changes; the two `tools/config.py` rules in your settings.json can go), the own-rules step sorts your global instruction files, and the Codex step links the kit skills if `~/.agents/skills` lacks them.
- In each project with the pre-commit gate, run `git_hooks.mjs --init` once; the PM's Stop check prints the command. Until then the installed gate keeps working and is reported as out of date. The gate now also refuses a commit that adds or changes a JavaScript or TypeScript command-line tool without a purpose line and `Default:` in its first comment; `tool_inventory.mjs --check` lists what is missing.
- Updating from `0.1.x`: see the `0.1.x` item of 0.2.1 above; the automatic check of 0.2.0 is gone.
- Delete a leftover `docs/.agent/.index.json`. A `personal-memory` rule you chose to keep in your own version still names `personal.py`: change it there too.

## [0.1.38] - 2026-12-25

### Added
- When the last scheduled quota fit failed, the `fits.json` line of `route.py rank` names the time and the reason. `quota_status.py` prints the same line, and the pace note shows it to the PM until a fit succeeds. Without the `sample` job nothing new appears.

### Fixed
- The quota fit that the `sample` job starts every `fit.refresh_h` hours failed with `No module named 'numpy'` when the job's Python lacked numpy, so `fits.json` stopped updating and routing priced work on old weights. The fit now starts through uv, which supplies numpy. Its time limit is 480 s (was 300 s), because the first run may download numpy.

### Action needed
None.

## [0.1.37] - 2026-12-25

### Added
None.

### Fixed
- Moving all notes of a renamed source file (`notes.py move`, `renames --accept`, or an `@@move` marker) deleted the notes of functions the new file no longer has, and overwrote a note already written there. Such notes now stay in the old `.note` file, and the command prints each as `kept` with the reason and the file it is in.
- `docs_state.py rec` and `notes.py move --stdin` read their input as UTF-8. On a Windows host with another code page, Chinese or accented text was stored garbled.
- Two sessions taking the same free or expired lease at the same moment could both be told they hold it. One of them now gets the other's name and exit code 1. Releasing an expired lease no longer removes one that another session takes at that moment.

### Action needed
None.

## [0.1.36] - 2026-12-25

### Added
- Setup and INSTALL say, before you agree to the `sample` job, that it reads each Claude config dir's OAuth token from `.credentials.json` and sends it to `api.anthropic.com/api/oauth/usage`, at most once an hour per account, to read banked resets; the token is never stored, logged or refreshed, and nothing is redeemed.
- INSTALL lists the rule modules `code-search-auto`, `code-search-builtin` and `web-research`, and the Codex and Antigravity hooks setup can install.

### Fixed
- A banked reset redeemed on Claude refills the 7 d window without moving its reset time, and burn rates were measured across the drop (`quota_status` printed `r7 -3.63 %/h`). Rates, %/$ fit intervals, the 7 d / 5 h ratio, live estimates and the running cost of open dispatches now start at the refill, for the 5 h window too; right after one, a rate shows `-` until enough time has passed.
- `route.py rank` counted a Fable task's cost against Fable's own weekly cap in whole-week units, half its real size. Room is now computed per window in that window's units, with only open Fable dispatches as the cap's running cost, and the tighter window decides room and closing.
- A `stop` policy without an end is ended at its even rate only by the usage sampler; `route.py` and `quota_status` no longer end it on their own at read time with other inputs.
- `quota_status.py --help` now says that it updates the transcript cache; it claimed to be read-only.
- INSTALL's uninstall steps removed the whole `.git/hooks/pre-commit`, which other tools share, and left the Codex and Antigravity hooks calling a deleted launcher. They now run `git_hooks.py --uninstall` per project and `setup.py hooks --platform codex|antigravity --remove` while the plugin is installed, and warn that deleting `~/.agent-pm-kit` deletes your personal memory.
- INSTALL and the setup skill now name the right place for the reply language (`~/.agent-pm-kit/options.json`, set with `setup.py language <tag>`), worker worktrees (`<main checkout>/.worktrees/<id>`), the ignore line of `docs/.agent` (`.git/info/exclude`) and the linked rules (`~/.agent-pm-kit/rules/shared/`).
- The README support matrix covers Codex and Antigravity as PM in T3 Code, and marks what is only partly supported.
- The design-principles and delegation-orchestrator skills point to the rules instead of a CLAUDE.md that does not hold them; the Claude Code binding names how to read a headless worker's context size.
- The docs check after a turn skipped every directory named `src`, so a broken link or a new section under `docs/.agent/reference/src/` was never reported; it now covers them and skips only paper sources (`papers/*/source/`). An edit of `.agents/AGENTS.md` or `.agents/rules/*.md` now triggers the check too.
- A docs check that failed to run said nothing. It now gives one notice with the error, logs it once, and runs again after the next document change; on a timeout the whole process tree is ended, so Windows keeps no orphan.
- `setup.py own-rules scan` of an installed plugin never marked another platform's tool names: it read them from TypeScript sources a release does not carry. The names now live in one data file, `lib/platform/tools.json`, that the hooks and setup both load; a missing table is an error, no longer "no names".
- Two processes writing `setup.json` at once (a setup step and the `sync` a session start runs) could drop each other's record: every update now reads and writes under one lock.
- The Stop gate's list of already blocked message keys (`project-state-blocked.json`) is updated under a lock, so parallel sessions no longer lose keys and block twice, and drops sessions whose last block is over 30 days old. The file has a new shape: a session open across the update may be blocked once more for a message it was already blocked on.
- Setup no longer adds an entry to the `config/rules.json` of T3 Code's Antigravity instances: T3 links each instance's `config/rules` to `~/.gemini/config/rules` itself, so the entry named the same rules a second time. Session start and doctor stop reporting a missing entry; `setup.py compare --platform antigravity` has no `t3` rows.
- Migration `0.1.36_t3_rules_entry` (global) takes out the entries setup added, after a backup: entries you wrote stay, and a file setup created is deleted when nothing else is in it. Until it has run, `setup.py remove --platform antigravity` refuses, so no entry is left behind without a record.

### Action needed
None.

## [0.1.35] - 2026-12-25

### Added
- Quota readings carry each account's banked resets (`banked`: expiry times, `banked_at`: read time). Codex: from its rate-limit reply. Claude: the CLI does not expose them, so the sampler reads the account's OAuth token from `<config dir>/.credentials.json` and calls `api.anthropic.com/api/oauth/usage`, at most once an hour per account; the token is never stored, logged or refreshed, nothing is redeemed, and a failed read (HTTP 429 is common) keeps the last good value.
- Banked resets set the early 7 d reset: `quota_status`, `route`, the quota report and `config.py accounts` derive each Claude and Codex account's `reset_at` (when to redeem the next bank) from the banked resets on its newest reading, so the week paces toward it without `--reset-at`. Codex redeems at the first bank expiring before its 7 d reset; Claude counts every bank expiring before the reset, and one expiring after it when using it now gains more than keeping it, and sets the redeem time at the pace that uses them all and ends at 0 at the reset, capped at every 5 h window full. The `quota_status` line adds `bank <n> redeem <when> (expires <when>)` (`redeem now` once 7 d use is full) and `(provider <when>)` beside the 7 d reset in force. A bank redeemed since the last bank read is no longer counted. `--reset-at` is now only an override.
- New worktree sets check their `docs/.agent` member out without paper e-prints (`papers/*/source/`): a large corpus's set takes a tenth of the disk and time (2.8 GB -> 0.3 GB, 21 s -> 2.4 s measured). `paper.py` and `docs_move.py` check a paper's source out on their first call; `worktree_set commit` stages sources fetched or edited in the set. Existing sets and T3-made sets stay full. In a set, a grep over `papers/` finds no source: search sources in the main checkout, or run `paper.py outline <paper>` first.

### Fixed
- `worktree_set create` (and `worker_run`, the Claude `WorktreeCreate` hook) put new sets under the home dir (`~/.agent-pm-kit/worktrees/<project>/<id>`), which filled the home drive; a set now goes to `<main checkout>/.worktrees/<id>`, from any dir of the project (sets never nest), and `create` adds `/.worktrees/` to the clone's `info/exclude` when git does not ignore it yet. The `worker.headless_root` setting is gone. Sets already elsewhere stay where they are; `commit`, `land`, `remove`, `prune` and doctor's inventory still take them.
- `worktree_set remove` let `git worktree remove` follow an untracked junction on Windows: one into the set failed the removal half-way, one out of it emptied its target. It now unlinks every untracked symlink and junction in the set (the link only) before git deletes anything.

### Action needed
- A `worker.headless_root` value in `~/.agent-pm-kit/delegation-orchestrator/config.json` is now ignored: delete it. Existing sets under `~/.agent-pm-kit/worktrees` are not moved; remove them with `worktree_set remove` once landed.

## [0.1.34] - 2026-12-23

### Added
- Dispatch hook warning: a brief whose `Nodes:` line names no `path#Symbol` or `doc#Section` gets a line pointing at `docs_graph.py around <item>` (intake can only expand whole docs and files in file order without one); delegation-orchestrator §4 Line 3 asks for at least one such id.
- TypeScript language backend (`_lang_ts.py`, `TsBackend` for `.ts`/`.mts`/`.cts` and `TsxBackend` for `.tsx` via `tree-sitter-typescript>=0.23`, registered in `_lang.py#_LANGUAGES` and `lib/paths.ts#SOURCE_SUFFIXES`): subclasses `JsBackend` (`_lang_js.py`) to key `interface`, `type` alias, `enum`, `namespace`/`module`, `abstract` class members, overload signatures (implementation keyed once), and `.d.ts` ambient declarations for `path#Symbol` citations, hidden notes, and `docs_graph.py around` symbol spans.
- `dispatch_cost.py --id` anomalies for wasted worker reads: `re-read <path> xN` (the same file + offset/limit read again in a later response with no write to it between; threshold `cost.reread_n`, default 1) and `whole read where span given <path> xN` (a whole Read of a file the brief's `Nodes:` line names a `#` id in).

### Fixed
- `dispatch_cost.py` counted a tool_use block once per transcript record logging it: Claude logs the same block (same id) more than once, which inflated calls, `whole read` counts and `top`. Deduped by tool_use id.
- `worker_run` Codex and Antigravity workers inherited the PM's environment, so a Codex worker started from a T3 PM logged the PM's `T3CODE_THREAD_ID` as its `thread` in `session-acct.jsonl` (quota and dispatch-cost tools then read it as the PM's session). Every harness env now comes from one builder (`worker-harness.ts#workerEnv`): drops `T3CODE_*` and any inherited `AGENT_PM_KIT_WORKER`, sets `AGENT_PM_KIT_WORKER` to the run id; claude-code keeps its own strip list.
- Project root from a cwd inside a linked worktree of the `docs/.agent` repo placed outside a `docs/.agent` path (e.g. a worktree set's docs member at `<proj>/.worktrees/<x>-docs`): the hooks took the corpus checkout `<proj>/docs/.agent` as the project, so `project-state` reported no project state and asked the init question; `_project.project_root` raised ValueError there. Both now resolve the project owning that corpus.
- A native `Agent` call to a lookup agent (`Explore`, `web-fetch`, `claude-code-guide`, ...) wrote a dispatch row with role implementer (no `Role:` line), so its completion showed as an implementer hand-back without a commit in `docs_state.py show` and blocked `show --clean --session`. A prompt without a `Role:` line whose `subagent_type` is outside `agent-pm-kit:` is now ordinary tool use (`dispatch-log.ts#lookupCall`): no ledger row, routing row or reminder. Rows written before this still show; clear each with `rec {"resolve": {"<id>": "<reason>"}}`.

### Removed
- Per-quality benchmark prior weight (`route_pick.N0`, good 24 / fair 10 / poor 3): the pass-rate pick always used `N0_PRIOR` = 3, and the good/fair weights rested on an assumed transfer SD, never measured. `route_pick.prior` now returns `(z, label)`; `_prior_detail` and its unused effort flag and raw scores are gone.

### Action needed
None.

## [0.1.33] - 2026-12-22

### Added
- Weekly routing refresh job (`tools/schedule.py install --job weekly`, opt-in at setup step 7): `route.py refresh` re-reads `agy models` when agy is installed and refreshes the benchmark download when one exists (its BenchLM choice kept). `route.py notice` feeds the PM session note: a newly offered model once, and a reminder once per stale period while the job is not installed (threshold = the job's interval).
- Worker state-note mirror hook (`hooks/state-note.mjs`, `lib/state-note.ts`): pure-Node hook (10 s timeout, zero stdout, worker role only) that atomically mirrors `<cwd>/.tmp/<task>/state.md` to `stateNotePath(project, task)` when bytes differ, refusing to overwrite a non-empty central file with a 0-byte local file (logs via `hookError`) and ignoring `pm` or invalid task tokens. Wired on `PostToolUse` (`Edit|Write|MultiEdit`, Codex `apply_patch`, Antigravity `edit_file|write_file`), `Stop`, `SubagentStop` (`agent-pm-kit:.*`, reading `agent_transcript_path`), and `worker_run` finalize.
- Worker intake hook (`hooks/intake.mjs`, `lib/intake.ts`): runs `docs_graph.py around --best-effort <ids...>` once per worker brief `Nodes:` line and injects packed output within `NOTE_MAX` (overflow written to `<cwd>/.tmp/<task>/intake.txt` with a one-line footer), idempotently ensures `/.tmp/` in `<git-common-dir>/info/exclude`, and seeds `<cwd>/.tmp/<task>/state.md` from the central state note when present. Wired for Antigravity and Codex `SessionStart(startup)`, Claude `UserPromptSubmit` (first prompt only), Claude native `Agent` `SubagentStart` (matching the single unclaimed `Agent` `tool_use` in the parent transcript's latest matching batch, or emitting a one-line manual-intake instruction on ambiguity), and `worker_run`'s Codex brief prefix.
- Antigravity PM dispatch and Stop hooks: `antigravity.ts#readEvent` unwraps `call_mcp_tool` and `mcp_t3-code_tool_call` arguments so `dispatch-log` records `delegate_task`, `task_cancel`, and consult rows for both direct and wrapped T3 tool calls; `dispatch-log` reads Antigravity string tool results (plain JSON or stringified MCP wrappers) and ignores unrelated multiplexed `call_mcp_tool` calls; Stop gates (`project-state`, `lang-check`, `last-stop`) emit `{"decision":"continue"}` once and stay silent when `continuationActive` is true.
- Antigravity hidden notes: `antigravity.ts#readEvent` reports touched paths for `read_file`, `edit_file`, `write_file` (`args.Path`, normalized) and literal `run_command` reads (`args.CommandLine` via `shell-reads.ts`) on `PostToolUse`, delivering file notes via `overwriteResult` (original tool result + note) without changing `notes-context-core.ts`.
- Antigravity PM messages: `antigravity-transcript.ts` implements `managerMessages`, `automatedNotices` (agent-sent T3 sender lines), `promptMessage`, `completions`, `toolUseTime`, and `compactState`; `lib/transcripts.mjs`, `_transcripts.py#scan`, and `project-state.mjs pending` detect Claude/Codex/Antigravity transcript formats by record keys, and `_transcripts.py#session_transcripts` resolves Antigravity brain transcripts so `docs_state.py rec` writes ledger `msg` rows for Antigravity PM sessions.
- Antigravity worker hooks and context usage: `context_usage.py --platform antigravity` reads brain transcripts (`transcript_full.jsonl` under T3 Code instances and `~/.gemini/antigravity-cli/brain/`) for single-session reports, `--active`, `--state` (parent band via the `default` row), `--json` and `--extend`; `pace.ts` passes `--platform antigravity` for worker wrap-up and PM pacing; Antigravity SessionStart delivers worker role-rules and session-note (with the `default` cap row) and PM `pluginRootLine`.
- Antigravity hooks: `setup.py hooks --platform antigravity [--remove]` writes the `agent-pm-kit` key (SessionStart, PreInvocation, PreToolUse, PostToolUse, Stop -> `node "<state>/launch.mjs" hook <Event> --platform antigravity`, foreign keys untouched) into `~/.gemini/config/hooks.json` and every T3 Code Antigravity instance's `config/hooks.json`, recording them in `setup.json`; bootstrap nudges when a new T3 instance lacks the hooks, and doctor row `hooks-antigravity` checks each home.
- Migration `0.1.33_req_record_retire` (project): appends a ledger `close` row (`migrated: cited as (req:<n>) in <doc>`) for every open request previously closed only by a parenthesized `(req:<n>)` line in a live or archived doc, so retiring doc-citation closure reopens nothing.

### Changed
- Worker intake (`docs_graph.py#symbol_intake`) gives `read:` lines for a whole doc (its id'd sections, or its `##` sections when none), a whole code file (one `read: Read <path>` when it fits SYMBOL_READ_MAX lines, else its top-level spans) and a request (the sections citing it and the code they cite); one SYMBOL_READ_MAX-line budget per node, no citation resolution added.
- Claude hidden notes for shell reads: PostToolUse on `Bash` and `PowerShell` (`hooks/hooks.json` notes-context matcher `Read|Bash|PowerShell`) surfaces the notes of files named by a literal `cat`, `sed -n N[,M]p`, `rg` or `Get-Content` (`lib/platform/shell-reads.ts#shellFiles`, `lib/platform/claude.ts#toolPaths`). `&&` chains read each piece; any other operator, a `cd`-like verb or a redirect reads nothing. Codex and Antigravity shell reads take the same `&&` rule.
>- Offered models come from the platforms' own lists: T3 Code's provider caches (`~/.t3/caches/<provider>.json`, Claude included) first, else Codex `models_cache.json` and `agy models` (re-read by `route.py rank`/`offer` when older than 1 h, a failing agy retried once per hour). The hand-written Gemini/GPT codename table is gone: a family is derived from the id, so new models such as `gemini-helium` are offered without a plugin update.
- Antigravity worker session note (`lib/platform/antigravity.ts#workerNoteLines`, `Platform.workerNoteLines`, `lib/session-note.ts#workerNote`) adds a WSL line after the sandbox reminder instructing workers to run WSL commands and read WSL files via `wsl.exe -d <distro> -e ...` with the sandbox-exit request rather than the file-read tool on `\\wsl.localhost\` paths (absent on Codex and Claude).
- Worker intake hook (`lib/intake.ts#intakeBlock`) appends a trailing `More nodes: <uv run ... docs_graph.py> around --best-effort <id...>` line (via the shared command helper) counted inside the `NOTE_MAX` budget.
- Retired worker `intakeLine`, brief `State note:` path, and Codex `state-notes` writable root: deleted `lib/session-note.ts#intakeLine`, retired the brief's `State note:` line and Antigravity state-note exception in `delegation-orchestrator` (`SKILL.md`, `references/{antigravity,antigravity-pm,codex,claude-code,t3}.md`), updated `rules/worker/worker.md`, `rules/shared/execution.md`, and `lib/pace.ts#wrapNote` to use hook-delivered intake and `.tmp/<Task>/state.md`, and removed `state-notes` from `setup.py#WRITABLE_ROOTS` and `skills/setup/SKILL.md` (previously setup-recorded `state-notes` entries in Codex `config.toml` are removed automatically on the next `setup.py apply --platform codex`).
- Worker session note (`lib/session-note.ts#workerNote`) adds a one-line sandbox-exit reminder on sandboxed platforms (`Platform.sandboxed`: `antigravity`, `codex`; not `claude`) naming out-of-worktree commands (intake, `uv`, `git`) and pointing at rules section Reach.
- Antigravity worker briefs carry no paste: T3 and headless (`worker_run`) Antigravity workers get their note and worker rules from the hooks setup installs; `session-note.mjs --worker-note`, `WORKER_PLATFORMS`, `CLI_MODES["session-note.mjs"]`, and `worker_run`'s Antigravity note prefix are removed (headless `codex` keeps its brief prefix).
- Retired doc-citation closure of requests (req:380): removed `REQ_RECORD` and its closure path in `docs_graph.py`. Bare `req:<n>` and parenthesized `(req:<n>)` citations in docs are both reference edges only; only ledger rows (`close`, fold, split, or a landed commit) or an archived `at` doc close a request. Updated `docs_state.py` help, `_project.py`, and `delegation-orchestrator` §7.

### Fixed
- Antigravity SessionStart rows in `session-acct.jsonl` record the session model's quota group (`Gemini Models` / `Claude and GPT models`, `(no group)` for an unknown model) and the config dir `config`, not Claude's login (`lib/session-acct.ts` via `Platform.sessionAccount`).
- `quota_lib.codex_usage` / `load_usage` worker classification: Codex `guardian_review` sessions (`thread_source == "guardian_review"`) and sessions under `agent-pm-kit-tmp-*` probe directories (by `cwd` path component in `quota_parse_codex` / project segment in `load_usage`) are now classified under their own scopes (`guardian`, `probe`) with `child=False` and `delegated=False`, excluding them from worker counts (`quota_lib.is_worker_session`, `quota_fit`, `quota_pool`, `quota_report`) while keeping all usage records intact for totals.
- PM session-start note (`lib/session-note.ts`, every platform) now prints a compact `Kit tools:` block with runnable command prefixes (`node "<abs>"` for `.mjs`, `uv run --no-project --quiet "<abs>"` for `.py`, resolved via `lib/paths.ts#pluginTools`) for the kit tools named in PM and shared rules (`worktree_set`, `project_rules`, `personal.py`, `config.py`, `docs_state.py`, `docs_graph.py`, `docs_drift.py`, `docs_move.py`, `route.py`, `quota_status.py`, `context_usage.py`), so PM sessions on platforms without loaded skills do not have to guess script extensions or paths.
- Antigravity T3 worker-completion wakes (`antigravity-transcript.ts`): `unwrapT3` now strips Antigravity's trailing `<ADDITIONAL_METADATA>` block after `</USER_REQUEST>`, and `automatedNotices` classifies parsed T3 completion relays (via `claude-transcript.ts#relayCompletion`) alongside agent-sender notices so completion wakes feed `automatedNotices` and `completions` and are never returned by `managerMessages`.
- Per-platform session id env resolution (`CLAUDE_CODE_SESSION_ID`, `CODEX_THREAD_ID`, `ANTIGRAVITY_CONVERSATION_ID`): `lib/platform/index.ts#SESSION_ENVS` / `ownSession` and `_project.py#SESSION_ENVS` / `own_session` share one ordered list (checked by `tests/test_parity.py`) so `docs_state.py rec` and `worker_run` stamp full session ids on Antigravity and Codex PM sessions instead of falling back to the 8-char prefix (`SEAT_UNKNOWN` names the list).
- Hook messages emitted to the PM (`project-state.ts`, `dispatch-log.ts`, `config.ts`) now print full runnable `uv run --no-project --quiet "<abs path>/<tool>.py" ...` commands resolved via `lib/paths.ts#pluginTools` instead of bare script names, so PM sessions on Antigravity and Codex can run `docs_state.py`, `context_usage.py`, `route.py`, `docs_graph.py`, and `config.py` directly without guessing paths or invoking plain `python`.
- `docs_state.py landing_routes` + `route_log.py close_landed`: a landed commit now closes only the sole handed-back, non-running, one-dispatch implementer attempt on that item; still-running attempts (no `report` row or a running continuation) are skipped silently, and multiple open handed-back tasks on the same item stay open with `! <task> routing:` record instructions instead of closing all of them.
- `docs_state.py plan_candidates` (and drift `plan-closed`, req:381): a live plan doc is no longer listed as an archive candidate while it or any descendant (graph `parent` descendants, and for a `README.md` every live doc in its directory subtree) has an open/review item, an open request anchored at it (`at`), or a running dispatch.

### Action needed
- Projects with requests closed only by `(req:<n>)` doc lines: run `migrate.py apply 0.1.33_req_record_retire` when session start offers it so those requests stay closed.

## [0.1.32] - 2026-12-18

### Added
- Migration `0.1.32_memory_retire` (guided, corpus): a project's `docs/.agent/memory/` and `archive/memory/` move to `archive/legacy/memory/` as-is, each entry first homed (module decision line, private rule, hidden note, personal store) by the playbook `skills/setup/references/memory-retire.md` with the manager's approval; a `docs_readme.py --write` step refreshes the indexes.

### Changed
- The `memory/` kind is retired: project-docs "Where a fact goes" is the one fact-home table (row 0 personal store, row 4 private project rules, row 8 the request's decision record); the `durable-decision` kind, the `memory-scope` drift check and the `candidates` memory lines are gone; `references/memory.md` is now `references/retraction.md`; decision-gate, personal-memory and delegation-orchestrator point at the table and at the requests' decision records (`docs_graph.py around req:<n>`); `personal.py migrate` writes the `project` home to `report/R<n>.md`.
- Claude native worktrees (`--worktree`, a subagent with `isolation: worktree`, `EnterWorktree`) are made by the plugin's `WorktreeCreate` hook (`hooks/worktree.mjs create` -> `worktree_set create <name>`): a worktree set with the private repos as members and the `.worktreeinclude` files copied; a session's `WorktreeRemove` commits the set and keeps it (exit 2), so only `worktree_set remove` removes one; Claude fires no `WorktreeRemove` for a subagent's worktree
- `setup.py memory off --platform codex` writes the three memory keys into each Codex home's global `config.toml` (per machine, every project); it no longer writes the project `.codex/config.toml` or a `[projects.'<root>'] trust_level` entry, and status, doctor notice and `lib/memory.ts` judge the global keys. Migration `0.1.31_codex_memory_global` removes the project files setup wrote earlier and forgets the trust-entry record (the entries stay in config.toml).
- Antigravity memory rule names both native mechanisms, Knowledge Items and `memory_write` / `MEMORY.md`; the migration rewrites the rule file setup wrote earlier.
- `worker_run` makes and commits a worktree set (`worktree_set create` / `commit`): a worker in a project with private repos (`docs/.agent`, `.agents`, `.claude`) gets each as a nested member worktree; the result keeps `commit` = code hash and gains `commits` {member path: hash}; `create` copies the ignored files `.worktreeinclude` lists
- One brief-header parser per language: `lib/brief.ts` (TS) and `quota_lib` (Python) read `Role:`, `Task:`, `Kind:`, `Effort:` as whole-line values (role from the five worker roles); `dispatch-log`, `pace`, `worker-caps`, `sticky`, `dispatch_cost` and `route_log` use them and their own regexes are gone. Behaviour change: the pace cap hook no longer reads prose such as "Role: researcher and more" as a role (it counted as researcher: no cap), and `dispatch_cost` no longer reports such a line as a role
- Rule roles: a designer hands back a concept table (each concept added or retired; for an added one, the existing mechanism that could carry it)
- Rule decision-gate (shared): anything illogical, odd, against a rule or unexplained, in scope or not, is raised for discussion instead of forced through (replaces "report out-of-scope findings at the end")
- Rule decision-gate (PM): a design or proposal is gated by Decision gate 3-5 on its concept table before it reaches the manager
- Rules: one home each for duplicated text -- background-job waiting (shared `execution.md` Processes; `pm/execution.md` and `worker/execution.md` Processes removed), the re-check of recalled claims (PM `decision-gate.md`; personal-memory and project-docs cite it), the known `path#Symbol` intake line (shared `execution.md`, Reading code; dropped from both code-search modules); delegation-orchestrator §10 hook-reaction list reduced to "follow a sticky-note header's text"
- Rule git (shared): never bare `git stash` / `git stash pop` (the stash stack is shared by every worktree); set work aside with a WIP commit
- Worker start note: one `workerNote` assembles it for every route (SessionStart, SubagentStart, Antigravity paste, worker_run prefix); the paste and worker_run note now put the rules after the docs/caps/intake lines under a `Worker rules:` header, as the Claude role-agent note already did (same text, different order)

### Fixed
- Archiving a plan doc reopened its requests: a request whose `at` node is in an archived doc is now closed (`closed_by: archived`), and a `(req:<n>)` record line in an archived doc still closes its request.
- `docs_state.py show`: a dispatch that has a report row (handed back or ended) no longer gets an anomaly line when a context node of its brief stops resolving (renamed symbol, moved file); these lines flooded the session-start injection and evicted the request/held/next groups. The missing-commit check of a handed-back implementer stays.

### Action needed
- A project with `docs/.agent/memory/`: session start offers migration `0.1.32_memory_retire`; the PM follows its playbook and the manager approves the list of homes before anything moves.

## [0.1.30] - 2026-12-17

### Added
- Private project rules from a project's `.agents/`: `tools/project_rules.mjs [root] [--check]` writes `.claude/CLAUDE.md` (imports + one line per `model_decision` / `glob` rule) and copies of `.agents/skills/*/SKILL.md` into `.claude/skills/`; a Codex session gets the same rules, `always_on` inlined, by a SessionStart hook. `worktree_set create` and `land` regenerate and commit the outputs where `.claude` is a private repo.
- Migration `0.1.30_private_repos` (docs-layout projects): `.agents/` and `.claude/` become private git repos (ignored, no remote), `scripts/.agent/` moves into `.agents/skills/`, a gitignored `CLAUDE.md` into `.agents/AGENTS.md`, tracked `CLAUDE.md` = `@AGENTS.md`; refused where those dirs hold the project's own tracked files; `<the file> refs <project> [--write]` rewrites references to `scripts/.agent/`
- Worktree sets (`tools/worktree_set.mjs`): a private repo = an ignored dir with its own `.git` and no remote; a set = the code worktree + one nested worktree per private repo, outer locked for its life, members removed first; `land` merges main's member into the worker's and fast-forwards every member, refusing branches that change the ledger
- A linked worktree whose `docs/.agent` is a worktree of the main corpus repo is its own project root for docs; ledger, ledger lock and per-project state stay with the main checkout, and ledger writes from a linked worktree are refused
- The docs snapshot (Stop, PreCompact) also commits `.agents/` and `.claude/` when they are private repos, under one time budget; an `.agents` commit regenerates the project rules into `.claude`

### Changed
- `docs_state.py show` prints an open request that has a decision on its message as `request req:n decided <date> "<record>"` instead of `open "<text>"` (graph node: `decided`); `rec` prints a close-or-queue prompt when a decided request ends the call open with no item state
- Skill delegation-orchestrator §2: with quota left over, the PM lists the open items waiting on a manager decision or never started, each with a recommendation, and asks which to decide and start (was: never invent tasks)
- Rule role-rules: a Worker takes the starting agent's messages as its task even when the platform labels them "not the user" (T3 launch and send); they are not the Manager's approval
- `setup.py memory off --platform claude` writes `autoMemoryEnabled: false` into `settings.json` of the config dir and its config-links group (every project), no longer into a project's `.claude/settings.json`

### Fixed
- `worker_run` failed on a loaded host with `cannot read this process's start time`: the process start-time query bound is 34 s (was 5 s), and the run lock wait covers one query
- The session-start hook could pass its 10 s timeout on a loaded host and lose every notice: the migration check is bounded at 6 s (was 8 s)
- `migrate.py list` could hang for days on a git child that never returned: a whole-process deadline now dumps the stack and exits 1
- `migrate.py list/plan/apply --project X` failed with cwd outside any project
- A Claude worker started by `t3_thread_launch` or `t3_thread_send` got PM rules: the T3 sender line before its `Role:` brief hid the brief

### Action needed
- Run `setup.py memory off --platform claude` (setup step "Project memory") once per machine before the `0.1.30_private_repos` migration, which deletes a project's `.claude/settings.json` holding only that switch and refuses while a config dir still has memory on
- After the migration, commit the project's uncommitted `.gitignore`, `CLAUDE.md`, `AGENTS.md` and index removals before using worktree sets


## [0.1.29] - 2026-12-16

### Added
- `setup.py own-rules scan`: a read-only list of every section of your own global instruction files across Claude, Codex and Antigravity, with duplicates and same-title differences.

### Changed
- Own shared rules: a `.md` you put in `<state>/rules/shared/` now reaches Codex (override) and Antigravity (import file) as well as Claude; setup refuses to overwrite your file under a plugin rule name, sync keeps Antigravity's import files current, and the doctor flags an own file without its import file. Session-start sync leaves such a file too; the doctor names it.
- Worker state notes leave git: they live at `<state>/state-notes/<project key>/<Task>.md` (`route.py note <task>` prints the path), are never committed, and a continuation worker reads the same file. An Antigravity headless worker cannot write there: it reports done / next / traps and the PM writes the file.
- State notes are guarded by code. A dispatch whose `Task:` already has a running dispatch in the project is refused before it starts (hook on `Agent` and `delegate_task`, Claude and Codex; `worker_run start`). The note is deleted when the task ends (`done`, `abandoned`, a landing, `task_cancel`), never while a dispatch or attempt of it is open; `fail` keeps it. `docs_state.py show` lists leftover notes, `route.py note --remove <task>...` deletes them.
- Codex writable roots: `setup.py apply --platform codex` takes `--writable-root personal=yes|no` and `--writable-root state-notes=yes|no` (repeatable) in place of `--store-root`; the output key is `writable_roots`.
- Codex overrides stay current: setup records a hash of each Codex home's override inputs (its `AGENTS.md` + every `rules/shared/*.md`) as `inputs_sha` in `setup.json`, replacing `agents_md_sha`, and session start runs `setup.py sync` when it differs, so an edit to your own rule or `AGENTS.md` reaches Codex without a setup rerun; `compare` reports `inputs_changed` (was `agents_md_changed`). A record without the hash resyncs once. An `AGENTS.md` change no longer nudges; a missing or foreign override still does.
- Codex worker briefs carry no paste: a Codex worker gets its note and worker rules from the Codex hooks setup installs (an untrusted Codex home is reported by the doctor); `session-note.mjs --worker-note --platform codex` is removed, Antigravity keeps the paste.

### Fixed
- Doctor's Codex hooks row recomputes each setup-written hook's trust hash: a hook whose definition changed after trust (Codex shows it Modified and skips it) warns with the re-trust step; a setup-recorded non-command handler is reported as a setup bug.
- A worker run's liveness is its supervisor's identity, PID plus process start time recorded at launch, not a bare PID: a run whose PID was reused by an unrelated live process reads as `lost` in `list`, `wait` and `resume`; a live PID whose start time cannot be read fails the command instead of guessing.
- Doctor reports a Codex hook trust hash it cannot verify instead of passing it.
- Codex override: a delivered rule that is not installed no longer leaves a run of blank lines in `AGENTS.override.md`.
- Migration `0.1.25_rules_split`: a failed run also removes the Antigravity import files of the own rules it moved into `shared/`.

### Action needed
- Codex users: rerun setup's Codex step and allow worker state notes (`--writable-root state-notes=yes`); without it a Codex worker asks for approval at each write of its state note.

## [0.1.28] - 2026-12-14

### Added
- `route.py rank` detects surplus accounts (projected 7 d burn under the 5 h-clamped target with the 5 h window not filling), prints a `SURPLUS` line, picks the account's fastest timed good-enough cell (ties broken by cost; cheapest with `no timed cell` when none has enough own runs), and records the surplus basis in the pick log; the manual `Route: surplus` brief line is retired.
- Rule Execution: agents run the project's own formatter and linter on the files they changed, match the surrounding style when there is none, and never reformat code outside the task.
- Codex hooks: `setup.py hooks --platform codex [--remove]` appends one launcher entry per event (SessionStart, UserPromptSubmit, PreToolUse, PostToolUse, PreCompact, Stop) to each Codex home's `hooks.json` (`node "<state>/launch.mjs" hook <Event> --platform codex`, foreign entries and their positions kept) and records them in `setup.json`; doctor row `hooks-codex` reports an entry missing or not trusted.
- Codex workers get their role rules and the default `worker.caps_k` row on their first prompt.
- `context_usage.py --platform codex` reads a Codex rollout (`--transcript`, `--session`, `--active`, `--state`, `--json`); `--extend K|off` works on Codex sessions, and a Codex compaction ends an extension.
- Codex rollout transcripts supply manager message keys for ledger records, worker completion notices and tool-call timestamps. Project-docs detects the transcript format per file.
- Codex PM dispatch via T3 `delegate_task` records dispatch and routing rows. Codex Stop checks reply language and, in projects with a ledger, blocks once per unrecorded manager message key.
- Codex notes-context uses local `apply_patch` targets and literal shell reads, including `Get-Content`, `cat`, `sed -n` and `rg` with explicit file paths.
- The delegation orchestrator loads its Codex PM binding (`references/codex.md`) in T3 Code. The binding covers worker dispatch through T3 and sandbox approval requests.

### Changed
- Reply language has one kit-owned source, `<state>/options.json`, read on every platform; the Claude plugin option `reply_language` (userConfig) is retired. `setup.py language [TAG]` shows or writes it; doctor row `option-env` is now `reply-language`; migration 0.1.28 copies a value set in the Claude plugin settings once.

### Fixed
None.

### Action needed
- Set the reply language: run the setup skill's reply language step (`T language <tag>`) unless migration 0.1.28 copied one. Until `options.json` holds `reply_language`, the language note and lang-check stay off on every platform.
- Codex users: run the setup skill's Codex hooks step (`setup.py hooks --platform codex`), then trust the 6 agent-pm-kit hooks once per Codex home (Codex CLI `/hooks`, or the Codex app's Settings > Hooks).

## [0.1.27] - 2026-12-12

### Added
None.

### Fixed
- Message lookups no longer fail on installs from the release branch.

### Action needed
None.

## [0.1.26] - 2026-12-12

### Added
- Headless worker dispatches can record ledger and routing events through `record`.
- Start, wait for, stop and list headless Codex workers with `worker_run`.
- Headless `worker_run` supports the Antigravity (`agy`) harness, `answer` / `continue` resume chains, and escalation/denial reporting.
- `worker_run start --harness claude-code --account NAME` runs a Claude worker on another account, with the worker rules and caps of its own hooks.
- `worker_run start --from BRANCH` starts the worktree at another run's branch, to continue capped or stopped work.
- `worker_run harnesses` lists each harness, whether it is allowed and where its program is.
- Setup asks whether the PM may start Codex and Antigravity workers, and Claude workers on your other accounts, directly, without T3 Code; off until you say yes.
- `/agent-pm-kit:doctor` checks this install: prerequisites, plugin manifest, hook errors, migrations, rules per platform, config links, scheduled jobs, personal store, worker harnesses, routing, quota sampler and other plugins, each pass / warn / fail / not tested with a proposed fix; `--full` adds the selftests.
- `/agent-pm-kit:doctor` by hand: describe what looks wrong; it runs the checks for that symptom, proposes one fix at a time, applies it only on your yes and re-tests (`--symptom`, `--since`).

### Fixed
None.

### Changed
- Setup's install report is the doctor's report (setup step 9 runs the doctor); `setup.py report`, `check` and `file-report` are removed: use `doctor.mjs`, `doctor.mjs --check prereq` and `doctor.mjs file-report`.
- Installs and updates from GitHub now take the last release (branch `release`, bundled hooks) instead of the unreleased state of `main`.

### Action needed
- To use Codex or Antigravity workers without T3 Code, rerun `/agent-pm-kit:setup` and answer yes in step 7.
- Only if you added a clone of this repository as a local marketplace: run `claude plugin marketplace add <clone>/plugins`; the clone's root now installs the release from GitHub.

## [0.1.25] - 2026-12-11

### Action needed
- When the session-start notice lists migration `0.1.25_rules_split`, run it: installed rules move from the flat directory into `shared/`, `pm/` and `worker/`, and imported Claude, Codex and Antigravity rules are refreshed.
- When the session-start notice lists migration `0.1.25_fold_decisions`, run it: each decision written on a request (`at: req:<m>`) moves to its message, and that request folds into request m.
- When the session-start notice lists migration `0.1.25_routing_keys`, run it: retired `route.*` and `mode.*` keys move to `route.trust` / `route.ladder` / `route.climb_n`. Dropped, values printed: `route.pin` (`route.fallback.<kind>` now means the strongest cell, not a first choice), `route.trial.*`, `route.separate`, `route.offer`, `route.project_min_n`, `route.seed_weight_n`, `route.sigma_p_logit`, and the six `mode.*` thresholds (`quota_status.py` prints each account's state and room instead).
- Keeping a ban: a model-wide `route.forbid` rule becomes `route.trust.<model> off` when the model is on the shipped list (a rule for another harness is dropped). A per-kind ban has no key and is dropped; to keep a model off every kind, leave its `route.trust.<model>` value at `off`.
- Keeping a preference: `route.py trial MODEL yes --cap EFFORT`, then `route.py trial MODEL keep` after the trial; `route.fallback.<kind>` names the model a kind uses when no cell passes; for one slice, write `Route: <why>` in its brief.

### Added
- `route.py trial` records yes/later/never and keep/drop answers, continues ended trials on selected parts, and derives counts from the routing log.
- `route.py board [kind]` prints the per-kind table without logging; `rank` prints at most one `TRIAL` or `TRY` line and handles quota-unknown picks.
- `route.py rank` shows hand-written model notes for its PICK and TRIAL or TRY, including in JSON.
- `docs_graph.py around req:<n>` prints each linked manager message's words, read from the local transcript at query time; the ledger stores no text. Quotes, questions and answers print on their own lines.
- `docs_state.py rec`: `fold` merges a duplicate request into another; its messages and decisions move with it, and it closes into the target.
- `docs_state.py rec`: `ref` + `text` rewords a request; `from` splits a request into two or more parts, each taking its messages; the source closes into its parts.
- A new request scoring 0.35 or more against an earlier one (open or closed) is refused and names that request, unless `new` gives a reason. Nearby requests print as `?` lines.

### Fixed
- `context_usage.py --state` shows only the first worker node and a count of the rest, keeping session-start output compact.
- `docs_state.py show --clean --session <id>` no longer blocks compaction on an ended routing attempt or commit-less implementer hand-back while a later-started dispatch of the same task is still running (such as a capped worker's continuation).
- `context_usage.py --state` reads Codex's own latest usage-log entry (or prints `quota codex: no reading`) instead of falling back to `.claude/usage-now.json` when an `accounts.json` entry has no `cfg`.

### Changed
- Installed rules are split by audience: `shared/` loads for everyone, `pm/` and `worker/` text reaches only that role at session start (a Codex worker gets it in its brief).
- Routing own results and costs use only the newest recorded Claude family version; board shows that version.
- SessionStart resumes emit changed project-state lines when the diff is shorter than the full block; pace prompt text is suppressed when only digits change and re-arms after context replacement.
- The project-docs skill is a third shorter: adopting a project, writing tools, hidden notes, papers and the project `CLAUDE.md` rules load from `references/` only when needed.
- Routing results now count first-time passes and model-cause misses; landing auto-closes only one-dispatch attempts. Dotted model IDs work with config `set`/`unset`, and tool inventory checks the active worktree.
- `route.py rank` records append-only picks with `P` and room, dispatch rows keep `Route:` reasons, legacy null rank fields are dropped, and the hook flags Role/Kind mismatches. Antigravity uses the shared routing rules, and its shipped Neon/Hydrogen `route.trust` caps are `max`.
- `route.py rank` reads P and fused cost from one per-kind table of offered models; it picks a trusted open cell by account room and shows every account. Without quota it picks the cheapest good benchmark dollar among available harnesses; without benchmarks it uses the kind fallback.
- The routing rules replace `route_model.py`, `SEEDS`, chains, ties and retired `route.*` keys with `route.trust`, `route.fallback`, `route.bar`, `route.ladder`, `route.climb_n` and `route.room_min`.
- `quota_status.py` prints each account's state (`first | open | closed <why>`) and room, from the function `route.py rank` uses, in place of the mode table and its 5 h forecast; the 5 h check is by task size (the PICK line's `5h` sum against 100). The pace hook speaks when an account closes or opens or its room crosses `route.room_min`; `stop` without an end ends when room is back at 1.
- The delegation-orchestrator skill (SKILL §1-§3, `references/antigravity.md`) describes the PICK line, account state and room; the mode table, the NEWER line and the burst procedure are gone, and the TRIAL line now reports a trial the Manager answered.
- `quota_fit.py --write-fits` writes Antigravity group weights (`gemini-4-hydrogen` borrowed from `gemini-4-neon`), Claude and Codex worker-task rows, the own/benchmark cost ratio and task size spread to `fits.json`; `route_pick.build_table` fuses scaled benchmark dollars (BenchLM, else the Arena cost of that exact effort) with every fitted done-task cost by geometric mean.
- A decision (`ref` + `record`) shows on its request and never closes it. `at: req:<m>` is refused: use `ref`. A landed commit still closes its request, unless a dispatch on it is running.
- Sped up hook read-only lookups (`dispatch-log.mjs` checks work + context ids in one `docs_state.py context --work` run, `docs_graph.py around` judges legacy marks only for printed docs and resolves each session's transcript once, `docs_state.py show` / `docs_drift.py` avoid repeated `Path.relative_to` work, and `migrate.py list` probes 0.1.22 in-process and stops 0.1.20 at the first pending entry).
- Claude Code reminds PMs of their configured closing-message language on each prompt. The Stop reminder also applies to later turns in the session.

## [0.1.24] - 2026-12-10

### Action needed
- Run `/agent-pm-kit:setup` again: it asks two new questions (what finds code whose location is unknown; the web-research rules) and installs the changed worker rules on Claude Code, Codex and Antigravity.

### Added
- JavaScript source (`.js`, `.mjs`, `.cjs`) supports `docs_graph.py around path#Symbol` and hidden notes on functions, classes, methods, `const` arrows and ESM / CommonJS exports. Repeated names take `[get]` / `[set]` / `[n]`; damaged declarations stay `PARTIAL` and keep their markers.
- C source and headers support `docs_graph.py around path#Symbol` and hidden notes on functions, prototypes, structs, enums and typedefs. Repeated declarations share a key. Functions with syntax errors keep a verified span when their name and closing brace can be resolved.
- `docs_graph.py around <path#Symbol>` prints the symbol's span, a ready `read: Read <path> offset= limit=` line and the one-line headers of the same-file symbols it calls (attributes and its own members excluded), capped at `SYMBOL_READ_MAX` = 150 lines (larger classes per member, larger functions in parts, extra callees as one `+k more` line); a stale id prints did-you-mean plus the file outline. `doc#Section` ids get the `read:` line too.
- Setup asks one code-search question, "What finds code whose location is unknown?": Auto (default, Recommended: the code-graph tool this project has, else Grep), Built-in (Grep names first, then a range), or Not installed (your own tool decides). Graphify `--strict` is named in the Built-in and Auto answers. An existing install gets Auto on the next sync; no action needed on update.
- Rule module `web-research` (setup asks once): search the web when one own fix did not clear a failure and before rebuilding what exists; when a search summary is enough and when the original must be read; how to read GitHub, Stack Overflow, Hacker News, Discourse, V2EX, dev.to and PTT without a browser.
- Workers on every platform may request single commands outside their sandbox (package download, full tests, commits in their own worktree, read-only public GETs); the request rule and each platform's form are in `rules/worker.md` *Reach*.

### Fixed
- A docs section running to the end of its file ended one line past it, so its size and `read:` limit overshot.
- `docs_graph.py around` ran 143 git spawns (14 now) and 7.3 s warm median (5 runs, alternating; 2.2 s, range 2.0-2.3 s): worktree probes no longer spawn per worktree for `around`, the legacy-marks plan load reuses the graph (no second build), data-file times come from one `git status` and one `git log` per repo, and `git log --cc` lists a merge resolved by hand, so its time counts as the file's last change.

### Changed
- Worker intake reads a `read:` span first (the code-search modules, `rules/modules/code-search-*.md`), the intake line runs for every `Nodes:` id (dropped the docs/ and code exemption), and `dispatch-log` warns the PM on a stale `doc#Section` or `path#Symbol` context id, naming did-you-mean candidates (`docs_state.py context`).
- The core worker rule (`rules/worker.md`) no longer names a finder: its find-by-name clause and the intake's `read:` sentence moved into the code-search modules (one per answer), and efficiency's "Grep first" line moved there too (efficiency keeps batching, one filter per call, logs to files). Under Not installed the worker rule keeps the intake command and the read-a-range rule only.

## [0.1.23] - 2026-12-10

### Action needed
- Apply the owed migration `0.1.23_cost_usd_only` when the session-start notice lists it (`migrate.py apply 0.1.23_cost_usd_only`). Until it runs, `route.py rank` fails to load the routing download (unknown cost keys).

### Added
- `quota_fit.py --write-fits` writes the per-plan %/$ fits to `~/.agent-pm-kit/routing/fits.json`; the `sample` job refreshes it every `fit.refresh_h` hours, so routing prices each budget on its own plan (Codex included) without a manual fit.

### Changed
- `docs_state.py show --clean --session <id>`: the compaction check judges only that PM session's open routing attempts whose worker has ended (a ledger report row, any status; a running worker does not block) and its commit-less implementer hand-backs; older and other sessions' rows stay visible in plain `show` but no longer block. Without `--session` both checks are skipped and the output says so (the SessionStart injection and the compaction rule name the id).
- `docs_state.py rec` `resolve` also clears a dispatch's implementer hand-back reason in `show --clean`: a hand-back with no possible commit (gitignored review notes, no `Nodes:` line) no longer blocks compaction. The post-opt-in reason still names `manager, req:<n>`.
- Routing cost is $ per task, converted to %5h on each budget's plan: the download keeps `cost.table` `model`, `effort`, `cost_p50_usd` (`cost.anchor` and per-row `pct5h` dropped); `rank` shows `$/task` and `%5h` (`unfitted` named) per chain, C_REF per plan from own done tasks, else the benchmark prior (median `task_cost` $ x plan w5); cost terms off only with neither.
- Worker rule `Reading cost` -> `Context cost`: covers every tool, shell included (`rg -l`, `sed -n` ranges, no whole-file `cat`, logs to a file) and the worker's own text between calls. Basis: Opus workers read 17-29K through shell commands before their first edit, which the Read/Grep-only wording missed.

### Fixed
- `migrate.py apply <ID>` and `apply --all` run no declined migration unless it is the named ID, so a later ID no longer runs an earlier declined one (a declined `0.1.22_req_citations` ran with `0.1.23_cost_usd_only` and closed 47 open requests). The apply JSON lists skipped ones as `skipped_declined`; `plan --all` marks them `declined: true`.
- Prompt hint ("manager message key ..."): a new typed message whose text equals a mid-turn steer of an earlier turn named that old steer's (already recorded) key; a steer now matches only inside the payload's running turn, so the hint agrees with the Stop gate and `pending`.

## [0.1.22] - 2026-12-10

### Action needed
- Apply the owed migrations `0.1.22_optin_row` and `0.1.22_req_citations` when the session-start notice lists them (`migrate.py apply <id>`). Until `0.1.22_req_citations` runs, requests closed by a bare `req:<n>` citation show as open in `docs_state.py show`.

### Added
- Plugin README (`plugins/agent-pm-kit/README.md`) for plugin directory listings.
- Routing records each worker's wall time; `quota_fit.py` fits Antigravity windows.
- Migration `0.1.22_req_citations`: closes each open request a docs `.md` cites in the bare form, so requests closed under the old rule stay closed.

### Changed
- PM self-compact and self-extend (orchestrator SKILL §7): a T3 PM queues `/compact` itself at the land and stop bands, and extends its own context (`context_usage.py --extend K`, a notice with size and reason, no manager yes) when the work in flight needs room. The band texts start with their band (`stop:` / `land:` / `scope:`) and carry the exact call with the thread id; the ask-the-manager wording is gone from the band texts, the skill and both binding references.
- Stop gate (`hooks/project-state.mjs`): a T3 PM at the land or stop band with no `/compact` queued since the last compaction is blocked once per band per compaction; it reads the band pace stored (no Python in the hook), and a measure older than the last compaction does not block.
- SessionStart `compact` (`hooks/session-note.mjs`): a PM is told to re-invoke `agent-pm-kit:delegation-orchestrator` (and `project-docs` where `docs/.agent` exists) before its next dispatch or docs write.
- Worker rule `Reading cost`: search for file names first (Grep `files_with_matches` or `head_limit`), then Read a range (`offset`/`limit`); a whole file only when all of it is needed. Measured basis: Haiku implementers' Grep content and code reads grew ~11K per start-up.
- Split public installation and development guidance into `INSTALL.md` and `DEVELOPMENT.md`; README now presents the kit and its runtime support matrix.
- Landing (delegation-orchestrator §5 step 4): `git merge --ff-only <branch>` in the main checkout, never a true merge there; integration (merge the default branch into the branch, conflicts, gates) happens in the worker's worktree, as the implementer's last brief step; refused -> integrate again -> retry. Two PMs on one checkout need no landing lock: 100 concurrent landing pairs (git 2.47.1, Windows) never lost a commit or left a dirty tree. The landed hash is the hand-back hash; version bumps go in the integration commit that lands.
- Rule Worker: an implementer may merge the default branch into its own branch (the integration step above); merging into any other branch, push and landing stay the PM's.
- `docs_state.py show`: each dispatch's anomalies are one line with the command that clears them (`rec` `resolve` takes a dispatch id or unique suffix; `close` takes one too), so the group stops growing toward the 6000-char cap; the routing line names the 3 oldest open tasks (req:217).
- Routing: a landed commit (`docs_state.py rec` `commits`, judged landed on the default branch) closes its item's open implementer attempts as done (`route_log.close_landed`, one writer; a task with several open attempts closes none); `fail` and `abandoned` stay manual `route.py record` (req:217).
- Rules delegation-orchestrator §7 and §5 step 4, project-docs plan lifecycle: an unrecorded-message backlog is recorded message by message, never one bulk `null`; one request per independent ask; a question answered in its own turn is `null`; a report that mentions an open request cites it, only the `(req:<n>)` record form closes it; the PM archives a plan doc when it lands the plan's last open item (req:239).
- `docs_state.py rec` stamps every row's `session` with the full session id from `CLAUDE_CODE_SESSION_ID` (was the 8-char prefix of the message keys, which keep it). One seat resolver, `_project.seat` and `lib/seat.mjs`, maps a session to its T3 thread, or to its own id outside one (req:179). Unset env: `rec` keeps the 8-char stamp and prints `seat: unknown (no CLAUDE_CODE_SESSION_ID)` on stderr.

- `docs_state.py`: only the parenthesized record form `(req:<n>)` in a docs `.md` closes a request; a bare `req:<n>` is a reference and closes nothing. `rec` validates row types, `at` without `record` and task names, and `show` surfaces the ledger anomalies with the command that clears them.
- Dispatch hook: a brief with an empty or unresolvable `Nodes:` line is still recorded and gets one PM warning naming the problem.
- README: feature overview and measured savings; plugin description and keywords for marketplace listings.

### Fixed
- Migration notice (req:217 S1): the check runs in the same session start, synchronously and bounded (a failed run logs one hook-errors row and shows nothing), and an owed migration is shown at every PM session start until `migrate.py decline` (new) or apply; pace no longer delivers it. A declined migration stays declined; an old `delivered` mark is ignored, so each owed one is shown once more.
- `docs_move.py --write` (so also migration `0.1.18_docs_private`) is all or nothing: each pair is one rename, never shutil.move's copy+delete fallback, which on a Windows sharing violation (a shell whose cwd was inside `docs/papers`) left a half-deleted source beside a full copy; a failure on any pair now moves the earlier pairs back, restores the rewritten references and exits naming the path, with a hint for a process holding it. `0.1.18_docs_private` also restores everything when its repo init fails, removing a `docs/.agent` repo it created. `0.1.19_notes_store` restores the same way: its backup is the original tree renamed aside (one rename) and its failure restore is two renames, not `rmtree` + `copytree`, which a file held open by another process stopped half way (FileExistsError); a held path now fails before anything changes, naming it, and a restore that cannot finish says `restore incomplete` and lists what is left (req:216).
- Routing (`route_log.py`, `route.py`, the dispatch hook's routing row, `docs_state.py show`'s routing line) keys a project by `_project.project_root` of the cwd instead of the git common dir: a non-git project with `docs/.agent` now gets its dispatch rows' project and `route.py record` closes its attempts there; a repo whose corpus sits in a subdirectory gets a new key, so its old rows read as another project; a stray `docs/.agent` in a linked worktree is refused (req:217).
- Migration record (req:221): a successful `migrate.py apply` (any scope) and `personal.py migrate apply` rewrite the owed lists of the record entries they touch, so an applied migration stops nagging at each PM session start; checked and declined stay, a failed apply writes nothing.
- The opt-in instant (where the Stop gate and `ledger_anomalies` start) is a ledger `optin` row that `docs_state.py init` writes at a fresh opt-in, not the `.project-docs` marker's mtime: a rewritten marker (a `migration:` line, an `init` switch) moved the start and pulled old manager messages into the first Stop block. Projects that opted in before get the row from migration `0.1.22_optin_row` (the session-start notice lists it); until it runs, the gate and the dispatch judgement stay off there (req:222).

## [0.1.21] - 2026-12-09

### Action needed
- Projects that already ran `0.1.18_docs_private` and `0.1.19_data_dotfile`: `git -C docs/.agent status --porcelain` may list `D data/ledger.jsonl` (and `data/.ledger.lock`): commit that deletion (`git -C docs/.agent commit -am "docs: retire data/ ledger"`). Absolute paths to the old layout (`<root>\docs\plan\...`) in the project `CLAUDE.md` and the corpus stay stale: search for `docs\plan`, `docs/plan` and the other moved entries behind your project root and respell them by hand.

### Added
- None.

### Changed
- Rule Worker: a search result picks what to read, never what to report; the source is fetched, read and dated before it is cited, else reported `unverified` with its URL (req:230)
- Setup step 7: the BenchLM download question now recommends the download for non-commercial use (was default no); the CC BY-NC 4.0 licence stays in the option text (req:212).

### Fixed
- Migration `0.1.19_data_dotfile`: after `0.1.18_docs_private` the docs/.agent baseline commit tracks `data/ledger.jsonl` (and could track `data/.ledger.lock`); the deletion was left uncommitted. The migration's commit now includes the deletion of the tracked old ledger and lock, so docs/.agent ends clean (req:214).
- `docs_move.py` (so also migration `0.1.18_docs_private`): absolute paths under the project root (backslash, forward-slash, JSON-escaped; Windows drive case-insensitive) in `CLAUDE.md` and corpus `.md` / `.json` now follow a move like the relative references, in the spelling written; they were left pointing at the old layout. Paths into another project, a longer sibling root, a missing target and `/mnt/e/...` / `/e/...` spellings stay untouched (req:214).
- `docs_state.py show`: a worktree a running dispatch recorded through another spelling of its path (a symlinked dir such as macOS `/tmp` -> `/private/tmp`, a Windows 8.3 short name) read `removable` / `unmerged` instead of `in use`; paths are now compared resolved (req:213).

## [0.1.20] - 2026-12-09
### Action needed
- The shipped `benchmarks.json` no longer carries benchmark rows, fetch dates or the cost prior: rerun `/agent-pm-kit:setup` and answer yes to the benchmark download in step 7 (or run `uv run --no-project --quiet "<plugin>/skills/delegation-orchestrator/scripts/bench_fetch.py" refresh`). Without the download `rank` runs on your own outcomes and the seeds, and `bench_refresh.py check` has no price coverage to check.
- Antigravity users: rerun `/agent-pm-kit:setup` and answer yes to the model list in step 7 (or run `uv run --no-project --quiet "<plugin>/skills/delegation-orchestrator/scripts/route.py" offer --refresh`). Without it `rank` does not filter Gemini models to the newest version.
- Antigravity through T3 Code with the rules imported: rerun `/agent-pm-kit:setup` (or `setup.py apply --platform antigravity --choice import`). Until then T3 Antigravity threads load none of the rules.
- A project whose `docs_state.py show` now reports `has no recorded commit` for work already merged: record the landed hash (`rec` `commits`).
- Rerun `/agent-pm-kit:setup` once (or `setup.py apply --choice <your choice>`): it records which modules you were asked about (`offered`). Until then every rule text change still nudges for setup; after it, text changes apply on their own.

### Added
- Worker consult (R34): a worker asks the PM mid-task instead of ending its round (Claude `AskUserQuestion`, Antigravity `ask_question`; Codex ends its turn with `CONSULT:`; `rules/worker.md` Consult / raise replaces Stop and raise). The PM answers with `t3_pending_request` respond or a `CONSULT-ANSWER:` send (SKILL §11 *Answer a worker's question*); the dispatch hook logs a `consult` ledger row and a routing `consult` row (no text; `by review` on a `[by review]` answer), `route_log.py consult` counts it per attempt (`consults`), and a CONSULT: turn end is no report. SKILL §5 step 3 routes a question the PM can answer through this path.
- `bench_fetch.py refresh --benchlm yes|no`: opt-in BenchLM rows in the local download only (setup step 7 asks after the Arena / Epoch question, default no, naming the CC BY-NC 4.0 licence: non-commercial use only). Imports `frontierCode2` and `terminalBench41` of `benchlm.ai/data/models.json` (never Artificial Analysis, Vals or composite scores) and each of our models' page tables "Scores by reasoning effort" (per effort and harness, plus $ per task / trial, stored as `task_cost`, not yet used by the cost prior); a changed table header or row refuses the whole refresh, nothing written. With it, kinds bounded (FrontierCode 2.0) and unknown / test (Terminal-Bench 4.1) get a `poor` benchmark prior. The answer is recorded in the download (`optional`); `refresh` without the flag keeps it.
- `setup.py apply --keep a,b` (any `--platform`): the named files in `~/.agent-pm-kit/rules/` stay as you wrote them. Recorded in `setup.json` and honoured by every later apply (omitted = the recorded set, `--keep ""` restores the shipped text, an unknown name is refused); `compare` marks them `kept`. The setup skill passes your per-file keep answers this way.
- `setup.py` `--platform antigravity` covers T3 Code instances: apply adds the `~/.gemini/config/rules` entry to each instance's `config/rules.json`, compare reports each under `t3`, skip / remove take out only what setup added; the session-start nudge also fires when an instance lacks the entry.
- `docs_state.py rec`: a `msgs` item `{"ref": "req:<n>"}` links a message to an existing request, open or closed (it never reopens one; unknown: refused), and `also: [<earlier keys>]` on an item links earlier messages to its request; `docs_graph.py around req:<n>` lists each linked key as `msg <key>` (`json`: request attr `msgs`, replacing `msg`). PM rule: a pure question is recorded `null`; problems the PM finds itself are listed in the reply and opened, grouped by type / module, only after the manager confirms.
- `route.py rank` keeps only the newest version of each GPT and Gemini model family among its default candidates, taken from the platforms' own lists: Codex's `models_cache.json` of every Codex home (read live) and `agy models` (cached by `route.py offer --refresh`; `route.py offer` prints the list). Config `route.offer` overrides it. `NEWER` names a benchmark row or logged model of a higher version than the list holds; a source without a list is named in one line. Claude models are not filtered.
- `scripts/bench_fetch.py refresh`: downloads the Arena (agent steerability, search, agent cost) and Epoch ECI values to `<state>/routing/benchmarks.local.json`, written only after `bench_lib.local_problems` accepts it (every shipped source present, declarations unchanged); setup step 7 asks first (network: datasets-server.huggingface.co, epoch.ai). The cost block derives `pct5h` per model and effort from Arena's `cost_per_task_p50` relative to Opus at the same effort and `COST_PRIOR["opus"]`.

### Changed
- Rule Worker: a search result picks what to read, never what to report; the source is fetched, read and dated before it is cited, else reported `unverified` with its URL (req:230)
- The installed rules in `~/.agent-pm-kit/rules/` follow the plugin without a setup rerun (R37 G1: the copy stayed at an older rule set while rule commits landed). Each session start compares the copies with the current plugin root; one that differs starts `setup.py sync` detached: it rewrites every installed file not named by `--keep`, regenerates the Codex `AGENTS.override.md` setup wrote, and, when the set is unchanged (same core files, chosen and offered modules), records the shipped `rules_sha` on the Claude and each imported platform record, so no setup nudge fires. A new core file or a module added or dropped still nudges. Antigravity imports the copies by path and needs nothing. New texts load from the next session start. Copies, not links: an unprivileged file symlink fails on Windows without Developer Mode (`os.symlink` WinError 1314, `fs.symlinkSync` EPERM, measured 2026-12-09), a hard link breaks whenever the plugin update or an editor replaces the file, and a directory junction cannot pick a module subset.
- Routing outcomes: a round whose gates passed but which the PM rejects in review (redone) is recorded `fail`; `done` = gates passed, review accepted, merged. A failed single-cell BEST round escalates to the kind's pin (`route.pin.<kind>`) under the same `Task:` name, a chain BEST to its next link, a failed pin to the manager (SKILL.md §3.1 step 4).
- `route.py rank`: a chain (first link, then an escalation) is BEST, an exploration pick or a pin's chain only with `route_model.ESC_MIN` (3 = the poor-proxy prior count) own escalations of its link pair in the kind: a task whose attempt on the first cell failed and whose next attempt, on the second cell, has a result. Short of that its row shows `esc k/N data-only` and one `DATA-ONLY` line names it when it outscores BEST; BEST falls to the best single cell or the pin. The second link's success after a failure was modelled (task effect sigma_u, unfitted), never measured.
- `docs_index.py` takes the code root through `_project.code_root` like `docs_drift.py` and `docs_graph.py` (declared `.code-root`, else the project) instead of a hard-coded `<project>/src`; it crashed on a repo whose code is not under `src/`.
- `docs_index.py` and `docs_drift.py` enumerate the corpus through one walker, `_project.corpus_docs` (paper sources and own-docs roots excluded in both; `docs_index` previously listed them); `_project.walk_tree` replaces drift's private `_walk` and the index's `rglob`.
- `docs_links.py check` reads `docs/.agent/.external-roots` through the shared `_project.external_roots` (the reader drift `dangling` uses): a cited path absent from the code root but present under a declared root yields no row.
- The ledger `adopt` row is retired: the opt-in marker `docs/.agent/.project-docs` is the one home of the opt-in fact. `docs_state.py adopt` is removed and `init` writes no row; `rec` refuses without the marker; the Stop gate starts at the marker's mtime (`_project.opted_in_at`, `lib/paths.mjs optInAt`) and `ledger_anomalies` judges only dispatches stamped at or after it; migration `0.1.19_handoff_retire` reads the marker instead of the row, and its playbook step 2 runs `init`. `adopt` rows in old ledgers are ignored, not rewritten. A marker rewrite (`init` switch, finished `migration:` line removal) moves the cutoff later.
- Smaller instruction surface (instruction-surface review): the PM session-start note no longer tells the PM to load delegation-orchestrator and project-docs up front (each loads on its own trigger; the note now carries only config and hook-error lines and is silent without them); the sticky header is `[hook:<h> -> <role>; not from the Manager]`; worker caps have one home (the session-start note's cap line by brief `Kind:`), the worker.md table is gone; tool documentation moved out of delegation-orchestrator into each tool's `--help` (`quota_sample.py` and `quota_report.py --help` now print their full docstring); rules lose duplicated and history lines (decision-gate item 6 and the asking rules condensed, PM-only report gating left to the skill, background-wait rule scoped by role, execution Permissions defaults and motivation lines cut).
- Landing has one route, the ledger `commit` rows (`docs_state.py rec commits`): the derivation from a dispatch's worktree branch is gone, dispatch rows record each worktree's `path` only (old rows' `branch` / `base` are ignored), and a request closes by landing unless a dispatch of it is still running.
- Rule text trim (rule review R37): roles: an unclear brief -> the worker asks the PM (Consult), not 'stops and raises'; worker.md: native `Agent` workers consult by a `CONSULT:` turn end (their agent files deny `AskUserQuestion`), the `personal-memory candidate` line moves in; git.md wrap-up sweep moves to delegation-orchestrator §8a; decision-gate: start_session sentence, where-a-fact-lives and hidden-notes mechanism text cut, item 3 folded into the trip-wire; execution: permissions bullet moved into roles, scratch list cut; personal-memory: entry shape enforced by `personal.py check`, writer rule points to worker.md; modules efficiency and writing: 'every session' line and precedence sentence cut.

### Fixed
- `setup.py apply` removes from `~/.agent-pm-kit/rules/` only files it installed earlier; a `.md` of your own there stays, and `compare` lists it as `foreign`.
- The manager-request gate (`project-state` Stop / `pending`) ignores history a side chat or fork copied from its parent session (records carrying `forkedFrom`): only messages typed in the session count, so a side chat no longer lists the parent's already-recorded messages as unrecorded.
- The project-memory notice enumerates Codex homes by the rule of setup (`lib/paths.mjs codexHomes` = `_paths.codex_homes`): one home reached by two spellings (`CODEX_HOME` and its `~/.codex*` path) is named once.

## [0.1.19] - 2026-12-08
### Action needed
- A project with `State:` lines or `! AWAY` markers in its docs: apply migration `0.1.20_state_ledger` (`tools/migrate.py apply 0.1.20_state_ledger --project DIR`). Until then `show` lists none of those items and the doc lines are ignored.
- A project with hidden notes: apply migration `0.1.20_note_keys` (session start lists it; `tools/migrate.py apply 0.1.20_note_keys --project DIR`). Until then `notes.py` refuses `stale` and every write there. Unextracted `@@move` markers need the new key form.
- A session running across this update re-records its manager messages once (typed prompts are now keyed by promptId, so earlier `msg` rows no longer match and the Stop gate names them again), or start a new session.
- `schedule.py install` without `--job` now fails (exit 2): run one command per job, `install --job sample` and `install --job keepalive`.
- Config key `pace.stale_min` is removed and ignored if set: staleness follows quota_status's per-platform default. If you set it, `tools/config.py show` lists it as an ignored unknown key: delete it from `~/.agent-pm-kit/delegation-orchestrator/config.json`.
- Worker state notes written before this version: rename their `State:` line to `Status:`. Left as is, the item-state grammar reads that line (`docs_drift` check `state`).
- Every install that ran setup: approve migration `0.1.19_rules_modules` when it is listed at session start (preview: `migrate.py plan 0.1.19_rules_modules`; run: `migrate.py apply 0.1.19_rules_modules`). It records your module set from what you had (import -> every module, skip -> none, per-rule merge -> the modules of the files you picked, with the whole core) and rewrites `~/.agent-pm-kit/rules/` (old files backed up); setup compare and apply refuse until it has run. Then rerun `/agent-pm-kit:setup` when the nudge asks: it asks one question per module, your current set as the default.
- A delegation-orchestrator config holding `routing.*` values: approve migration `0.1.19_routing_pins` when it is listed at session start (preview: `migrate.py plan 0.1.19_routing_pins`; run: `migrate.py apply 0.1.19_routing_pins`). It moves each `routing.<class>` value to `route.pin.<kind>` (a `route.pin` entry you already set wins), drops `routing.escalation` and `routing.sprint`, and keeps a copy as `config.json.pre-0.1.19`. Until then the `routing.*` values are ignored and the shipped pins apply.
- Approve the migrations listed at session start after updating (preview `migrate.py plan <id>`, run `migrate.py apply <id>`; `migrate.py list` shows each one's `WHILE_PENDING`): global `0.1.19_catch_up_pace`, `0.1.19_rules_dir`; per project using project-docs `0.1.19_data_dotfile` (until it runs, `rec` refuses), then `0.1.19_handoff_retire` (guided: the Manager picks full now / incremental / later; until it is done, session start injects no project state), then `0.1.19_hook_log_ignore` (until it runs, the docs snapshot commits the hook log), then `0.1.19_notes_store` (until it runs, notes held in stubs are invisible).
- Installs whose CLAUDE.md holds the `<!-- agent-pm-kit:begin -->` import block: approve migration `0.1.19_rules_dir` when it is listed at session start (preview: `migrate.py plan 0.1.19_rules_dir`; run: `migrate.py apply 0.1.19_rules_dir`). Until then the rules load through the old block and `/agent-pm-kit:setup` stops at the rules step.
- Antigravity and Codex users: rerun `/agent-pm-kit:setup` to get the rules there. A Codex `AGENTS.md` that holds pm-kit rule text (e.g. written by a personal rule sync) is shown for removal first; stop that sync from writing pm-kit text into `AGENTS.md`, or setup will ask again.

### Added
- Platform nudge: a PM session start asks the Manager to run `/agent-pm-kit:setup` when an installed Codex or Antigravity record is stale (its rules_sha differs from the shipped rules, or Codex's AGENTS.md changed since setup wrote its override). Marked by digest: once per change; a re-apply clears it (`hooks/bootstrap.mjs` `platformNudge`).
- Non-Claude worker paste: `node hooks/session-note.mjs --worker-note --platform codex|antigravity [dir]` prints the brief paste SKILL §4 names as the one list: the lines a Claude worker's note carries (project CLAUDE.md first read, the `default` cap row, the intake command, the dispatch-only variant), plus `rules/worker.md` and the worker-binding modules unless Codex's rules were imported at setup (Codex loads them through T3). `route.forbid` ships `antigravity-gemini-4-carbon` (unpriced model).
- Dispatch-only init and the per-project question (dispatch-only S5, req:128, req:130): `docs_state.py init --layout off` starts the state store alone (marker `layout: off`, `adopt` row, docs/.agent repo; refuses `--gate`); `init` on a dispatch-only project switches to full (removes `layout: off`, adds `docs` to `.external-roots`); `init --layout off` on a full project refuses while docs/.agent holds Markdown outside archive/. The once-per-project question moved from notes-stop to `project-state.mjs prompt`, offers full / dispatch-only / neither (dispatch-only first when the project keeps its own docs), and reaches projects asked with the old text once more.
- Item state in the ledger (dispatch-only S4, Q1 = I2, req:126): item state and manager-away decisions are ledger `state` / `away` rows written by `docs_state.py rec` (`state` on a section or a `req:<n>`, new key `away`, null clears), read by `docs_graph` (attrs `item_state`, `item_state_at`, `away`) and `show`; a `State:` line or `! AWAY` text in a doc is prose. Retired: `State:` line edits in `rec`, `docs_graph._marks` / `state_written_at` (the stale-state anomaly times the row), drift check `state`. `show` lists requests as items too (held / ask / manager / next / away). Overrides graph-state D1.
- Legacy marker (L3f M4, manager 2026-12-08, req:124): while `migration: incremental` is on, old and new docs are told apart by one derived mark (`docs_drift.legacy_marks`, one `legacy_docs` pass per process, ~7 s on this repo's 770 docs): `docs_graph.py around` node / up / down lines of a legacy doc end ` legacy (<reason>)`, `docs_readme.py` index rows add ` legacy` after the name (an index block therefore also goes `generated-stale` when a doc's legacy status flips), `docs_state.py show` item lines read `<group> <id> legacy ...`. A fully migrated corpus prints nothing new. `docs_drift.py --legacy NODE...` prints the legacy ones with their reason.
- `tools/ci_local.py` (req:113): runs the whole CI locally in one foreground command -- every `run:` of `.github/workflows/ci.yml` jobs `test` and `version` (workflow + job `env` applied, through bash) plus `validate` when `claude` is on PATH; per-step logs in `.tmp/<--task>/ci/<nn>.log`, stdout only `FAIL <nn> <cmd> -> <log>` lines and `ci: <pass>/<total> pass`. `--only`, `--list`, `--selftest` (run by ci.yml); an unreadable step is an error, never skipped.
- Delegation brief (req:113): the gate is one foreground command with verdict-only output, and `Nodes:` context ids include the test files covering the code the item edits.
- Layout v3 drain (S5, req:111): `.project-docs` line `migration-drain: on` (with `migration: incremental`) makes `docs_state.py show` print `drain next: <module> (<n> legacy doc(s), <c> commits 30 d)`, the not-migrated module with the most commits in 30 days. `rec` removes the `migration:` line only when no legacy doc is left and no module is open. delegation-orchestrator §2: an idle slot runs one low-priority docs-only drain worker, never ahead of real work; `drain all` (manager) lifts the one-at-a-time limit.
- Personal memory (I8b slice 1): core rule `rules/personal-memory.md`, one cross-project store `~/.agent-pm-kit/personal/` (entries/<slug>.md, types user / feedback / tool / reference; `tool` replaces Claude's `project`) whose generated `index/INDEX.md` every platform loads. `tools/personal.py check|sync|import|bound`: validates frontmatter, regenerates INDEX.md and each setup-written Codex AGENTS.override.md, refuses past 100 entries or 12,000 B, never overwrites an entry, commits when the store is a git repo.
- Personal memory setup (I8b slice 2): every `setup.py apply --choice import` creates the store when absent (`entries/`, header-only `index/INDEX.md`, local git repo with one commit) and never writes into an existing one. Claude: junction `<config>/rules/agent-pm-kit-personal` -> `<store>/index/` in each config-links group dir (that dir holds only INDEX.md: entry bodies never load); Antigravity: `~/.gemini/config/rules/agent-pm-kit-personal.md` importing INDEX.md by absolute path (live agy probe 2026-12-07: loaded); Codex: index tail of `AGENTS.override.md`, plus `apply --platform codex --store-root yes|no` adding / removing the store in each home's `[sandbox_workspace_write] writable_roots` (probe 2026-12-07, codex-cli 0.174.0: a dir outside workspace and temp is denied until listed). `remove` deletes only those links, the agy file and setup's writable_roots entry, never the store. `personal.py import` whose sync the bound refuses removes the entry again (selftest).
- Personal memory migration (I8b slice 3): guided global migration `0.1.20_personal_memory` (playbook `skills/setup/references/personal-migration.md`, options now / later). `personal.py migrate plan` lists every unique Claude auto-memory entry (`<config>/projects/*/memory/*.md`, MEMORY.md excluded, mirrored config dirs deduped by content hash; project root from its transcripts' `cwd`) with a proposed home; `migrate apply FILE` takes the classification the manager saw (`{hash: {home: store|project|skip, type, slug?, one_line?, root?}}`), refuses before any write when an entry lacks one, writes store entries with one sync and project facts as `docs/.agent/memory/M<n>.md`, records each hash in `<store>/migrated.json` (rerun = no-op), never touches the sources. A PM session start runs `personal.py sync` detached when an entry is newer than INDEX.md (`lib/personal.mjs`).
- Project memory (I8): a PM session start in a project with `docs/.agent` tells once per project when Claude Code auto-memory is on (any settings layer, project `.claude/settings{,.local}.json` included), the project's Claude store `<config>/projects/<key>/memory` holds files, or Codex memories are on for the project (user config, the project's `.codex/config.toml` winning while trusted); it names the setup step and acts on nothing (`lib/memory.mjs`, `<state>/memory-notice.json`). Setup step 7b + `setup.py memory status|list|off|delete|remove`: Codex per project (`[features] memories`, `[memories] use_memories`, `generate_memories` = false in the tracked `<repo>/.codex/config.toml`, plus the `[projects.'<repo>'] trust_level = "trusted"` entry each Codex home needs to load it; another trust_level is reported, never overwritten), Antigravity workspace rule `.agents/rules/agent-pm-kit-memory.md`, each asked, backed up, reverted by `memory remove`; Claude store files listed, deleted only after the PM moved their facts, on a yes. Claude: `autoMemoryEnabled: false` in the tracked `<repo>/.claude/settings.json` (git brings it to every clone and linked worktree; a worktree does not read the main checkout's `settings.local.json`); other members, order and formatting kept, file created when absent, another value there reported and kept (rc 1), reverted by `memory remove` while unchanged.
- Dispatch overhead per phase, derived from the project ledger and the transcripts (no phase markers): delegation-orchestrator `dispatch_cost.py [--cwd DIR] [--days N] [--json]` prints, per ledger `dispatch` row, A = PM tokens from the newest recorded manager message (ledger `msg` row) to the dispatch call, B = brief chars and tokens (chars / 2.8, estimate), C1 = worker turn 1, I = worker intake: tokens of the responses before its first work write (Edit / Write / `git commit`; a write to the brief's state note or to `.tmp/` does not count) with calls and wall time, D = worker total incl. its own sub-agents, I / D; then medians. Each worker run also splits into stages E / T / G / W (G = the brief's `Gate:` command plus the waits and `.tmp/` reads right after it), with anomalies and `Now:` notes. A PM turn that serves several requests cannot be split: dispatches sharing one anchor carry the whole span (`shared`), so only A medians hold. The quota report gains section "Dispatch overhead per phase" (`--ledger`, default the current dir's project): phase medians with min / max / median $, medians per day (trend), one row per dispatch; per Claude plan tab by the PM session's account, `cannot` on Codex and Antigravity tabs. `quota_report_check.py --selftest` line `dispatch:` checks the phases on synthetic transcripts.
- Native worker agents for Claude Code `Agent` workers, one per worker role: `agents/{implementer,researcher,designer,reviewer,tester}.md` (`subagent_type: "agent-pm-kit:<role>"`). Each sets `omitClaudeMd: true` and denies `Skill` and `Agent` (researcher, designer, reviewer: `PowerShell` too), which also drops the skill listing. The `session-note` hook, now also on `SubagentStart` for these agent types, gives the worker its rules in place of CLAUDE.md: `rules/worker.md` + each rule module binding workers that is on for you (`lib/rules.mjs` `workerRules`), the context-cap line, the project-docs / design-principles skill files by path, and the project CLAUDE.md files of its working directory and its ancestors (`CLAUDE.md`, `.claude/CLAUDE.md`, `CLAUDE.local.md`) as read-first paths. Measured turn 1 of a haiku worker: 10.7K tokens vs 32.2K for an untrimmed agent. delegation-orchestrator's Claude Code and T3 bindings start workers by role agent.
- project-docs `docs_state.py init [--gate]`: one entry from no `docs/` at all (or a `docs/.agent` that never opted in) to a checked private corpus: `docs/.agent/` as its own local git repo, `/docs/.agent/` in the project `.gitignore`, the opt-in marker, the ledger `adopt` row, and with `--gate` the pre-commit gate. Refuses on a pre-0.1.18 layout and on a pre-commit the gate cannot join, writing nothing; a later failure restores the project; a second run changes nothing. The corpus repo step is the one migration `0.1.18_docs_private` uses. The Stop hook's once-per-project opt-in offer now also reaches a git project with no `docs/.agent/`, and names `init` for both cases.
- project-docs `docs_drift.py` check `generated-stale`: an `index:` block (`docs_readme.py`) or `data:` block (`docs_data.py`) whose regeneration differs from the doc, rendered by the tools' own functions in-process; a refused `data:` block is its own finding. No hook writes generated blocks; the Stop drift gate surfaces them and the agent runs `--write`.
- Context band extension: `context_usage.py --extend K [--session ID]` (the manager's yes, after the PM asks for room) keeps a PM session's band normal below K thousand tokens, then the stop text (`extension <K>K reached:`); `--extend off` clears it; a main-thread compaction ends it; a K at or below the current context is refused (exit 2). Land and stop texts name the ask; the pace hook stays silent on an extended normal.
- project-docs `docs_links.py`: doc -> code citations (`[label](path)`, `[label](path#Symbol)`, backticked paths; line fragments refused) resolved against git as OK / CHANGED (since the doc's new `code_at` frontmatter field) / GONE (deleting commit) / MOVED (rename target) / UNRESOLVED (symbol not found by the Python/Java backend). `affirm DOC` sets `code_at` to HEAD, refused while a citation is not OK, a cited path is uncommitted, or the commit is not in HEAD's history; `check --since BASE` for a done step; `--json`; code root elsewhere via `docs/.agent/.code-root`. `docs_index.py` records each doc's citations and the reverse map code path -> docs.
- project-docs `docs_graph.py`: the corpus as one graph -- docs, section ids and cited code as nodes; links, doc mentions, code citations (with their `docs_links` state), frontmatter `relations:` / `superseded_by` / `derived_from` and hierarchy (directory `README.md` parents its docs, frontmatter `parent:` overrides) as edges. `around NODE [--depth N]` prints parent chain, children, neighbours and code status one line each; `path A B`; `json`. Bad edges never stop the load: `docs_drift.py --only graph` lists them.
- project-docs `notes.py query --all` lists every note in the tree.
- project-docs hidden notes: each Read/Edit of a source file appends one outcome row (`hit`, `no-notes`, `no-index`, `unmapped`, `truncated`, `error:<where>`) to `docs/.agent/.hook-log` (one rotation at 1 MB); injected text is capped at 9,500 chars, and the cut symbols are listed.
- project-docs hidden notes, Stop: a code-root file is checked for unextracted `@@` markers only when this session's Edit / Write / MultiEdit named it (the outcome log's `tool` field); the project tree keeps its full sweep. `@code/` entries of `.notes-hashes.json` resolve through the code root, so an unchanged annotated file no longer starts `notes.py stale`. `MultiEdit` joins the PreToolUse matcher.
- project-docs generated data tables: `docs_data.py` regenerates a table between `<!-- data:begin <file> [cols=..] [where=col=value] -->` and `<!-- data:end -->` from a `.csv` / `.jsonl` (dry-run; `--write`), refusing a data file with no producing command (csv `# <command>` first line or `<stem>.cmd`). `docs_graph.py` adds data-file nodes with a `cites` edge from the citing section, `STALE` when the data changed after the doc. New drift check `data-table`: a hand table whose body cells are >= 50 % numbers; existing ones enter the baseline at the next Stop, new ones block.
- project-docs hidden notes read Rust: `_lang_rust.py` (tree-sitter-rust) keys `///` and `//!` doc runs per symbol (struct fields `Type.$field`, trait impl members `Type<Trait>.name`, cfg pairs `name[cfg(...)]`, macros `m!`); a file the grammar reads only in part keys every clean item and `stale` prints `PARTIAL` with the skipped lines instead of the parse failing. `.rs` joins `SOURCE_SUFFIXES`; the tools that load backends gain `tree-sitter-rust==0.24.*` in their PEP 723 header.
- Setup installs the pm-kit rules on Antigravity and Codex (`setup.py --platform antigravity|codex` on `backup`, `compare`, `apply`, `remove`, `settings`, new `drop-old`; one with no home is skipped). Antigravity: one `~/.gemini/config/rules/agent-pm-kit-<rule>.md` per installed rule file, `trigger: always_on`, body `@[<rule>](<absolute path of ~/.agent-pm-kit/rules/<rule>.md>)` (inlined at load: one source; the absolute form is the one a live agy run loaded, `~/` was not shown to load). Codex, each home (`CODEX_HOME`, `~/.codex`, `~/.codex-*`): `AGENTS.override.md`, which Codex reads instead of `AGENTS.md`, generated whole = your `AGENTS.md` + the installed rule texts on every apply; `AGENTS.md` is never written and its hash is recorded (`compare`: `agents_md_changed`). `settings --platform codex` writes `rules/agent-pm-kit.rules`, a `prefix_rule(..., decision="forbidden")` per git hook/signing-skipping deny entry, checked with `codex execpolicy check`. pm-kit rule text in your `AGENTS.md` / `GEMINI.md` (e.g. from a personal rule sync) is listed as `older_pm_kit`; `apply` refuses while it is loaded; `drop-old` removes it on your yes. A file at setup's path that setup did not write is a conflict, never replaced; a failed write puts every file back.
- Rule modules: opt-in rule files for personal preferences, listed in `rules/modules.json` (name -> question, example, binds, settings keys; setup builds its questions from it) with their text in `rules/modules/<name>.md`. `setup.py apply --modules a,b` chooses the set (omitted: the recorded one; `""`: none), recorded as setup.json `modules`: one set per person, installed on every platform. The installed set `~/.agent-pm-kit/rules/` = core rules + the chosen modules, flat. `compare` lists module sections too (`"module": true`). `rules_sha` covers the core, the chosen modules and the module list, so the setup nudge fires once after this update. `lib/modules.mjs` `moduleOn(name)` tells hooks whether a module is on (rules declined: all off; no set recorded yet, e.g. before setup ran: on, the fresh-install default). `setup.py --selftest` guards the shipped tree: manifest entries = files in `rules/modules/`, no core rule names a module, every rule line in exactly one file. README lists the modules.
- Worker wrap-up reminder: the `pace` hook now also runs for workers (a worker session or a native `agent-pm-kit:<role>` agent; other subagents and researchers get nothing). After a tool call, at most once per `pace.check_s`, it reads the worker's own context and says once "start wrapping up" at `worker.wrap_up_pct` of its implementation cap and once, at the cap, the rules' at-the-cap action (commit, state note, stop). Silent below; the PM session is unchanged. `context_usage.py --agent ID` reads a native subagent's own transcript (`<session>/subagents/agent-<ID>.jsonl`).
- Worker cap extension: at its cap a worker commits and writes its state note, then stops or hands back `need <K>K: <reason>` with the id its cap message names; it never extends itself. The PM grants with `context_usage.py --extend K --session <id>` (a delegated worker's session id or a native agent id; same `context-extend.json` store as the PM's own extension) and resumes the same worker (T3 `t3_thread_send`, native `SendMessage`), or declines and continues with a fresh worker. The worker's `pace` hook stays quiet below K, then says the cap text again; a compaction of the worker's own thread ends the grant. `context_usage.py --json` reports the live extension as `extend`.

### Changed
- Rule Worker: a search result picks what to read, never what to report; the source is fetched, read and dated before it is cited, else reported `unverified` with its URL (req:230)
- Rules `roles.md` (PM keeps item state in the ledger) and `worker.md` (report ends with a `Status:` line; the `State:` warning is gone with `State:` lines) follow the ledger item state. Rerun `/agent-pm-kit:setup` to install them.
- `docs_state.py init` and `git_hooks.py --init` write `/docs/.agent/` to `$(git rev-parse --git-common-dir)/info/exclude`, never the tracked `.gitignore` (req:128); existing `.gitignore` lines stay. A fresh clone has no line until `init` or `git_hooks.py --init` runs (`--check` and drift `visibility` report it).
- Dispatch migration reminder (fix): it listed every `Nodes:` id (code paths, `req:<n>`, migrated docs) as legacy docs; it now names only the brief's nodes `docs_drift.py --legacy` marks (one `uv run`, 120 s bound), says so when none is, and says it could not be read (hookError) when the run fails.
- Hidden-note keys are `<path>#<symbol>` (`src/a/b.py#Picker.analyse`; the file's own note: the bare path), the grammar of doc code citations (L3b F6, R14, req:121). The dotted form (`src.a.b.Picker.analyse`) is gone from every command argument, `@@move`, `--package` (now a path), reports, the index and the injected notes; `a.py` and `a.java` in one directory are no longer refused. `Backend.parse(text)` names symbols below the file only.
- Release policy (L3f F1, manager 2026-12-08): the plugin version changes only at a release and the released commit is tagged; `tools/version_check.py` no longer demands a bump on every plugin change since the tag. A version below the nearest tag fails; one above it passes, with `release in preparation: vX.Y.Z not tagged` until its tag exists. README's Development section states the policy.
- One changelog (L3f F6): `plugins/agent-pm-kit/CHANGELOG.md`; the root `CHANGELOG.md` and the exact-copy check are gone. `version_check.py` (incl. `--notes`, the release body), README and the update notice read the plugin file.
- A declined migration is not offered again automatically, not at the next version either (L3f F4, manager 2026-12-08): the record's `delivered` mark holds the shown migration ids, so a new migration is still offered. Setup step 2 (`migrate.py list`) still lists every pending one. Option texts, the setup SKILL, the update protocol, the handoff-retire and personal-migration playbooks and the hook notice say so.
- Language texts (L3f F9): README and the `reply_language` option say lang-check checks Chinese (`zh*`) reply languages only; no new language checks.
- Change identity is content, the version stays the release label (L3f F1): migrations are re-checked when the plugin version or the set of migration files changes (`migrate.py list --record KEY`), and the setup nudge fires once per shipped rule set (`rules_sha`), no longer once per version.
- project-docs rules, layout v3 S2: SKILL.md "Where a fact goes" is the I3 table (memory.md and hidden-notes.md point to it), with plan lifecycle (I4) and the v3 tree; delegation-orchestrator §2/§3.2/§4 and the worker intake read code by the printed span; a brief's context ids are the module doc(s) and `path#Symbol`.
- Pace names a sampler overrun in the STALE quota line (req:101): when the newest `quota-sample/overruns.jsonl` row is newer than the account's reading, `pace.mjs` line and CHANGE text append `last sampler run did not finish (<n> min ago, sampling <platforms>)`; older rows or an unreadable file leave the text as it was.
- Stop-hook blocks fire once per finding, ever (req:95): `project-state.mjs` stop blocks once per unrecorded manager message key (state `~/.agent-pm-kit/project-state-blocked.json`), no longer every Stop; `notes-stop.mjs` `blockOnce` blocks once per report text across prompts and sessions (`MAX_BLOCKS` and the per-prompt reset removed); later Stops carry the finding as systemMessage / `pending`. `lang-check.mjs` unchanged (one block per reply, silent on `stop_hook_active`).
- One scratch home for temporary files (req:91): `rules/execution.md` section Scratch files -- `<checkout root>/.tmp/<task>/` (PM: `.tmp/pm/`; outside a git project `~/.agent-pm-kit/tmp/<task>/`), kept out of git by `/.tmp/` in `.git/info/exclude` (added on first use), deleted with its task; OS temp dirs only through self-cleaning code. Replaces the undefined "job directory" in `rules/worker.md`; the git.md wrap-up sweep deletes landed tasks' `.tmp/<task>` in the main checkout.
- Haiku impl caps raised (req:92, manager 2026-12-07): `worker.caps_k` `haiku:native` 150 -> 200, `haiku` (delegated) 200 -> 250; wrap-up starts at 70 % of the cap and Haiku's measured first code edit is at a median 162K (range 109-238K).
- Codex and Antigravity T3 delegates are routed end to end (req:85, L3d F4): one table `route_log.PROVIDERS` maps a providerInstanceId prefix to harness + effort option id (Claude `effort`, `codex` `reasoningEffort`, `antigravity` `thought_level`); the dispatch hook passes the raw provider + `target.options` and route_log derives harness, effort (else the brief's `Effort:` line) and budget (`codex` -> `@codex`, antigravity -> the model's quota group). A Codex dispatch no longer fails with "no routing harness"; `route.py rank` picks an Antigravity cell's quota group by vendor, so a Claude model on Antigravity (`opus ... antigravity`) gets its `Claude and GPT models` budget instead of `none`.
- Routing rows carry `project` (L3d F3 + F5a): the dispatch hook records the dispatching session's main repo root (parent of `git rev-parse --git-common-dir`, forward slashes; a linked worktree maps to its main checkout), outcome rows the caller's. An attempt is (project, task, candidate): two projects' same task no longer merge. `route.py record` / `route_log.py outcome` close only the caller's project's attempt (`--project DIR`, `--project '?'` for older rows without one); `route.py audit` lists the caller's project (`--all`: every project, `?` included); `docs_state.py show`'s routing line lists this project's only.
- Per-project learning in the routing model (L3d F5b): the logit gains `p_j + q_jk + r_jck` (project, project x kind, project x cell x kind), partially pooled with total sd `route.sigma_p_logit` (new config key, 0.5, unfitted) split by RHO; a project with few rows shrinks to the pool's pick, rows of project `?` feed the pool only. `route.py rank` scores for the caller's project (`--project`, default the cwd's repo) and prints its own outcome count for the kind; below `route.project_min_n` (new, 20) it says the project term rests on few rows and the PM judges whether to follow BEST (JSON: `project`, `project_outcomes`, `project_thin`).
- One `Task:` rule (L3d F2): the dispatch hook's ledger task uses quota_lib.TASK_LINE_RE's one-token form (parity test); a prose `Task:` line gives task null in the ledger too.
- A refused routing row (no valid Task: line, a provider with no harness) is told to the PM in the same PostToolUse: `routing row refused: <reason>` (L3d F8), besides its hook-errors row.
- An accepted T3 `task_cancel` of a recorded dispatch also writes routing outcome `abandoned` for that task's open attempt in the project (L3d F9; `route_log.py outcome --if-open`: no attempt -> nothing).
- `docs_state.py show` is read-only (L3a F7): a finished incremental migration (`migration: incremental`, no legacy doc left) is reported by `show` as `... the next `rec` removes the `migration:` line`; every successful `rec` removes that line (rest of `.project-docs` byte for byte) and prints `migration incremental done: ...`; a rerun is a no-op.
- Worker wrap-up cap by brief Kind: one table, `lib/worker-caps.mjs` (`mechanical` -> `one_concept`; `bounded`, `unknown`, `design`, `plan`, `review`, `test` -> `impl`; `research` -> none; `tooling` is the worker's own choice), read by the pace hook and the session-start cap line. A `mechanical` brief is now reminded at the `one_concept` cap (450K by default), no longer at `impl`; the reminder names the sub-key.
- Quota staleness has one rule: quota_status's per-platform default (sampler cadence + 2 min, at least 5). The pace hook and `route.py` no longer pass their own threshold; the pace stale text reads `quota reading STALE`.
- A falling 7 d reading (negative rate) keeps its sign in quota_status and reads `keep (falling: used7 went down, no rate)` instead of `no rate yet`.
- rules/decision-gate.md "Where a fact lives": the personal store holds facts about the manager, their feedback and cross-project tool traps; platform memory is no home. project-docs names platform memory as `history`-tier recall. setup.py `codex_override` appends the personal INDEX.md when present.
- project-docs: in a PM session the docs drift findings ("docs_drift reports N new finding(s)..."), the `one_line` reminder and the opt-in notice no longer arrive at Stop, where they started an extra model turn the UI collapses: `notes-stop.mjs prompt` (new UserPromptSubmit hook) adds them as context to the manager's next prompt. Same text, same "new since last report" baseline, each finding reported once; a live worker's files still go to that worker. A worker session keeps them at Stop, blocking, so it fixes its own links before handing back. `@@` note checks stay at Stop for both.
- rules/decision-gate.md "Where a fact lives": Claude Code auto-memory is per project and seen by that platform only; it holds facts about the manager, never a project fact.
- Worker state line renamed `State:` -> `Status:` (`rules/worker.md`): `State:` is the item-state grammar (`STATE_VALUES`, read inside id'd sections), so a worker's line in a note under `docs/` was taken for an item's state and fired the `state` drift check.
- Quota report language (L3c F17): the page ships English and Traditional Chinese (any `zh*`); another `reply_language` now gets English with a notice on the page naming the code. quota-report SKILL.md states this instead of "in the configured reply language".
- `route.py rank` (L3d F7, F11, F14): the sensitivity line (sigma_u x0.5 / x2, FLIP) is gone, computation included: it flipped on every kind and carried no decision; the top-5 table lists one row per cell chain (its best budget), not budget copies; the stale-benchmark warning is per source (`bench_lib.stale`, as `bench_refresh.py check`): one fresh source no longer hides an old one. JSON: `bench_age_days`, `flip`, `x` -> `bench_file`, `bench_stale`.
- `worker.caps_k` gains runtime entries `<family>:native` for native `Agent` role agents (resolution: `<family>:native` -> family entry -> `default`); worker sessions started by delegation read the family entry. Haiku implementation cap: native 150K, delegated 200K (was 450K for both). The cap line at session start and in the role agent's start note shows the value for its runtime.
- PM context bands `context.bands_k` raised: stop at the top of the <= 5 % cost band (no report-cycle margin below it), land and scope up by the same step. Opus / default 285 / 315 / 333K (was 270 / 300 / 320), Fable 300 / 345 / 365K (was 280 / 330 / 350).
- Rules split into core + seven opt-in rule modules (personal preferences; setup asks one yes/no question each, default yes on a fresh install): `language` (English for code, docs and worker traffic), `reply-shape`, `source-tags`, `writing`, `line-breaks`, `commits` (Conventional Commits, no attribution trailer, task-named branches; owns the `attribution` settings snippet), `efficiency` (grep first, batch calls, one filter per call). The `reporting` and `writing` rule files are gone; their kit-contract lines moved into core: `decision-gate` (a claim rests on what was read or run; grep the plan before proposing, plan-changing items listed apart; instruction files describe the current design; docs -> code reference direction, hidden notes, API docstrings kept), `roles` (confirm a destructive action first), `execution` keeps the wait-in-turn rule. `git` and `execution` keep only core lines. The Worker side of `lang-check`, the session note's "Report to the PM in English" and the language note's workers-stay-English sentence follow module `language`; `setup.py settings` merges `attribution` only with `commits` (off: listed in `skipped`, setup's earlier value reverted where unchanged). A non-Claude worker's brief pastes `rules/worker.md` plus the installed worker-binding modules. Antigravity import body: a state path holding `)` is refused (agy's include pattern ends the path there); spaces and `(` pass.
- project-docs Stop reminders follow the writer: drift findings and `one_line` reminders on a file another session wrote last (Edit / Write / MultiEdit) wait for that session's Stop while its transcript was written in the last 600 s, so a PM no longer gets them for a doc a running worker is still writing; a file no session logged (a shell write), or whose writer went quiet, goes to whoever stops. The notes-context log moves to `docs/.agent/.hook-log` (written wherever `docs/.agent/` exists, ignored by the corpus repo), logs edits of corpus `.md` files too (outcome `doc`), and each row carries the session's `transcript` path. Migration `0.1.19_hook_log_ignore` (project) gives existing corpora the ignore line and untracks a log the snapshots committed.
- Rules: execution Efficiency names batching: calls that take no input from another call's result go in one response (one request, one cache read of the prefix).
- Worker routing has one mechanism: `route.py rank <kind>`; BEST is the pick, a failed round escalates to the chain's next step, and the PM records each ended attempt with `route.py record` at merge. The delegation-orchestrator keys `routing.mechanical|bounded|unknown|design|research|escalation|sprint` are gone; their values ship as `route.pin` defaults per kind (bounded `haiku max`, unknown `opus low`, design / review / plan `opus medium`, research `haiku xhigh`, mechanical / test `haiku high`), so routing behaviour is unchanged until the manager unpins a kind whose own outcomes support it (`config.py set route.pin.<kind> off`). SKILL §2 rows keep their entry rules and worker limits, §3.1 lists the kinds, a brief carries `Kind:` (and `Effort:` when the call names none). Sprint routes by kind like Normal. `docs_state.py show` adds one `routing` line naming the open routing attempts (dispatch rows with no outcome), so a missing `record` stays visible.
- A worker's account has one mechanism too: `route.py rank` (BEST's `@budget`); the hand order of delegation-orchestrator §2.1 "New worker" and §2 pipeline step 4 is gone from the skill. `quota_status.py` `price` now places each account by its mode: `burn` / `unlimited` 0, then Sprint (price capped at `mode.sprint_ratio`; a Sprint account with no rate reads that cap, before: 1), then Normal / keep (between `mode.sprint_ratio` and `mode.savings_ratio`; a fast 5 h window no longer prices a Normal account past a Savings one), Savings last (floor `mode.savings_ratio`, unchanged); Stop and Hold5h stay gated. Equal prices go to the account furthest behind its linear share. New key `route.separate` (shipped `{"opus": "burn", "haiku": "pace"}`): a model family's candidates on the other class's accounts are dropped while its own class has an account that is not Stop, Hold5h, stale or Savings, so each account's quota log stays dominated by one model; `rank` prints a `separate:` line when it dropped any. Set a family `off` once its quota_fit weight is known.
- Setup's per-rule merge (a chosen subset of rule files) is retired: the core rules install whole (import) or not at all (skip); preferences become modules. `compare` and `apply` refuse while setup.json still records the merge choice, until a migration converts it. `0.1.19_rules_dir` on a block that listed fewer rules links the whole set and names the added files in its plan.
- Routing dispatch rows come from the dispatch hook: a brief's `Kind:` line appends one `dispatch` row to `<state>/routing/log.jsonl` (model, effort, budget = the worker's account, `src: hook`). `route.py pick` and the `route_log.py dispatch` writer are retired; `route.py rank` prints BEST and writes nothing. Existing routing rows stay readable.
- delegation-orchestrator PM flow (P2 review): a capped or escalated worker continues from the capped branch (brief: `git merge <capped branch>` first; state note committed there); on landing `rec` `state` null deletes the item's `State:` line; a `blocked on <X>` hand-back -> `held <X>`; §7 names the ledger `adopt` row as the precondition of `rec` and the Stop gate, and `pending` for an option answer's key; new §8a wrap-up checklist (worktree sweep, unpushed branches, AWAY report, keep-alive off, `show --clean`); §10 says what to do on each hook block or notice (config-links, bootstrap update / migration, lang-check, dispatch-log incremental migration). Bindings: native T3 `Agent` reports as the tool result; keep-alive session id from the transcript file name; a Claude Code CronCreate wake is recorded `isMeta` + `promptSource: system`, not a manager message (new fixture `cc-cron-wake.jsonl`). The PM session note no longer says state is injected where there is no `docs/.agent`.
- `route.py rank`: about 3.5x faster (each model pair's success probability is computed once and shared by its budgets; gated chains are filtered from one scoring pass, not re-scored). The top 5 lists scored chains only; unscored ones are one count line. With no scored chain, a `route.pin` for the kind is the BEST line (with why it is not available); without one, the BEST none line names the missing pin. `--json` `pick` is the chosen chain, `unscored` the count.
- project-docs: the private corpus belongs to the repo, not the checkout. From a linked git worktree every tool and hook resolves the main checkout's `docs/.agent` (through the git common dir, cwd mapped to the same relative dir), so workers in worktrees run `docs_graph.py around`, `docs_state.py` and the notes hooks, and PMs in several checkouts share one ledger (one `req:<n>` sequence) and one `.project-docs`. A worktree's own `docs/.agent` is never read; the Python tools refuse it. Submodules and worktrees of a bare repo stay their own roots. `owner: <name> [<checkout>]` in the shared `.project-docs` names each checkout's PM (checkout absolute or relative to the project root; none = the project root's checkout). `--code-root DIR` resolves against the cwd (`--code-root .` in a worktree checks that worktree's code); `docs/.agent/.code-root` stays project-relative. `context_usage.py --state` finds the ledger by the same rule.
- A cancelled or lost worker no longer stays `running`: the dispatch hook writes a `report` row status `cancelled` (with the reason) when T3 accepts a `task_cancel` of a dispatched, unreported task; a native `TaskStop` is already reported by its `killed` notification; `docs_state.py rec` key `close` {<dispatch id> | <item>: "<reason>"} ends one no event will (`report` status `closed`). These ended statuses free the worktree (`removable` when clean and merged) and never count as a hand-back: no review line, no missing-commit anomaly.
- Manager-request gate: an answer to the PM's AskUserQuestion options is a manager message like a typed prompt: keyed by its own `user` record (`<session8>.<record8>`), listed by `project-state.mjs pending`, required by the Stop gate, recorded with `docs_state.py rec`. It is matched by the AskUserQuestion tool_use its tool_result answers, never by text; its text is `<header>: <chosen label>` per question (a multi-select's labels comma-joined, the typed "Other" text as written, a note appended). A declined or errored question and every other tool result stay out. `null` in `rec` `msgs` is now only for a reply that decides nothing; a reply that approves or picks records `at` + `record` (SKILL texts, `docs_state.py --help`, the block reason).
- project-docs: git for a code root on a WSL distro's share (`\\wsl.localhost\<distro>\...`, `\\wsl$\<distro>\...`) runs inside that distro, not through Windows git over 9P (slow, blind to WSL symlinks, and the host's `core.autocrlf` made clean worktrees read `dirty`). The tier is a capability probe per distro per process: the root's path names the distro and `wsl.exe -d <distro> --exec git --version` answers. One long-lived `wsl.exe` per distro per process carries every git call (one launch per run instead of one per call); a coprocess that dies or sends nothing for 10 s is killed with one stderr line, and later calls start one `wsl.exe` each. Probe failed: host git for the process, reported as `git_runner` in `docs_state.py show --json`. Every git call, both tiers, passes `--no-optional-locks` (a read never refreshes an index; a killed call leaves no `index.lock`). Needs `wsl.exe` on the host and `git` + `sh` inside the distro.
- project-docs `docs_graph.py candidates` nominates splits by `size` (a doc one `Read` cannot take: over 2000 lines or ~100 KB) and `growth` (bytes added since the doc's `one_line` took its current value, from git; threshold from the measured gap), and lists `unmeasurable` docs (history starts with the current `one_line`, or never committed). The `one_line` wording split (conjunction / `;`), the `one_line` Jaccard merge and the module-docstring wording split are gone: 0 real of 78 nominations on the first migration. The Stop hook adds a write-time reminder, once per change and never a block, when a turn creates a doc, adds a `##`/`###` heading or adds a top-level symbol to a Python module with a docstring: does the `one_line` still state the whole content.
- project-docs layout: retired = under `docs/.agent/archive/`, which mirrors the live tree (`archive/legacy/` for older layouts); `kind: archive` and `status: stale` are gone. `kind` is derived from location (`memory/`, `report/`, top-level `reference/` docs, `papers/<p>/README.md`, index READMEs, and their archive mirrors) and written only in working sets; `run-evidence` -> `evidence`, `working-state` -> `state`. `docs_frontmatter.py` refuses a kind its path restates or contradicts; new drift checks `kind` and `archive-mirror`; archive exemptions key on the path. `docs_state.py show` lists a report only while its `## R<n>` section has an open `State:` or none yet. A corpus still carrying the old values shows them as `kind` drift findings until migrated.
- Frontmatter `part_of` renamed `parent` (no corpus used it); `relations` is the one list field.
- Rules: decision-gate 6 removes the old by default (no fallback, shim or dual path; a risky removal goes to the manager; docs retire the old inline; one main line per concept, a second path needs an accepted reason); writing.md adds `## Instruction files` (keep a line only if an agent would act differently without it; current design only, no transition text). Skills, rules and references cut to what changes behaviour; setup reports existing content (the user's own or an older pm-kit version's) with a proposed action and writes only the user's choice.
- docs_drift `deleted-path` check removed: its GONE / MOVED cases are `docs_links.py check`'s, one resolver for a cited path's fate.
- Shipped text (project-docs skill and references, delegation-orchestrator, setup, decision-gate rule) follows the 0.1.18 private layout: visibility = location; `docs/.agent/` holds memory, report, plan, papers, reference, archive, hidden-note and the ledger (`.ledger.jsonl`), `docs/` outside it is public (reference, index kinds only).
- Account policy `catch-up` (retired) loses its read-time shim: `RETIRED` in quota_lib and config.mjs, the drop on write and quota_status's `note` line. Migration `0.1.19_catch_up_pace` (global) rewrites a stored `catch-up` to `pace` in `accounts.json`; until it runs, a stored `catch-up` is an unknown policy: the table row, shown as `policy catch-up`.
- project-docs hooks take the source suffix list from one JS constant, `lib/paths.mjs` `SOURCE_SUFFIXES`, instead of two literals.
- project-docs hidden notes: a file of a code root's checkout or worktree (`docs/.agent/.code-root`), inside or outside the project tree, reads its notes under `@code/<rel>`; a worktree of the project's own repo reads them project-relative; the project is the file's own corpus (a worktree maps to its main checkout), else the session's cwd project when its code root holds the file.
- project-docs `notes.py` writes the same keys: the project (`PROJECT`, corpus and notes tree) and its code root (`CODE`) are separate roots, and code-root files are filed under `@code/<rel>` (identity `@code.<dotted path>`; a project file or directory named `@code` is refused). `extract` and `pending` take `--checkout DIR`, a worktree of the code root; every other command, `stale` included, judges the primary checkout. Projects without `.code-root` are unchanged.
- project-docs hidden notes are stored as notes only: one `docs/.agent/hidden-note/<path>.note` per annotated source file (`## <symbol>` + text, source order), replacing the annotated stubs (`.pyi` / `.java` skeletons). Every `notes.py` command reads and writes the store; a write is read back before a marker is stripped. A note whose symbol disappeared stays in place, reported LOST by `stale`, instead of blocking the write as an orphan. `rehome` moves `.note` files. The Python backend reads symbols with the stdlib `ast` (same keys as before, checked against griffe on 1,163 files); `notes.py` needs no griffe or mypy. Migration `0.1.19_notes_store` (project) converts a stub tree with `notes.py migrate-store`, checks `query --all` against the stubs' notes, then deletes the stubs; a `.note` file written before it ran is merged, a conflicting note refused; until it runs, notes held in stubs are invisible to notes.py and the hooks.
- Claude rules load through `<config>/rules/agent-pm-kit`, a directory link (junction on Windows, no admin right; symlink elsewhere) to `~/.agent-pm-kit/rules/` (Import) or nothing (Skip). Setup never writes CLAUDE.md; the `<!-- agent-pm-kit:begin -->` import block is retired. `setup.py apply` links every dir of a config-links group (mirrors share CLAUDE.md, not `rules/`); a real dir or foreign link at that path is reported as a conflict and never replaced. `remove` deletes only its own link. `compare` and `apply` refuse while a CLAUDE.md still holds the old block. Migration `0.1.19_rules_dir` (global) backs up each CLAUDE.md, removes only the marked block, creates the link and verifies it; a failure puts CLAUDE.md back.
- HANDOFF retired: project state is derived, never a file the PM keeps. `hooks/project-state.mjs` replaces `handoff-state.mjs`: SessionStart (`startup|resume|clear|compact`) injects `docs_state.py show` + `context_usage.py --state`; a PM in an adopted project must record every manager message with one `docs_state.py rec` call per turn (`msgs` / `state` / `commits`), and the Stop hook blocks until it has. Item state = `State:` lines on plan headings; manager requests, dispatch / report rows and commit hashes = the ledger (`docs/.agent/.ledger.jsonl`); landing = git. Briefs carry `Nodes: <item id> [<context ids>...]` as line 3; workers run `docs_graph.py around <id>` first and write no state. Compaction needs a clean point (`docs_state.py show --clean`), no `Now` write. Rules: `roles.md` PM line names `docs_state.py show`, `worker.md` gains the intake bullet; installed copies follow via setup. Migration `0.1.19_handoff_retire` is the first `guided` kind (`KIND = "guided"`, `PLAYBOOK`): the runner reports the playbook (`skills/setup/references/handoff-retire.md`) and runs nothing; the PM follows it per project with the manager's approval, then `docs_state.py adopt` starts enforcement. Removed: `handoff-state.mjs`, `handoff.now_max_kb` (a leftover user value is ignored and listed by `config.py show`), `DOCS_TABLE.HANDOFF`, `_project.HANDOFF`, the HANDOFF paragraphs of both skills and their bindings.
- Ledger `docs/.agent/data/ledger.jsonl` -> `docs/.agent/.ledger.jsonl` (machine state beside `.drift-state`), tracked by the docs/.agent repo: no `data/` ignore line, `.ledger.lock` ignored, so the docs-snap history holds the manager requests. `data/` is no longer a known directory. Migration `0.1.19_data_dotfile` (project) moves the ledger and removes `data/` once empty; it sorts before `0.1.19_handoff_retire`, whose probe reads the ledger.
- project-docs migration tools: `docs_frontmatter.py` merges each map entry into the existing block (`null` deletes a field, unnamed fields stay) and refuses per entry (listed, the rest applied, exit 1); every doc writer keeps the file's line endings (`_project.read_doc` / `write_doc`); `docs_split.py` rewrites links inside moved sections for the new depth, writes stub frontmatter, gives the set README index markers and keeps a `README.md` source in place when INTO is its own directory; `docs_move.py` takes `OLD NEW` as two arguments, rewrites bare ledger nodes (`report/R2.md`), lists instead of rewrites matches outside `docs/` (root `CLAUDE.md` / `AGENTS.md` excepted); `docs_readme.py` resolves a root-relative dir; `docs_state.py show` flags `State: queued` outside a live plan and a landed commit under any open state (`held`, `ask`, `manager` too).
- project-docs migrations: `0.1.18_docs_private` also migrates a hybrid layout (docs/.agent exists while memory/report/plan/papers/archive, HANDOFF.md, hidden-note or .project-docs sit in public docs/) into the existing docs/.agent, committing into its repo when it is one and refusing an entry present on both sides; a host folder that is no git repo skips the .gitignore step; the .gitignore keeps its line endings; pre-0.1.18 `.drift-state` / `.codex-drift-state` are dropped (re-seeded on the first Stop). `0.1.19_data_dotfile` merges two ledgers by `ts` (refuses overlapping spans). The Stop drift baseline compares findings without line numbers, by count per key. `docs_drift.py`: archive/ exempt from `orphan` and `uncovered`, `evidence/` dirs from `uncovered`; `docs_move.py --archive` no longer creates archive READMEs. New `docs_landed.py`: code-root commits naming an item, for the migration's landed check. handoff-retire playbook: step 3 lists CLAUDE.md / AGENTS.md / scripts hits on HANDOFF, classifies only the open frontier and moves HANDOFF verbatim to archive/legacy/ (no row dropped), a status-vocabulary rule with archive before the frontmatter rewrite, and a landed check per open item.
- project-docs derived landing: the dispatch hook records the worktree a worktree-isolated call created (`worktrees` [{path, branch, base}], matched by the admin entry's creation time between the call's tool_use record and the hook); `docs_state.py show` derives landed from that branch (merged into the default branch = landed, reported and unmerged = review) with no hand `rec commits`, lists a running dispatch's worktree `in use` instead of `removable`, splits `Nodes:` on commas (old ledger rows normalised on read), flags a dispatch node no doc defines, and flags a landing under an open `State:` only when the line was not rewritten after the merge (docs repo blame vs merge time). The dead anomaly copy in `docs_graph.py` is gone.
- project-docs incremental migration and own docs: migration `0.1.19_handoff_retire` offers the Manager three options (full now / incremental / later; `OPTIONS`, relayed by the migration notice; `migrate.py list` carries `options`). Incremental = `migration: incremental` in `docs/.agent/.project-docs`: `docs_state.py show` reports the legacy docs left (group `migration`, derived by `docs_drift.legacy_docs`, never stored) and removes the line when none is left; the dispatch hook reminds the PM to have each task migrate the legacy docs it touches. A project's own documentation system is declared read-only by an `.external-roots` line inside `docs/`: drift, graph, `docs_move`, `docs_frontmatter` and migration 0.1.18 leave it alone; its files stay citable.

### Removed
- `acct_cutoff` in `accounts.json` (L3c F15): nothing wrote it, so attribution of a session without a `session-acct.jsonl` row now always reads the config dirs' `history.jsonl`, else the default account. A value set by hand is ignored.
- Routing x features (L3d F6): `route.py rank --files` / `--root-cause` and the model's beta term; nothing recorded them, so beta was fitted from its prior only and shifted P by an unfitted term.
- project-docs `notes.py sync` and `drift` (stub regeneration), `--accept-orphans` and the ORPHAN report: with no stubs there is nothing to regenerate, and `stale` reports a vanished symbol as LOST.
- Task attribution drops the older brief patterns (a backticked task name, a `state/<name>.md` path) and the `task_src` field. A worker brief without its `Task: <name>` line is untaskable: `quota_fit.py --by-task` counts it as untagged, `context_usage.py` shows `?`. `--by-task` loses its src column. Old sessions lose task attribution.
- Claude sessions with no session-acct row count as delegated only by an exact `delegate_task` brief: the prompt-shape fallback (`DELEGATED_RE`) is removed on that side. Codex keeps it, its only delegation signal.

### Fixed
- Every note key is citable (L3b F7, R13, req:121): trait impl `Type<Trait>.name`, generics `Foo<u32>.new`, macros `m!`, cfg keys `f[cfg(all(a,b))]`, Java overloads `run(int,String)` now parse as `` `path#Sym` `` mentions and `[label](path#Sym)` links (parentheses in a link target pair up).
- Java varargs stay in an overload's key (`run(int,String...)`); they were dropped, so `run(int, String...)` collided with `run(int)`. A note on an overloaded varargs method reports LOST under the old key.
- `notes.py pending --staged` sees a staged path with a space (git output read NUL-separated).
- The commit gate (`pending --staged`) skipped a renamed file: an `@@` marker in a staged rename is now caught.
- Hidden notes in a linked worktree (L3b F1): `notes.py extract` / `pending` started there read that worktree, so the pre-commit gate judges its staged `@@` markers (it passed them before) and no `--checkout` is needed; the Stop hook also sweeps the session's own worktree.
- Hidden notes with a grammar that does not import (L3b F2): `notes.py` refuses the run instead of reading the tree without that language (false STRANDED, notes dropped from the index, digests pruned).
- Stop hook with a failing `notes.py stale` (L3b F3): blocks once with the error and logs a hook-errors row, no longer silent; not started again until something it reads changes.
- Notes index missing or older than the `.note` files (L3b F4: a clone, a pull of the corpus, a delete): every `notes.py` command and the Stop hook rebuild it; `stale` no longer crashes without it.
- Rename proposals (L3b F5): a committed or merged rename is paired from the HEAD stamped at the last write, not from the staged set alone; a staged rename of a non-source file no longer stops `stale`.
- Worker Stop (L3b F8): a pending-markers or missing-gate notice no longer skips the docs drift check.
- Migration re-check was keyed on the plugin version alone (L3f F1): a checkout that gains a migration without a bump (a `directory` marketplace) now offers it (see Changed).
- Session-start notices (L3f F2): each is built under its own guard and recorded as delivered only after it was emitted; before, one failing notice lost the others that were already marked.
- A failed background run (`migrate.py list --record`, `personal.py sync`) writes one `hook-errors.log` row with its exit code and last output line (L3f F3); it was silent and retried forever.
- Global-scope migrations were recorded and offered once per project, and every cwd (temp and scratch dirs included) got a record entry (L3f F4): one `global` entry per host, project entries only for project roots. `migrate.py --scope global|project` limits list / plan / apply, and the notice's commands use it so they run only what it lists.
- Texts (L3f F8, F10, F11): `setup.py restore` is described as undoing the two backed-up files only, README Uninstall names `memory remove` and the personal link; config-links texts say what is repaired and what `relink` makes; project-docs hook texts carry the sticky-note header; the migration notice from the pace hook is labelled `hook:pace`.
- Plugin tests copy the tree without `__pycache__` (L3f F7).
- `route.pin` never picks an unscored escalation (L3d F1): BEST = the top scored chain starting with the pinned cell, else the pinned cell alone; it took the first chain starting with the cell, scored or not.
- SKILL.md `route.py record <task>` (one token, as the log's task id; L3d F12); `tools/bench_refresh.py` docstring: it validates only, fetches nothing (L3d F13).
- One atomic replace for every writer (req:119): `_paths.replace` retries a Windows-refused replace (a reader holds the target; 26 of 2000 writes failed) for `LOCK_WAIT_S`, then raises and removes its temp. `lease.py`, `quota_sample.py` (its `save_state` and fixed temp name are gone), `usage_refresh.py` (its own `write_json` copy is gone), the quota cache, `schedule.py`, `setup.py`, project-docs `write_doc` and the 0.1.19 ledger migration use it; Node `lib/lockfile.mjs` `writeFileAtomic` / `renameRetry` (same bound, parity-tested) serves `bootstrap.mjs`, `migrations.mjs`, `statusline.mjs` and `config-links.mjs`, whose `config-links.state` write was not atomic.
- `usage-now.json` (statusLine and `usage_refresh.py`) and `tools.json` (`schedule.py install`, `setup.py antigravity yes`) have two writers each: both now read-modify-write under `_paths.locked` / `lockfile.mjs` locks; a statusLine refresh that finds the poller's lock renders without writing.
- The pace hook keeps the previous context band when `context_usage.py` outruns its tool budget, logs the timeout to `hook-errors.log` and emits no `CHANGE` line; it showed `context_usage gave no parent line` and a false band change.
- Node hook tests stay green under parallel load: test waits are quiet time x `TEST_LOAD_FACTOR` or wait for an event, and a pace worker check that outran the hook's tool budget is repeated, as the hook does. The project-docs selftest gives its live coprocess the test bound, not the product's 10 s frame bound. Product fix: on Windows a state file write (`_paths.write_json`, e.g. the migration record) failed when another process was reading the file; it now retries.
- `selftest.py` (req:114): its 37 legs run as concurrent child interpreters (`-j`, default cpu count // 2; own scratch HOME each) beside the main sequence, 373 s -> 164 s alone on a 20-cpu Windows host; `test_migrate.py` runs its TestCase classes the same way (188 s -> 90 s). The coprocess no-hang checks bound by the configured deadline + `COPROC_FRAME_S` instead of a host-speed guess, and an answering fake no longer gets a 0.5 s deadline a slow interpreter start could trip.
- Local CI hang guards (req:114): a command or leg of `selftest.py`, a TestCase class of `test_migrate.py` or a step of `tools/ci_local.py` past its time bound (slowest measured x `_paths.TEST_LOAD_FACTOR`) is killed with its process tree and fails naming what ran (`ci_local`'s FAIL line ends `(timeout after N s)`). Steps run with `PYTHONUNBUFFERED`, so a killed step's log shows how far it got: the 2026-12-08 "hang in own_docs" was a block-buffered log of a slow run. `_paths.kill_tree` reaches descendants in their own process groups on POSIX too. `selftest.py` no longer leaves its temp dir behind on Windows (git's read-only objects) and removes `project-docs-selftest-*` dirs older than a day.
- `personal.py` reads a YAML-quoted frontmatter value (`description: "..."`, Claude auto-memory's form) as its text: migrated entries kept the quotes in INDEX.md.
- `quota_series.py --stop5` defaults to 100 (the account's real 5 h limit, no margin), as SKILL.md §2 states; it was 90.
- The `sample` job runs the codex sampler only when the codex CLI is found (tools.json or PATH): a Claude-only host printed rc 1 every 5 min; now `codex: off`.
- `quota_status.py` with no usage log prints one stderr line naming the log and setup SKILL step 7; stdout stays empty (the pace hook reads it).
- project-docs `docs_drift` dangling check: a markdown link resolves from its own file's directory when the target is a file in the repo, so `../../../../plugins/...` links from a plan no longer read as `does not exist`; a link that leaves the repo still dangles, since a clone lacks it. A bare name's finding now says what it searches (the corpus or a declared root), not `anywhere`.
- project-docs Stop drift check: a worker's Stop blocks only on new findings in files it wrote this session (Edit/Write rows in `.hook-log`); every other file's findings are held for the PM's next prompt, as a live writer's are. A finding's baseline key is its file + kind + backticked targets, not its wording, so a `docs_drift` release that rewords a message re-fires nothing. Before, a T3 worker in a linked worktree was blocked by 8 old findings in main-checkout files it never touched, reworded by the dangling-message change above.
- project-docs `docs_state.py show` group git: a T3 delegate's worktree read `removable` while its worker ran, so the PM could remove it mid-run. T3 `delegate_task` returns before T3 adds the worktree, so the dispatch row recorded none (40 of 46 worktree-isolated rows). The dispatch row now records `since` (the call's start), and `show` reads a linked worktree born after a running worktree-isolated dispatch that recorded none began, and recorded by no dispatch row, as `in use` (rows without `since`: their `ts`).
- Worker intake can run as written. `rules/worker.md` Intake names `uv run --quiet` and where the path comes from: the one-line `Intake command` that `session-note` puts in the Worker note (SessionStart) and in a native role agent's note (SubagentStart). delegation-orchestrator §4 gives a non-Claude worker's brief the same command. Before, the rule named neither a runner nor a path: plain `python` fails (tree_sitter_java missing) and a worker has no `$T`.
- project-docs `_lang.py`: a missing tree-sitter grammar no longer aborts. `backend_for` imports only the grammar its suffix needs; a citation whose grammar is absent reports `grammar for .java does not import: <why>` instead of a traceback.
- project-docs `docs_index.py` and `docs_drift.py`: the `! SUPERSEDED` marker is read in the form the texts prescribe (`! SUPERSEDED <date> by <id>`, bold spellings too); the head check flags `! UNKNOWN` (known bad).
- project-docs `docs_state.py rec`: `at` without `record` is refused; an open request is recorded without `at`.
- project-docs: retire a doc with `docs_move.py --archive`, never by hand: `rm` leaves inbound links dangling until the Stop drift block catches them.
- project-docs: `docs_state.py show` is documented as the one write it makes (the removal of a finished `migration:` line), not as read-only.
- delegation-orchestrator `dispatch_cost.py`: the module docstring's first line is 14 words (the tool-convention limit is 15).
- project-state Stop gate: the unrecorded-messages text names the open-request form (`text` only; `at` only with `record`), as delegation-orchestrator and `docs_state.py --help` do; before, it named only `null` and `at + record`.
- delegation-orchestrator quota texts follow the code: Windows sampler named logon-bound (setup step 7, SKILL §10); Hold5h hook line ends at forecast recovery as well as the 5 h reset; attribution order, account-line key and label, remote-import single-default-account assumption, band and warn_k derivations, sampler forced poll, cache memo list, Antigravity reading rule and the `export_usage.py` name in comments.
- project-state UserPromptSubmit hint: a typed prompt now gets its `manager message key` hint in the same turn. UserPromptSubmit runs before Claude Code writes the prompt's transcript record, and the key was `<session 8>.<record uuid 8>`, a uuid the payload lacks, so the hint never fired and the PM learned each key from a Stop block. A typed prompt's key is now its `promptId` (= payload `prompt_id`), one key function for hint and Stop gate (`sticky.mjs` `managerMessages`); an option answer keeps its record uuid (it shares the turn's promptId), a steer its `source_uuid` (an unwritten steer still gets no hint: Stop blocks once). `dispatch_cost.py` anchors a msg row by promptId too.
- Windows: the migration runner a PM session start launches no longer opens a visible Windows Terminal window: `lib/detach.mjs` starts it through a detached node launcher that runs it with a hidden console its whole subtree inherits (a detached `uv` left its `python` child to allocate a new, shown console). keepalive, notes-stop and statusline child processes also start hidden.
- Migrations keyed a session started inside `docs/.agent` by that directory, not the project: one root walk (`findRoot` in `lib/paths.mjs`) serves project-docs and migrations, both skipping `docs/.agent`. A project may see its migration notice once more.
- docs-snap: a stale git lock (`index.lock`, `refs/heads/<branch>.lock`) stopped docs commits silently; now one hook-errors row per session names the lock (never removed).
- notes-stop: in a git worktree (`.git` is a file) the Stop gate check was skipped; it now reads the common git dir.
- docs_drift orphan check no longer flags `docs/.agent/README.md` (the private corpus's top index).
- Install report: an account name that is a common word (`user`) masked that word everywhere; the name is now masked only as a path segment or identity value.
- Project root is one key for every tool: the nearest `docs/.agent` inside the nearest git repo (a corpus above that repo is another project's), else that repo; with no repo, the nearest `docs/.agent`, else `pyproject.toml`. A monorepo package's `pyproject.toml` hid the repo's corpus (docs-snap committed nothing); a non-git project's migration key and corpus are its root, not the session's subdir.
- Host git over a checkout another user owns (a WSL share whose distro cannot run git, a worktree another user created): every host git call carries `safe.directory=<root>` for that call only (no config written), so the checkout lists instead of falling back to a walk, and the dispatch hook records a worktree's base. A `.git` git cannot read is an error in `code_files`, `notes.py` (`pending --staged`, renames) and the Stop hook, never a silent walk or empty answer.
- `docs_state.py show` fits the SessionStart hook on a large code root behind a WSL share (was 27-43 s against the 20 s tool timeout: no state injected): the graph no longer reads every cited code file for line counts it does not print (drift neither); git state takes one ref listing, one batched existence check and one in-progress call, one ahead count, and runs its probes concurrently. A queued report is listed in `next` (after the plans), no longer in `report`, where the 5-newest cap hid older ones; `next` prints the heading after its id instead of the id twice.
- `docs_state.py show` with a code root on WSL's UNC share (`\\wsl.localhost\<distro>\...`, `\\wsl$\...`): worktrees added inside WSL (listed by git as `/home/...`) read `unmerged` forever; their paths now map onto the root's share and distro, so `removable` / `dirty` / `in use` work.
- `docs_split.py` left ledger rows naming a split section (`commit`, `dispatch`, request `at`) pointing at the removed source: it now rewrites them as `docs_move.py` does, through one shared implementation under the ledger lock (`<source>#<id>` -> `<into>/<id>.md#<id>`, the bare source -> the set README).
- Migration `0.1.19_data_dotfile` commits the moved ledger and the corpus `.gitignore` in the docs/.agent repo (only those paths), as `0.1.18_docs_private` commits its merge; it left them uncommitted.
- Routing rows were refused for real briefs: the dispatch hook passed the whole free-text `Task:` line, and `route_log` takes one plain token. `route_log hook` now takes the task name from the brief's `Task:` line by the transcript's rule (`quota_lib.worker_tags`: the line's one token, every platform; the Codex-only prose guard is gone); a brief with no `Task:` line, or a prose one, is refused (one hook-errors row).
- Worker context cap: the SessionStart payload carries no model at `startup` and `resume`, so every Worker was shown the `default` 300K implementation cap, Haiku's 450K included. With no known model the note now lists every family's row (`fable`, `opus`, `sonnet`, `haiku`) and the worker takes its own.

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
- Rule Worker: a search result picks what to read, never what to report; the source is fetched, read and dated before it is cited, else reported `unverified` with its URL (req:230)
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
- Rule Worker: a search result picks what to read, never what to report; the source is fetched, read and dated before it is cited, else reported `unverified` with its URL (req:230)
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
- Rule Worker: a search result picks what to read, never what to report; the source is fetched, read and dated before it is cited, else reported `unverified` with its URL (req:230)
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
