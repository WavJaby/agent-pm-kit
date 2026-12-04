---
name: setup
description: Interactive install step of agent-pm-kit. Checks prerequisites, backs up CLAUDE.md and settings.json, compares the plugin's rules with the user's CLAUDE.md and imports them on the user's choice, merges settings snippets, links the config dirs of several accounts on the user's choice, offers the scheduled jobs and the status line, and optionally files an install report. Run only when the user invokes /agent-pm-kit:setup.
disable-model-invocation: true
---

# agent-pm-kit setup

Plugins cannot ship CLAUDE.md content or settings; this skill merges them with the user's consent. Every file change goes through the tool below, which backs up first, changes only its own marked block or the listed settings keys, and changes nothing on a second run. Talk to the user in the reply language the language hook names; none named: the language the user writes in. Ask with AskUserQuestion; one question per decision; never decide a choice the steps give to the user.

Tool, called `T` below (stdlib Python, run through uv like every plugin tool):

```
uv run --no-project --quiet "${CLAUDE_PLUGIN_ROOT}/tools/setup.py" <mode> [options]
```

It acts on the config dir of this session (`CLAUDE_CONFIG_DIR`, else `~/.claude`); `--config-dir DIR` targets another. `T --help` lists every mode.

## 1. Prerequisites

Run `T check`. It prints `{node, uv, claude, git}` with path and version; rc 1 when one is missing. If `uv` itself is missing the command fails to start: tell the user to install uv (https://docs.astral.sh/uv/) and stop. Any other missing tool: name it and its install page (node 22+: https://nodejs.org; git: https://git-scm.com), then stop. Hooks need node; the quota tools need uv; the sampler needs claude on PATH.

## 2. Backup

Run `T backup`. It copies `CLAUDE.md` and `settings.json` into `~/.agent-pm-kit/backup/<time>/` and prints that dir. Tell the user the dir and the undo command: `T restore <dir>` (byte-identical; a file that did not exist is removed again).

## 3. Compare the rules

Run `T compare`. One row per section of the plugin's `rules/*.md`:

- `new`: none of its lines is in the user's CLAUDE.md.
- `same`: every line already present.
- `differs`: a section with the same heading, or some of its lines, exists; the row carries `rule_text` and `user_text`. Read both and classify: **contradicting** (following one breaks the other, e.g. the user requires a commit trailer the rule forbids) or **compatible** (other wording, subset, superset).
- `imported`: already listed in the import block.

Show the user a table: rule file, section, status. For each contradicting section show both texts in full; for compatible ones one line on the difference.

## 4. Rules choice

Ask once, options ranked:

1. **Import all**: one marked block of `@~/.agent-pm-kit/rules/<rule>.md` lines at the end of CLAUDE.md. Recommend it when no section contradicts.
2. **Per-rule merge**: the user picks rule files (`roles, reporting, writing, git, decision-gate, execution, worker`); recommend leaving out each file with a contradicting section. The user's own text stays as it is; edit it only if the user asks for a specific change.
3. **Skip** (reviewed, not imported): CLAUDE.md untouched; recorded as `rules: "declined"`, so the session-start nudge returns only when a version ships different rules.

Then run `T apply --choice import`, `T apply --choice merge --rules a,b`, or `T apply --choice skip`. Every choice copies the rules to `~/.agent-pm-kit/rules/` (the import target: a plugin update never changes a user's rules silently) and records `~/.agent-pm-kit/setup.json` {version, rules_sha, choice, rules}; the SessionStart hook then stops nudging until a version ships different rules. A second run replaces only the marked block. `T remove` deletes the block and reverts what step 5 changed in settings.json (each added key or array item, each `--take` back to its old value) where the value is still the one setup wrote.

## 5. Settings snippets

Run `T settings --keys permissions,attribution`. Arrays are appended (missing items only), absent keys set; the JSON lists `added` and `conflicts`. For each conflict ask the user with both values (`current`, `snippet`); for each one they want replaced run `T settings --keys permissions,attribution --take <path>[,<path>]`. The snippets: deny rules for git commands that skip hooks or signing, empty commit/PR attribution (no agent attribution lines), and allow rules `Bash(uv run --no-project --quiet *agent-pm-kit*/tools/config.py*)` + `Bash(python *agent-pm-kit*/tools/config.py*)`, so the PM's `tools/config.py` runs (an account policy the manager states, a config key) are not stopped by auto mode's classifier; they admit only the plugin's config tool, run as the delegation-orchestrator skill tells the PM to.

## 6. Config dirs of several accounts

Run `T links plan`. `needed` false (one config dir): skip this step and say nothing about it.

Otherwise:

1. Ask which dir keeps the files (the primary; the others link to it). Options: each dir in `dirs`, the default `~/.claude` first. More than four dirs: ask in plain text.
2. Ask once whether to share `projects` too: session history and `--resume` across accounts. Default: no.
3. Run `T links plan --primary DIR`; add `--share` only on a yes to step 2 (default share: `CLAUDE.md,settings.json,plugins,skills,agents,commands`; `projects` is added as `--share CLAUDE.md,settings.json,plugins,skills,agents,commands,projects`). Show one table: mirror dir, item, status, detail. For `differs` show both texts in full (`primary_text`, `mirror_text`). Show each `excluded` reason as printed.
4. Ask whether to apply. No: stop here; nothing changed.
5. Yes: run `T links apply --primary DIR` with the same `--share`. Show `backup`, `relink.fixed` and `relink.not_fixed`. For each `not_fixed` line give its fix: `is a real directory` -> move its contents into the primary (or aside), then rerun apply; `hard link broken` -> copy the wanted file over the other, then rerun apply; `other` lines -> show as printed.
6. Tell the user, short: CLAUDE.md and settings.json are hard links; plugins, skills, agents, commands are directory links (junctions on Windows). Login state (`.claude.json`, credentials) is never linked. `T restore <backup>` undoes the step byte-identical. The SessionStart hook keeps the links: it repairs one unambiguous break and reports the rest. Claude Code installs plugins per config dir unless `plugins` is shared: a shared `plugins` gives every account the same plugins. Hard links need one volume: a dir on another volume is excluded and listed.

## 7. Scheduled jobs and status line

Offer each separately; nothing is installed without a yes.

- Scheduled jobs: `uv run --no-project --quiet "${CLAUDE_PLUGIN_ROOT}/tools/schedule.py" install [--job sample] [--job keepalive]`. `sample` records quota use of every account each minute. `schedule.py status` shows them; `uninstall` removes them. On Linux, `install` and `status` print a `linger:` line: `linger: no` means the jobs stop at logout. Ask the user once whether to keep them running after logout; only on a yes run `loginctl enable-linger "$USER"` and show its output; without a yes change nothing.
- T3 Code features: first detect T3 Code -- `T3CODE_CLI_PATH` set, or `t3` on PATH. Not found: ask the user whether they use T3 Code; no -> skip `keepalive`, then tell the user what stays off outside T3 Code: read the `Cannot:` line of `skills/delegation-orchestrator/references/claude-code.md` (plugin root) and print each item as one short plain sentence (the list lives only there); yes but not found -> tell them to put `t3` on PATH or set `T3CODE_CLI_PATH`, then rerun this step. Found: explain `keepalive` (wakes an idle T3 session before its prompt cache expires; costs one small turn per wake) and install it only on a yes. Self-queued `/compact` needs no install: the orchestrator skill uses it only when T3 tools are present in the session. Record the answer with `T t3 yes` or `T t3 no` (setup.json `t3`); `no` keeps the pacing bands' self-queued `/compact` text off even inside a T3 session.
- Antigravity quota: run `T antigravity`. `{"agy": null}` -> skip silently (do not ask). A path -> ask "Record Antigravity quota with the official agy CLI?" and explain: the `sample` job then runs the unmodified `agy -p /usage` every 5 min (a slash command: no model turn, 0 tokens, ~2 s); it never reads or sends agy's sign-in. Record the answer with `T antigravity yes` or `T antigravity no`; yes needs the `sample` job installed to take effect.
- Report icons: ask once whether to download the platform marks (Claude, Gemini; OpenAI and Antigravity have none there) from Simple Icons for the quota report (network: cdn.jsdelivr.net, a few KB; without them the report shows a letter mark). Only on a yes run `uv run --no-project --quiet "${CLAUDE_PLUGIN_ROOT}/skills/delegation-orchestrator/scripts/quota_report.py" --fetch-icons` and show what it printed. The marks are trademarks of their owners; Simple Icons lists them under CC0.
- Migrations: run `uv run --no-project --quiet "${CLAUDE_PLUGIN_ROOT}/tools/migrate.py" list` (this session's project and the user-level ones). Nothing pending: say nothing. Each pending one: show its id, what it changes and what stays off until it runs (`WHILE_PENDING`); offer `migrate.py plan <id>` as the preview, and run `migrate.py apply <id>` only on a yes. A no leaves it pending: the PM's session start lists it again after the next plugin update.
- Status line: if `settings/snippets.json` has a `statusLine` key, run `T settings --keys statusLine`; a different existing status line is a conflict: ask, then `--take statusLine.command` (and the other listed paths).

## 8. Summary

Tell the user, short: what changed (CLAUDE.md block, settings keys, jobs, config links), the backup dirs and `T restore <dir>`, that imported rules load in the next session, and that the reply language is the plugin option `reply_language` (`/plugin` -> agent-pm-kit -> configure; a BCP-47 tag such as `en` or `zh-TW`; empty = no language hook). If the T3 answer is `no`, also say what stays off outside T3 Code: the `Cannot:` items, read and printed as step 7 says.

Also say that project-docs checks a `docs/` tree only in a project that opted in (`docs/.agent/.project-docs`); in a project with `docs/.agent/*.md` that has not, it offers the check to the PM once, and the manager decides. Setup asks nothing about it.

## 9. Install report (optional)

Ask whether to run the selftests and file an install report that helps the maintainers support this OS. If yes:

1. `T report --out <temp dir>/agent-pm-kit-report.md`; add `--probe-poll` only if the user agrees to one quota poll of their account (it starts `claude -p` once, no model call). Runs every shipped selftest (~1-2 min) and probes P1 (plugin option seen by hooks), P2 (the sampler's poll fires no hooks), P3 (scheduled sampler reaches each account). Its `## Other tools` section names the enabled plugin keys and skill dirs of this config dir (no paths).
2. Add the agent's view of overlaps: insert `### Possible conflicts (agent's view)` into the file right after the `## Other tools` block, before `## Selftests`. Its first line says it is your reading of the skill texts, not a measurement. Then one line per other skill or plugin you have loaded in this session that overlaps agent-pm-kit: its name and the overlap (same trigger domain, contradicting instructions, the same hook event doing the same job). None seen -> `- none seen`.
3. Show the report in full, plugin and skill names included. It holds OS, tool versions, verdict lines and probe results; home paths are `~`, and user and host names, emails, UUIDs, account hashes and tokens are replaced. Read it yourself before showing it: anything personal left -> remove it from the file and say so.
4. Ask: file it as a public GitHub issue? Only on an explicit yes: `T file-report <file>`. It uses `gh issue create --label install-report`; without gh, or when gh fails, it prints a prefilled issue URL for the user to open. On no: tell the user where the file is and stop.

Failed selftests are reported, not fixed here: the report is the place for them.
