// SPDX-License-Identifier: MIT
// SessionStart hook: what to load first, by role. PM: + one line of non-default config values and account policies (lib/config.mjs). Worker: + its context caps. Never fails the session.
import { configLine, effective } from "../lib/config.mjs";
import { PM, WORKER, addContext, isDirectRun, readPayload, role, sticky } from "./sticky.mjs";

const NOTE = {
  [PM]:
    "Before your first substantive action: load the skills agent-pm-kit:delegation-orchestrator and agent-pm-kit:project-docs (Skill tool), then read the project's handoff (docs/HANDOFF.md or the file the project CLAUDE.md names). " +
    "Skip what the session clearly does not need: a question with no workers and no docs/ corpus needs neither skill.",
  [WORKER]:
    "Follow your brief: role, scope, paths and definition of done are there and in the rules section Worker. Load agent-pm-kit:project-docs only before creating, moving or restructuring files under docs/. You do not need delegation-orchestrator. Report to the PM in English.",
};

/** Worker context caps from the delegation-orchestrator config (worker.* keys), one line; model = SessionStart payload model, when given. */
export function capLine(model) {
  const c = effective("delegation-orchestrator");
  const k = (key) => `${c[key]}k`;
  const on = model ? ` This session runs ${model}.` : "";
  return `Context cap, soft (rules section Worker): start wrapping up at ${c["worker.wrap_up_pct"]} % of it. Implementation: ${k("worker.cap_impl_haiku_k")} on Haiku, ${k("worker.cap_impl_other_k")} on other models; ` +
    `one concept replaced across many files: ${k("worker.cap_one_concept_k")}; tooling or refactor: ${k("worker.cap_tooling_k")}; read-only research: none.${on}`;
}

if (isDirectRun(import.meta.url)) {
  try {
    const p = readPayload();
    const r = role(p);
    let extra = "";
    try { extra = r === PM ? configLine() : capLine(typeof p.model === "string" ? p.model : ""); } catch (e) { process.stderr.write(`session-note hook: config: ${e?.message ?? e} (skipped)\n`); }
    addContext("SessionStart", sticky("session-note", r, extra ? `${NOTE[r]}\n${extra}` : NOTE[r]));
  } catch (e) {
    process.stderr.write(`session-note hook: ${e?.message ?? e} (ignored)\n`);
  }
}
