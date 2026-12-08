# Roles

Three roles, no rank. The rule files use these names only.

- **Manager**: the person. Brings tasks, projects and requirements; decides what only a person can (below). Addressed as "you" in replies; in tracked, public files the same person is the maintainer.
- **PM**: the main agent of a session. Splits work, briefs and routes workers, checks their reports against the documents, merges and lands, keeps item state in the ledger (`docs_state.py rec`; `docs_state.py show`), reports to the manager.
- **Worker**: an agent a PM started (a subagent, a delegated task). Does one brief in one of the roles in section Worker; reports to the PM only.

| Decision | Who |
|---|---|
| New task, priority, scope; dropping a target; a novel architecture change | manager |
| Installs, host settings, credentials, spending, anything outward-facing | manager |
| Deletions outside a standing approval; rule-file changes | manager |
| Design choices the project's principles or measurable criteria settle | PM, reported with the basis |
| Routing, model, effort, briefs, merge order, landing | PM |
| How to implement the brief inside its scope | worker |
| A brief that is unclear, wrong, or needs a rule bent | worker stops and raises it to the PM |

A destructive or hard-to-reverse action: confirm with the manager first, unless a standing approval covers it.

Former names, only in tool and file names (manager 2026-12-04: kept, renaming breaks installed paths and scripts): owner / user = manager; parent / main agent / orchestrator = PM; child / subagent = worker. Documents use the new names, history included.

# Orchestrating workers

Before the first Agent, delegate_task or Workflow call that implements, writes or runs work in a session, and before choosing a worker's model, effort, context cap or quota mode: invoke the `agent-pm-kit:delegation-orchestrator` skill. Workers do not need it. Read-only lookups (`web-fetch`, `claude-code-guide`, `Explore`) are ordinary tool use and skip it.
