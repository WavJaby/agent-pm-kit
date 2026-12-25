# Install and configure

## Requirements

- Claude Code.
- Node 22 or newer (hooks, launcher and tools).
- git. On Windows, Git for Windows: its `sh` runs the pre-commit gate.
- Only when you update from a 0.1.x layout: `uv`, once. The command that converts the layout runs the last 0.1.x release, whose tools are Python; `uv` fetches Python itself when none is installed.
- Optional, a project whose code lives in WSL: `wsl.exe` on the host, `git` and `sh` inside the distro (see [Using project-docs in a project](#using-project-docs-in-a-project)).

## Install

1. `claude plugin marketplace add WavJaby/agent-pm-kit`
2. `claude plugin install agent-pm-kit@agent-pm-kit`
3. Start a new Claude Code session; the hooks and launcher start with it.
4. Run `/agent-pm-kit:setup`. Nothing is written without your yes. It:
   1. checks node, claude and git, and stops naming the install page of a missing one;
   2. backs up CLAUDE.md and settings.json to `~/.agent-pm-kit/backup/<time>/` (undo with `setup.mjs restore <dir>`);
   3. compares the plugin's core rules and every rule module with your CLAUDE.md, section by section (new / same / differs / imported), and marks contradictions;
   4. links shared rules from `~/.agent-pm-kit/rules/shared/` as `<config dir>/rules/agent-pm-kit` (a junction on Windows), whole or not at all, then asks one yes/no question per opt-in rule module in `rules/modules.json`. The selected modules are shared across configured platforms; PM and worker rules arrive at session start. CLAUDE.md is never written. When `~/.gemini` exists, setup can import each shared Antigravity rule from `~/.agent-pm-kit/rules/shared/`; T3 Code's Antigravity instances load them too. For Codex, setup generates `AGENTS.override.md` from your `AGENTS.md` and the shared rules; `AGENTS.md` is never written. It also links the kit skills Codex can use into `~/.agents/skills/` and keeps those links on the installed version. Existing pm-kit text in Codex `AGENTS.md` or Antigravity `GEMINI.md` is shown and removed only with your approval;
   5. merges settings snippets: git skip-hook/signing deny rules, empty commit/PR attribution (only with the `commits` module), and config-tool allow rules. Conflicts are shown and replaced only on your choice. With approval, Codex also gets the git deny list in `<codex home>/rules/agent-pm-kit.rules`. On a separate yes per platform, setup installs the kit's hooks for Codex (entries in each Codex home's `hooks.json`, which you then trust once in Codex) and for Antigravity (an `agent-pm-kit` key in `config/hooks.json` of `~/.gemini` and of each T3 Code Antigravity instance);
   6. offers to share CLAUDE.md, settings.json, plugins, skills, agents and commands from one primary config dir when you have several Claude config dirs. It uses hard links and junctions; login state is never linked;
   7. offers scheduled jobs (quota sampler, T3 Code keep-alive and weekly routing refresh), each on its own yes. The quota sampler records every account's quota use. For Claude it also reads the OAuth token of each Claude config dir from its `.credentials.json` and sends it to `api.anthropic.com/api/oauth/usage`, at most once an hour per account, to read the account's banked resets; the token is never stored, logged or refreshed, and nothing is redeemed. It also offers platform icons, the status line, and—when `agy` is installed—Antigravity quota recording via the official `agy -p /usage` every five minutes (0 tokens; sign-in is not accessed), and whether the PM may start Codex and Antigravity workers, and Claude workers on your other accounts, directly when T3 Code is not used (off until you say yes);
   8. summarises changes, backup locations and project-docs startup;
   9. optionally runs the doctor (every check and the selftests) and prepares a redacted install report (see [OS status](#os-status)).

Something looks wrong later: run `/agent-pm-kit:doctor`, or add a few words on what you saw. It checks the install, names the cause with one proposed fix at a time, and changes nothing without your yes.

Updating from `0.1.x` (signs: flat `~/.agent-pm-kit/rules/*.md`, `<!-- agent-pm-kit:begin -->` in `CLAUDE.md`, `setup.json` without `modules` or with flat rule names, private dirs or `HANDOFF.md` in public `docs/`, `docs/.agent/data/ledger.jsonl`, `scripts/.agent/`): convert with a temp `0.1.x` clone and `migrate.py` as described in [the setup skill](plugins/agent-pm-kit/skills/setup/SKILL.md#2-backup-then-01x-layouts).

## Personal memory

The shared personal store is `~/.agent-pm-kit/personal/`, private to this machine and OS user, with a local git repo and no remote. Each change is a commit you can undo.

- `entries/<slug>.md`: one fact per file, with `name`, one-line `description`, and `type`: `user`, `feedback`, `tool`, or `reference`. Facts about one project belong in that project's private docs.
- `index/INDEX.md`: generated one-line summaries from `tools/personal.mjs sync`; never edit it directly. Each session loads the index, then reads relevant entries as needed.
- The PM writes after your correction or approval, following `rules/pm/personal-memory.md`; workers only propose facts in reports. Sync refuses more than 100 entries or 12,000 bytes. You may edit or delete an entry, then run `node <plugin root>/tools/personal.mjs sync`.
- Setup creates the store only when absent and configures each platform to load the index: Claude Code uses a rules link, Antigravity imports the index, and Codex appends it to generated `AGENTS.override.md`. On your approval, setup adds the store to each Codex home's `[sandbox_workspace_write] writable_roots`. Removing setup removes its links, files and that config entry, never the store.

## Rule modules

Core rules in `rules/shared/`, `rules/pm/` and `rules/worker/` (roles, decision gate, execution, git, project rules, personal memory and worker) are installed whole. Personal preferences are opt-in modules in `rules/modules/`, listed in `rules/modules.json`; setup asks once per module (one question for the two `code-search` modules) and uses the same selection across platforms. Fresh installs enable a module by default unless a contradiction in CLAUDE.md was found, in which case setup shows both texts and defaults it off. Existing installs retain their selection. Rerun `/agent-pm-kit:setup` to change it.

| Module                                      | Holds                                                                                                                                                   | Applies to     |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------- |
| `language`                                  | English for code, identifiers, comments, docs and worker traffic.                                                                                       | PM and workers |
| `reply-shape`                               | Replies open with the answer, use numbered steps, offer at most five options, and end with one concrete next action.                                    | PM             |
| `source-tags`                               | Headings and proposal items carry source and plan-status tags.                                                                                          | PM and workers |
| `writing`                                   | Dense prose and shorthand comments and docstrings.                                                                                                      | PM and workers |
| `line-breaks`                               | Prose is not hard-wrapped; one line per subject.                                                                                                        | PM and workers |
| `commits`                                   | Conventional Commits, no agent attribution trailer, task-named branches; enables the empty attribution settings snippet.                                | PM and workers |
| `efficiency`                                | Batch independent calls, one filter per call, and keep logs to files.                                                                                   | PM and workers |
| `code-search-auto` or `code-search-builtin` | What finds code whose location is unknown: the project's code-graph tool, else Grep (`auto`), or always Grep first (`builtin`). At most one of the two. | PM and workers |
| `web-research`                              | Search the web when stuck and before rebuilding what exists; read the original where a wrong summary would go unnoticed.                                | PM and workers |

Setup asks the reply language (`setup.mjs language <tag>`, stored as `reply_language` in `~/.agent-pm-kit/options.json`); it sets the PM's closing-message language on every platform. The PM gets the full note at session start and a short reminder on each prompt. The Stop check applies to Chinese (`zh*`) reply languages.

`tests/cli/test_setup_rules.mjs` checks that the manifest matches module files, core rules do not name optional modules, and each rule line lives in one file.

## Using project-docs in a project

project-docs runs only in a project opted in with `docs/.agent/.project-docs`. In a git project without that marker, it offers setup to the PM once. On approval, the PM runs `docs_state.mjs init`, optionally with `--gate` to install the pre-commit gate. This creates `docs/.agent/` as its own local git repository without a remote, adds `/docs/.agent/` to the clone's `.git/info/exclude` when git does not ignore it yet (no tracked file changes), writes the marker and starts the ledger. A refusal writes nothing. A pre-commit hook the gate cannot join is left unchanged. Later runs make no changes. Delete the marker to opt out; `git_hooks.mjs --init` adds the gate later.

For code in WSL or a second repository, keep docs and notes on the host and name the code checkout in `docs/.agent/.code-root` (first non-comment line, absolute or relative to the project root), or pass `--code-root DIR` for one run. Citations, landing checks and project state read that checkout; hidden notes use `@code/<path>` (a worktree counts as the same checkout, a clone does not). A `\\wsl.localhost\<distro>\` or `\\wsl$\<distro>\` code root runs git inside that distro through one long-lived `wsl.exe` per process; install `wsl.exe` on the host and `git` and `sh` in the distro. If `wsl.exe -d <distro> --exec git --version` fails, Windows git reads the share instead; `docs_state.mjs show --json` reports the runner in `git_runner`.

## Update

1. `claude plugin marketplace update`
2. `claude plugin update agent-pm-kit`
3. Restart Claude Code.

To update automatically, run `/plugin` in Claude Code, open **Marketplaces**, select `agent-pm-kit` and enable auto-update. Third-party marketplace auto-update defaults off ([Claude Code install docs](https://code.claude.com/docs/en/plugins/install)). When enabled, Claude Code refreshes the marketplace up to ten minutes after the first message of a session ([loading docs](https://code.claude.com/docs/en/plugins/loading)); the new version loads at next launch or after `/reload-plugins`. Read the [changelog](plugins/agent-pm-kit/CHANGELOG.md) before updating; each version's **Action needed** section lists manual steps.

The pre-commit shim, status line and scheduled jobs call `~/.agent-pm-kit/launch.mjs`. The next session start points it at the updated plugin, so these entry points follow the update without reinstalling.

## Uninstall

Steps 1–4 need the plugin: run them before step 5. `ROOT` is the plugin root named by the launcher pointer: `ROOT=$(cat ~/.agent-pm-kit/root)` (PowerShell: `$ROOT = Get-Content ~/.agent-pm-kit/root`).

1. In each project where the gate was installed, run `node "$ROOT/skills/project-docs/tools/git_hooks.mjs" --uninstall`. It removes only the gate's marked block from the pre-commit hook and keeps what other tools put there; a hook left with only its shebang is deleted. A block left behind refuses every commit once `launch.mjs` is gone.
2. Remove the Codex and Antigravity hooks, if setup installed them: `node "$ROOT/tools/setup.mjs" hooks --platform codex --remove` and the same with `--platform antigravity`. Only setup's own entries go; left behind, they call a deleted `launch.mjs`.
3. Remove the other setup changes: `node "$ROOT/tools/setup.mjs" remove` (add `--config-dir DIR` for each other configured Claude dir; `remove --platform antigravity` and `remove --platform codex` remove setup's platform rule files and generated entries). If setup disabled project memory, also run `node "$ROOT/tools/setup.mjs" memory remove` to revert only project memory settings that still match setup's values. Setup removes only its own rules links and reverts recorded settings changes; changed keys are kept and reported.
4. Remove the scheduled jobs: `node "$ROOT/tools/schedule.mjs" uninstall`.
5. Run `claude plugin uninstall agent-pm-kit`.
6. Delete `~/.agent-pm-kit` (`rm -rf ~/.agent-pm-kit`; PowerShell: `Remove-Item -Recurse -Force ~/.agent-pm-kit`). The steps above leave usage logs, account policy, keep-alive registrations, reports, rule copies and setup's backups there, and your [personal memory](#personal-memory) in `personal/`: copy that folder elsewhere first if you want to keep it. Config-dir links from `links apply` remain and point to the primary's files.

## T3 Code (optional)

Without T3 Code, the rules, setup, hooks, quota sampler and report, status line, CLI account launcher (`tools/accounts.mjs`) and project-docs gate work. The orchestrator dispatches native Agent subagents and, where setup step 7 recorded your yes, Codex and Antigravity workers through the installed `codex` and `agy` CLIs (`worker_run`; on Windows `codex.exe` and `agy.exe` must be on PATH). Each runs in the CLI's own sandbox, on your signed-in account's quota, in a git worktree at `<main checkout>/.worktrees/<id>` when it edits code. The same launcher runs Claude workers on your other accounts (auto mode, no sandbox), also only after your yes.

With T3 Code (the `t3` CLI, found through `T3CODE_CLI_PATH` or PATH), keep-alive wakes an idle T3 thread while workers run, self-queued `/compact` works, and the orchestrator uses `delegate_task`. Keep-alive will not arm without the CLI.

## Settings

Global options such as reply language are kept in `~/.agent-pm-kit/options.json`, written by setup (`setup.mjs language <tag>`). Skill defaults and their meanings are in `skills/<skill>/config.defaults.json`; current delegation-orchestrator settings include quota thresholds, context bands, worker context caps and routing. Changed keys go in `~/.agent-pm-kit/<skill>/config.json`. Show or edit them with `node "$ROOT/tools/config.mjs" show | set KEY VALUE | unset KEY`. Set account policy with `config.mjs accounts NAME --policy pace|burn|unlimited|stop [--until WHEN | --for DURATION] [--reset-at WHEN] [--plan LABEL]`; names come from `tools/accounts.mjs list`. `--reset-at` records an early reset of the manager's seven-day window. `burn` and `unlimited` without an end stop at the next seven-day reset; `stop` without an end lasts until use falls back to its linear share or the window resets.

## State

`~/.agent-pm-kit` is the state root for one OS user, shared across Claude config dirs. It holds usage logs, account policy (`accounts.json`), per-skill settings, keep-alive registrations, quota reports, icons, installed rules (`rules/shared/`, `rules/pm/`, `rules/worker/` and selected modules), and `options.json` (the reply language, read by the hooks and tools of every platform).

## OS status

- Windows: verified on the maintainer's host; shipped selftests pass. A fresh marketplace install is still to be confirmed.
- Linux (Arch, systemd user session): verified with all selftests, one observed tick per scheduled job, and one real account poll. Without systemd, `schedule.mjs install` prints a cron line.
- macOS: CI runs the selftests. The Keychain-backed sampler remains unverified and needs a Mac with a login. Install reports from macOS users help close this gap.

To report how the checks and selftests ran on your machine, let `/agent-pm-kit:doctor` (or the last step of setup) prepare the redacted report, then file it with the [install-report issue form](.github/ISSUE_TEMPLATE/install-report.yml) or open the prefilled link it prints.

## Report icons

The quota report uses a boxed letter unless an SVG is present in `~/.agent-pm-kit/icons/`: `claude.svg`, `openai.svg` (Codex), `gemini.svg`, `antigravity.svg`. Add your own or run `node "$ROOT/skills/delegation-orchestrator/scripts/quota_report.mjs" --fetch-icons` (also offered by setup) to download Claude and Gemini marks from [Simple Icons](https://simpleicons.org) (CC0). OpenAI and Antigravity have no mark there and keep their letter. The report strips SVG content except shapes and embedded raster images (PNG, JPEG or WebP, signature-checked and size-capped), then inlines the mark so the page makes no network requests. `--fetch-icons` is the only network access and runs only when requested. Marks are trademarks; CC0 covers the drawings, not brand use.
