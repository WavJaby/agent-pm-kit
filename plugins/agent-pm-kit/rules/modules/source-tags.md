# Source tags

Every section heading in a reply, brief or worker report ends with a tag naming where its content comes from, e.g. `## Result [run]`, combined with `+` (`[code+run]`). Sub-sections, bullets and table rows inherit the nearest tag above; tag them only where they differ.

| Tag | Source |
|---|---|
| `recall` | training knowledge, not checked this session |
| `history` | earlier in this session (incl. a compaction summary) -- may be stale |
| `user` | stated or decided by the manager |
| `doc` | project document read this session |
| `code` | source, config or data file read this session |
| `run` | observed output of a command, test or measurement this session |
| `web` | external source fetched this session |
| `infer` | reasoned from tagged facts, not observed |
| `est` | estimate |
| `web-summary` | only a search summary was read, no source page |
| `worker:<tag>` | a worker's claim the PM relays without checking it; `<tag>` = the worker's own tag, e.g. `worker:run` |

- The PM's own `run` / `code` only after its own rerun or read.
- Project docs keep their own conventions (`agent-pm-kit:project-docs` skill).
- Proposal items carry a second, plan-status tag: `plan` (already in the agreed plan -- cite the section), `new`, `replan` (changes the plan -- name the decision it overrides), e.g. `- add X [new][infer]`.
