# STATE req295 F-a0 (thin entries) -- branch t3/thin-module-entries

Status: code complete on branch, NOT landed. Steps 1-7 done; step 8 (merge main, ci_local) not done.

## Done
- Entries: hooks/{pace,config-links,dispatch-log,lang-check}.mjs, lib/{account,detach,keepalive,statusline}.mjs call main() of lib/<name>.mjs or lib/<name>-core.mjs.
- Run-only (no split, guard removed, main() unconditional): hooks/project-state.mjs, hooks/session-note.mjs, skills/project-docs/hooks/{notes-context,notes-stop}.mjs.
- sticky.mjs: isDirectRun removed.
- Imports and test/python/selftest references rewritten to lib paths (tests/harness.mjs gained lib()).
- tests/test_entries.mjs (new): argv[1]/isDirectRun/isMain scan; no module/test imports an entry. Break-tested both ways, restored.
- test_pace TDZ test removed; test_hooks stderr invariant now scans hook bodies incl. lib modules.
- node --test tests/*.mjs: 352 tests, 350 pass; test_notes_stop.mjs stalled (run killed at 900 s and later at background limit; 6 of its tests passed in the rerun log, no failure printed). Unresolved.

## Next
1. Find why tests/test_notes_stop.mjs stalls (~8-15 s per test under load; check whether it also stalls on main: git stash-free check via a worktree of main).
2. Commit; merge main; run `uv run tools/ci_local.py > .tmp/req295-fa0/ci.log` in foreground (checkout-root .tmp, not plugins/.tmp).
3. Remove this file in the final commit.

## Traps
- lib modules import ../hooks/sticky.mjs and ../hooks/cjk.mjs (accepted).
- Scratch logs were written to plugins/.tmp/req295-fa0 (wrong home; checkout-root .tmp is the rule). Move or delete.
- Comment text still names hooks/dispatch-log.mjs in some tests/python docs (prose, not paths).
