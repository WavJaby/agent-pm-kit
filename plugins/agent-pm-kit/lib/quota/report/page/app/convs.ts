// SPDX-License-Identifier: MIT
// Conversations of a range, joined from conv-recent.js and the month files. Pure.
import type { ConvDay, ConvMonth, ConvRecent, ConvRow, SessionKind } from "../../data-files.ts";
import { add, addDays, type Day, noSpend, type Span, type Spend } from "./past.ts";

/** Known part of a share, %. value null = no day has one; partial = only some have, so value is a lower bound. */
export type Share = { value: number | null; partial: boolean };
/** One account's shares of its own two quotas. */
export type AccountShare = { account: string; five: Share; week: Share };
export type Conv = Pick<ConvRow, "id" | "platform" | "kind" | "project" | "title"> & { last: Day; spend: Spend; days: ConvDay[]; shares: AccountShare[] };

/** Months of the range that conv-recent.js does not cover. */
export const monthsOf = (recent: ConvRecent, listed: readonly string[], { from, to }: Span): string[] => {
  const before = addDays(recent.from, -1),
    end = to < before ? to : before;
  return listed.filter((m) => m >= from.slice(0, 7) && m <= end.slice(0, 7) && from <= end);
};

const grouped = <T>(items: readonly T[], key: (item: T) => string): Map<string, T[]> => {
  const by = new Map<string, T[]>();
  for (const item of items) by.get(key(item))?.push(item) ?? by.set(key(item), [item]);
  return by;
};
const shareOf = (values: readonly (number | null)[]): Share => {
  const known = values.filter((v) => v !== null);
  return { value: known.length ? known.reduce((a, b) => a + b, 0) : null, partial: known.length > 0 && known.length < values.length };
};
const sharesIn = (days: readonly ConvDay[]) => ({ five: shareOf(days.map((d) => d.share_five)), week: shareOf(days.map((d) => d.share_week)) });

/** The largest share among the accounts, what a column sorts by; shares of accounts are never added. */
export const largest = (shares: readonly AccountShare[], quota: "five" | "week"): number | null => shares.reduce<number | null>((top, s) => (s[quota].value === null ? top : Math.max(top ?? 0, s[quota].value)), null);

/** One entry per account, most of the 7 d quota first, then of the 5 h one. */
function accountShares(days: readonly ConvDay[]): AccountShare[] {
  const rank = (s: Share): number => s.value ?? -1;
  return [...grouped(days, (d) => d.account)].map(([account, mine]) => ({ account, ...sharesIn(mine) })).sort((a, b) => rank(b.week) - rank(a.week) || rank(b.five) - rank(a.five));
}

/** Days from recent.from on come from conv-recent.js, earlier ones from the month files. account: only its part of each conversation. */
export function conversationsOf(recent: ConvRecent, months: readonly ConvMonth[], { from, to }: Span, account?: string): Conv[] {
  const found = new Map<string, Conv>();
  const take = (rows: readonly ConvRow[], of: (day: Day) => boolean): void => {
    for (const row of rows)
      for (const d of row.days) {
        if (!of(d.day) || d.day < from || d.day > to || (account && d.account !== account)) continue;
        let conv = found.get(row.id);
        if (!conv) {
          const { id, platform, kind, project, title } = row;
          found.set(id, (conv = { id, platform, kind, project, title, last: d.day, spend: noSpend(), days: [], shares: [] }));
        }
        if (d.day > conv.last) conv.last = d.day;
        add(conv.spend, d);
        conv.days.push(d);
      }
  };
  // newest file first: a conversation keeps its latest title
  take(recent.rows, (day) => day >= recent.from);
  for (const file of [...months].sort((a, b) => (a.month < b.month ? 1 : -1))) take(file.rows, (day) => day < recent.from);
  return [...found.values()].map((c) => ({ ...c, shares: accountShares(c.days) }));
}

/** undefined = any; null = the rows without one. */
export type Filter = { text: string; project?: string | null; kind?: SessionKind | null };
export const matches = (c: Conv, f: Filter): boolean => {
  const text = f.text.trim().toLowerCase();
  return (f.project === undefined || c.project === f.project) && (f.kind === undefined || c.kind === f.kind) && (!text || `${c.title}\n${c.project ?? ""}`.toLowerCase().includes(text));
};

/** One line per account and model. */
export type Part = { account: string; model: string; spend: Spend; five: Share; week: Share };
export function partsOf(days: readonly ConvDay[]): Part[] {
  return [...grouped(days, (d) => `${d.account}\n${d.model}`).values()].map((mine): Part => ({ account: mine[0]!.account, model: mine[0]!.model, spend: mine.reduce(add, noSpend()), ...sharesIn(mine) })).sort((a, b) => b.spend.usd - a.spend.usd || b.spend.mtok - a.spend.mtok);
}
