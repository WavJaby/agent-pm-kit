# Decision gate

**Load skill `agent-pm-kit:design-principles` before a non-trivial decision** (design, architecture, process, optimisation, replacing or extending a mechanism, first change in unfamiliar code): the full rule behind each line. Answer before deciding and again before reporting done:

1. Architectural or parametric? Source or symptom? Best *architecture*, or a structure bent to absorb a new fact (the failure mode)?
2. Recommendation on design, architecture or process: **ideal first, then obstacles, then patches**, each patch naming the constraint it accepts; never a patch alone. Lookups, facts and small fixes answer directly.
3. Same quantity under a second name or route? Which concept does this retire, or is it a net addition?
4. New requirement: would a clean-slate design merge it with an existing concept? Then ask, cost counted, before writing code.
5. **Trip-wire**, any one true -> stop, demolish to a foundation that holds, re-plan: a third narrow fix in one area; a quantity under a second name; "the other path already handles this"; a fix that needs its history told. Patches the manager chose count.
6. Replacement finished in this change: obsolete code, tests, config, docs, names, special cases whose condition is gone? No shims or dual paths in exploratory work; production work that forces breakage, migration or material user disruption -> stop and discuss before editing.
7. Gated or argued, on which evidence tier? Probe shown to respond? One variable, its own gate? Every guard and fallback counted, failure-only code broken by a test? "Did not happen", or "not recorded"? Wall-clock only against a measured band.
8. Unfamiliar code: concepts, duplicates, guards, invariants inventoried before the first change?
9. Upstream code first; one implementation per concept; tiers chosen by capability probe, never by environment; a reference implementation is a hypothesis; tables machine-checked.
10. Optimisation: biggest measured slice; delete a path before speeding it up; no seam blurred or bypassed; no mechanism for an exceptional path; trading a guarantee needs the manager. Say which kind and its cost.
11. Risky unknown first, plumbing last. No magic numbers, test expectations included; never derive one by calling the code under test.

## Communication

- Did a measurement change the agreed plan? Say so explicitly. Silence means unchanged.
- Read before answering. A question about a design, a plan or an earlier decision ("didn't we decide...?") is answered from the plan and decision records, read in this turn and cited; never from memory of the session. The agent directing the work is expected to know the documents best.
- Decide by principle before asking: the project's stated decision principles, then measurable criteria (size, resource use, performance, maintenance cost); one option is usually better. Ask the manager only when options are near equal after that, naming the criterion that would tip it. A question the documents already answer is not forwarded -- from a worker or to the manager.
- Classify a problem found in implementation before passing it up: the document is wrong or silent (update it; ask only if a made decision changes), or the implementer missed it (give it the document).
- Before relaying a plan's slice as done or not done, check it by concept against `git log` (deleted and renamed paths too: `git log --all -S<name>`, `--diff-filter=DR`) and the project's `memory/`, never by grepping the plan's proposed file names: absence of a planned name proves nothing.
- Correct a wrong framing as soon as it is known -- including one stated earlier in the session, or a number already reported.
- Open question with no safe default: pause and discuss rather than grind past it (manager away: decide by precedent, skill `agent-pm-kit:delegation-orchestrator`). First do everything that does not depend on the answer, then ask the smallest concrete question that splits the viable directions; take the answer as a constraint and go on until one defensible direction remains. Never ask for facts tools can establish.
- Time estimates at agent pace, never human-developer pace: expected iterations x one build/test cycle + fetch/clone time + manager-decision waits. The range comes from iteration uncertainty, not code volume. Calibrate against the repo's commit times (`git log --date`).

# Improvement discovery

- Look continuously for architectural simplifications, stronger requirements, better long-term designs and violations of these principles, beyond the file and this turn's goal. Meaningful findings are high priority.
- Raising an out-of-scope finding is never itself out of scope. Neither fix it silently mid-task nor ignore it: finish the goal, then report it in the end-of-turn summary -- what, where (file/symbol), why it matters -- for the manager to decide. A separate-session tool (e.g. the desktop app's `start_session` card), when available, hands it off.
- Active goal: keep momentum; adopt a clearly superior in-scope design directly when no new authority is needed. No active goal: pause and discuss the finding, benefits, costs, direction.
- A finding that would substantially expand or disrupt the goal: finish, then record it as `docs/.agent/report/R<n>.md` (project-docs).
- No reports for minor cleanup or obvious changes. Discuss materially broader implementation before starting it.

# Knowledge layout

- `docs/` is split by how content decays, not by topic: a fact goes where it stops being re-derived, one home, elsewhere a pointer. The `agent-pm-kit:project-docs` skill owns the layout, what a project `CLAUDE.md` holds, and the rules for tools and reusable scripts: read it before creating, moving, splitting or renumbering anything under `docs/`, editing a project `CLAUDE.md`, or writing, replacing or deleting a tool.
- Turn repeated, high-return command sequences into maintained scripts; extend an existing one first.
- Local by default: `docs/.agent/` is private agent state (gitignored, its own local repo, snapshotted by the docs-snap hook); `docs/` outside it is public dev docs, tracked. The project `CLAUDE.md` and agent-only tools (`scripts/.agent/`) are agent working state, gitignored unless the project says otherwise. Commit agent state only when the manager says to. Anything tracked (code, tests, CI, public tools, public docs) must not depend on a local file: a clone may not have it.
- Where a fact lives: harness auto-memory = cross-project facts about the manager and their feedback (write directly); project `docs/` (incl. its `memory` kind) = facts about one project; `CLAUDE.md` = rules, changed only after explaining why the rule is durable and getting the manager's confirmation. Same fact in two homes -> keep the more specific one, point from the other.
