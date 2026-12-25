// plugins/agent-pm-kit/lib/project-docs/gate-block.ts
var GATE_BEGIN = "# >>> project-docs pre-commit >>>";
var GATE_END = "# <<< project-docs pre-commit <<<";
var GATE_BLOCK = `# >>> project-docs pre-commit >>>
# do not edit: git_hooks --init rewrites this block; git commit --no-verify skips the gate for one commit
pd=$?; [ "$pd" -eq 0 ] || exit "$pd"  # a hook above that failed stops the commit with its own status
[ -f "$HOME/.agent-pm-kit/launch.mjs" ] || { echo 'project-docs gate: ~/.agent-pm-kit/launch.mjs missing; enable agent-pm-kit in a Claude session, or run git_hooks --uninstall' >&2; exit 1; }
node "$HOME/.agent-pm-kit/launch.mjs" pre-commit "$@" || exit $?
# <<< project-docs pre-commit <<<
`;
var GATE_CHAINED = "pre-commit.project-docs-chained";
var isOldShim = (text) => text.split("\n", 3).some((l) => l.startsWith("# project-docs:pre-commit-shim"));
function classify(text, chained) {
  if (text === null) return chained ? "stale" : "missing";
  if (text.includes(GATE_BLOCK)) return chained ? "stale" : "ok";
  return text.includes(GATE_BEGIN) || isOldShim(text) || chained ? "stale" : "foreign";
}

export {
  GATE_BEGIN,
  GATE_END,
  GATE_BLOCK,
  GATE_CHAINED,
  isOldShim,
  classify
};
//# sourceMappingURL=chunk-RCDI3C3A.mjs.map
