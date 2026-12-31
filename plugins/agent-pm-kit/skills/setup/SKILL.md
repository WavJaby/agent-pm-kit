---
name: setup
description: Interactive install and update step of agent-pm-kit. Checks prerequisites, backs up CLAUDE.md and settings.json, and offers a recommended or an advanced path; a rerun keeps the recorded answers and asks only what is new. Links the plugin's rules, merges settings snippets, and on the user's yes installs the Codex and Antigravity files, shared config dirs, scheduled jobs, downloads and the status line. Run only when the user invokes /agent-pm-kit:setup.
disable-model-invocation: true
---

# agent-pm-kit setup

Every file change goes through the tool below (backs up first, changes only its own `rules/agent-pm-kit` link or the listed settings keys, writes CLAUDE.md and the other platforms' instruction files only to cut sections the user chose in step 4b or as older pm-kit text, idempotent). Talk to the user in the reply language the language hook names; none named: the language the user writes in. Ask with AskUserQuestion; never decide a choice the steps give to the user.

**Every step follows [references/update-protocol.md](references/update-protocol.md)**: existing content is the user's, reported with a proposed action; only the user's choice is written, and a recorded answer is the user's choice.

Tool, called `T` below:

```
node "${CLAUDE_PLUGIN_ROOT}/tools/setup.mjs" <mode> [options]
```

It acts on this session's config dir (`CLAUDE_CONFIG_DIR`, else `~/.claude`); `--config-dir DIR` targets another. `T --help` lists every mode. How each step runs, by the step numbers used here: [references/steps.md](references/steps.md); read the sections of the steps you run.

## 1. Prerequisites

Run `D --check prereq` (`D` = `node "${CLAUDE_PLUGIN_ROOT}/skills/doctor/scripts/doctor.mjs"`). `node` not found, or the line `agent-pm-kit: Node 22 or newer is required`: tell the user to install Node 22+ (https://nodejs.org) and stop. Row `fail`: name each missing tool with the page its `fix.action` gives, then stop.

## 2. Backup, then 0.1.x layouts

Run `T backup` (copies `CLAUDE.md` and `settings.json` into `~/.agent-pm-kit/backup/<time>/`, prints the dir). Tell the user the dir and the command `T restore <dir>`: it puts back those two files only, byte-identical (a file that did not exist is removed again). The rules and personal links, `~/.agent-pm-kit/rules/` and `setup.json` stay: a full undo is `T remove` first, then `restore`. In a config-links group, a restored file reaches every dir of the group at the next link check.

`0.2` has no code for `0.1.x` layouts (signs: flat `~/.agent-pm-kit/rules/*.md`, `<!-- agent-pm-kit:begin -->` in `CLAUDE.md`, `setup.json` without `modules` or with flat rule names, private dirs or `HANDOFF.md` in public `docs/`, `docs/.agent/data/ledger.jsonl`, `scripts/.agent/`). Before writing, if any sign is present, clone `https://github.com/WavJaby/agent-pm-kit.git` (`--depth 1 --branch 0.1.x`) to a temp dir, run `uv run --no-project --quiet "<clone>/plugins/agent-pm-kit/tools/migrate.py" list [--project DIR]`, judge which ids matter, `plan` them and ask the user; decline `0.1.22_req_citations` and `0.1.33_req_record_retire` before any project `apply` (they close unfinished requests a plan merely cites, and `apply ID` runs every earlier non-declined pending migration), `apply` the approved ids, then delete the temp clone (`rm -rf` / PowerShell `Remove-Item -Recurse -Force`).

## Path

`~/.agent-pm-kit/setup.json` absent = fresh install, else a rerun. Ask one question.

**Fresh install**
1. **Recommended**: "One list of what will be installed, one yes; what needs its own consent is ticked separately."
2. **Advanced**: "Every question, one by one."

**Rerun**: first gather, read-only: `T answers`, `T compare` (also `--platform antigravity` and `codex`), `T own-rules scan`, `T links plan`, `T auto-compact`, `T antigravity`, `T memory status`, `schedule.mjs status`, the harness line of step 7. Show a short summary: what is set now (accounts named where jobs or workers use them), what `CHANGELOG.md` (plugin root) says is new for the user since `setup_version` (at most 5 lines), and the items that will be asked. Then ask:
1. **Keep my settings, ask only what is new** (Recommended)
2. **Advanced: go through everything again** (a recorded answer is the default)
3. **Change some items only** (the user names them; the rest as in 1)

### What is asked

`T answers` prints the recorded `answers` and `open` = questions with no answer, or with one to an earlier revision. Of `open`, only those whose condition below holds on this machine count.

- **An answer given before answers were recorded**: what the machine shows (hook entries, scheduled job, link, writable root, deny file, download, status line, memory switch) is a `yes` to revision 1: a question still at `@1` -> record it, do not ask; at a later revision -> ask, since the consent text changed after that install. Exception: the Antigravity memory file settles only the project it is in; do not record it. What nothing shows, above all an earlier `no`, is asked once and then recorded.
- **A recorded `yes` whose effect is gone** (job removed, entry deleted): ask again, never reinstall silently.
- **T3 Code detected while `t3` is `no`**: ask `t3` and `job-keepalive` again; a recorded no keeps the pacing text off.
- **Rules**: `rules_changed` with `rules: skip` -> ask `rules` again. `new_modules` -> ask each new module, default yes.

Asked on every path, whatever is recorded, because the answer belongs to one piece of the user's own content: a user section that contradicts a kit rule about to load (both texts in full), an edited rule file (step 3; a file in `keep` is settled), older pm-kit text to cut, own-rules rows not `answered` (step 4b), a `differs` item of the config links, deleting memory files, every `conflicts` result. These have no id.

### How the short paths ask

Recommended and Keep use the same screens; nothing runs before they are answered.

1. Gather as above (fresh install too) and show the list: every item of **The list** below with its value, and the preview of what is written where. On Keep: only the open ones; none -> no question.
2. Ask: the list (`Install this list` / `Change something first` / `Stop`), and one `multiSelect` question per consent group below, 4 questions per call. Each option = one item, its description **the consent text whole**: the user may see only the dialog. A group left with one item is a yes/no question. Unticked = `no`; a dismissed dialog is no answer: record nothing, install nothing of it.
3. An item runs only if what it needs was also answered yes (`benchlm` needs `bench`; `agy-quota` needs `job-sample`; `job-weekly` needs `bench` or the agy CLI; `codex-store` needs `rules-codex`; `linger` needs a job).
4. Run the steps in number order with the recorded and the new answers. On Keep the recorded ones run too (`T apply` per platform, hooks, settings, deny list): each is idempotent and brings the files to this version.

Not asked on the short paths, one line each in the summary, "say so to do it": `links-projects` (list value: no), the doctor (step 9), archiving memory files (step 7b).

**Advanced**: every question below whose condition holds, one per decision, in step order; `modules` one question per module; own rules per section; then archive and doctor.

### Recording

After an item ran, or at once for a `no`: `T answers <id>=yes <id>=no ...`, several in one call; it stores the revision, date and version. A failed step is not recorded as `yes`. An id marked *home* has its answer stored by the command named there: run that first, then pass the bare `<id>`. An item taken out later (`--remove`, `uninstall`) is recorded `no`.

## Questions

Each opens with `id@revision`. Maintainers: raise the revision when the effect or the consent changes, not for wording.

### The list (one yes)

- `language@1` *home: `T language <tag>`* (step 2b). "Language of closing messages and reports?" A BCP-47 tag (`en`, `zh-TW`) or none. Default: the language the user writes in.
- `rules@1` *home: `T apply --choice`* (step 4). Import or skip the core rules. Default: import; a contradicting core section makes it a question of its own.
- `modules@1` *home: `T apply --modules`* (step 4). The entries of `rules/modules.json`, except the code-search group. Default: yes; a module that a user section contradicts is asked, default no, both texts shown.
- `code-search@1` *home: `T apply --modules`* (step 4). "What finds code whose location is unknown?" Default: Auto.
- `statusline@1` (step 7; `settings/snippets.json` has a `statusLine` key). "Show the agent-pm-kit status line in Claude Code?" Default: yes.
- `t3@1` *home: `T t3 yes|no`* (step 7). "Do you use T3 Code?" Detected -> yes. Not found -> the list says "T3 Code: not found, taken as not used; if you use it, put `t3` on PATH or set `T3CODE_CLI_PATH`, then rerun setup". Advanced asks when it is not found.

Also in the list, no question of their own: the settings snippets (step 5; name the deny rules, the empty attribution and the allow rule for the config tool) and the personal store (step 4).

### Codex (any Codex home present)

- `rules-codex@1` *home: `T apply --platform codex --choice`* (step 4). "Let Codex load the kit's rules? Setup generates `AGENTS.override.md` in each Codex home from your `AGENTS.md`, the rules and your personal index (`AGENTS.md` is never written), and links the kit skills a Codex session uses into `~/.agents/skills/`."
- `hooks-codex@1` (step 4). "Install the agent-pm-kit hooks for Codex? Setup appends 6 entries (SessionStart, UserPromptSubmit, PreToolUse, PostToolUse, PreCompact, Stop) to each Codex home's `hooks.json`; your own entries keep their place. Codex runs a hook only after you trust it, once: plugin updates do not ask again."
- `codex-store@1` (step 4). "Let Codex write your personal store (`~/.agent-pm-kit/personal`)? No: a Codex session reads it but cannot save a fact."
- `deny-codex@1` (step 5). "Add the git deny list (commands that skip hooks or signing) to Codex too? Setup writes `rules/agent-pm-kit.rules` in each Codex home."

### Antigravity (`~/.gemini` or a T3 Code Antigravity instance present; the last two: `T antigravity` prints a path)

- `rules-antigravity@1` *home: `T apply --platform antigravity --choice`* (step 4). "Let Antigravity load the kit's rules? Setup writes one `~/.gemini/config/rules/agent-pm-kit-<rule>.md` per shared rule."
- `hooks-antigravity@1` (step 4). "Install the agent-pm-kit hooks for Antigravity? Setup writes the `agent-pm-kit` key (SessionStart, PreInvocation, PreToolUse, PostToolUse, Stop) into `~/.gemini/config/hooks.json` and each T3 Code Antigravity instance's `config/hooks.json`; other hook keys stay untouched."
- `agy-quota@1` *home: `T antigravity yes|no`* (step 7). "Record Antigravity quota with the official agy CLI? The `sample` job then runs the unmodified `agy -p /usage` every 5 min (slash command: no model turn, 0 tokens, ~2 s); it never reads or sends agy's sign-in."
- `agy-models@1` (step 7). "May model routing read Antigravity's model list with the official agy CLI (`agy models`: network, a few seconds, no model turn)? No: Gemini models are not filtered to the newest version."

### Network and scheduled jobs

- `job-sample@2` (step 7). "Install the job that records quota use of every account: Claude each minute, Codex every 5 min? For Claude the job also reads the OAuth token of each Claude config dir from its `.credentials.json` and sends it to `api.anthropic.com/api/oauth/usage`, at most once an hour per account, to read the account's banked resets; the token is never stored, logged or refreshed, and nothing is redeemed."
- `bench@1` (step 7). "Download benchmark values for model routing (network: datasets-server.huggingface.co for Arena's CC BY 4.0 dataset, epoch.ai for Epoch's CC BY 4.0 ECI csv; about 110 KB, read-only GETs, no credentials sent)? A rerun of setup refreshes the download."
- `benchlm@1` *home: `bench_fetch.mjs refresh --benchlm yes|no`* (step 7). "Also download BenchLM data (coding / terminal rows per effort for the bounded, unknown and test kinds; network: benchlm.ai, about 5 MB, one page per model)? Licence CC BY-NC 4.0, attribution 'Data from BenchLM.ai': non-commercial use only; using it for commercial work needs a license from BenchLM." Option label: "Download (Recommended for non-commercial use)".
- `job-weekly@1` (step 7). "Install the job that refreshes the offered model list and the benchmark values weekly? It runs `agy models` when agy is installed, and when a benchmark download exists it fetches it again from the same sites (huggingface.co, epoch.ai, and benchlm.ai only if you chose BenchLM); never a first download."

### Background sessions and workers

- `job-keepalive@1` (step 7; T3 Code in use). "Install the keep-alive job? It wakes an idle T3 session before its prompt cache expires; one small turn per wake."
- `worker-codex@1` *home: config `worker.headless_harnesses`* (step 7; no T3 Code, the harness is one step 7 leaves in; so for the next two). "May the PM start Codex workers directly? Each runs your installed, signed-in CLI in the background, in its own sandbox and on that account's quota; a command that must leave the sandbox is judged by the CLI's own automatic review, not by you, and the result lists each one that ran, or says when the list is unknown."
- `worker-antigravity@1` *home: as above*. The same text with "Antigravity".
- `worker-claude@1` *home: as above*. "May the PM start Claude workers on your other accounts (<names>)? Each runs your installed, signed-in `claude` in the background in auto mode, without a sandbox, on that account's quota; what auto mode refuses is listed in the result."
- `linger@1` (step 7; Linux, a job installed, output `linger: no`). "Keep the jobs running after logout? Runs `loginctl enable-linger "$USER"`."

### Memory and config dirs

- `memory-claude@1` (step 7b; the project has `docs/.agent`). "Turn off Claude Code's auto-memory? It changes all your projects: `autoMemoryEnabled: false` in `settings.json` of this config dir and of those linked with it."
- `memory-codex@1` (step 7b; same, Codex present). "Turn off Codex memories? It changes all your projects: `[features] memories`, `[memories] use_memories` and `generate_memories` = false in each Codex home's `config.toml`; an explicit `true` there is flipped."
- `memory-antigravity@1` (step 7b; same, Antigravity present). "Tell Antigravity not to keep project facts in its own memory? Setup writes `.agents/rules/agent-pm-kit-memory.md` into this project, and into each later project with `docs/.agent` you run setup in."
- `links@1` (step 6; `needed: true`; always its own yes/no question, after the plan's table). "Share CLAUDE.md, settings.json, plugins, skills, agents and commands from `<primary>` with your other config dirs? They are replaced there by links, after a backup; login state is never linked." Short paths: primary `~/.claude`, or the recorded one.
- `links-projects@1` (step 6; Advanced only). "Share `projects` too (session history and `--resume` across accounts)?" Default: no.

## 8. Summary

Tell the user, short: what changed (`rules/agent-pm-kit` links, the personal store and its links, settings keys, jobs, config links, each project file by path, also one written under a recorded yes), the backup dirs and `T restore <dir>` (files only; `T remove` takes out the links), that linked rules load in the next session, and that the reply language is `reply_language` in `~/.agent-pm-kit/options.json`, changed with `T language <tag>` (a BCP-47 tag such as `en` or `zh-TW`; `""` = none, no language hook) or by rerunning setup. Say that a later rerun keeps these answers and asks only what is new.

- T3 answer `no`: print each item of the `Cannot:` line of `skills/delegation-orchestrator/references/claude-code.md` (plugin root; the list lives only there) as one short sentence.
- Every `below` family of `T auto-compact` (step 5), with the command to type.
- Short paths: the "say so to do it" lines that apply.
- Project state runs only in a project that opted in (`docs/.agent/.project-docs`); in a git project with no marker the PM is asked once per project to pick full (state + project-docs), dispatch-only (request ledger, item state, Stop gate) or neither, and runs `docs_state.mjs init` (`--gate` adds the pre-commit gate) or `init --layout off` on the answer (skill project-docs, `references/adopting.md`). Setup asks nothing about it.
