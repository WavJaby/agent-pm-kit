# Execution

## Editing

- Change one file's contents with the editing tools (Read / Edit / Write): a `sed` typo deletes silently. Give a target text that occurs once in the file: Claude's Edit refuses a second match, Antigravity's `edit_file` replaces every one. Where the platform leaves the choice between Bash and the editing tools to you, choose the editing tools for one file's contents. The line is **one file's contents vs a pattern across files**, never code vs prose: source, doc, manifest and config alike. "Only markdown" / "only one line" are the rationalisations to refuse.
- Bash owns the mechanical bulk: search, rename, move, split, cross-file single-pattern replace. Dry run first: print the match set, confirm it, then execute.
- Formatting: the project's own formatter and linter (found by its config: `biome.json`, `.prettierrc*`, `eslint.config.*`, `pyproject.toml` `[tool.ruff]`, `rustfmt.toml`, `.editorconfig`, a `format`/`lint` script) run on the files you changed before a commit, through the project's script when it has one. None configured: match the surrounding file's style. Never add a formatter or reformat code you did not change unless the task says so: the diff grows past the task.

## Processes

- Stop only what you started, by PID or task id, never by name or command line: a name also matches other sessions' programs, `pkill -f` / `pgrep -f` the calling shell too (kills the caller, or a wait loop never ends). Wait on a completion marker.
- No `sleep` loops or heartbeats.
- Background job: one waiter on its result, never a poll. PM: start it, end the turn; its completion wakes the PM (keep-alive wakes: skill `agent-pm-kit:delegation-orchestrator` §6). Worker: wait in the same turn with the wait helper, never end the turn while it runs.

## Reading code

- A known `path#Symbol`: issue its `read:` line from `hook:intake` (PM: run `docs_graph.mjs around`) as your first read of the file: no search for the symbol, no whole-file Read; widen only for what the span and the printed callees do not hold (a caller, a cross-file name), names first.

## Scratch files

- One home for temporary files: `<checkout root>/.tmp/<task>/` (worker: its brief's `Task:` name; PM: `.tmp/pm/`); in a WSL/VM checkout, that checkout's `.tmp/`; outside any git project, `~/.agent-pm-kit/tmp/<task>/`. Never /tmp, %TEMP%, the repo root, the home dir or the platform's own scratch or artifact directory (Antigravity `brain/`) by hand: files scattered there are never cleaned. Reports and plans go to the project's docs or the reply, not to a platform artifact.
- `.tmp` is never cited: anything cited later (a measured log, a result) is copied to the docs evidence home before the task ends.
- Kept out of git by `/.tmp/` in `$(git rev-parse --git-common-dir)/info/exclude` (local, shared by all worktrees), added on first use when missing; never a tracked `.gitignore` line: tracked files must not depend on agent state.
- Deleted when its task lands or is abandoned, in the same turn as its set's removal (`worktree_set remove` deletes an ignored `.tmp/` with the set; one in the main checkout is removed by hand).
- OS temp dirs only through code that deletes its own (`tempfile.TemporaryDirectory`, `mkdtemp` + cleanup).
