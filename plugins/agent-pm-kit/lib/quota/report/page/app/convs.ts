// SPDX-License-Identifier: MIT
// Conversations of a range, joined from conv-recent.js and the month files. Pure.
import type { ConvDay, ConvMonth, ConvRecent, ConvRow, SessionKind } from "../../data-files.ts";
import { add, addDays, type Day, noSpend, type Span, type Spend } from "./past.ts";

export type Conv = Pick<ConvRow, "id" | "platform" | "kind" | "project" | "title"> & { last: Day; spend: Spend; days: ConvDay[] };

/** Months of the range that conv-recent.js does not cover. */
export const monthsOf = (recent: ConvRecent, listed: readonly string[], { from, to }: Span): string[] => {
  const before = addDays(recent.from, -1),
    end = to < before ? to : before;
  return listed.filter((m) => m >= from.slice(0, 7) && m <= end.slice(0, 7) && from <= end);
};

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
          found.set(id, (conv = { id, platform, kind, project, title, last: d.day, spend: noSpend(), days: [] }));
        }
        if (d.day > conv.last) conv.last = d.day;
        add(conv.spend, d);
        conv.days.push(d);
      }
  };
  // newest file first: a conversation keeps its latest title
  take(recent.rows, (day) => day >= recent.from);
  for (const file of [...months].sort((a, b) => (a.month < b.month ? 1 : -1))) take(file.rows, (day) => day < recent.from);
  return [...found.values()];
}

/** undefined = any; null = the rows without one. */
export type Filter = { text: string; project?: string | null; kind?: SessionKind | null };
export const matches = (c: Conv, f: Filter): boolean => {
  const text = f.text.trim().toLowerCase();
  return (f.project === undefined || c.project === f.project) && (f.kind === undefined || c.kind === f.kind) && (!text || `${c.title}\n${c.project ?? ""}`.toLowerCase().includes(text));
};

/** One line per account and model. A share is of that account's quota; null = one of its days is not known. */
export type Part = { account: string; model: string; spend: Spend; five: number | null; week: number | null };
export function partsOf(days: readonly ConvDay[]): Part[] {
  const parts = new Map<string, Part>(),
    plus = (a: number | null, b: number | null): number | null => (a === null || b === null ? null : a + b);
  for (const d of days) {
    const key = `${d.account}\n${d.model}`,
      p = parts.get(key) ?? { account: d.account, model: d.model, spend: noSpend(), five: 0, week: 0 };
    add(p.spend, d);
    parts.set(key, { ...p, five: plus(p.five, d.share_five), week: plus(p.week, d.share_week) });
  }
  return [...parts.values()].sort((a, b) => b.spend.usd - a.spend.usd || b.spend.mtok - a.spend.mtok);
}
