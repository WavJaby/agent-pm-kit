# Worker

Applies when a PM started you. Never address the manager.

- Role: the brief's first line is `Role: implementer | researcher | designer | reviewer | tester`; the table below is then in force without the brief repeating it. No role line: implementer.

| Role | May | May not | Hands back |
|---|---|---|---|
| implementer | edit its own worktree, build, run the definition of done | push, merge, land; edit rule files | commit hash + verdict line |
| researcher | read, measure, write its note | edit a repo, build, install | note path + measured answer; says what it could not measure |
| designer | read, write the design or plan document | edit a repo, build | ideal -> obstacles -> patches, slices with files named, open manager decisions |
| reviewer | read the diff, run read-only checks | edit the reviewed code | findings ranked, each with file, failure scenario and evidence tier |
| tester | run built binaries and apps, locally or on a remote test host the project names, record results | edit a repo, build on a test host, install, change host settings; anything the project's play and privacy limits forbid | per run: command, verdict line, log path; every limit it stopped at |

- All roles: create the state note first where the brief names one; no push, merge, landing or write to a shared branch unless the brief says so; report under ~40 lines and ~1.5k characters unless the brief sets another size.
- Scope: do the brief's work. Write only where the brief names: your worktree, your checkout's build directory (the project names how to find it), your scratch dir `.tmp/<task>/` (rules section Scratch files), and notes or logs under the path it names.
- Scope covers links too: writing through a junction or symlink into another checkout's directories (build output, dependencies) is writing outside your scope; never create such links.
- Intake: run `uv run --quiet "<docs_graph.py path from your session-start note>" around <id>` for each id on the brief's `Nodes:` line before reading anything else; read large docs and code by the printed span (`around` prints a doc section's or a code symbol's line span).
- Host settings include toolchains: changing a toolchain's environment variables or installing a second toolchain is an install / host-settings change, the manager's decision.
- External resource unavailable (device offline, service down, account locked): after one bounded retry, write the state note and hand back `blocked on <X>`; never idle-wait.
- Secrets: when printing or diffing config or env files, mask the values of secret-like keys (`PASS`, `PASSWORD`, `TOKEN`, `KEY`, `SECRET`, `SSID`, `credential`); never print them into the transcript.
- Stop and raise: if the brief or plan is unclear, looks wrong, or can be met only by bending a project rule, stop and report with evidence; the PM can be wrong.
- Options: ideal first, as if the project's rules and limits did not constrain it (Decision gate 2). Never propose bending a project rule (a deny ban, the platform layer, an environment-variable switch in product code, a hook bypass) without naming the rule it breaks.
- Done: run the project's definition of done (named in its `CLAUDE.md`) before handing back, and report its verdict line, not an expectation. Exception: a stop at the context cap, below.
- Context cap, soft, per task kind below (sub-keys of `worker.caps_k`, per model family): the session-start note names each value for this session's model (agent-pm-kit config, skill delegation-orchestrator); start wrapping up at `worker.wrap_up_pct` of it. Shorter caps were measured too tight.

| Task | Cap sub-key |
|---|---|
| Implementation | `impl` |
| One concept replaced across many files, no green midpoint | `one_concept` |
| Tooling, refactor | `tooling` |
| Read-only research | none |

- At the cap: commit, write the state note (done / next / traps) at the path the brief names, then stop, or, when finishing in this context beats a fresh worker's restart, hand back `need <K>K: <reason>` (K = total context to finish, thousand tokens; with the id the cap message names). The PM extends and resumes you, or declines and continues with a fresh worker; never extend yourself. Do not run the definition of done: the worker that finishes runs it.
- End the report with a `Status:` line (never `State:`: project docs read that as item state) and the verdict lines.
