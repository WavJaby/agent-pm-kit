// SPDX-License-Identifier: MIT
// SessionStart hook: what to load first, by role. PM: + one line of non-default config values and account policies (lib/config.mjs). Worker: + its context caps. Never fails the session.
import { configLine, effective, family, forFamily } from "../lib/config.mjs";
import { PM, WORKER, addContext, isDirectRun, readPayload, role, sticky } from "./sticky.mjs";

const NOTE = {
  [PM]:
    "Before your first substantive action: load the skills agent-pm-kit:delegation-orchestrator and agent-pm-kit:project-docs (Skill tool), then read the project's handoff (docs/HANDOFF.md or the file the project CLAUDE.md names). " +
    "Skip what the session clearly does not need: a question with no workers and no docs/ corpus needs neither skill.",
  [WORKER]:
    "Follow your brief: role, scope, paths and definition of done are there and in the rules section Worker. Load agent-pm-kit:project-docs only before creating, moving or restructuring files under docs/. You do not need delegation-orchestrator. Report to the PM in English.",
};

/** Worker context caps for the session's model family (worker.caps_k via forFamily, worker.wrap_up_pct), one line; model = SessionStart payload model ("" -> `default` entry). "" when the family's caps are "off". */
export function capLine(model) {
  const c = effective("delegation-orchestrator");
  const caps = forFamily(c["worker.caps_k"], family(model));
  if (!caps) return "";
  const k = (sub) => (typeof caps[sub] === "number" ? `${caps[sub]}k` : "unset");
  const on = model ? ` (this session runs ${model})` : "";
  return `Context cap, soft (rules section Worker)${on}: start wrapping up at ${c["worker.wrap_up_pct"]} % of it. Implementation: ${k("impl")}; ` +
    `one concept replaced across many files: ${k("one_concept")}; tooling or refactor: ${k("tooling")}; read-only research: none.`;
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
