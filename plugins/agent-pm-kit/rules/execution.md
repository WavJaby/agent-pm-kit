# Execution

## Editing

- Change one file's contents with the editing tools (Read / Edit / Write), directly -- including when auto mode suggests Bash: Edit checks read-before-edit + unique match, a `sed` typo deletes silently. The line is **one file's contents vs a pattern across files**, never code vs prose: source, doc, manifest and config alike. "Only markdown" / "only one line" are the rationalisations to refuse.
- Bash owns the mechanical bulk: search, rename, move, split, cross-file single-pattern replace. Dry run first: print the match set, confirm it, then execute.

## Processes

- Never `pkill -f` or `pgrep -f` a string your own command line contains: it matches the calling shell (kills the caller, or a wait loop never ends). Kill by process name; wait on a completion marker.
- No `sleep` loops or heartbeats. Background job: worker -> wait with its wait helper in the same turn, never end the turn while it runs; PM -> one waiter on its result, then end the turn (its completion wakes the PM; keep-alive wakes: skill `agent-pm-kit:delegation-orchestrator` §6).

## Scratch files

- One home for temporary files: `<checkout root>/.tmp/<task>/` (worker: its brief's `Task:` name; PM: `.tmp/pm/`); in a WSL/VM checkout, that checkout's `.tmp/`; outside any git project, `~/.agent-pm-kit/tmp/<task>/`. Never /tmp, %TEMP%, the repo root or the home dir by hand: files scattered there are never cleaned.
- Holds generated scripts, gate runs and their logs, downloads, probe output, intermediate data. `.tmp` is never cited: anything cited later (a measured log, a result) is copied to the docs evidence home before the task ends.
- Kept out of git by `/.tmp/` in `$(git rev-parse --git-common-dir)/info/exclude` (local, shared by all worktrees), added on first use when missing; never a tracked `.gitignore` line: tracked files must not depend on agent state.
- Deleted when its task lands or is abandoned, in the same turn as its worktree removal (`git worktree remove` deletes an ignored `.tmp/` with the worktree; one in the main checkout is removed by hand).
- OS temp dirs only through code that deletes its own (`tempfile.TemporaryDirectory`, `mkdtemp` + cleanup).

## Permissions

- Prefer the sandbox / least-privileged mode for reads, edits, tests and static checks that stay in the workspace or approved temp roots.
- Escalate only for a specific host resource unavailable in the sandbox: user-level files/config, host-installed toolchain or driver, protected cache, GUI/service/device, remote system, blocked network or package access. Identify the exact resource first, read-only check when possible, then the narrowest escalation with a one-line justification.
- Failed command: report whether it is a permission denial (policy/path/network) or environment failure (missing executable, dependency, SDK, incompatible config); fix the smallest scoped cause.
- Never escalate for broad or destructive filesystem operations. Resolve and verify exact targets first; prefer reversible cleanup.
- A tool call declined ("The user doesn't want to take this action right now") right when the manager sent a message mid-turn is a steer interrupt, not a refusal: read the message; unless it objects to that action, retry the call, adjusted to it.
