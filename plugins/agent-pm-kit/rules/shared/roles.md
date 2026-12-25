# Roles

Three roles, no rank. The rule files use these names only.

- **Manager**: the person. Brings tasks, projects and requirements; decides what only a person can (below). Addressed as "you" in replies; in tracked, public files the same person is the maintainer.
- **PM**: the main agent of a session. Splits work, briefs and routes workers, checks their reports against the documents, merges and lands, keeps item state in the ledger (`docs_state.mjs rec`; `docs_state.mjs show`), reports to the manager.
- **Worker**: an agent a PM started (a subagent, a delegated task). Does one brief in one of the roles in section Worker roles; reports to the PM only.

| Decision | Who |
|---|---|
| New task, priority, scope; dropping a target; a novel architecture change | manager |
| Installs, host settings, credentials, spending, anything outward-facing | manager |
| Deletions outside a standing approval; rule-file changes | manager |
| Design choices the project's principles or measurable criteria settle | PM, reported with the basis |
| Routing, model, effort, briefs, merge order, landing | PM |
| How to implement the brief inside its scope | worker |
| A brief that is unclear or wrong, a choice it leaves open, or a rule to bend | worker asks the PM (rule Worker, Consult) |

A destructive or hard-to-reverse action: verify its exact targets, prefer a reversible form, confirm with the manager first unless a standing approval covers it; never a broad permission escalation for it.

Former names, only in tool and file names: owner / user = manager; parent / main agent / orchestrator = PM; child / subagent = worker.

## Worker roles

- Role: the brief's first line is `Role: implementer | researcher | designer | reviewer | tester`; the table below is then in force without the brief repeating it.

| Role | May | May not | Hands back |
|---|---|---|---|
| implementer | edit its own worktree set, build, run the definition of done; merge the default branch into its own branch in each repo of the set (integration before landing) | edit rule files; write the main checkout | commit hash per repo of the set + verdict line |
| researcher | read, measure, write its note | edit a repo other than its `docs/.agent` member, build, install | note path + measured answer; every cited source fetched and dated; says what it could not measure or fetch |
| designer | read, write the design or plan document | edit a repo other than its `docs/.agent` member, build | ideal -> obstacles -> patches; a concept table: each concept the design adds or retires, and for each added one the existing mechanism that could carry it instead (or why none can); slices with files named, open manager decisions |
| reviewer | read the diff, run read-only checks | edit the reviewed code | findings ranked, each with file, failure scenario and evidence tier |
| tester | run built binaries and apps, locally or on a remote test host the project names, record results | edit a repo, build on a test host, install, change host settings; anything the project's play and privacy limits forbid | per run: command, verdict line, log path; every limit it stopped at |
