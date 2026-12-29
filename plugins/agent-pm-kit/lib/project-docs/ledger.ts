// SPDX-License-Identifier: MIT
// The rows of the project ledger (docs/.agent/.ledger.jsonl), one type per kind, and what several readers derive from them. File access and the lock: project.ts.
// Optional = absent in rows an older version wrote, or only written when known. session null = written by init or a migration.
import { runningDispatches, type LedgerRow } from "./project.ts";

type Written = { ts: string; session: string | null };
/** The opt-in instant: messages and dispatches before it are not judged. */
export type OptinRow = Written & { t: "optin" };
/** One manager message. reqs null: it opened and decided nothing; records: request -> the decision it made. A later row of a key adds links. */
export type MsgRow = Written & { t: "msg"; key: string; reqs: string[] | null; records?: Record<string, string> };
/** A manager request; a row with an existing id rewords and/or retitles it. at: a section; from: the request a split part came from; new: why no earlier request covers it; msg: absent in a reword or retitle; text: absent in a title-only row; title: short Manager-language title. */
export type ReqRow = Written & { t: "req"; id: string; msg?: string; text?: string; title?: string; at?: string; from?: string; new?: string };
/** Ends a request. into: the request it folds into, or the parts it was split into. */
export type CloseRow = Written & { t: "close"; node: string; reason: string; into?: string | string[] };
/** Item state, the latest row of a node wins; null = none. */
export type StateRow = Written & { t: "state"; node: string; value: string | null };
/** A decision taken while the manager was away; text null clears the node's. */
export type AwayRow = Written & { t: "away"; node: string; date: string; text: string | null };
/** The commit of an item, the latest row of a node wins. */
export type CommitRow = Written & { t: "commit"; node: string; sha: string };
/** A worker started. since: start of the call, on worktree-isolated ones. */
export type DispatchRow = Written & {
  t: "dispatch";
  tool: string;
  id: string;
  thread?: string;
  task: string | null;
  role?: string;
  nodes?: string[];
  model?: string;
  isolation?: string;
  since?: string;
  worktrees?: { path: string }[];
};
/** A worker's end, whatever its status. cost: what it spent, added once read. */
export type ReportRow = Written & { t: "report"; id: string; status: string; reason?: string; cost?: object };
/** Clears one dispatch's anomaly. */
export type ResolveRow = Written & { t: "resolve"; id: string; reason: string };
/** A PM answer to a worker's question. id: its dispatch; resumed: the task the answer started. */
export type ConsultRow = Written & { t: "consult"; id: string; thread?: string; answers: string[]; resumed?: string };
export type Row = OptinRow | MsgRow | ReqRow | CloseRow | StateRow | AwayRow | CommitRow | DispatchRow | ReportRow | ResolveRow | ConsultRow;

/** The rows of one kind, in file order. A view, not a check: a field of a hand-edited row can still be missing. */
export const rowsOf = <K extends Row["t"]>(rows: readonly LedgerRow[], kind: K): Extract<Row, { t: K }>[] => rows.filter((r) => r.t === kind) as Extract<Row, { t: K }>[];

export const running = (rows: readonly LedgerRow[]): DispatchRow[] => runningDispatches(rows) as DispatchRow[];

/** Ids of the dispatches the PM closed by hand. Final: a completion that arrives later hands nothing back. */
export const closedByPm = (rows: readonly LedgerRow[]): Set<string> =>
  new Set(
    rowsOf(rows, "report")
      .filter((r) => r.status === "closed")
      .map((r) => r.id),
  );
/** Ids of the dispatches that handed work back. A cancel, a native stop and a close end one without. */
export function handedBack(rows: readonly LedgerRow[]): Set<string> {
  const back = new Set<string>(),
    closed = new Set<string>();
  for (const { id, status } of rowsOf(rows, "report")) {
    if (status === "closed") closed.add(id);
    else if (status !== "cancelled" && status !== "killed" && !closed.has(id)) back.add(id); // handed back before the close: still judged
  }
  return back;
}

/** Ids of the dispatches a reader no longer judges. */
export const resolved = (rows: readonly LedgerRow[]): Set<string> => new Set(rowsOf(rows, "resolve").map((r) => r.id));

/** Node -> its recorded commit. */
export const commitsOf = (rows: readonly LedgerRow[]): Map<string, string> =>
  new Map(
    rowsOf(rows, "commit")
      .filter((r) => typeof r.node === "string" && typeof r.sha === "string")
      .map((r) => [r.node, r.sha]),
  );
