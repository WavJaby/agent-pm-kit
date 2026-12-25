// SPDX-License-Identifier: MIT
// The report page from its pools: a tab per pool and All, each with the same sections in the same order; what a tab lacks says so in place, never by a missing block.
import { readLedger } from "../../project-docs/project.ts";
import type { QuotaKey } from "../../platform/codex-usage.ts";
import { measure } from "../dispatch-cost.ts";
import { DEFAULT_PLATFORM, policies, usageRoots, type Policies } from "../lib.ts";
import type { Pool } from "../pool.ts";
import { RATE_S } from "../meter.ts";
import { RANGE_PRESETS, ZONES, pageData, platformName, tabsOf, viewOf, type Tab, type View } from "./data.ts";
import { muted, when } from "./html.ts";
import { escapeHtml as esc, icon, iconDefs, iconsDir } from "./icons.ts";
import { CAPS, itemHtml, ok, perPool, poolHead, type Env, type Item } from "./item.ts";
import { conversationItems } from "./items-conv.ts";
import { dispatchItem } from "./items-dispatch.ts";
import { excludedItem, extraItem, fitDotsItem, fitTableItem, freeItem, machinesItem, methodsItem, pricesItem, seriesItem, tokensItem, unpricedItem } from "./items-fit.ts";
import { modelBarsItem, modelHoursItem, modelTableItem, ownersItem, sessionBarsItem, sessionTableItem, tasksItem } from "./items-spend.ts";
import { dppItem, forecastItem, hourlyItem, metersItem, quotaItem, splitItem, stackItem, todItem, todayItem } from "./items-use.ts";
import { pageHtml } from "./page.ts";
import type { TextKey, Texts } from "./text.ts";

type PoolItem = (view: View, env: Env) => Item;
const POOL_ITEMS = {
  meters: metersItem,
  today: todayItem,
  split: splitItem,
  dpp: dppItem,
  quota: quotaItem,
  hourly: hourlyItem,
  tod: todItem,
  forecast: forecastItem,
  "model-bars": modelBarsItem,
  "model-table": modelTableItem,
  "model-hours": modelHoursItem,
  owners: ownersItem,
  "sess-bars": sessionBarsItem,
  "sess-table": sessionTableItem,
  tasks: tasksItem,
  "fit-dots": fitDotsItem,
  "fit-table": fitTableItem,
  free: freeItem,
  unpriced: unpricedItem,
  tok: tokensItem,
  series: seriesItem,
  excluded: excludedItem,
  machines: machinesItem,
} satisfies Record<string, PoolItem>;
const TAB_ITEMS = {
  "stack-mtok": (tab, env) => stackItem(tab, "mtok", env),
  "stack-usd": (tab, env) => stackItem(tab, "usd", env),
  "stack-est": (tab, env) => stackItem(tab, "est", env),
  dispatch: dispatchItem,
  methods: methodsItem,
  prices: pricesItem,
} satisfies Record<string, (tab: Tab, env: Env) => Item>;
type ItemName = keyof typeof POOL_ITEMS | keyof typeof TAB_ITEMS | "conv-filter" | "conv-bars" | "conv" | "extra";

/** The one section list: id, heading, items. sec-extra is left out where no pool of the tab has a block of its own. */
export const SECTIONS: readonly (readonly [id: string, head: TextKey, items: readonly ItemName[]])[] = [
  ["sec-meters", "h_meters", ["meters"]],
  ["sec-today", "h_today", ["today", "split", "dpp"]],
  ["sec-conv", "h_conv", ["conv-filter", "conv-bars", "conv"]],
  ["sec-quota", "h_qsec", ["quota"]],
  ["sec-hourly", "h_hourly_d", ["hourly"]],
  ["sec-tod", "h_tod", ["tod"]],
  ["sec-stack", "h_stack", ["stack-mtok", "stack-usd", "stack-est"]],
  ["sec-forecast", "h_fc", ["forecast"]],
  ["sec-models", "h_permodel", ["model-bars", "model-table", "model-hours"]],
  ["sec-owners", "h_accts", ["owners"]],
  ["sec-sess", "h_sess", ["sess-bars", "sess-table", "tasks"]],
  ["sec-dispatch", "h_dispatch", ["dispatch"]],
  ["sec-fit", "h_fit", ["fit-dots", "fit-table", "free", "unpriced"]],
  ["sec-tok", "h_tok", ["tok"]],
  ["sec-extra", "h_extra", ["extra"]],
  ["sec-series", "h_hourly", ["series", "excluded"]],
  ["sec-machines", "h_machines", ["machines"]],
  ["sec-methods", "h_methods", ["methods", "prices"]],
];

/** One pool's item, rendered once: its own tab and All show the same. */
const poolItems = (env: Env): ((view: View, name: keyof typeof POOL_ITEMS) => Item) => {
  const done = new Map<string, Item>();
  return (view, name) => {
    const k = `${name} ${view.key}`,
      item = done.get(k) ?? POOL_ITEMS[name](view, env);
    done.set(k, item);
    return item;
  };
};
function extraOf(tab: Tab, env: Env): Item {
  const items = tab.views.filter((v) => CAPS[v.pool.platform].extra).map((v) => [v, extraItem(v, env)] as const),
    got = items.flatMap(([v, item]) => ("html" in item ? [(tab.all ? poolHead(env, v) : "") + item.html] : []));
  return got.length ? ok(got.join("")) : items[0]![1];
}

/** Every section of tab number i. */
export function tabSections(tab: Tab, i: number, env: Env, poolItem = poolItems(env)): string {
  const talks = conversationItems(tab, env),
    { t } = env.texts;
  const itemOf = (name: ItemName): Item => {
    if (name === "extra") return extraOf(tab, env);
    if (name in TAB_ITEMS) return TAB_ITEMS[name as keyof typeof TAB_ITEMS](tab, env);
    return name in talks ? talks[name as keyof typeof talks] : perPool(env, tab, (v) => poolItem(v, name as keyof typeof POOL_ITEMS), name === "model-bars");
  };
  return SECTIONS.filter(([id]) => id !== "sec-extra" || tab.views.some((v) => CAPS[v.pool.platform].extra))
    .map(([id, head, names]) => {
      const items = names.map((name) => itemHtml(env.texts, name, itemOf(name))).join(""),
        body = id === "sec-meters" ? muted(t("mt_cap")) + items : id === "sec-conv" ? `<div class="convroot" data-tab="${esc(tab.key)}">${items}</div>` : items;
      return `<section class="sec" data-sec="${id}"><h2 id="t${i}-${id}" data-sec="${id}">${t(head)}</h2>${body}</section>`;
    })
    .join("");
}

/** Radios before main (the first checked, so the page works without its script), the tab row, and the rules that show the chosen pane. */
export function tabParts(tabs: readonly Tab[]): { radios: string; row: string; css: string } {
  return {
    radios: tabs.map((x, i) => `<input type="radio" name="tab" id="tb-${i}" class="qm-in tab-in" value="${esc(x.key)}"${i ? "" : " checked"}>`).join(""),
    row: `<nav class="tabs">${tabs.map((x, i) => `<label for="tb-${i}" data-tab="${esc(x.key)}">${icon(x.marks, x.tier)}${esc(x.label)}</label>`).join("")}</nav>`,
    css: tabs.map((_, i) => `#tb-${i}:checked~main .tabp[data-tabi="${i}"]{display:block}#tb-${i}:checked~main .tabs label[for=tb-${i}]{color:var(--t1);border-bottom-color:var(--t1)}`).join(""),
  };
}

const MODES = '<input type="radio" name="qmode" id="qm-est" class="qm-in" checked><input type="radio" name="qmode" id="qm-usd" class="qm-in">';
const rangeRow = ({ t }: Texts, quota: QuotaKey): string =>
  `<div class="rng" data-g="${quota}"><span class="muted">${t("ctl_range_g", { g: t(quota === "5h" ? "nm5" : "nm7") })}</span>${RANGE_PRESETS.map(([k]) => `<button type="button" data-r="${k}">${t(`rng_${k}` as TextKey)}</button>`).join("")}` +
  `<span class="cust"><input type="datetime-local" class="r-from"> – <input type="datetime-local" class="r-to"><button type="button" data-r="custom">${t("rng_apply")}</button></span><span class="muted r-shown"></span></div>`;
/** Display mode and time zone, then a range per quota window; they hold for every tab. */
export function controlsHtml(texts: Texts): string {
  const { t } = texts,
    tz = esc(Intl.DateTimeFormat().resolvedOptions().timeZone);
  return (
    `<div class="controls"><div class="ctl-row" id="ctl-mode"><div class="qmode"><span class="muted">${t("ctl_mode")}</span><label for="qm-est">${t("qm_est")}</label><label for="qm-usd">${t("qm_usd")}</label></div>` +
    `<div class="tzpick"><span class="muted">${t("ctl_tz")}</span>${ZONES.map((k) => `<button type="button" data-tz="${k}">${t(`tz_${k}`, { tz })}</button>`).join("")}</div></div><div class="ctl-row" id="ctl-range5">${rangeRow(texts, "5h")}</div><div class="ctl-row" id="ctl-range7">${rangeRow(texts, "7d")}</div></div>`
  );
}

/** ledger: the project's dispatch ledger, null = none. rates: those the pools were loaded with. */
export type ReportOptions = { now: number; ledger?: string | null; top?: number; rates?: Record<QuotaKey, number>; pol?: Policies; machines?: readonly string[]; icons?: string };
/** The finished page; null without any reading or record. Reads the ledger with its transcripts, accounts.json, the import directories and the icons directory. */
export function reportHtml(texts: Texts, pools: readonly Pool[], { now, ledger = null, top = 15, rates = RATE_S, pol = policies(), machines = usageRoots().map((r) => r.machine), icons = iconsDir() }: ReportOptions): string | null {
  const { t } = texts,
    tabs = tabsOf(
      texts,
      pools.map((p) => viewOf(texts, p, now)),
      pol,
    ),
    live = tabs[0]!.views;
  if (!live.length) return null;
  const claude = live.map((v) => v.pool).filter((p) => p.platform === DEFAULT_PLATFORM),
    others = live.map((v) => v.pool).filter((p) => p.platform !== DEFAULT_PLATFORM);
  const dispatch = ledger !== null && claude.length ? measure(readLedger(ledger), { recs: claude.flatMap((p) => p.recs), sessions: claude[0]!.sessions }) : []; // the Claude pools share one session map
  const env: Env = { texts, now, pol, names: new Map(tabs.slice(1).map((x) => [x.key, x])), rates, top, machines, ledger, dispatch },
    poolItem = poolItems(env),
    parts = tabParts(tabs);
  const count = (of: (p: Pool) => number): number => claude.reduce((n, p) => n + of(p), 0);
  const gen = [t("gen", { when: when(now, "y"), n: count((p) => p.rows.length), calls: count((p) => p.recs.length) }), ...others.map((p) => t("gen_p", { p: platformName(p.platform), n: p.rows.length })), ...(texts.fallback ? [t("lang_fallback", { lang: esc(texts.fallback) })] : [])];
  return pageHtml({
    lang: texts.lang,
    title: t("title", { date: when(now, "d") }),
    gen: gen.join(" &#183; "),
    icons: iconDefs(icons),
    mode: MODES + parts.radios,
    tabs: parts.row,
    tabCss: parts.css,
    controls: controlsHtml(texts),
    body: tabs.map((x, i) => `<div class="tabp" data-tab="${esc(x.key)}" data-tabi="${i}">${tabSections(x, i, env, poolItem)}</div>`).join(""),
    qdata: pageData(texts, tabs, now, top),
  });
}
