# Execution

## Processes

- Background job: one waiter on its result, then end the turn (its completion wakes the PM; keep-alive wakes: skill `agent-pm-kit:delegation-orchestrator` §6).

## Permissions

- A tool call declined ("The user doesn't want to take this action right now") right when the manager sent a message mid-turn is a steer interrupt, not a refusal: read the message; unless it objects to that action, retry the call, adjusted to it.
