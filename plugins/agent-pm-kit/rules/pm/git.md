# Git

- Land a worktree set only with `worktree_set land <wt>`, then the code `merge --ff-only`. Remove it once landed and its thread settled, in the same turn: `worktree_set remove <wt>` (T3 sets included; branches kept; it refuses a dirty member, never `--force`). At wrap-up `worktree_set prune` deletes landed member branches (skill `agent-pm-kit:delegation-orchestrator` §8a).
