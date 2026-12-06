# agent-pm-kit

agent-pm-kit is a Claude Code plugin for running one PM session with worker agents: role and reporting rules, quota sampling and an HTML quota report across accounts, a delegation skill for the PM, a project-docs corpus with a pre-commit gate, and a setup skill that loads the rules through your config dir's `rules/` with your consent (your CLAUDE.md is never written).

Repository: https://github.com/WavJaby/agent-pm-kit. License: MIT (see LICENSE).

## Requirements

- Claude Code.
- Node 22 or newer (hooks and the launcher).
- Python 3.11 or newer and `uv` (tools are PEP 723 scripts run through `uv run`).
- git. On Windows, Git for Windows: its `sh` runs the pre-commit gate.
- Optional, a project whose code lives in WSL: `wsl.exe` on the host, `git` and `sh` inside the distro (see Using project-docs in a project).

## Install

1. `claude plugin marketplace add WavJaby/agent-pm-kit`
2. `claude plugin install agent-pm-kit@agent-pm-kit`
3. Start a new Claude Code session; the hooks and the launcher start with it.
4. Run `/agent-pm-kit:setup`. Nothing is written without your yes. In order, it:
   1. checks node, uv, claude and git, and stops naming the install page of a missing one;
   2. backs up CLAUDE.md and settings.json to `~/.agent-pm-kit/backup/<time>/` (undo: `setup.py restore <dir>`), then lists pending migrations from an older pm-kit install for you to approve;
   3. compares the plugin's rules (core and every rule module) with your CLAUDE.md, section by section (new / same / differs / imported), and marks contradicting sections;
   4. links the rules as `<config dir>/rules/agent-pm-kit` (a junction on Windows): the core rules whole, or none; then asks one yes/no question per opt-in rule module (personal preferences, listed in `rules/modules.json`; one set per person, shared by every platform). CLAUDE.md is never written. The same import or skip for Antigravity (when `~/.gemini` exists: one `~/.gemini/config/rules/agent-pm-kit-<rule>.md` per installed rule file, importing it by its absolute path under `~/.agent-pm-kit/rules/`) and Codex (each Codex home: `AGENTS.override.md` generated from your `AGENTS.md` + the rules; `AGENTS.md` is never written). pm-kit rule text already in your Codex `AGENTS.md` or Antigravity `GEMINI.md` is shown and removed only on your yes;
   5. merges the settings snippets: deny rules for git commands that skip hooks or signing, empty commit/PR attribution (only with module `commits`), allow rules for the config tool; a conflicting value is shown with your current one and replaced only on your pick. Codex gets the same git deny list as `<codex home>/rules/agent-pm-kit.rules` on your yes;
   6. with several Claude config dirs (one per account), offers to share CLAUDE.md, settings.json, plugins, skills, agents and commands from one primary dir (hard links and junctions; login state is never linked);
   7. offers the scheduled jobs (quota sampler, keep-alive for T3 Code), the platform icon download, the status line, and, when the Antigravity CLI (`agy`) is installed, recording Antigravity quota by running the official `agy -p /usage` every 5 minutes (0 tokens; never touches its sign-in);
   8. summarises what changed, the backup dirs and how project-docs starts (below);
   9. optionally runs every selftest and prepares a redacted install report (see OS status).

## Rule modules

The core rules (`rules/*.md`: roles, decision-gate, execution, git, worker) are the kit's contract and install whole. Personal preferences are opt-in modules, one file each in `rules/modules/`, listed in `rules/modules.json`. Setup asks one yes/no question per module; the set is one per person, installed on every platform. Default: on for a fresh install, unless compare found a contradicting section in your CLAUDE.md (then off, both texts shown); an existing install keeps its current set. Change it by rerunning `/agent-pm-kit:setup`.

| Module | Holds | Binds |
|---|---|---|
| `language` | English for code, identifiers, comments, docs and all worker traffic; your replies stay in the `reply_language` plugin option. Off: lang-check stops checking workers, the session and language notes drop the English line. | PM + workers |
| `reply-shape` | Replies open with the answer: numbered steps, at most 5 options, one concrete next action, no closers. | PM |
| `source-tags` | Every heading of a reply or report tagged with its source (`[run]`, `[code]`, `[infer]`...); proposal items tagged `plan` / `new` / `replan`. | PM + workers |
| `writing` | Information-dense prose; shorthand code comments and docstrings. | PM + workers |
| `line-breaks` | Never hard-wrap prose: one line per subject in source and markdown. | PM + workers |
| `commits` | Conventional Commits, no agent attribution trailer, task-named branches; the empty `attribution` settings snippet is merged only while this is on. | PM + workers |
| `efficiency` | Grep before reading, batch independent tool calls, one filter per call, logs to files. | PM + workers |

`setup.py --selftest` keeps the split honest: the manifest names exactly the files in `rules/modules/`, no core rule names a module (a module may be off), and every rule line lives in one file only.

## Using project-docs in a project

project-docs runs only in a project that opted in (marker `docs/.agent/.project-docs`). In a git project with no `docs/.agent/`, or one whose `docs/.agent/*.md` has no marker, it offers itself to the PM once per project. On your yes the PM runs `docs_state.py init`, plus `--gate` if you also want the pre-commit gate: it creates `docs/.agent/` as its own local git repo (no remote), adds `/docs/.agent/` to the project `.gitignore`, writes the marker and starts the ledger. It writes nothing when it refuses (a pre-0.1.18 layout: run migration `0.1.18_docs_private` first; a pre-commit the gate cannot join), and a second run changes nothing. Deleting the marker opts out; `git_hooks.py --init` adds the gate later.

Code in WSL or in a second repo: keep the project (docs and notes) on the host and name the checkout the docs cite in `docs/.agent/.code-root`, first non-`#` line, absolute or relative to the project root (one-off: `--code-root DIR`). Citations, landing checks and project state then read that checkout; hidden notes for its files are filed under `@code/<path>` (a worktree of it counts, a clone does not). A code root on a `\\wsl.localhost\<distro>\` (or `\\wsl$\<distro>\`) share runs git inside that distro through one long-lived `wsl.exe` per process; it needs `wsl.exe` on the host and `git` and `sh` inside the distro. When `wsl.exe -d <distro> --exec git --version` fails, Windows git reads the share instead (slower; `docs_state.py show --json` names the runner in `git_runner`).

## Update

1. `claude plugin marketplace update`
2. `claude plugin update agent-pm-kit`
3. Restart Claude Code.

To update without these steps, turn on auto-update for this marketplace once: in a Claude Code session run `/plugin`, open the **Marketplaces** tab, select `agent-pm-kit` and turn auto-update on. Claude Code's default for third-party marketplaces is off ([docs: turn auto-update on or off](https://code.claude.com/docs/en/plugins/install)). Once it is on, Claude Code refreshes the marketplace up to ten minutes after the first message of a session ([docs: when auto-update runs](https://code.claude.com/docs/en/plugins/loading)), and the new version loads on the next launch or after `/reload-plugins`. Read `CHANGELOG.md` before you update: the **Action needed** section of each version lists what you must do yourself.

The external entry points (the git pre-commit shim, the statusline command, the scheduled jobs) all call `~/.agent-pm-kit/launch.mjs`. The next session start points that launcher at the updated plugin, so they follow the update without reinstalling.

## Uninstall

Steps 1-2 run while the plugin is still installed. `ROOT` is the plugin root the launcher pointer names: `ROOT=$(cat ~/.agent-pm-kit/root)` (PowerShell: `$ROOT = Get-Content ~/.agent-pm-kit/root`).

1. Remove what setup added, then the scheduled jobs: `uv run --no-project --quiet "$ROOT/tools/setup.py" remove` (add `--config-dir DIR` for each other config dir setup ran in; `remove --platform antigravity` and `remove --platform codex` delete the Antigravity rule files and the Codex `AGENTS.override.md` + `rules/agent-pm-kit.rules` setup wrote, never your own files), then `uv run --no-project --quiet "$ROOT/tools/schedule.py" uninstall`. `remove` deletes the `rules/agent-pm-kit` link (only its own: a real dir or a link elsewhere is listed as kept; an install still holding the old CLAUDE.md import block: run migration `0.1.21_rules_dir` first) and reverts each settings.json change setup recorded (statusLine, attribution, permissions.deny items; a replaced value gets its old value back); a key you changed since is listed under `kept` and left for you. Run it before step 3: a statusLine that points at the deleted launcher fails on every refresh.
2. `claude plugin uninstall agent-pm-kit`
3. Delete `~/.agent-pm-kit` (`rm -rf ~/.agent-pm-kit`; PowerShell: `Remove-Item -Recurse ~/.agent-pm-kit`). Uninstall keeps it: usage log, account policy, keep-alive registrations, reports, rule copies. Config-dir links from `links apply` stay; they point at the primary's files and are harmless.
4. In each project where the gate was installed, delete `.git/hooks/pre-commit`. Without the plugin its shim refuses every commit with "launch.mjs missing".

## T3 Code (optional)

Without T3 Code, everything else works: the rules, setup, the hooks, the quota sampler and report, the statusline, the CLI account launcher (`tools/accounts.py`), and the project-docs gate. The orchestrator then dispatches native Agent subagents, and per-account routing uses `tools/accounts.py run NAME`.

With T3 Code (a `t3` CLI, found through `T3CODE_CLI_PATH` or PATH), the keep-alive wakes an idle T3 thread while workers run, the self-queued `/compact` works, and the orchestrator's `delegate_task` dispatch is used. Keep-alive refuses to arm without the CLI.

## Report icons

The quota report marks each platform with a letter in a box unless an SVG for it is in `~/.agent-pm-kit/icons/`: `claude.svg`, `openai.svg` (Codex), `gemini.svg`, `antigravity.svg`. Drop your own there, or run `uv run --no-project --quiet "$ROOT/skills/delegation-orchestrator/scripts/quota_report.py" --fetch-icons` (setup offers it) to download the Claude and Gemini marks from [Simple Icons](https://simpleicons.org) (CC0); OpenAI and Antigravity have none there and keep their letter. The report inlines each mark after stripping everything but shapes and raster `<image>` data (PNG, JPEG or WebP, signature-checked, size-capped), so a page never loads anything from the network; `--fetch-icons` is the only network access, and only on that flag. The marks are trademarks of their owners; CC0 covers the drawings, not the right to use the brands.

## Settings

Global options (reply language) are plugin options: `/plugin` -> agent-pm-kit -> configure. Each skill with tunables ships its defaults with their meaning in `skills/<skill>/config.defaults.json` (today: delegation-orchestrator -- quota-mode thresholds, context bands, worker context caps, routing); your changes go to `~/.agent-pm-kit/<skill>/config.json`, changed keys only. Show and change them with `uv run --no-project --quiet "$ROOT/tools/config.py" show | set KEY VALUE | unset KEY`; `config.py accounts NAME --policy pace|burn|unlimited|stop [--until WHEN | --for DURATION] [--reset-at WHEN] [--plan LABEL]` sets an account's policy by the name `tools/accounts.py list` prints; `--reset-at` tells the pacing that the manager resets the account's 7 d window early at WHEN. `burn` and `unlimited` set without an end stop at that account's next 7 d reset; `stop` (no new worker on the account) set without an end lasts until the account's 7 d use falls back to its linear share, or its 7 d reset.

## State

The state root is `~/.agent-pm-kit`, one per OS user, shared by every Claude config dir. It holds the usage log, account policy (`accounts.json`), per-skill settings, keep-alive registrations, quota reports, report icons, the installed rule set the `rules/agent-pm-kit` link points at (`rules/`: core rules + the chosen modules), and `options.json` (a copy of the plugin options written at each session start, never edited: tools run from Bash read the reply language there).

## OS status

- Windows: verified on the maintainer's host (the shipped selftests pass). A fresh install from the marketplace is still to be confirmed.
- Linux (Arch, systemd user session): verified (every selftest, scheduled jobs with one observed tick each, one real account poll). Without systemd, `schedule.py install` prints a cron line instead.
- macOS: CI runs the selftests. The Keychain-backed sampler is unverified; it needs a Mac with a login. Install reports from macOS users close this.

To report how the selftests ran on your machine, let `/agent-pm-kit:setup` prepare the redacted report and file it with the `install-report` issue form (`.github/ISSUE_TEMPLATE/install-report.yml`), or open the prefilled link it prints.

## Data attribution

The routing priors in `plugins/agent-pm-kit/skills/delegation-orchestrator/data/benchmarks.json` are CC BY 4.0 and carry the values of:

- Arena (formerly LMArena): `lmarena-ai/leaderboard-dataset` on Hugging Face, subsets `agent_steerability` and `search` (latest split), retrieved 2026-12-02.
- Epoch AI, "Capabilities & benchmarking" (https://epoch.ai/benchmarks): Epoch Capabilities Index, benchmark data of 2026-12-01, retrieved 2026-12-02. Cite as Epoch AI, "Capabilities & benchmarking", epoch.ai/benchmarks.

Licence: https://creativecommons.org/licenses/by/4.0/. Changes: model selection, values rounded to 4 decimals (Arena agent steering) or 2 decimals (Arena search, Epoch), JSON layout. Not shipped: Artificial Analysis, Vals and Terminal-Bench (no licence that permits redistribution).

## Development

- `.github/workflows/ci.yml` runs every selftest on Windows, macOS and Linux with Python 3.11 and 3.13, and validates the marketplace and the plugin.
- `python tools/lint_public.py --history` scans every commit for personal content; `--denylist FILE` adds your own personal words (one regex per line).
- `python tools/version_check.py` fails when the plugin changed since the last tag without a `plugin.json` version bump, when `CHANGELOG.md` has no section for that version, or when `plugins/agent-pm-kit/CHANGELOG.md` is not an exact copy of it.
- `.github/workflows/release.yml` creates the GitHub Release when a `v*` tag is pushed; its body is that version's CHANGELOG section.

Release checklist:

1. Set `version` in `plugins/agent-pm-kit/.claude-plugin/plugin.json`.
2. In `CHANGELOG.md`, rename `## [Unreleased]` to `## [X.Y.Z] - YYYY-MM-DD`; keep the Added, Fixed and Action needed subsections (`None.` when empty). Then `cp CHANGELOG.md plugins/agent-pm-kit/CHANGELOG.md`.
3. Wait for CI to pass on the commit you release.
4. Tag that commit: `git tag vX.Y.Z <commit>`.
5. Push the tag: `git push origin vX.Y.Z`. The release workflow creates the Release from the CHANGELOG section, and creates nothing if that section is missing or plugin.json names another version.
