import {
  runningDispatches
} from "./chunk-2RD2VYHF.mjs";

// plugins/agent-pm-kit/lib/project-docs/ledger.ts
var rowsOf = (rows, kind) => rows.filter((r) => r.t === kind);
var running = (rows) => runningDispatches(rows);
var closedByPm = (rows) => new Set(
  rowsOf(rows, "report").filter((r) => r.status === "closed").map((r) => r.id)
);
function handedBack(rows) {
  const back = /* @__PURE__ */ new Set(), closed = /* @__PURE__ */ new Set();
  for (const { id, status } of rowsOf(rows, "report")) {
    if (status === "closed") closed.add(id);
    else if (status !== "cancelled" && status !== "killed" && !closed.has(id)) back.add(id);
  }
  return back;
}
var resolved = (rows) => new Set(rowsOf(rows, "resolve").map((r) => r.id));
var commitsOf = (rows) => new Map(
  rowsOf(rows, "commit").filter((r) => typeof r.node === "string" && typeof r.sha === "string").map((r) => [r.node, r.sha])
);

export {
  rowsOf,
  running,
  closedByPm,
  handedBack,
  resolved,
  commitsOf
};
//# sourceMappingURL=chunk-YYJ3UCJG.mjs.map
