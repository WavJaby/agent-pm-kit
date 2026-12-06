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

- The tags carry the evidence rule of Communication: a decision, a "done" claim or a reported number rests on `doc`/`code`/`run`/`web`/`user`; where it rests on `recall`/`history`/`infer`, the tag says so.
- Gated/measured = `run`, argued = `infer`. Project docs keep their own conventions (`agent-pm-kit:project-docs` skill).
- Proposal items carry a second, plan-status tag: `plan` (already in the agreed plan -- cite the section), `new`, `replan` (changes the plan -- name the decision it overrides), e.g. `- add X [new][infer]`.
