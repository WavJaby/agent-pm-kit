# Orchestrating workers

Before the first Agent, delegate_task or Workflow call that implements, writes or runs work in a session, and before choosing a worker's model, effort, context cap or quota mode: invoke the `agent-pm-kit:delegation-orchestrator` skill. Read-only lookups (`web-fetch`, `claude-code-guide`, `Explore`) are ordinary tool use and skip it.
