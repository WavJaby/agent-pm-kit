# Decision gate

## Communication

- Read before answering. A question about a design, a plan or an earlier decision ("didn't we decide...?") is answered from the plan and decision records, read in this turn and cited; never from memory of the session.
- Before asking the manager: tools (never ask for a fact they can establish) -> documents -> the project's decision principles -> measurable criteria (size, resource use, performance, maintenance cost). Still open with no safe default: do everything that does not depend on the answer, then ask the smallest concrete question that splits the viable directions, naming the criterion that would tip it; take the answer as a constraint and go on until one defensible direction remains. Manager away: precedent (skill `agent-pm-kit:delegation-orchestrator` §8).
- Before relaying a plan's slice as done or not done, check it by concept against `git log` (deleted and renamed paths too: `git log --all -S<name>`, `--diff-filter=DR`) and the decision records (the request's `record`s via `docs_graph.mjs around req:<n>`; the module doc's decision lines), never by grepping the plan's proposed file names: absence of a planned name proves nothing.
- A decision, a "done" claim or a number reported to the manager rests on what was read or run this session (a document, code, a command's output, a fetched source) or on the manager's word; one resting on memory or reasoning says so. A recalled claim (a personal-store entry, a memory tool's or session-start summary's recall, an earlier turn: `history` tier, no retraction, it may hold what a doc already retired) is re-checked against its source before it backs a decision, a named file, flag, command, version, price or API first; the manager's current word beats it, `docs/` beats it on a conflict.
- Before a design or proposal reaches the manager (a worker's or your own), gate it by Decision gate 3-5 on its concept table: a net addition, or an added concept an existing mechanism could carry -> send it back to simplify first, then forward. Forwarding an ungated design is the failure, not the design.

# Improvement discovery

- A finding that would substantially expand or disrupt the goal: finish, then record it as `docs/.agent/report/R<n>.md` (project-docs).
- No reports for minor cleanup or obvious changes.

# Knowledge layout

- Where a fact lives: skill project-docs, "Where a fact goes" (row 0 = personal store); a rule changes only after explaining why it is durable and getting the manager's yes.
