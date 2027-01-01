# How each setup step runs

`T`, the paths and the questions (`id`): [SKILL.md](../SKILL.md). A question's text and consent live there; here is what to run on the answer and what to show.

## 2b. Reply language

`T language <tag>` (`T language ""` for none) writes `reply_language` to `<state>/options.json`, the one source every platform's hooks and tools read; alone it prints the stored value. Lang-check checks Chinese (`zh*`) tags only; any other tag gets the language note and no check: say so when asking.

## 3. Compare the rules

Run `T compare`. One row per section of the plugin's core rules across `shared/`, `pm/` and `worker/`, and of every rule module in `rules/modules.json` (chosen or not; module rows carry `"module": true`):

- `new`: none of its lines is in the user's CLAUDE.md.
- `same`: every line already present.
- `differs`: same heading or some lines present; the row carries `rule_text` and `user_text`. Classify `user_text`: origin (`older pm-kit` wording, or `user's own`) and relation -- **contradicting** (following one breaks the other, e.g. a required commit trailer the rule forbids) or **compatible** (other wording, subset, superset).
- `imported`: loaded through `<config>/rules/agent-pm-kit` (`shared/`) or by the role-rules hook while that link is in place (`pm/`, `worker/`) (an older pm-kit choice when its rule set differs from this version's).

Show one table of the rows that are not `new` or `imported`: rule file, section, status, origin, proposed action. Contradicting sections: both texts in full; compatible ones: one line on the difference. Then one row per other finding, asked per file:

- A user rule under `~/.agent-pm-kit/rules/` that differs from the plugin's copy: origin (`user's own` / `older pm-kit`) and proposed action (`keep` / `replace`). A file already kept (its compare rows carry `"kept": true`) stays `keep`, asked on Advanced only.
- `shadowed` (`rule`, `path`): the Manager's own file at a plugin rule name; the plugin's rule there is not installed and apply refuses: rename it, or keep it (`--keep`).
- `foreign` (no section: `rule`, `path`): a file there that setup never installed. Name it in one line, no question; apply never removes it, and in `shared/` it loads with the rules on every platform (Codex and Antigravity too: a file meant for Claude only goes to `<config>/rules/`, not `shared/`).

## 4. Rules

The core rules are the kit's contract: installed whole or not at all.

1. **Import**: `<config>/rules/agent-pm-kit` links to `~/.agent-pm-kit/rules/shared/` (Claude Code loads every `.md` under `<config>/rules/`); the session-start hook adds `pm/` or `worker/` by role. Recommend it when no core section contradicts.
2. **Skip** (reviewed, not imported): no link made or changed; recorded as `rules: "declined"`, so the session-start nudge returns only when a version ships different rules. Recommend it when a core section contradicts and the user keeps their own text. Edit the user's own text only for a specific change they ask for.

Modules are opt-in rule files for personal preferences; the question is the entry's `question`, its `example` in the description. The set is one per person, shared by every platform below. The code-search group is one question, options in order:

1. **Auto** (Recommended): "the code-graph tool this project has (code-review-graph, Graphify, CodeGraph or another), else Grep; a known `path#Symbol` is read through the intake's `read:` line". Member `code-search-auto`.
2. **Built-in**: "always Grep names first, then read a range; a graph tool's own instructions may still ask otherwise". Member `code-search-builtin`.
3. **Not installed**: "your own tool decides finding and reading; hook intake still runs for docs, requests and notes". No member: `--modules` omits both.

Graphify strict warning, on Built-in and as one line under Auto: "Graphify `--strict` (`GRAPHIFY_HOOK_STRICT=1`) denies the first Read or single-file Grep of an indexed file each session until the graph was queried (Graphify README, checked 2026-12-10); Built-in pays one denied call per session; Auto queries first."

Run `T apply --choice import|skip --modules a,b --keep c,d`. `--modules`: the whole chosen set (`""` = none; omitted = the recorded set). `--keep`: every rule file of step 3 answered `keep`, named as its compare row's `rule` (`shared/git`), that is in the chosen set (`""` = none, shipped text restored; omitted = the recorded set); every later apply, other platforms included, leaves those files as they are and overwrites every other rules copy. It installs core rules + the chosen modules in `~/.agent-pm-kit/rules/` (`shared/` for PM and workers, `pm/`, `worker/`), removes only files setup installed earlier that the set no longer holds, and records the choice in `setup.json`. The link goes into this config dir and every dir of its config-links group (step 6 shares CLAUDE.md, not `rules/`); `linked` lists the links made or changed. After a plugin update or a rule edit the session-start hook runs `T sync`: copies not named by `--keep` and Codex overrides follow the new texts without a rerun.

`conflicts` (rc 1, nothing changed): `rules/agent-pm-kit` is a real dir or a link elsewhere, the user's own; show `path` and `status`, propose moving it aside, act only on the user's choice, then rerun. `T remove` deletes only its own link and reverts what step 5 changed in settings.json where the value is still the one setup wrote.

### Antigravity and Codex

`P` = `antigravity` (`~/.gemini`) or `codex` (every Codex home: `CODEX_HOME`, `~/.codex`, `~/.codex-*` with `config.toml` or `auth.json`). `T compare --platform P` -> `{"present": false}`: skip it silently. Otherwise:

1. `older_pm_kit` rows: sections of the user's own files the platform loads (Antigravity `GEMINI.md`/`AGENTS.md`, Codex `AGENTS.md`, e.g. written by a personal rule-sync) under a pm-kit heading. `match: same` = pm-kit text (origin `older pm-kit`); `match: differs` carries `user_text` + `rule_text`: classify origin and relation as in step 3. Show them; propose `drop` for `older pm-kit`. `apply` refuses while a `same` row is present (rules would load twice).
2. On a yes: `T backup --platform P` (tell the dir and `T restore <dir>`), then `T drop-old --platform P [--sections <title>,..]` (`same` rows always, `differs` rows only when named). No: answer skip for P.
3. `T backup --platform P`, then `T apply --platform P --choice import|skip`: the same set as above. The global rules carry `shared/` only; `pm/` or `worker/` comes from the session-start hook by role, so it needs the platform's hooks (below).
   - Antigravity: each `agent-pm-kit-<rule>.md` is `trigger: always_on` with the body `@[<rule>](<absolute path>)`, inlined at load, so updates need no rewrite. T3 Code's Antigravity instances load the same directory.
   - Codex: `AGENTS.override.md` (Codex reads it instead of `AGENTS.md`) is generated whole, by every apply and by `sync` at the next session start after an input changed; compare's `inputs_changed: true` = the override is behind (rerun apply). `skill_links` lists `made`, `repointed` and `adopted` (a link already there that reaches the skill: setup's from now on); the session-start sync repoints them after a plugin update and makes a deleted one again; `--choice skip` and `T remove` take them out (`removed`), never what they point to.
   - `conflicts` (rc 1, nothing changed): a file at our path not written by setup, or anything else under a kit skill's name in `~/.agents/skills`; handle as above.

`T remove --platform P` deletes only setup's own files and links there.

Before any `skip` or `T remove`, on Claude too: rules the user moved in step 4b (`~/.agent-pm-kit/rules/{shared,pm,worker}/`, files the kit does not ship) stop loading on that platform with it. Name them and offer to copy their text back into the platform's own instruction file first; the files stay either way.

### Hooks

`hooks-codex`, `hooks-antigravity` yes: `T hooks --platform P` (it backs up `hooks.json` itself; `backup` in the output, `T restore DIR` undoes). `conflicts` (rc 1): a `hooks.json` that is not JSON, has another shape, or (Antigravity) holds an `agent-pm-kit` key setup did not write; that home is untouched, show the path. The doctor's `hooks-codex` / `hooks-antigravity` rows show a missing, untrusted, disabled or drifted entry.

- Codex: tell the user the trust step from `next`: in the Codex CLI run `/hooks`, or in the Codex app open Settings > Hooks, and trust the 6 agent-pm-kit hooks in each home; setup never writes that consent. `T hooks --platform codex --remove` deletes only setup's entries (a later foreign entry of that event moves up one place and asks for trust again).
- Antigravity: no trust prompt. A T3 instance created later triggers the session-start nudge. `--remove` deletes only setup's `agent-pm-kit` key.

### Personal memory store

Every `apply ... --choice import` (any platform) creates the personal store `~/.agent-pm-kit/personal/` when absent: `entries/`, `index/INDEX.md` (header only), a local git repo (no remote); `store_created: true` in the output. An existing store is never written. Claude also gets `<config>/rules/agent-pm-kit-personal` -> `index/` in each group dir (output `personal.linked`; a real dir or foreign link there is a `conflicts` row, as above); Antigravity `agent-pm-kit-personal.md`; Codex the index as the override's tail. When it is created, tell the user, in these words or close: "One private store for what agents should remember about you across projects: `~/.agent-pm-kit/personal/`. One fact per file in `entries/`; every session loads only the generated one-line index. The main agent writes an entry after your correction or your yes and runs `personal.mjs sync`; workers only propose. Project facts stay in each project's docs. You may edit or delete entries yourself, then run sync; it is a git repo, so every change can be undone."

`codex-store`: Codex's sandbox writes only inside the workspace and `[sandbox_workspace_write] writable_roots` of each home's `config.toml`. Run `T apply --platform codex --choice import --writable-root personal=yes|no` (no removes only what setup added). `writable_roots.conflicts` (rc 1): `writable_roots` is not a one-line list; show the path and the `detail`, the user edits it by hand. `T remove --platform codex` removes setup's entries; `T remove` removes the Claude junctions. Neither deletes the store.

## 4b. Own rules

The user's own global instruction files on every account and platform, not only this session's: a rule that holds everywhere gets one source, `~/.agent-pm-kit/rules/`, which setup delivers to all of them. The session-start nudge "Own rules: ..." points here.

1. Run `T own-rules scan` (read-only): one row per section, `state` `new` | `changed` | `answered`. No `new` or `changed` row: say nothing. `answered` rows are not shown again.
2. Propose one answer per row, with one reason. `signals` are facts, not verdicts; read the text:
   - `shared` (PM and workers), `pm`, `worker`: holds on every platform, a coding style included -> moves to that dir. A move changes who loads it: a section of a global file loads for PM and workers today, so `shared` unless the user wants one role only.
   - `platform`: names a tool, skill or path only that platform has, or sits in a `<config>/rules/` file with `paths:` frontmatter (it loads for those files only).
   - `model`: names a model or corrects one model's habit.
   - `contradicts`: a `rivals` row says otherwise.
   - `stays`: doubtful, or it holds a relative `@import` (the path would break).
3. Write the proposed answers to a temporary JSON file: `{"<key>": {"sha": "<the row's sha>", "answer": "<answer>", "slug": "<file name, a-z 0-9 ->"}}`. `slug` goes with a move only; sections with one slug become one file. Name every key the answer covers, each twin too: a section not named is never cut, and a twin left behind loads twice. The text that lost to a rival: same answer, `"from": "<the winner's key>"` instead of `slug`.
4. Run `T own-rules apply --answers FILE` (dry run). A refusal (rc 1) wrote nothing and names the cause, e.g. rules not imported where the section loads now: such a section can only stay.
5. Show one table: section, files (a row and its `twins` are one line), proposed answer, reason, and from `moves` what goes where: `to`, `cut`, and `also_in` = sections that repeat or contradict a moved one and stay; for `rivals` both texts in full. A heading without text of its own is no row: name the sections under it together. `agy_bytes` = what Antigravity loads from the shared rules in total; report it, no limit is enforced.
6. Ask. Per `rivals` pair, on every path: which text wins, or both stay. The rest, short paths: one question, `Take the proposals` / `Decide per section` / `Leave all where they are` (every row `stays`). Advanced: per line, the proposal first.
7. Answers other than the proposals: rewrite FILE, rerun the dry run, show the changed `moves`, and get a yes to them. Then add `--write`: it backs up every file it edits, moves the sections, updates Codex and Antigravity, records every answer.
8. Tell the user `backup`, and the undo: `T restore <backup>`, then `T sync`. A file left empty stays.

## 5. Settings snippets

Run `T settings --keys permissions,attribution`. Arrays get missing items appended, absent keys set; the JSON lists `added` and `conflicts`. A key a rule module owns (`attribution` <- module `commits`) is merged only while that module is on: off -> listed in `skipped`, and a value setup wrote there earlier is reverted where unchanged (`off_reverted`); say so in one line. Per conflict show `current` and `snippet`, with the origin of `current` (`older pm-kit` when setup.json `settings` records that setup wrote it, else `user's own`); for each the user wants replaced run `T settings --keys permissions,attribution --take <path>[,<path>]`. The snippets: deny rules for git commands that skip hooks or signing; empty commit/PR attribution (with module `commits`); allow rule `Bash(node *agent-pm-kit*/tools/config.mjs*)` so the PM's config tool runs are not stopped by auto mode's classifier (it matches only that tool).

`deny-codex` yes: `T settings --platform codex` (`prefix_rule(..., decision="forbidden")` per deny entry; `execpolicy` shows `codex execpolicy check`'s verdict, `forbidden` = verified). Antigravity has no counterpart.

### Auto-compact window

`T auto-compact` (read-only): per Claude config dir the auto-compact windows its settings.json sets, in thousand tokens, beside the PM's context bands `bands_k` `[scope, land, stop]`. `model: null` = `autoCompactWindow`, for every model without its own entry in `modelSettings`; `auto` = none set, Claude Code picks. A family in `below` compacts before the PM reaches its stop band, so the land and stop reminders never come. Every `below` empty: say nothing. Otherwise one summary line with dir, model, window, stop band and what raises it: in a session of that config dir on that model the user types `/autocompact auto` (400K on current 1M models), or `/autocompact <window_k>k` when `window_k` is above 400; setup does not write the key.

## 6. Config dirs of several accounts

Run `T links plan`. `needed` false (one config dir): skip this step silently. Otherwise:

1. Primary = the dir that keeps the files; the others link to it. Advanced: ask, each dir in `dirs`, `~/.claude` first (more than four dirs: in plain text), then `links-projects`.
2. Run `T links plan --primary DIR`, plus `--share CLAUDE.md,settings.json,plugins,skills,agents,commands,projects` only on a yes to `links-projects`. Show one table: mirror dir, item, status, detail. `differs`: both texts in full (`primary_text`, `mirror_text`) with a proposed keep. Each `excluded` reason as printed. Everything linked already: no question.
3. Ask `links`. No: stop; nothing changed.
4. Yes: run `T links apply --primary DIR` with the same `--share`. Show `backup`, `relink.fixed`, `relink.not_fixed`. Per `not_fixed` line, report the item, its origin and the proposed fix; act only on the user's choice, then rerun apply: `is a real directory` -> move its contents into the primary, or aside; `hard link broken` -> copy the file the user picks over the other.
5. Tell the user, short: CLAUDE.md and settings.json are hard links; plugins, skills, agents, commands are directory links (junctions on Windows); login state (`.claude.json`, credentials) is never linked; `T restore <backup>` undoes the step byte-identical; the config-links hook (SessionStart and Stop of every session) repairs each unambiguous hard-link break and leaves the rest for the PM to report (its Stop blocked once per new breakage); missing links and junctions are made by `config-links relink`; a shared `plugins` gives every account the same plugins; a dir on another volume is excluded (hard links need one volume).

## 7. Scheduled jobs and status line

Nothing is installed without a yes. Jobs: `node "${CLAUDE_PLUGIN_ROOT}/tools/schedule.mjs" install --job sample|keepalive|weekly`, one command per job; `status` shows them, `uninstall [--job J]` removes them; show the output.

- `job-sample`. Linux: `linger: no` in the output means the jobs stop at logout: `linger`, only on a yes run `loginctl enable-linger "$USER"` and show its output. Windows: the tasks run only while the user is logged on (`InteractiveToken`, set by the install; no option changes it).
- T3 Code is detected by `T3CODE_CLI_PATH` set, or `t3` on PATH. Record with `T t3 yes|no`; `no` keeps the pacing bands' self-queued `/compact` text off even inside a T3 session. Uses it but not found: the user puts `t3` on PATH or sets `T3CODE_CLI_PATH`, then this step runs again. `job-keepalive` only when detected.
- Workers, without T3 Code: run `node "${CLAUDE_PLUGIN_ROOT}/skills/delegation-orchestrator/scripts/worker_run.mjs" harnesses` (one line per harness: `on|off`, its executable or `missing: <why>`). Leave out a harness that `was not found on PATH`, and `claude-code` when `tools/accounts.mjs list` (plugin root) shows one account. Run the printed `change:` command with only the harnesses answered yes (`'[]'` = none). A line `found only a <name>.cmd shim`: installed, but without the `.exe` the launcher needs on PATH; tell the user, do not ask for that harness.
- `agy-quota`: `T antigravity` -> `{"agy": null}`: skip both agy items silently. A path -> record with `T antigravity yes|no`.
- `agy-models` yes: `node "${CLAUDE_PLUGIN_ROOT}/skills/delegation-orchestrator/scripts/route.mjs" offer --refresh`, show its output. Codex's list needs no step: it is read from `models_cache.json` of each Codex home.
- `bench` yes, `benchlm` answered before any fetch: `node "${CLAUDE_PLUGIN_ROOT}/skills/delegation-orchestrator/scripts/bench_fetch.mjs" refresh --benchlm yes|no` (recorded in the download; a later `refresh` without `--benchlm` keeps it) and show its output; it writes `~/.agent-pm-kit/routing/benchmarks.local.json` only when every source parsed and validated (`verdict: PASS`), else `verdict: FAIL (nothing written)` with the cause. `bench` no: nothing is downloaded and `rank` runs on own outcomes and seeds, with no benchmark rows. A source fetched over 60 days ago is flagged stale.
- `job-weekly`, only when a benchmark download exists or `T antigravity` printed a path. It runs `route.mjs refresh` (agy's `offer --refresh` when agy is installed, then the benchmark refresh when a download exists, keeping its BenchLM choice). No: the PM session note reminds the PM when the offered list or the download is older than the job's interval.
- `statusline`: `T settings --keys statusLine`; a different existing status line is a conflict, handled as in step 5 (`--take statusLine.command` and the other listed paths).

## 7b. Project memory

For the project in cwd when it has `docs/.agent` (project facts live only there; a platform's own memory hides them from a PM on another platform). The session-start notice points here.

1. `T memory status --project <main checkout root>`: per Claude config dir `on` + the project's store files; Codex: per Codex home the global `config.toml` keys + `on`; Antigravity's workspace rule. Show it.
2. On the yes to `memory-<platform>` (each backs up first; `T memory remove` reverts what still holds setup's bytes):
   - `T memory off --platform claude`: writes the key in this config dir and every other dir of its config-links group (a hard link is written in place, kept); no project file, so every checkout and worktree is covered. A dir outside the group that `status` still reports `on`: name it, and on the user's yes repeat with `--config-dir <dir>`. `conflicts` (rc 1): another value there, kept; show it.
   - `T memory off --platform codex`: other lines kept, no project file and no trust entry.
   - `T memory off --platform antigravity --project <root>`: Antigravity has no switch; the rule file tells the agent not to store project facts in Knowledge Items or the native memory (`memory_write`, `MEMORY.md`).
3. Archive, when the user asks for it or on Advanced: `T memory list --project <root>` lists the Claude store files. You (not the tool) read each and move its facts into `docs/.agent` (project fact) or a cross-project home; then, on the user's yes, `T memory delete --project <root> --files <a>,<b>` (backup first; a file outside the store is refused). Codex and Antigravity stores are global: say entries are not identifiable per project.

## 9. Doctor and install report (optional)

The doctor's full check (every check and the selftests, ~2-3 min) and an install report that helps the maintainers support this OS. Advanced asks; otherwise on request. Yes: read `${CLAUDE_PLUGIN_ROOT}/skills/doctor/SKILL.md` and follow its section Sweep with `--full`.
