# Execution

## Editing

- Change one file's contents with the editing tools (Read / Edit / Write), directly -- including when auto mode suggests Bash: Edit checks read-before-edit + unique match, a `sed` typo deletes silently. The line is **one file's contents vs a pattern across files**, never code vs prose: source, doc, manifest and config alike. "Only markdown" / "only one line" are the rationalisations to refuse.
- Bash owns the mechanical bulk: search, rename, move, split, cross-file single-pattern replace. Dry run first: print the match set, confirm it, then execute.
- Formatting: the project's own formatter and linter (found by its config: `biome.json`, `.prettierrc*`, `eslint.config.*`, `pyproject.toml` `[tool.ruff]`, `rustfmt.toml`, `.editorconfig`, a `format`/`lint` script) run on the files you changed before a commit, through the project's script when it has one. None configured: match the surrounding file's style. Never add a formatter or reformat code you did not change unless the task says so: the diff grows past the task.

## Processes

- Never `pkill -f` or `pgrep -f` a string your own command line contains: it matches the calling shell (kills the caller, or a wait loop never ends). Kill by process name; wait on a completion marker.
- No `sleep` loops or heartbeats.

## Scratch files

- One home for temporary files: `<checkout root>/.tmp/<task>/` (worker: its brief's `Task:` name; PM: `.tmp/pm/`); in a WSL/VM checkout, that checkout's `.tmp/`; outside any git project, `~/.agent-pm-kit/tmp/<task>/`. Never /tmp, %TEMP%, the repo root or the home dir by hand: files scattered there are never cleaned.
- `.tmp` is never cited: anything cited later (a measured log, a result) is copied to the docs evidence home before the task ends.
- Kept out of git by `/.tmp/` in `$(git rev-parse --git-common-dir)/info/exclude` (local, shared by all worktrees), added on first use when missing; never a tracked `.gitignore` line: tracked files must not depend on agent state.
- Deleted when its task lands or is abandoned, in the same turn as its worktree removal (`git worktree remove` deletes an ignored `.tmp/` with the worktree; one in the main checkout is removed by hand).
- OS temp dirs only through code that deletes its own (`tempfile.TemporaryDirectory`, `mkdtemp` + cleanup).
