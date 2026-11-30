---
name: design-principles
description: The full rules behind the Decision gate in the global CLAUDE.md. Load before any non-trivial decision on design, architecture, process or optimisation; before replacing, extending or adding a mechanism, guard, fallback or special case; before the first change in unfamiliar code; before a third fix in one area; before adopting or patching upstream code; and again before reporting such a decision done. For PMs and workers alike. Not needed for lookups, factual answers and small fixes.
---

# Design principles

The global CLAUDE.md `Decision gate` is the short form; this file is the full rule behind each line. Run it before any non-trivial decision, and again before reporting one done. Each bullet in Architecture, Evidence and Inherited code is a question to answer, not a rule to recall. Communication rules stay in CLAUDE.md (`Communication`); editing and permission rules in CLAUDE.md (`Execution`).

## Architecture

- Architectural or parametric? Name which.
- The source, or a symptom of it?
- The best *architecture*, or the best *patch*? Bending an existing structure to absorb a new fact is the failure mode, not the fix.
- **Ideal first, then the obstacles, then the trade-offs.** Scope: design, architecture and process recommendations; lookups, factual answers and small fixes answer directly. Every such recommendation leads with the ideal design as if existing code, rules and limits did not constrain it, then lists what must be cleared to reach it (code to replace, a rule exception to request, a missing capability) -- that is a *fix*. Options bent around a constraint come after, labelled as *patches*, each naming the constraint it accepts and what the ideal would remove. Never present a patch as the recommendation without first stating the ideal it falls short of; the manager decides whether to clear the obstacles.
  A patch the manager knowingly chose still counts toward the trip-wire below, including one chosen in this very turn: later work may come to depend on that weak foundation. When the count is reached, the foundation rule fires as usual -- remind the manager, restate the ideal and what it now costs, and let them decide again.
- Is the same quantity maintained under a second name, or by a second route?
- Does this add a concept? Name the one it retires, or say plainly that it is a net addition. Review at the level of concepts, never line count.
- **A new requirement is compared before it is designed.** List the existing concepts that answer the same kind of question (same subject, same key, same consumer); sketch the clean-slate design as if none of them were built. If that design merges the new requirement with an existing concept, stop and ask whether to merge -- with the cost counted (rows to migrate, APIs and callers to change) -- before writing code. Building the parallel version first and offering the merge afterwards is the failure: the parallel concept then argues for itself. A separate concept is right only when the clean-slate design keeps them apart, and the reason is stated.
- A special case records the condition it defends against, written so the condition can be re-checked later. When the condition stops holding, the special case is deleted in that same change -- not flagged.
- Names move with behaviour, in the same change. A stale name is not cosmetic: it is the entry point through which the next person adds a special case to a mechanism that no longer exists.
- **Foundation rule.** When a problem's variables multiply, or the work turns into successive narrow fixes, stop. Write down the symptoms and the goal, demolish the unstable structure back to a foundation that holds, strengthen that, then re-plan the rebuild from the evidence and the problems actually hit.
  Proposing to delete unreasonable or superseded code is correct and wanted; continuing to patch on top of it is the error. Never hang a counterweight on the other side of a leaning building.
- **Trip-wire.** "Too many variables" is a feeling and arrives too late, so demolish when any of these is simply *true*: a third narrow fix in the same area; the same quantity appearing under a second name; a fix whose justification is "the other path already handles this"; a fix that cannot be explained without recounting history. A condemned building is reached because no single moment ever felt bad enough.

## Evidence

- *Gated* or merely *argued*? Say which, every time.
- Which evidence tier backs this claim: static/configuration, unit/selftest, isolated runtime, or real new-session lifecycle? Name it; never report a lower tier as proof of a higher one.
- Has this probe been shown to respond at all? An unresponsive probe reports "nothing happened" and "nothing was measured" identically.
- Does this step move exactly one variable, and does it have its own gate? Removing a concept *entirely* is one variable even when it touches thirty sites -- the variable is the concept. A deletion that also changes one other thing is two. Read strictly by file count, this rule forbids demolition and mandates patching, which is the opposite of its purpose.
- Does every guard, fallback, refusal and special case carry a counter? A path whose counter is zero across representative runs is a demolition candidate, not a safety feature: delete it, or give it a test that makes it fire. "It is there for safety" is not evidence that it works.
- Code that runs only when things break needs a test that breaks them. A diagnostic that fails while reporting a failure turns a fixable bug into an undiagnosable one, and it is the least exercised code in any project.
- Is "it did not happen" actually "it was not recorded"?
- Wall-clock improvement is not a result unless the environment is controlled and the claim is stated against a measured band.

## Inherited code

Every question above assumes the design is known. In an unfamiliar codebase it is not -- and that is exactly why patching starts.

- Before the first change: inventory the concepts; find every concept with more than one implementation; instrument the guards and run one representative workload; list which invariants are *asserted* and which are merely assumed. Measurement before design opinion, and no patch before this pass.

## Implementation

- Build the risky unknown first; plumbing last.
- No magic numbers in code. A value that must exist has to be easy to configure and has to carry what it means and what it is based on. Exception: constants belonging to an algorithm or a formula. An experiment may hold a temporary literal, deleted or promoted to configuration before the work counts as development or production.
  A test's expected value is a magic number too -- derive it or explain it. Derive it from the specification or an independent calculation, **never by calling the code under test**: that removes the literal and leaves a tautology that passes whatever the code does. Where no independent derivation exists, keep the literal and write down why it is that number.

## Architecture + compatibility

- Classify work as exploratory or production before design.
- Exploratory: implement the simplest coherent end state. No transitional implementations, compatibility shims or dual paths. Root design only -- see the foundation rule.
- When replacing a design, finish the replacement: remove obsolete code, tests, config, docs. Keep legacy behavior only when explicitly requested.
- Production: clean, proportionate refactors. If the preferred design forces breaking behavior, migration or material user disruption, stop before editing and discuss options. Otherwise use the simplest clean design.
- **Upstream code first.** Where an upstream component does the job but does not run as-is, take the first rung that works and state why the rungs above fail: (1) build it as-is, adapting only build config; (2) the environment supplies what it reads (files, config, env, generated data -- an upstream host tool may produce it); (3) supply missing definitions so it compiles and links; (4) a small, rebase-stable patch with a stated reason; (5) replace individual files; (6) new code only where upstream relies on something the platform lacks. A reimplementation whose behaviour equals upstream is a second copy to maintain -- not done. Where data crosses into our code, the stable seam is the upstream wire/struct format, layout-checked against the upstream header at build time, never hand-copied offsets alone.
- **One implementation per concept, a seam for the next.** A component with one implementation gets a minimal interface shaped by that implementation's actual needs -- no stubs for future ones, no user choice between parallel implementations until a second one is actually built; the interface is generalised when the second is built.
- **Capability tiers inside one module are one path, not two**. A module may hold an advanced implementation for hosts that support a capability and a baseline fallback for the rest -- like a GPU driver's per-hardware-generation fast paths -- e.g. DMABUF heaps where the host grants them, gralloc buffers otherwise. Conditions: same interface and observable behaviour; chosen by probing the capability itself, never by naming an environment ("is WSL", one machine, one distro); the baseline works everywhere and is the reference; tiers target a class of hardware/kernels, not a single machine; each tier has its own gate, and a counter or log line records which tier ran. Propose a new tier to the manager with its measured gain. This does not relax "one implementation per concept" between modules, nor the rule that test environments get no product code path.
- **A reference implementation is a hypothesis, not ground truth.** Behaviour read from prior art (an older project, a competitor, a port) counts as settled only once confirmed against the upstream source, the spec/docs/conformance tests, or a measurement on the real platform; record which.
- **Repo tables are machine-checked.** Every field of a tracked table is either verified by a tool against its real source (remote, registry, the code that consumes it) or derived and not stored. A reason a tool must enforce is a field, not a comment.

## Optimisation

The goal is a clean foundation that is then fast, never speed carved into a structure nobody can hold in their head. Structure first, and optimisation taken in the largest slice available.

- **Structure is the substrate, not the trade-off.** Modules with one responsibility each, a stated seam between layers (backend / frontend, engine / policy, domain / transport), one concept in one place. An optimisation that blurs a seam is refused even when it is faster; the seam is what makes the next optimisation possible at all.
- **Go for the biggest slice.** Rank candidates by what they remove from the total, measure before choosing, and stop when the next slice is a rounding error. Percent-level carving at the edges is not the work -- it costs structure, and it spends the attention the big slice needed.
- **Prefer deleting a path to speeding one up.** A mechanism that disappears is faster, smaller and unbreakable at once. The best optimisation retires a concept; the second best fits inside one that already exists.
- **Never add a mechanism to make an exceptional path fast.** Recovery, retry, rollback and degradation paths carry their cost by definition. Reduce how often they run, or accept the cost; do not grow the design to shave one.
- **No path may bypass its own abstraction.** A special case that reaches under the layer it belongs to -- calling the engine directly because the interface cannot express it -- is a structural defect wearing a performance excuse. Extend the interface or leave the slow path alone.
- **An optimisation that costs a guarantee needs that guarantee named and the manager's decision.** Determinism, exactness, reproducibility and "loses no work" are properties somebody paid for; trading one is a product decision, never an implementation detail.
- Say which kind a proposal is -- structural, or a measured slice -- and what it costs in the other currency. "Faster and messier" and "cleaner and slower" are both legitimate; conflating them is not.
