// SPDX-License-Identifier: MIT
// Brief Kind -> worker.caps_k sub-key: one table, read by the pace hook (wrap-up cap) and the session-start note (cap line).
// `tooling` has no Kind: the worker picks that row itself; the hook reminds it at the Kind's cap.

/** Brief `Kind:` line (whole line: prose "Kind: of ..." is none; `<...>` = an unfilled template); = quota_lib.KIND_LINE_RE. */
export const KIND_LINE = /^Kind: (?!<)(\S+)[ \t\r]*$/m;

/** [sub-key, kinds]; sub-key null = no cap (silent). */
export const CAP_ROWS: ReadonlyArray<readonly [string | null, readonly string[]]> = [
  ["one_concept", ["mechanical"]],
  ["impl", ["bounded", "unknown", "design", "plan", "review", "test"]],
  [null, ["research"]],
];

/** Kind -> caps_k sub-key; null for a no-cap row; "impl" for a missing or unlisted Kind. */
export function capSub(kind: string): string | null {
  const row = CAP_ROWS.find(([, kinds]) => kinds.includes(kind));
  return row ? row[0] : "impl";
}
