// SPDX-License-Identifier: MIT
// What every section item is built from: its input (Env), its result (content or one explicit empty state), and what each platform's source can ever produce.
import type { QuotaKey } from "../../platform/codex-usage.ts";
import { effective } from "../../config.ts";
import { NAME } from "../../paths.ts";
import type { Dispatched } from "../dispatch-cost.ts";
import type { Platform, Policies } from "../lib.ts";
import { ALL_TAB, type Tab, type View } from "./data.ts";
import { escapeHtml, icon, PLATFORM_MARK } from "./icons.ts";
import type { TextKey, Texts } from "./text.ts";

/** One report. names: the tab of each pool, for its heading in All; rates: s behind each forecast; top: conversations shown before the rest folds; machines: this host and every import directory; dispatch: every measured row of the ledger. */
export type Env = { texts: Texts; now: number; pol: Policies; names: ReadonlyMap<string, Tab>; rates: Record<QuotaKey, number>; top: number; machines: readonly string[]; ledger: string | null; dispatch: readonly Dispatched[] };

/** cannot: the tab can never compute it, why = the reason text; few: it can, the data holds n of the k needed, why = the unit text. */
export type Empty = { kind: "cannot"; why: TextKey } | { kind: "few"; why: TextKey; n: number; k: number };
export type Item = { html: string } | Empty;
export const ok = (html: string): Item => ({ html });
export const cannot = (why: TextKey): Empty => ({ kind: "cannot", why });
export const few = (why: TextKey, n = 0, k = 1): Empty => ({ kind: "few", why, n, k });

/** Never a data count. kinds: the main / sub-agent / delegated split; machines: import roots; extra: a block of its own; free, unpriced: its prices can mark a model so; dispatch: its PM transcripts hold the dispatch calls the ledger names. */
export const CAPS: Readonly<Record<Platform, { kinds: boolean; machines: boolean; extra: boolean; free: boolean; unpriced: boolean; dispatch: boolean }>> = {
  claude: { kinds: true, machines: true, extra: true, free: false, unpriced: false, dispatch: true },
  codex: { kinds: true, machines: false, extra: false, free: true, unpriced: true, dispatch: false },
  antigravity: { kinds: true, machines: false, extra: true, free: false, unpriced: true, dispatch: false },
};
export const STATE_SHOWN = `~/.${NAME}`; // the state root as the page names it
export const minIntervals = (): number => effective("delegation-orchestrator")["fit.min_intervals"] as number;
export const BOTH = ["5h", "7d"] as const;

/** An item in its frame. */
export function itemHtml({ t }: Texts, name: string, item: Item): string {
  if ("html" in item) return `<div class="item" data-item="${name}">${item.html}</div>`;
  const lacks = item.kind === "few",
    text = lacks ? t("empty_few", { n: item.n, k: item.k, unit: t(item.why) }) : t("empty_cannot", { why: t(item.why) });
  return `<div class="item" data-item="${name}"><div class="frame"><div class="empty" data-empty="${item.kind}" data-why="${item.why}"${lacks ? ` data-n="${item.n}" data-k="${item.k}"` : ""}>${escapeHtml(text)}</div></div></div>`;
}
/** Heading of one pool's block inside All. */
export function poolHead(env: Env, { key, pool }: View): string {
  const tab = env.names.get(key)!;
  return `<h3 class="plath" data-pool="${escapeHtml(key)}">${icon([PLATFORM_MARK[pool.platform]], tab.tier)}${escapeHtml(tab.label)}</h3>`;
}
/** A pool tab: its pool's item. All: every pool's content under its heading; without any, the first few, else the first cannot. poolsRule: cannot in All, as a % of one quota is never summed across pools. */
export function perPool(env: Env, tab: Tab, of: (view: View) => Item, poolsRule = false): Item {
  if (tab.all && poolsRule) return cannot("why_pools");
  const items = tab.views.map(of);
  if (tab.key !== ALL_TAB) return items[0]!;
  const got = items.flatMap((item, i) => ("html" in item ? [poolHead(env, tab.views[i]!) + item.html] : []));
  return got.length ? ok(got.join("")) : (items.find((item) => "kind" in item && item.kind === "few") ?? items[0] ?? few("u_readings"));
}
/** Empty state of a $ item in a pool without a priced response. */
export const noPrice = ({ pool }: View): Empty | null => (pool.priced ? null : cannot("why_noprice"));
