// plugins/agent-pm-kit/lib/worker-caps.mjs
var KIND_LINE = /^Kind: (?!<)(\S+)[ \t\r]*$/m;
var CAP_ROWS = [
  ["one_concept", ["mechanical"]],
  ["impl", ["bounded", "unknown", "design", "plan", "review", "test"]],
  [null, ["research"]]
];
function capSub(kind) {
  const row = CAP_ROWS.find(([, kinds]) => kinds.includes(kind));
  return row ? row[0] : "impl";
}

export {
  KIND_LINE,
  CAP_ROWS,
  capSub
};
//# sourceMappingURL=chunk-5WKPJOB3.mjs.map
