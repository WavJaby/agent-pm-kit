---
name: setup
description: Interactive install step of agent-pm-kit. Checks prerequisites, backs up CLAUDE.md and settings.json, compares the plugin's rules with the user's CLAUDE.md and links them into the config dir's rules/ on the user's choice, merges settings snippets, links the config dirs of several accounts on the user's choice, offers the scheduled jobs and the status line, and optionally runs the doctor and files an install report. Run only when the user invokes /agent-pm-kit:setup.
disable-model-invocation: true
---

# agent-pm-kit setup

Every file change goes through the tool below (backs up first, changes only its own `rules/agent-pm-kit` link or the listed settings keys, never writes CLAUDE.md, idempotent). Talk to the user in the reply language the language hook names; none named: the language the user writes in. Ask with AskUserQuestion, one question per decision; never decide a choice the steps give to the user.

**Every step follows [references/update-protocol.md](references/update-protocol.md)**: existing content is the user's, reported with a proposed action; only the user's choice is written.

Tool, called `T` below:

```
uv run --no-project --quiet "${CLAUDE_PLUGIN_ROOT}/tools/setup.py" <mode> [options]
```

It acts on this session's config dir (`CLAUDE_CONFIG_DIR`, else `~/.claude`); `--config-dir DIR` targets another. `T --help` lists every mode.

## 1. Prerequisites

Run `D --check prereq` (`D` = `node "${CLAUDE_PLUGIN_ROOT}/skills/doctor/scripts/doctor.mjs"`). `node` not found, or the line `agent-pm-kit: Node 22 or newer is required`: tell the user to install Node 22+ (https://nodejs.org) and stop. Row `fail`: name each missing tool with the page its `fix.action` gives, then stop.

## 2. Backup, then pending migrations

Run `T backup` (copies `CLAUDE.md` and `settings.json` into `~/.agent-pm-kit/backup/<time>/`, prints the dir). Tell the user the dir and the command `T restore <dir>`: it puts back those two files only, byte-identical (a file that did not exist is removed again). The rules and personal links, `~/.agent-pm-kit/rules/` and `setup.json` stay: a full undo is `T remove` first, then `restore`. In a config-links group, a restored file reaches every dir of the group at the next link check.

Then run `uv run --no-project --quiet "${CLAUDE_PLUGIN_ROOT}/tools/migrate.py" list`, before any compare: a migration brings an older pm-kit layout to this version's, and the later steps read that layout (step 3 refuses while the retired import block of `0.1.19_rules_dir` is in CLAUDE.md). Nothing pending: say nothing. Per pending one: its id, what it changes (older pm-kit layout -> this version's), what stays off until it runs (`WHILE_PENDING`), proposed action; preview with `migrate.py plan <id>`, run `migrate.py apply <id>` only on a yes; one listing `options` is answered by the Manager's pick among them, never the PM's. No leaves it pending: run `migrate.py decline <id>`, then it is not offered again automatically; this step lists it on every run, so the manager can apply it here.

## 2b. Reply language

Ask the user the language of their closing messages and reports, as a BCP-47 tag (`en`, `zh-TW`) or none. Lang-check checks Chinese (`zh*`) tags only; any other tag gets the language note and no check. Then run `T language <tag>` (`T language ""` for none): it writes `reply_language` to `<state>/options.json`, the one source every platform's hooks and tools read. `T language` alone prints the stored value.

## 3. Compare the rules

Run `T compare`. It exits 1 naming migration `0.1.19_rules_dir` when CLAUDE.md still holds the retired `<!-- agent-pm-kit:begin -->` import block (declined in step 2): the rules would load twice once linked, so steps 3-4 are skipped until it runs. It also exits 1 when `setup.json` is from before rule modules (a rules choice without a module set, or the retired per-rule merge): migration `0.1.19_rules_modules` converts it; steps 3-4 wait for it the same way. One row per section of the plugin's core rules across `shared/`, `pm/` and `worker/`, and of every rule module in `rules/modules.json` (chosen or not; module rows carry `"module": true`):

- `new`: none of its lines is in the user's CLAUDE.md.
- `same`: every line already present.
- `differs`: same heading or some lines present; the row carries `rule_text` and `user_text`. Classify `user_text`: origin (`older pm-kit` wording, or `user's own`) and relation -- **contradicting** (following one breaks the other, e.g. a required commit trailer the rule forbids) or **compatible** (other wording, subset, superset).
- `imported`: loaded through `<config>/rules/agent-pm-kit` (an older pm-kit choice when its rule set differs from this version's).

Show one table: rule file, section, status, origin, proposed action. Contradicting sections: both texts in full; compatible ones: one line on the difference. Also one row per user rule under `~/.agent-pm-kit/rules/` that differs from the plugin's copy: origin (`user's own` / `older pm-kit`) and proposed action (`keep` / `replace`); ask per file. A file already kept (its compare rows carry `"kept": true`) defaults to `keep`. A `shadowed` row (`rule`, `path`) is the Manager's own file at a plugin rule name: the plugin's rule there is not installed and apply refuses; ask per file: rename it, or keep it (`--keep`). A `foreign` row (no section: `rule`, `path`) is a file there that setup never installed: name it in one line; apply never removes it, and it loads with the rules on every platform (Codex and Antigravity too: a file meant for Claude only goes to `<config>/rules/`, not `shared/`).

## 4. Rules choice

The core rules are the kit's contract: installed whole or not at all. Ask once, options ranked:

1. **Import**: `<config>/rules/agent-pm-kit` links to `~/.agent-pm-kit/rules/` (Claude Code loads every `.md` under `<config>/rules/`). Recommend it when no core section contradicts.
2. **Skip** (reviewed, not imported): no link made or changed; recorded as `rules: "declined"`, so the session-start nudge returns only when a version ships different rules. Recommend it when a core section contradicts and the user keeps their own text. Edit the user's own text only for a specific change they ask for.

Then the rule modules: opt-in rule files for personal preferences, one yes/no question per entry of `rules/modules.json` (plugin root; it may list none: then ask nothing), except a group (entries sharing `group`) which is one question. Each yes/no question is the entry's `question`, its `example` in the description. Default (first option, "Recommended"): fresh install -> yes, unless compare found a contradicting user section in that module (then no, both texts shown); existing install -> its recorded `modules`; a module not in the record's `offered` -> the fresh-install default. AskUserQuestion takes 4 questions per call (a group counts as one): split larger sets. The set is one per person, shared by every platform below.

The code-search group (`code-search-auto`, `code-search-builtin`): question "What finds code whose location is unknown?", options in order, default first:
1. **Auto** (Recommended): "the code-graph tool this project has (code-review-graph, Graphify, CodeGraph or another), else Grep; a known `path#Symbol` is read through the intake's `read:` line". Member `code-search-auto`.
2. **Built-in**: "always Grep names first, then read a range; a graph tool's own instructions may still ask otherwise". Member `code-search-builtin`.
3. **Not installed**: "your own tool decides finding and reading; the intake command still runs for docs, requests and notes". No member: `--modules` omits both.

Default: fresh install, or an existing install whose `offered` holds no member of the group -> Auto; else the recorded member, or Not installed when the group was offered and none is recorded. Graphify strict warning, on Built-in and as one line under Auto: "Graphify `--strict` (`GRAPHIFY_HOOK_STRICT=1`) denies the first Read or single-file Grep of an indexed file each session until the graph was queried (Graphify README, checked 2026-12-10); Built-in pays one denied call per session; Auto queries first."

Then run `T apply --choice import|skip --modules a,b --keep c,d` (`--modules ""` = none; omitted = the recorded set). `--keep` = every rule file of step 3 answered `keep` that is in the chosen set (`""` = none, shipped text restored; omitted = the recorded set); it is recorded, and every later apply, other platforms included, leaves those files as they are. Every choice installs `~/.agent-pm-kit/rules/` = core rules + the chosen modules, flat, removes only files setup installed earlier that the set no longer holds, and records `~/.agent-pm-kit/setup.json` {version, rules_sha, choice, rules, modules, offered, installed, keep}; `rules_sha` covers the core, the chosen modules and the module list. After a plugin update or a rule edit, the session-start hook runs `T sync`: copies not named by `--keep` and Codex overrides follow the new texts without a rerun; the nudge returns only when the set changes (a new core file, a module added or dropped). The link goes into this config dir and every dir of its config-links group (step 6 shares CLAUDE.md, not `rules/`); `linked` lists the links made or changed. `conflicts` (rc 1, nothing changed): `rules/agent-pm-kit` is a real dir or a link elsewhere, the user's own; show `path` and `status`, propose moving it aside, act only on the user's choice, then rerun. Apply overwrites every rules copy not named by `--keep`. `T remove` deletes only its own link and reverts what step 5 changed in settings.json where the value is still the one setup wrote.

### Antigravity and Codex

`T own-rules scan` (read-only) lists every section of the Manager's own global instruction files on all platforms, with duplicates, same-title differences and platform / model signals.

Then the same for each other platform, `P` = `antigravity` (`~/.gemini`) or `codex` (every Codex home: `CODEX_HOME`, `~/.codex`, `~/.codex-*` with `config.toml` or `auth.json`). `T compare --platform P` -> `{"present": false}`: skip it silently. Otherwise:

1. `older_pm_kit` rows: sections of the user's own files the platform loads (Antigravity `GEMINI.md`/`AGENTS.md`, Codex `AGENTS.md`, e.g. written by a personal rule-sync) under a pm-kit heading. `match: same` = pm-kit text (origin `older pm-kit`); `match: differs` carries `user_text` + `rule_text`: classify origin and relation as in step 3. Show them; propose `drop` for `older pm-kit`. `apply` refuses while a `same` row is present (rules would load twice).
2. On a yes: `T backup --platform P` (tell the dir and `T restore <dir>`), then `T drop-old --platform P [--sections <title>,..]` (`same` rows always, `differs` rows only when named). No: answer skip for P.
3. Ask import or skip as in step 4 (the module set is step 4's, not asked again) and run `T apply --platform P --choice import|skip` (backup first, as above). Both install the step 4 set (core + chosen modules). Antigravity: one `~/.gemini/config/rules/agent-pm-kit-<rule>.md` per installed rule file, `trigger: always_on`, body `@[<rule>](<absolute path of ~/.agent-pm-kit/rules/<rule>.md>)` (inlined at load: updates need no rewrite; the absolute form is the one a live agy run loaded). T3 Code runs agy with its own `--gemini-dir` (`~/.t3/userdata/providers/antigravity/<id>/`) and brings no `config/rules/` there: import also adds `{"path": "<~/.gemini/config/rules>"}` to each instance's `config/rules.json` (other entries kept; unparseable = `conflicts`; an instance with its own `config/rules/` is left out and listed as `t3_own_rules`). compare lists the instances under `t3` (none: no key); a `missing` one = rerun apply. skip and remove take out only the entry setup added. Codex: `AGENTS.md` is never written; `AGENTS.override.md` (Codex reads it instead of `AGENTS.md`) is generated whole = `AGENTS.md` + the installed rule texts, regenerated by every apply, and by `sync` at the next session start after an input changed; compare's `inputs_changed: true` = the override is behind (rerun apply). `conflicts` (rc 1, nothing changed): a file at our path not written by setup; handle as in step 4.

`T remove --platform P` deletes only setup's own files there.

### Codex hooks

Codex present (any home): the kit's hooks reach Codex through one launcher entry per event. Ask "Install the agent-pm-kit hooks for Codex? Setup appends 6 entries (SessionStart, UserPromptSubmit, PreToolUse, PostToolUse, PreCompact, Stop) to each Codex home's `hooks.json`; your own entries keep their place. Codex runs a hook only after you trust it, once: plugin updates do not ask again." On a yes run `T hooks --platform codex` (it backs up `hooks.json` itself; `backup` in the output, `T restore DIR` undoes). Each entry runs `node "<state>/launch.mjs" hook <Event> --platform codex`; groups are appended, never inserted (Codex keys trust by position). `conflicts` (rc 1): a `hooks.json` that is not JSON or not an object of event lists, that home untouched; show the path. Then tell the user the trust step from `next`: in the Codex CLI run `/hooks`, or in the Codex app open Settings > Hooks, and trust the 6 agent-pm-kit hooks in each home; setup never writes that consent. The doctor's `hooks-codex` row shows a missing or untrusted hook. `T hooks --platform codex --remove` deletes only setup's entries (a later foreign entry of that event moves up one place and asks for trust again).

### Personal memory store

Every `apply ... --choice import` (any platform) creates the personal store `~/.agent-pm-kit/personal/` when absent: `entries/`, `index/INDEX.md` (header only), a local git repo (no remote); `store_created: true` in the output. An existing store is never written. Claude also gets `<config>/rules/agent-pm-kit-personal` -> `index/` in each group dir (output `personal.linked`; a real dir or foreign link there is a `conflicts` row, as in step 4); Antigravity `agent-pm-kit-personal.md` (`@[personal](<abs>/index/INDEX.md)`); Codex the index as the override's tail. Tell the user, in these words or close: "One private store for what agents should remember about you across projects: `~/.agent-pm-kit/personal/`. One fact per file in `entries/`; every session loads only the generated one-line index. The main agent writes an entry after your correction or your yes and runs `personal.py sync`; workers only propose. Project facts stay in each project's docs. You may edit or delete entries yourself, then run sync; it is a git repo, so every change can be undone."

Codex only, after its import: Codex's sandbox writes only inside the workspace and `[sandbox_workspace_write] writable_roots` of each home's `config.toml`; each kit dir outside is its own question, a yes adds it there.
- "Let Codex write your personal store (`~/.agent-pm-kit/personal`)? No: a Codex session reads it but cannot save a fact."
- "Let Codex write worker state notes (`~/.agent-pm-kit/state-notes`)? No: a Codex worker asks for approval each time it saves the note its continuation reads."

Run `T apply --platform codex --choice import --writable-root personal=yes|no --writable-root state-notes=yes|no` (no removes only what setup added). `writable_roots.conflicts` (rc 1): `writable_roots` is not a one-line list; show the path and the `detail`, the user edits it by hand. `T remove --platform codex` removes setup's entries; `T remove` removes the Claude junctions. Neither deletes the store.

## 5. Settings snippets

Run `T settings --keys permissions,attribution`. Arrays get missing items appended, absent keys set; the JSON lists `added` and `conflicts`. A key a rule module owns (`attribution` <- module `commits`) is merged only while that module is on: off -> listed in `skipped`, and a value setup wrote there earlier is reverted where unchanged (`off_reverted`); say so in one line. Per conflict show `current` and `snippet`, with the origin of `current` (`older pm-kit` when setup.json `settings` records that setup wrote it, else `user's own`); for each the user wants replaced run `T settings --keys permissions,attribution --take <path>[,<path>]`. The snippets: deny rules for git commands that skip hooks or signing; empty commit/PR attribution (with module `commits`); allow rules `Bash(uv run --no-project --quiet *agent-pm-kit*/tools/config.py*)` + `Bash(python *agent-pm-kit*/tools/config.py*)` so the PM's config tool runs are not stopped by auto mode's classifier (they match only that tool).

Codex present: ask whether to add the same git deny list there; on a yes `T settings --platform codex` writes `<codex home>/rules/agent-pm-kit.rules` (`prefix_rule(..., decision="forbidden")` per deny entry; `execpolicy` shows `codex execpolicy check`'s verdict, `forbidden` = verified). Antigravity has no counterpart.

## 6. Config dirs of several accounts

Run `T links plan`. `needed` false (one config dir): skip this step silently. Otherwise:

1. Ask which dir keeps the files (the primary; the others link to it). Options: each dir in `dirs`, `~/.claude` first. More than four dirs: ask in plain text.
2. Ask once whether to share `projects` too (session history and `--resume` across accounts). Default: no.
3. Run `T links plan --primary DIR`, plus `--share CLAUDE.md,settings.json,plugins,skills,agents,commands,projects` only on a yes to step 2. Show one table: mirror dir, item, status, detail. `differs`: both texts in full (`primary_text`, `mirror_text`) with a proposed keep. Each `excluded` reason as printed.
4. Ask whether to apply. No: stop; nothing changed.
5. Yes: run `T links apply --primary DIR` with the same `--share`. Show `backup`, `relink.fixed`, `relink.not_fixed`. Per `not_fixed` line, report the item, its origin and the proposed fix; act only on the user's choice, then rerun apply: `is a real directory` -> move its contents into the primary, or aside; `hard link broken` -> copy the file the user picks over the other; `other` -> show as printed.
6. Tell the user, short: CLAUDE.md and settings.json are hard links; plugins, skills, agents, commands are directory links (junctions on Windows); login state (`.claude.json`, credentials) is never linked; `T restore <backup>` undoes the step byte-identical; the config-links hook (SessionStart and Stop of every session) repairs each unambiguous hard-link break and leaves the rest for the PM to report (its Stop blocked once per new breakage); missing links and junctions are made by `config-links relink`; a shared `plugins` gives every account the same plugins; a dir on another volume is excluded (hard links need one volume).

## 7. Scheduled jobs and status line

Offer each separately; nothing is installed without a yes.

- Scheduled jobs, one command per job, each only on its own yes: `uv run --no-project --quiet "${CLAUDE_PLUGIN_ROOT}/tools/schedule.py" install --job sample`, and `... install --job keepalive` (below). `sample` records quota use of every account each minute. `schedule.py status` shows them; `uninstall` removes them. Linux: `linger: no` in the output means the jobs stop at logout; ask once whether to keep them running after logout, only on a yes run `loginctl enable-linger "$USER"` and show its output. Windows: the tasks run only while the user is logged on (`InteractiveToken`, set by the install; no option changes it).
- T3 Code: detect it (`T3CODE_CLI_PATH` set, or `t3` on PATH). Not found: ask whether they use T3 Code; no -> skip `keepalive` and print each item of the `Cannot:` line of `skills/delegation-orchestrator/references/claude-code.md` (plugin root; the list lives only there) as one short sentence; yes -> tell them to put `t3` on PATH or set `T3CODE_CLI_PATH`, then rerun this step. Found: explain `keepalive` (wakes an idle T3 session before its prompt cache expires; one small turn per wake), install only on a yes. Record the answer with `T t3 yes` or `T t3 no`; `no` keeps the pacing bands' self-queued `/compact` text off even inside a T3 session.
- Codex / Antigravity workers, and Claude workers on your other accounts, without T3 Code: run `node "${CLAUDE_PLUGIN_ROOT}/skills/delegation-orchestrator/scripts/worker_run.mjs" harnesses` (one line per harness: `on|off`, its executable or `missing: <why>`). T3 Code answered yes above: skip silently. Leave out a harness that `was not found on PATH`, and `claude-code` when `tools/accounts.py list` (plugin root) shows one account. Ask once per harness left: "May the PM start <Codex | Antigravity> workers directly? Each runs your installed, signed-in CLI in the background, in its own sandbox and on that account's quota; a command that must leave the sandbox is judged by the CLI's own automatic review, not by you, and the result lists each one that ran, or says when the list is unknown." For `claude-code`: "May the PM start Claude workers on your other accounts (<names>)? Each runs your installed, signed-in `claude` in the background in auto mode, without a sandbox, on that account's quota; what auto mode refuses is listed in the result." Run the printed `change:` command with only the harnesses answered yes (`'[]'` = none); a recorded answer is the default on a rerun. A line `found only a <name>.cmd shim`: installed, but without the `.exe` the launcher needs on PATH; tell the user, do not ask for that harness.
- Antigravity quota: run `T antigravity`. `{"agy": null}` -> skip silently. A path -> ask "Record Antigravity quota with the official agy CLI?": the `sample` job then runs the unmodified `agy -p /usage` every 5 min (slash command: no model turn, 0 tokens, ~2 s); it never reads or sends agy's sign-in. Record with `T antigravity yes|no`; yes needs the `sample` job.
- Antigravity model list (only when `T antigravity` printed a path): ask once whether model routing may read it with the official agy CLI (`agy models`: network, a few seconds, no model turn). Only on a yes run `uv run --no-project --quiet "${CLAUDE_PLUGIN_ROOT}/skills/delegation-orchestrator/scripts/route.py" offer --refresh` and show its output. No: Gemini models are not filtered to the newest version. Codex's list needs no step: it is read from `models_cache.json` of each Codex home.
- Report icons: ask once whether to download the platform marks (Claude, Gemini; OpenAI and Antigravity have none there) from Simple Icons for the quota report (network: cdn.jsdelivr.net, a few KB; without them the report shows a letter mark). Only on a yes run `uv run --no-project --quiet "${CLAUDE_PLUGIN_ROOT}/skills/delegation-orchestrator/scripts/quota_report.py" --fetch-icons` and show its output. The marks are trademarks of their owners; Simple Icons lists them under CC0.
- Benchmark data: ask once whether to download the benchmark values for model routing (network: datasets-server.huggingface.co for Arena's CC BY 4.0 dataset, epoch.ai for Epoch's CC BY 4.0 ECI csv; about 110 KB, read-only GETs, no credentials sent). Only on a yes, before any fetch, ask a second question, first option "Download (Recommended for non-commercial use)" (finer rows than Arena / Epoch for those kinds), the licence in its description: "Also download BenchLM data (coding / terminal rows per effort for the bounded, unknown and test kinds; network: benchlm.ai, about 5 MB, one page per model)? Licence CC BY-NC 4.0, attribution 'Data from BenchLM.ai': non-commercial use only; using it for commercial work needs a license from BenchLM." Then run `uv run --no-project --quiet "${CLAUDE_PLUGIN_ROOT}/skills/delegation-orchestrator/scripts/bench_fetch.py" refresh --benchlm yes|no` (the BenchLM answer; it is recorded in the download, and a later `refresh` without `--benchlm` keeps it) and show its output; it writes `~/.agent-pm-kit/routing/benchmarks.local.json` only when every source parsed and validated (`verdict: PASS`), else `verdict: FAIL (nothing written)` with the cause. No: nothing is downloaded and `rank` runs on own outcomes and seeds, with no benchmark rows. A rerun refreshes the download (a source fetched over 60 days ago is flagged stale).
- Status line: if `settings/snippets.json` has a `statusLine` key, run `T settings --keys statusLine`; a different existing status line is a conflict, handled as in step 5 (`--take statusLine.command` and the other listed paths).

## 7b. Project memory

For the project in cwd when it has `docs/.agent` (project facts live only there; a platform's own memory hides them from a PM on another platform). The session-start notice points here.

1. `T memory status --project <main checkout root>`: per Claude config dir `on` + the project's store files; Codex: the project's `.codex/config.toml` keys and per Codex home `trusted` + `on`; Antigravity's workspace rule. Show it.
2. Per platform, ask; act only on a yes (each backs up first; `T memory remove` reverts what still holds setup's bytes):
   - Claude Code: per machine, every project. `T memory off --platform claude` writes `autoMemoryEnabled: false` into `settings.json` of the config dir and of every other dir of its config-links group (a hard link is written in place, kept); no project file, so every checkout and worktree is covered. Tell the user it changes all their projects. A dir outside the group that `status` still reports `on`: repeat with `--config-dir <dir>`. `conflicts` (rc 1): another value there, kept; show it.
   - Codex: per project. `T memory off --platform codex --project <root>` writes `[features] memories`, `[memories] use_memories`, `generate_memories` = false into `<root>/.codex/config.toml` (tracked: commit it), and `[projects.'<root>'] trust_level = "trusted"` into each Codex home's `config.toml` that lacks it (Codex ignores an untrusted project's file); tell the user it writes that trust entry. `conflicts` (rc 1): a home with another `trust_level` for the project, kept; show it.
   - Antigravity: no switch. `T memory off --platform antigravity --project <root>` writes `.agents/rules/agent-pm-kit-memory.md` telling the agent not to store project facts in Knowledge.
3. Archive: `T memory list --project <root>` lists the Claude store files. You (not the tool) read each and move its facts into `docs/.agent` (project fact) or a cross-project home; then, on the user's yes, `T memory delete --project <root> --files <a>,<b>` (backup first; a file outside the store is refused). Codex and Antigravity stores are global: say entries are not identifiable per project.

## 8. Summary

Tell the user, short: what changed (`rules/agent-pm-kit` links, the personal store and its links, settings keys, jobs, config links), the backup dirs and `T restore <dir>` (files only; `T remove` takes out the links), that linked rules load in the next session, and that the reply language is the plugin option `reply_language` (`/plugin` -> agent-pm-kit -> configure; a BCP-47 tag such as `en` or `zh-TW`; empty = no language hook). T3 answer `no`: also print the `Cannot:` items as in step 7.

Also say: project state runs only in a project that opted in (`docs/.agent/.project-docs`); in a git project with no marker the PM is asked once per project to pick full (state + project-docs), dispatch-only (request ledger, item state, Stop gate) or neither, and runs `docs_state.py init` (`--gate` adds the pre-commit gate) or `init --layout off` on the answer (skill project-docs, `references/adopting.md`). Setup asks nothing about it.

## 9. Doctor and install report (optional)

Ask whether to run the doctor's full check (every check and the selftests, ~2-3 min) and prepare an install report that helps the maintainers support this OS. Yes: read `${CLAUDE_PLUGIN_ROOT}/skills/doctor/SKILL.md` and follow its section Sweep with `--full`.
