// SPDX-License-Identifier: MIT
// Conversations of a tab: date control, bars, table; rows = those of its pools together. The page script redraws bars and rows for a date range from the pools' data (page/page.js), the bars below are the whole period.
import type { Platform } from "../lib.ts";
import { bySpend, inTokens, platformName, sharesText, type Conversation, type Tab } from "./data.ts";
import { NONE, barLegend, hbar, muted, niceMax, pooled, sum, tableBlock, type Bar } from "./html.ts";
import { PLATFORM_MARK, escapeHtml as esc } from "./icons.ts";
import { few, minIntervals, ok, type Env, type Item } from "./item.ts";
import type { Texts } from "./text.ts";

const BAR: Readonly<Record<Platform, string>> = { claude: "s1", codex: "s2", antigravity: "s3" }; // s4 = the folded rest
const PRESETS = ["today", "yesterday", "7d", "30d", "all"] as const;
const valueText = (usd: number, mtok: number, tok: boolean): string => (tok ? `${mtok.toFixed(2)} MTok` : `$${usd.toFixed(2)}`);

/** Columns of a text: 2 per CJK or full-width character; the page script counts the same way. */
const columns = (s: string): number => [...s].reduce((n, c) => n + (c.codePointAt(0)! >= 0x2e80 ? 2 : 1), 0);
function cutColumns(s: string, most: number): string {
  let n = 0,
    out = "";
  for (const c of s) {
    n += columns(c);
    if (n > most) break;
    out += c;
  }
  return out;
}
/** Name + models left of a bar, the models kept visible. */
function barName(name: string, models: readonly string[], most = 46): string {
  const tail = ` · ${models.join(", ")}`,
    room = most - columns(tail);
  return room >= columns(name) ? name + tail : room >= 8 ? `${cutColumns(name, room - 1)}…${tail}` : cutColumns(`${cutColumns(name, 14)}…${tail}`, most);
}

function filterHtml({ t }: Texts, rows: readonly Conversation[], tok: boolean): string {
  const usd = sum(rows.map((c) => c.usd)),
    mtok = sum(rows.map((c) => c.mtok)),
    buttons = PRESETS.map((k) => `<button type="button" data-cd="${k}"${k === "all" ? ' class="on"' : ""}>${t(`cd_${k}`)}</button>`).join("");
  return pooled(
    "conv-filter",
    `<div class="cdpick" data-cd="all"><span class="muted">${t("cd_label")}</span>${buttons}<span class="cust"><input type="date" class="cd-from"> – <input type="date" class="cd-to"><button type="button" data-cd="custom">${t("rng_apply")}</button></span>` +
      `<span class="muted cd-shown" data-n="${rows.length}" data-usd="${usd.toFixed(6)}" data-mtok="${mtok.toFixed(6)}">${esc(t("cd_shown", { rng: t("cd_all"), n: rows.length, tot: valueText(usd, mtok, tok) }))}</span></div>`,
  );
}

function barsHtml(texts: Texts, all: readonly Conversation[], top: number, tok: boolean): string {
  const { t } = texts,
    rows = tok ? [...all].sort((a, b) => b.mtok - a.mtok || b.usd - a.usd) : all,
    head = rows.slice(0, top),
    rest = rows.slice(top);
  const attrs = (kind: string, p: string, usd: number, mtok: number, priced: boolean, models: string, n: number): string => `data-bar="${kind}" data-platform="${p}" data-usd="${usd.toFixed(6)}" data-mtok="${mtok.toFixed(6)}" data-priced="${Number(priced)}" data-models="${esc(models)}" data-n="${n}"`;
  const bars = head.map((c): Bar => {
    const value = tok || c.priced ? valueText(c.usd, c.mtok, tok) : NONE,
      p5 = sharesText(texts, c, "5h"),
      p7 = sharesText(texts, c, "7d");
    return {
      name: barName(c.name, c.models),
      value: tok ? c.mtok : c.usd,
      cls: BAR[c.platform],
      marks: [PLATFORM_MARK[c.platform]],
      label: esc(`${value} · 5h ${p5} · 7d ${p7}`),
      attrs: attrs("conv", c.platform, c.usd, c.mtok, c.priced, c.models.join("|"), 1),
      tip: t("conv_bar_tip", { p: platformName(c.platform), lab: c.name, models: c.models.join(", "), usd: value, p5, p7 }),
    };
  });
  if (rest.length) {
    const usd = sum(rest.map((c) => c.usd)),
      mtok = sum(rest.map((c) => c.mtok)),
      value = valueText(usd, mtok, tok),
      n = rest.length;
    bars.push({ name: t("conv_other", { n }), value: tok ? mtok : usd, cls: "s4", marks: [], label: esc(value), tip: t("conv_other_tip", { n, c: value }), attrs: attrs("other", "", usd, mtok, true, "", n) });
  }
  const digits = niceMax(Math.max(...bars.map((b) => b.value))) >= 4 ? 0 : 2,
    platforms = [...new Set(head.map((c) => c.platform))];
  return pooled(
    "conv-bars",
    `<h3>${t(tok ? "h_conv_bars_tok" : "h_conv_bars")}</h3>${hbar(bars, t(tok ? "aria_conv_bars_tok" : "aria_conv_bars"), (v) => (tok ? `${v.toFixed(digits)} MTok` : `$${v.toFixed(digits)}`), { w: 960, L: 320, R: 300 })}` +
      barLegend([...platforms.map((p) => [BAR[p], [PLATFORM_MARK[p]], platformName(p)] as const), ...(rest.length ? [["s4", [], t("leg_other_sess")] as const] : [])]),
  );
}

/** Empty body: a copy of each pool's rows in the HTML of every tab would be ~1 MB per 1000 conversations. */
function tableHtml({ t, list }: Texts, n: number): string {
  const head = list.th_conv.map((h) => `<th>${esc(h)}</th>`).join("");
  return pooled("conv", muted(t("conv_cap", { k: minIntervals() })) + tableBlock(`<table class="conv wide" data-class="growing"><thead><tr>${head}</tr></thead><tbody class="conv-body"></tbody></table>`, t("conv_open", { n })));
}

export function conversationItems(tab: Tab, { texts, top }: Env): Record<"conv-filter" | "conv-bars" | "conv", Item> {
  const rows = tab.views.flatMap((v) => v.conversations).sort(bySpend),
    tok = inTokens(tab.views),
    none = few("u_records");
  return { "conv-filter": ok(filterHtml(texts, rows, tok)), "conv-bars": rows.length ? ok(barsHtml(texts, rows, top, tok)) : none, conv: rows.length ? ok(tableHtml(texts, rows.length)) : none };
}
