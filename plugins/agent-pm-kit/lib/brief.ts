// SPDX-License-Identifier: MIT
// The one reader of a worker brief's header lines (Role, Task, Kind, Nodes, Effort).
// Every value line is the WHOLE line (`^Name: value[ \t\r]*$`): prose such as "Role: of the work" or "Task: observe the ..." is no value. `<...>` = an unfilled template, no value.
import type { HookEvent } from "./platform/types.ts";

export const ROLES = ["implementer", "researcher", "designer", "reviewer", "tester"] as const; // the five worker roles (rules section Worker)
export const ROLE_LINE = new RegExp(`^Role: (${ROLES.join("|")})[ \\t\\r]*$`, "m");
export const TASK_LINE = /^Task: (?!<)(\S+)[ \t\r]*$/m; // one token = the route key grammar
export const KIND_LINE = /^Kind: (?!<)(\S+)[ \t\r]*$/m; // the value is checked by routing/log.ts, not here
export const EFFORT_LINE = /^Effort: (\S+)[ \t\r]*$/m;
export const NODES_LINE = /^Nodes:[ \t]*(.*)$/m;
export const NODES_SEP = /[\s,]+/; // spaces and/or commas; a comma is never part of an id

// T3 sender line on a delegated first prompt (Codex keeps it in the rollout): `[T3 Code: the agent in T3 thread "<id>" sent this message, not the user.]`; group 1 = the sending thread.
export const SENDER_LINE = /^\s*\[T3 Code: the agent in T3 thread "([^"\n]*)" sent this message, not the user\.\]\r?\n/;

export interface Brief {
  role: string; // none (or not one of ROLES) = implementer (rules section Worker)
  task: string | null;
  kind: string | null;
  nodes: string[];
  effort: string | null;
}

export function parseBrief(text: string): Brief {
  return {
    role: ROLE_LINE.exec(text)?.[1] ?? "implementer",
    task: TASK_LINE.exec(text)?.[1] ?? null,
    kind: KIND_LINE.exec(text)?.[1] ?? null,
    nodes: NODES_LINE.exec(text)?.[1]!.split(NODES_SEP).filter(Boolean) ?? [],
    effort: EFFORT_LINE.exec(text)?.[1] ?? null,
  };
}

/** Brief text of a dispatch call (Agent prompt | delegate_task task); "" when absent. */
export function briefText(p: Pick<HookEvent, "tool">): string {
  const input = p.tool?.input as { prompt?: unknown; task?: unknown } | undefined;
  return String((p.tool?.kind === "dispatch-native" ? input?.prompt : input?.task) ?? "");
}

/** A native Agent call to a lookup agent (Explore, web-fetch, claude-code-guide, ...): prompt without a `Role:` line, subagent_type outside the kit's `agent-pm-kit:` namespace.
 *  Ordinary tool use, not a dispatch -> no ledger row, routing row, reminder or stretch boundary; else its completion reads as an implementer hand-back with no commit.
 *  Kit worker types stay dispatches without a Role line (no role = implementer); delegate_task always dispatches a worker. */
export function lookupCall(p: Pick<HookEvent, "tool">): boolean {
  if (p.tool?.kind !== "dispatch-native") return false;
  const type = (p.tool.input as { subagent_type?: unknown } | undefined)?.subagent_type;
  return !ROLE_LINE.test(briefText(p)) && !(typeof type === "string" && type.startsWith("agent-pm-kit:"));
}
