# Slow checks

Read when a worker's cost block says `slow command`, or when the landing check holds finished work up. Take the first step that fits, measure again with the next block, stop when waiting is no longer the largest part.

1. **Is it the check at all?** A download, a cold build, a hang or a wait for a lock is repaired, not scheduled around.
2. **Run it less often.** The same command several times in one run (`x7`): the brief names the smallest test that covers the change; the whole file runs once at the end.
3. **Make it shorter.** Find its slowest part first. Independent parts at the same time, within the machine's limits; a warm cache; no build of what did not change. Never by dropping a check.
4. **Two checks.** The project's definition of done names a hand-back check (quick, plus the tests the change can break) and a landing check (the full one, on exactly the commit that lands). The Manager decides this per project: a branch is then no longer proven alone. A test the worker added has run before hand-back: green once, and seen to fail without the change; the brief says so.
5. **Batch landing.** One landing at a time; when the lane is free it takes every ready branch, and never waits for one that is not ready.
   - In the worktree of one of them, merge the default branch and the other ready branches. Merges only, no squash or rebase: every recorded hand-back commit then counts as landed by itself. Then SKILL §5 step 4: `worktree_set land` for each set, one `git merge --ff-only`.
   - Before the check: what can refuse the landing cheaply (disk space, network, the hand-back check on the merged branch, the push rules over all its commits).
   - Red by one branch: a small fix there, else rebuild without it and land the rest. Never `git revert` the merge: git then takes that branch for merged and skips it later. Record that worker `fail --cause model` before the landing, which would record `done`.
   - Red by space, network or a runner that never started: repair, run again, no outcome recorded.
   - Alone: a change to the toolchain, the test harness or CI; a conflict that is not trivial; what the Manager waits for.
6. **It really needs that long:** raise this project's threshold, `cost.slow_cmd_min_project` (the cost block prints the command).
