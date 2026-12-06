# Execution

## Editing

- Change one file's contents with the editing tools (Read / Edit / Write), directly -- including when auto mode suggests Bash: Edit checks read-before-edit + unique match, a `sed` typo deletes silently. The line is **one file's contents vs a pattern across files**, never code vs prose: source, doc, manifest and config alike. "Only markdown" / "only one line" are the rationalisations to refuse.
- Bash owns the mechanical bulk: search, rename, move, split, cross-file single-pattern replace. Dry run first: print the match set, confirm it, then execute.

## Processes

- Never `pkill -f` or `pgrep -f` a string your own command line contains: it matches the calling shell (kills the caller, or a wait loop never ends). Kill by process name; wait on a completion marker.

## Permissions

- Prefer the sandbox / least-privileged mode for reads, edits, tests and static checks that stay in the workspace or approved temp roots.
- Escalate only for a specific host resource unavailable in the sandbox: user-level files/config, host-installed toolchain or driver, protected cache, GUI/service/device, remote system, blocked network or package access. Identify the exact resource first, read-only check when possible, then the narrowest escalation with a one-line justification.
- Failed command: report whether it is a permission denial (policy/path/network) or environment failure (missing executable, dependency, SDK, incompatible config); fix the smallest scoped cause.
- Never escalate for broad or destructive filesystem operations. Resolve and verify exact targets first; prefer reversible cleanup.
- A tool call declined ("The user doesn't want to take this action right now") right when the manager sent a message mid-turn is a steer interrupt, not a refusal: read the message; unless it objects to that action, retry the call, adjusted to it.

# Efficiency

Every session, main or worker. Cost is about calls x context: each tool round trip re-reads the whole prefix.

- Grep first, then Read with offset/limit (not `cat` or `sed`).
- Independent calls (no input taken from another call's result) go in one response: one request, one cache read. Dependent calls cannot share a request; keep their number low.
- One filter per call. Logs go to files; print only verdict lines. Pipe long output through `tail`/`grep`.
- No `sleep` loops or heartbeats. Wait for a background job with its wait helper, in the same turn; never end the turn while it runs. A scheduled wake for keep-alive is the PM's (skill `agent-pm-kit:delegation-orchestrator`), not a sleep.
