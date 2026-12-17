# Decision gate

**Load skill `agent-pm-kit:design-principles` before a non-trivial decision** (design, architecture, process, optimisation, replacing or extending a mechanism, first change in unfamiliar code): the full rule behind each line. Answer before deciding and again before reporting done:

1. Architectural or parametric? Source or symptom? Best *architecture*, or a structure bent to absorb a new fact (the failure mode)?
2. Recommendation on design, architecture or process: **ideal first, then obstacles, then patches**, each patch naming the constraint it accepts; never a patch alone. Lookups, facts and small fixes answer directly.
3. Which concept does this retire, or is it a net addition?
4. New requirement: would a clean-slate design merge it with an existing concept? Then ask, cost counted, before writing code.
5. **Trip-wire**, any one true -> stop, demolish to a foundation that holds, re-plan: a third narrow fix in one area; a quantity under a second name or route; "the other path already handles this"; a fix that needs its history told. Patches the manager chose count.
6. Replacement finished in this change: old code, tests, config, docs, names and dead special cases removed, no fallback, shim or dual path? Risky removal -> name the risk, the manager decides. Retired docs marked (project-docs marker)? A second path per concept only with a reason the manager accepted?
7. Gated or argued, on which evidence tier? Probe shown to respond? One variable, its own gate? Every guard and fallback counted, failure-only code broken by a test? "Did not happen", or "not recorded"? Wall-clock only against a measured band.
8. Unfamiliar code: concepts, duplicates, guards, invariants inventoried before the first change?
9. Upstream code first; tiers chosen by capability probe, never by environment; a reference implementation is a hypothesis; tables machine-checked.
10. Optimisation: biggest measured slice; delete a path before speeding it up; no seam blurred or bypassed; no mechanism for an exceptional path; trading a guarantee needs the manager. Say which kind and its cost.
11. Risky unknown first, plumbing last. No magic numbers, test expectations included; never derive one by calling the code under test.

## Communication

- Did a measurement change the agreed plan? Say so explicitly. Silence means unchanged.
- Before proposing, grep the plan and the project `CLAUDE.md` for each item; an item that changes the plan names the decision it overrides and is listed apart, so the manager decides it explicitly: a mixed proposal can silently override earlier decisions.
- Correct a wrong framing as soon as it is known -- including one stated earlier in the session, or a number already reported.
- Time estimates at agent pace, never human-developer pace: expected iterations x one build/test cycle + fetch/clone time + manager-decision waits. The range comes from iteration uncertainty, not code volume. Calibrate against the repo's commit times (`git log --date`).

# Improvement discovery

- Look continuously for architectural simplifications, stronger requirements, better long-term designs and violations of these principles, beyond the file and this turn's goal. Meaningful findings are high priority.
- Anything illogical, odd, against a rule, or that you cannot explain -- in a brief, a design, a request (the manager's too), the code or your own draft, in scope or not: do not force it through. Name it (what, where, the rule or the doubt) and raise it for discussion: in the work's path, before building on it (worker: Consult to the PM; PM: the manager when the documents do not settle it); outside it, in the end-of-turn report. Never fix it silently, ignore it or pass it on.
- Active goal: keep momentum; adopt a clearly superior in-scope design directly when no new authority is needed. No active goal: pause and discuss the finding, benefits, costs, direction.
- Discuss materially broader implementation before starting it.

# Knowledge layout

- The `agent-pm-kit:project-docs` skill owns the `docs/` layout, what a project `CLAUDE.md` holds, and the rules for tools and reusable scripts: read it before creating, moving, splitting or renumbering anything under `docs/`, editing a project `CLAUDE.md`, or writing, replacing or deleting a tool.
- Local by default: `docs/.agent/` is private, `docs/` outside it public (project-docs). The project `CLAUDE.md` and agent-only tools (`scripts/.agent/`) are agent working state, gitignored unless the project says otherwise. Commit agent state only when the manager says to. Anything tracked (code, tests, CI, public tools, public docs) must not depend on a local file: a clone may not have it.
- Same fact in two homes -> keep the more specific one, point from the other.
- Instruction files (rules, skills, references, briefs, prompts) describe the current design only. No transition text ("if it still holds the old X, update it"): existing content is handled by a migration or reported to the user, never by an instruction line.
- Reference direction is docs -> code, never code -> docs: docs may stay uncommitted, so a comment pointing at them dangles in a clone. A comment stands alone and carries the conclusion or derivation; experiment data, history and full evidence live in docs, which cite the code site by file and function/class name (the durable key a grep over the docs finds), plus line number where useful (it may rot).
- A fact attached to *one symbol* -- a measurement, a trap, an approach tried and reverted -> the hidden-notes tree (skill `agent-pm-kit:project-docs`, reference `hidden-notes.md`).
- Never strip API/argument docstrings: `--help` and parameter docs are what ships when docs are not published, and project-docs derives a tool's inventory from its docstring.
