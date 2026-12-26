// SPDX-License-Identifier: MIT
// HTML pieces the report's sections share: charts drawn here, chart slots the page script fills, tables, folded blocks, legends, and a spend figure with its quota estimate.
// Texts of the table are HTML (may hold entities), inserted raw; a name from a transcript or an account goes through escapeHtml. A data-tip is plain characters: the page script shows it as text.
import { DEFAULT_PLATFORM, type Platform } from "../lib.ts";
import type { QuotaKey } from "../../platform/codex-usage.ts";
import { EST_BAND_MAX, estimate, faultOf, group, type Basis, type Detail, type Reason, type Term, type WeightContext } from "../pool.ts";
import type { Weight } from "../numeric.ts";
import { GEOMETRY, pctText, platformName, type Hue } from "./data.ts";
import { PLATFORM_MARK, brandMarks, escapeHtml as esc, icon, modelMarks, type Mark } from "./icons.ts";
import { fill, plain } from "./fill.ts";
import type { Texts } from "./text.ts";

export type Acct = string | null;
export const W = 720; // px, viewBox width of a chart drawn here; script charts take their card's width
const { PAD_T, PAD_B, PAD_R } = GEOMETRY;
export const NONE = "–"; // a cell without a value

// ---- numbers and times

export const sum = (v: Iterable<number>): number => {
  let s = 0;
  for (const x of v) s += x;
  return s;
};
/** Shortest form at `digits` significant digits. */
export const short = (v: number, digits = 6): string => (Number.isFinite(v) ? String(Number(v.toPrecision(digits))) : v > 0 ? "inf" : "-inf");
export const share = (v: number): string => `${(100 * v).toFixed(1)}%`;
/** A band end; an unbounded one as ∞. */
export const bound = (v: number): string => (v === Infinity ? "∞" : v.toFixed(2));
export const mega = (tokens: number): string => (tokens / 1e6).toFixed(2);
/** Local time: "m" MM-DD HH:MM, "y" YYYY-MM-DD HH:MM, "d" YYYY-MM-DD. */
export function when(t: number, form: "m" | "y" | "d" = "m"): string {
  const d = new Date(t * 1000),
    two = (v: number): string => String(v).padStart(2, "0"),
    day = `${two(d.getMonth() + 1)}-${two(d.getDate())}`,
    at = `${two(d.getHours())}:${two(d.getMinutes())}`;
  return form === "m" ? `${day} ${at}` : form === "d" ? `${d.getFullYear()}-${day}` : `${d.getFullYear()}-${day} ${at}`;
}
/** The page script rewrites it in the page's time zone. */
export const timeTag = (t: number | null): string => (t ? `<time data-t="${t.toFixed(0)}">${when(t)}</time>` : NONE);
export const band3 = ({ t }: Texts, [w, lo, hi]: Weight): string => `${w.toFixed(3)}${t("lp")}${lo.toFixed(3)}..${hi.toFixed(3)}${t("rp")}`;

/** Next of 1, 2, 2.5, 5 x 10^k at or above v: the end of an axis. */
export function niceMax(v: number): number {
  if (v <= 0) return 1;
  for (let e = -4; e < 6; e++)
    for (const m of [1, 2, 2.5, 5]) {
      const c = Number(`${m}e${e}`);
      if (c >= v) return c;
    } // exponent outer, else any v <= 10^k gives 10^k
  return v;
}

// ---- tables and blocks

/** HTML of a cell, a header or a label; a string or a number is escaped. */
export type Raw = { html: string };
export type Cell = string | number | Raw;
export const raw = (html: string): Raw => ({ html });
const cellHtml = (c: Cell): string => (typeof c === "object" ? c.html : esc(String(c)));

const OPEN = { chart: true, growing: false, reference: false } as const; // default state of a folded block, the only place that sets it
/** Folded block. No chart in a growing or reference one: a chart in a closed block has no width to measure. */
export const details = (summary: string, inner: string, cls: keyof typeof OPEN): string => `<details data-class="${cls}"${OPEN[cls] ? " open" : ""}><summary>${esc(summary)}</summary>${inner}</details>`;
/** The folding rule of every table: no summary = a bounded row set (models, accounts, windows), in place; a summary = the rows grow with time or use, folded under it. lead: HTML before the table, folded with it. */
export const tableBlock = (markup: string, summary: string | null, lead = ""): string => (summary === null ? lead + markup : details(summary, lead + markup, "growing"));
export function table(head: readonly Cell[], rows: readonly (readonly Cell[])[], { cls = "", summary = null, lead = "" }: { cls?: string; summary?: string | null; lead?: string } = {}): string {
  const th = head.map((h) => `<th>${cellHtml(h)}</th>`).join(""),
    tr = rows.map((r) => `<tr>${r.map((c) => `<td>${cellHtml(c)}</td>`).join("")}</tr>`).join("");
  return tableBlock(`<table class="${cls}" data-class="${summary === null ? "bounded" : "growing"}"><thead><tr>${th}</tr></thead><tbody>${tr}</tbody></table>`, summary, lead);
}

/** Block over every owner's data: full width, never in a column grid. */
export const pooled = (name: string, inner: string): string => `<div class="full" data-block="${name}" data-scope="pooled" data-place="full">${inner}</div>`;
export const muted = (html: string, cls = ""): string => `<p class="muted${cls && ` ${cls}`}">${html}</p>`;

/** Empty place of one chart; the page script draws it from the pool's data block (pool "*all" = the All tab's own) when its tab is first shown. acct "" = all owners. */
export function slotDiv(slot: string, acct: Acct, kind: "line" | "hourly" | "tod" | "spend", range: QuotaKey | "", key: string, platform: Platform | "all", pool: string): string {
  return `<figure class="slot" data-slot="${slot}" data-acct="${esc(String(acct))}" data-kind="${kind}" data-g="${range}" data-key="${esc(key)}" data-platform="${platform}" data-pool="${esc(pool)}" data-scope="${acct === "" ? "pooled" : "acct"}" data-place="${acct === "" ? "full" : "col"}"></figure>`;
}

// ---- marks and legends

export const modelLabel = (platform: Platform, model: string): Raw => raw(icon(modelMarks(platform, model)) + esc(model));
const legendOf = (items: readonly string[]): string => `<div class="legend">${items.join("")}</div>`;
export const legend = (hues: readonly Hue[], label: (model: string) => string): string => legendOf(hues.map(([m, c]) => `<span><i style="background:var(${c})"></i>${label(m)}</span>`));
/** Legend of bar classes: [class, marks, text]. */
export const barLegend = (items: readonly (readonly [cls: string, marks: readonly Mark[], text: string])[]): string => legendOf(items.map(([cls, marks, text]) => `<span><i class="${cls}"></i>${icon(marks)}${text}</span>`));
export const platformLabel = (p: Platform): Raw => raw(icon([PLATFORM_MARK[p]]) + platformName(p));
/** Chart class of a model: its family's fixed slot (Claude), the slot of its hue, or the one of "other". */
export function hueClass(hues: readonly Hue[], model: string): string {
  const css = hues.find(([m]) => m === model)?.[1] ?? "--mu";
  return css.startsWith("--m") && css !== "--mu" ? `f-${esc(model)}` : css === "--mu" ? "dold" : `d${css.slice(3)}`;
}

// ---- charts drawn here

const MARK_PX = 13;
/** Marks in a chart: right edge at x, top at y. */
const svgMarks = (marks: readonly Mark[], x: number, y: number): string =>
  [...marks]
    .reverse()
    .map((m, k) => `<use href="#ic-${m}" x="${(x - MARK_PX * (k + 1)).toFixed(1)}" y="${y.toFixed(1)}" width="${MARK_PX}" height="${MARK_PX}"/>`)
    .join("");
/** Class srv: the page caps its width, so its text keeps the scale of the other charts. */
const svg = (body: string, label: string, w: number, h: number): string => `<svg class="srv" viewBox="0 0 ${w} ${h}" role="img" aria-label="${esc(label)}">${body}</svg>`;
/** Five grid lines with their labels, from x0 over span px. */
const grid = (x0: number, span: number, h: number, label: (part: number) => string): string =>
  [0, 1, 2, 3, 4]
    .map((i) => {
      const x = (x0 + (span * i) / 4).toFixed(1);
      return `<line class="grid" x1="${x}" x2="${x}" y1="${PAD_T}" y2="${h - PAD_B}"/><text class="ax" x="${x}" y="${h - PAD_B + 16}" text-anchor="middle">${esc(label(i / 4))}</text>`;
    })
    .join("");
const rowLabel = (marks: readonly Mark[], x0: number, mid: number, text: string): string => `${svgMarks(marks, x0 - 8, mid - 7)}<text class="lb" x="${x0 - 8 - 16 * marks.length}" y="${mid + 4}" text-anchor="end">${esc(text)}</text>`;

/** One row per weight: a dot and its 10-90 % band. An unbounded band end is drawn at the frame. */
export function dotWhisker({ t }: Texts, items: readonly { name: string; cls: string; row: Weight }[], label: string, unit: string): string {
  const RH = 34,
    L = 110,
    h = PAD_T + RH * items.length + PAD_B,
    wide = W - L - PAD_R;
  const xmax = niceMax(Math.max(...items.flatMap(({ row: [w, , hi] }) => [w, hi]).filter((v) => v !== Infinity)) * 1.1),
    xmin = Math.min(0, ...items.map(({ row }) => row[1]));
  const sx = (v: number): number => L + ((Math.min(v, xmax) - xmin) / (xmax - xmin)) * wide;
  const rows = items.map(({ name, cls, row: [w, lo, hi] }, k) => {
    const y = PAD_T + RH * k + RH / 2;
    return (
      `${rowLabel(brandMarks(name), L, y, name)}<line class="band ${cls}" x1="${sx(lo).toFixed(1)}" x2="${sx(hi).toFixed(1)}" y1="${y}" y2="${y}"/><circle class="pt ${cls}" cx="${sx(w).toFixed(1)}" cy="${y}" r="5"/>` +
      `<text class="val" x="${(sx(hi) + 8).toFixed(1)}" y="${y + 4}">${short(w, 3)}</text><rect class="hit" x="${L}" y="${y - RH / 2}" width="${wide}" height="${RH}" data-tip="${esc(t("dw_tip", { name, w, unit, lo, hi }))}"/>`
    );
  });
  return svg(grid(L, wide, h, (part) => short(xmin + (xmax - xmin) * part, 3)) + rows.join(""), label, W, h);
}

/** label: HTML beside the bar; attrs: more attributes of its hit area, as HTML. */
export type Bar = { name: string; value: number; cls: string; tip: string; label?: string; marks: readonly Mark[]; attrs?: string };
const NAME_MAX = 46; // characters left of a bar
/** Horizontal bars in the given order. */
export function hbar(items: readonly Bar[], label: string, format: (v: number) => string, { w = W, L = 300, R = 60 }: { w?: number; L?: number; R?: number } = {}): string {
  const RH = 24,
    h = PAD_T + RH * items.length + PAD_B,
    xmax = niceMax(Math.max(...items.map((it) => it.value))),
    wide = w - L - R;
  const rows = items.map(({ name, value, cls, tip, label: text = esc(format(value)), marks, attrs }, k) => {
    const y = PAD_T + RH * k,
      mid = y + RH / 2,
      bw = (value / xmax) * wide,
      chars = [...name];
    return (
      `${rowLabel(marks, L, mid, chars.length <= NAME_MAX ? name : `${chars.slice(0, NAME_MAX - 1).join("")}…`)}<rect class="${cls}" x="${L}" y="${y + 4}" width="${Math.max(bw, 1).toFixed(1)}" height="${RH - 8}" rx="2"/>` +
      `<text class="val" x="${(L + bw + 6).toFixed(1)}" y="${mid + 4}">${text}</text><rect class="hit" x="0" y="${y}" width="${w}" height="${RH}" data-tip="${esc(tip)}"${attrs ? ` ${attrs}` : ""}/>`
    );
  });
  return svg(grid(L, wide, h, (part) => format(xmax * part)) + rows.join(""), label, w, h);
}

// ---- quota estimates in words

/** Why a weight is not used; null = it is. */
export function faultText({ t }: Texts, row: Weight): string | null {
  const f = faultOf(row);
  return f && ruleText(t, f);
}
export const ruleText = (t: Texts["t"], fault: string | number): string => (fault === "zero" ? t("qm_rule_zero") : t("qm_rule_wide", { band: EST_BAND_MAX }));

const WHY = { nofit: "qm_why_nofit", no5h: "qm_why_no5h", noratio: "qm_why_noratio", unp: "qm_why_unp", free: "qm_why_free" } as const;
function whyText({ t }: Texts, reasons: readonly Reason[]): string {
  return reasons
    .map(([key, lo, hi, fault]) => {
      if (key in WHY) return t(WHY[key as keyof typeof WHY]);
      const band = { lo: lo!, hi: hi!, why: ruleText(t, fault!) };
      return key === "derived_band" ? t("qm_why_derived_band", band) : t("qm_why_band", band) + (key === "free_band" ? t("sep") + t("qm_why_free") : "");
    })
    .join(t("sep"));
}
function basisText({ t }: Texts, ctx: WeightContext, basis: Basis, acct: Acct): string {
  const a = String(acct);
  return basis === "derived" ? t("qm_basis_derived", { r: ctx.ratio![0] }) : basis === "own" || basis === "fallback" ? t(`qm_basis_${basis}`, { a }) : t(`qm_basis_${basis}`);
}
/** Tooltip line of one term. */
function termLine(texts: Texts, ctx: WeightContext, quota: QuotaKey, d: Detail): string {
  const { t } = texts,
    head = `${quota} ${d.fam} · ${basisText(texts, ctx, d.basis, d.acct)}`;
  if (d.row === null) return `${head}: ${whyText(texts, d.why)}`;
  const [w, lo, hi] = d.row,
    v = d.value!;
  return `${head}: ${d.basis === "free" ? t("qm_term_free", { w, lo, hi, mt: d.amount, v }) : t("qm_term", { w, lo, hi, usd: d.amount, v })}`;
}

const BOTH = ["5h", "7d"] as const;
/** A spend figure twice, the page's mode shows one: usd (HTML), and the 5 h / 7 d estimate, one part per owner as a % is never summed across owners. label: HTML before the estimate. data-spend, data-basis = its inputs and weight bases. */
export function dual(texts: Texts, ctx: WeightContext, terms: readonly Term[], usd: string, label = ""): Raw {
  const owners = [...group(terms, (x) => x.acct)].map(([acct, mine]) => ({ acct, est: BOTH.map((q) => ({ q, ...estimate(ctx, q, mine) })) }));
  const parts = owners.map(({ acct, est }) => (owners.length > 1 ? fill(texts.t("acct_seg"), { a: esc(String(acct)) }) : "") + est.map(({ q, value }) => `${q} ${pctText(texts, value)}`).join(" · "));
  const tips = owners.flatMap(({ est }) => est.flatMap(({ q, details: ds }) => ds.map((d) => termLine(texts, ctx, q, d)))).join(" · ");
  const basis = BOTH.map((q, i) => `${q}=${[...new Set(owners.flatMap(({ est }) => est[i]!.bases))].sort().join(",")}`).join(";"),
    spend = JSON.stringify(terms.map((x) => [x.acct, x.fam, Number(x.amount.toFixed(6))]));
  return raw(`<span class="q-usd">${usd}</span><span class="q-est" data-spend="${esc(spend)}" data-basis="${esc(basis)}" data-tip="${esc(tips)}">${label && `${label} `}${parts.join(texts.t("seg_sep"))}</span>`);
}
/** dual when there is spend to estimate, else usd alone (HTML). */
export const spendCell = (texts: Texts, ctx: WeightContext, terms: readonly Term[], usd: string, label = ""): Raw => (terms.length ? dual(texts, ctx, terms, usd, label) : raw(usd));

/** Bar of the estimate view: length = the 5 h estimate, a dash without one. */
export function estimateBar(texts: Texts, ctx: WeightContext, terms: readonly Term[], name: string, cls: string, marks: readonly Mark[]): Bar {
  const five = estimate(ctx, "5h", terms),
    p5 = pctText(texts, five.value),
    p7 = pctText(texts, estimate(ctx, "7d", terms).value);
  return { name, value: five.value ?? 0, cls, marks, label: p5, tip: [texts.t("sess_est_tip", { lab: name, p5: plain(p5), p7: plain(p7) }), ...five.details.map((d) => termLine(texts, ctx, "5h", d))].join(" · ") };
}

export const isClaude = (p: Platform): boolean => p === DEFAULT_PLATFORM;
