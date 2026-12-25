// SPDX-License-Identifier: MIT
// The text of the commit gate in .git/hooks/pre-commit and the one test of whether a hook holds it: `git_hooks --init` writes it, the Stop hook only looks. No imports, so the hook pays nothing for it.
// The tool is named without a suffix: the text is compared as a whole, so any change in it makes every installed gate read as stale.
// Hook text is latin1 everywhere (one char = one byte): a hook may hold any bytes and gets them back; the block is ASCII.

export const GATE_BEGIN = "# >>> project-docs pre-commit >>>";
export const GATE_END = "# <<< project-docs pre-commit <<<";
// Template literal: no backticks, no `${`. Twin until docs_state.mjs is ported: tools/git_hooks.py BLOCK (tests/test_parity.py).
export const GATE_BLOCK = `# >>> project-docs pre-commit >>>
# do not edit: git_hooks --init rewrites this block; git commit --no-verify skips the gate for one commit
pd=$?; [ "$pd" -eq 0 ] || exit "$pd"  # a hook above that failed stops the commit with its own status
[ -f "$HOME/.agent-pm-kit/launch.mjs" ] || { echo 'project-docs gate: ~/.agent-pm-kit/launch.mjs missing; enable agent-pm-kit in a Claude session, or run git_hooks --uninstall' >&2; exit 1; }
node "$HOME/.agent-pm-kit/launch.mjs" pre-commit "$@" || exit $?
# <<< project-docs pre-commit <<<
`;
export const GATE_CHAINED = "pre-commit.project-docs-chained"; // 0.1.17's renamed foreign hook; --init folds it back into pre-commit

/** The whole-file shim of 0.1.17 and older. Its marker counts on the first three lines only: a foreign hook that quotes it further down is not ours. */
export const isOldShim = (text: string): boolean => text.split("\n", 3).some((l) => l.startsWith("# project-docs:pre-commit-shim"));

export type GateStatus = "ok" | "missing" | "foreign" | "stale";

/** text: pre-commit, null = no file; chained: a GATE_CHAINED file lies beside it. */
export function classify(text: string | null, chained: boolean): GateStatus {
  if (text === null) return chained ? "stale" : "missing";
  if (text.includes(GATE_BLOCK)) return chained ? "stale" : "ok";
  return text.includes(GATE_BEGIN) || isOldShim(text) || chained ? "stale" : "foreign";
}
