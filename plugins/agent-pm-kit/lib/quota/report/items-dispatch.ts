// SPDX-License-Identifier: MIT
// What the dispatched workers cost, by stage (../dispatch-cost.ts): medians, the same per day, and one row per dispatch.
import { CHARS_PER_TOKEN, STAGES, ktok, medianOf, type Dispatched, type Stage } from "../dispatch-cost.ts";
import { group } from "../pool.ts";
import type { Tab } from "./data.ts";
import { NONE, muted, pooled, share, sum, table, when, type Cell } from "./html.ts";
import { escapeHtml } from "./icons.ts";
import { CAPS, cannot, few, ok, type Env, type Item } from "./item.ts";

type Part = { tok: number; usd: number | null };
const PARTS = ["lookup", "brief", ...STAGES, "total"] as const;
type PartKey = (typeof PARTS)[number];
/** null = unknown, or the worker had no such stage. */
function partOf(d: Dispatched, key: PartKey): Part | null {
  if (key === "lookup") return d.A;
  if (key === "brief") return d.B_tok === null ? null : { tok: d.B_tok, usd: null };
  return key === "total" ? d.D : (d.cost?.stages?.[key] ?? null);
}
const isStage = (key: PartKey): key is Stage => (STAGES as readonly string[]).includes(key);
/** What a median may use: the worker's own part is partial while it runs. */
const settled = (ds: readonly Dispatched[], key: PartKey): Part[] => ds.flatMap((d) => (d.running && (key === "total" || isStage(key)) ? [] : (partOf(d, key) ?? [])));
const shown = (key: PartKey, tok: number): string => (key === "brief" ? tok.toFixed(0) : ktok(tok));
const median = (key: PartKey, ds: readonly Dispatched[]): string => {
  const m = medianOf(settled(ds, key).map((x) => x.tok));
  return "median" in m ? shown(key, m.median) : NONE;
};

export function dispatchItem(tab: Tab, { texts: { t, list }, dispatch, ledger }: Env): Item {
  const pools = tab.views.map((v) => v.pool).filter((p) => CAPS[p.platform].dispatch),
    files = new Set(pools.flatMap((p) => p.recs.map((r) => r.path))),
    ds = dispatch.filter((d) => files.has(d.pm));
  if (!pools.length) return cannot("why_nodispatch");
  if (!ds.length) return few("u_dispatch");
  const inStages = sum(STAGES.flatMap((s) => settled(ds, s).map((x) => x.tok)));
  const summary = PARTS.map((key): Cell[] => {
    const parts = settled(ds, key),
      m = medianOf(parts.map((x) => x.tok)),
      usd = medianOf(parts.flatMap((x) => x.usd ?? []));
    return [t(`dph_${key}`), m.n, ...("median" in m ? [m.median, m.min, m.max].map((v) => shown(key, v)) : [NONE, NONE, NONE]), "median" in usd ? usd.median.toFixed(2) : NONE, isStage(key) && inStages ? share(sum(parts.map((x) => x.tok)) / inStages) : NONE];
  });
  const days = [...group(ds, (d) => (d.t === null ? "?" : when(d.t, "d")))].map(([day, mine]): Cell[] => [day, mine.length, ...PARTS.map((key) => median(key, mine))]);
  const rows = [...ds].reverse().map((d): Cell[] => {
    const [lookup, ...own] = PARTS.map((key) => {
      const x = partOf(d, key);
      return x === null ? NONE : shown(key, x.tok) + (key === "total" && d.running ? ` (${t("d_running")})` : "");
    });
    return [d.t === null ? NONE : when(d.t), d.task ?? "?", d.role ?? "?", d.model ?? "?", lookup!, d.shared ?? NONE, ...own, d.calls ?? NONE, d.wall_s === null ? NONE : `${d.wall_s.toFixed(0)} s`];
  });
  return ok(
    pooled(
      "dispatch",
      muted(escapeHtml(t("d_cap", { ledger: ledger ?? "", cpt: CHARS_PER_TOKEN }))) + table(list.th_dsum, summary, { cls: "dsum" }) + table(list.th_dday, days, { cls: "dday", summary: t("dday_open", { n: days.length }) }) + table(list.th_drow, rows, { cls: "drow", summary: t("drow_open", { n: rows.length }) }),
    ),
  );
}
