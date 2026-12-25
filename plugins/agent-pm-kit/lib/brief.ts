// SPDX-License-Identifier: MIT
// The one TS reader of a worker brief's header lines (Role, Task, Kind, Nodes, Effort). Python twin: quota_lib (ROLE_LINE_RE, TASK_LINE_RE, KIND_LINE_RE, EFFORT_LINE_RE) + _project.NODES_LINE; tests/test_parity.py holds both sides equal on one fixture set.
// Every value line is the WHOLE line (`^Name: value[ \t\r]*$`): prose such as "Role: of the work" or "Task: observe the ..." is no value. `<...>` = an unfilled template, no value.

export const ROLES = ["implementer", "researcher", "designer", "reviewer", "tester"] as const; // the five worker roles (rules section Worker) = quota_lib.ROLES
export const ROLE_LINE = new RegExp(`^Role: (${ROLES.join("|")})[ \\t\\r]*$`, "m");
export const TASK_LINE = /^Task: (?!<)(\S+)[ \t\r]*$/m; // one token = the route key grammar
export const KIND_LINE = /^Kind: (?!<)(\S+)[ \t\r]*$/m; // the value is checked by routing/log.ts, not here
export const EFFORT_LINE = /^Effort: (\S+)[ \t\r]*$/m;
export const NODES_LINE = /^Nodes:[ \t]*(.*)$/m;
export const NODES_SEP = /[\s,]+/; // spaces and/or commas; a comma is never part of an id

// T3 sender line on a delegated first prompt (Codex keeps it in the rollout): `[T3 Code: the agent in T3 thread "<id>" sent this message, not the user.]`; group 1 = the sending thread.
// Python twin: quota_parse_codex.T3_SENDER_RE; tests/test_parity.py holds them equal through sticky.ts stripSenderHeader.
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
