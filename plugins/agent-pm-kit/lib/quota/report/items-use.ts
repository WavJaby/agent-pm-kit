// SPDX-License-Identifier: MIT
// Sections on the quota itself: meters, today, used % over time, $/% by hour and time of day, hourly stacks, forecasts. One function per item, the same for every platform.
import { CODEX_FREE, type QuotaKey } from "../../platform/codex-usage.ts";
import { policyOf } from "../../config.ts";
import { linearPct, planOf, type Platform, type UsageRecord } from "../lib.ts";
import { MIN_RATE_SPAN_S, type ForecastStatus } from "../meter.ts";
import { MIN_DOLLARS, group, spendGroups, type PoolForecast, type SpendGroup, type Term } from "../pool.ts";
import { SAMPLERS } from "../sample.ts";
import type { Scope } from "../lib.ts";
import { ALL_TAB, QUOTA_MIN_PTS, TREND_MIN_PTS, modelHues, perPct, platformName, rateText, tierText, type Tab, type View } from "./data.ts";
import { NONE, bound, details, isClaude, legend, mega, modelLabel, muted, pooled, share, slotDiv, spendCell, sum, table, timeTag, type Acct, type Cell } from "./html.ts";
import { escapeHtml as esc, icon, ownerMarks } from "./icons.ts";
import { BOTH, CAPS, cannot, few, minIntervals, noPrice, ok, type Empty, type Env, type Item } from "./item.ts";
import type { Texts } from "./text.ts";

const NAMES = { "5h": "nm5", "7d": "nm7" } as const;
export const SCOPES: readonly Scope[] = ["main", "subagent", "delegated", "guardian", "probe"];
const tokensOf = (recs: readonly UsageRecord[]): number => sum(recs.map((r) => sum(r.tokens)));
export const ofModel = (terms: readonly Term[], model: string): Term[] => terms.filter((x) => x.fam === model);

// ---- meters

/** Whole readings as they are, fractional ones at 2 decimals. */
export const usedText = (v: number): string => (Number.isInteger(v) ? `${v}%` : `${v.toFixed(2)}%`);
function duration({ t }: Texts, s: number): string {
  const m = Math.floor(s / 60);
  return m >= 1440 ? t("dur_dh", { d: Math.floor(m / 1440), h: Math.floor((m % 1440) / 60) }) : m >= 60 ? t("dur_hm", { h: Math.floor(m / 60), m: m % 60 }) : t("dur_m", { m });
}
/** unstarted: 0 % and no reset time; expired: its reset has passed and no reading came since. */
type State = ForecastStatus | "unstarted" | "expired";
const stateOf = (f: PoolForecast, now: number): State => (f.reset === null && f.used === 0 ? "unstarted" : f.reset !== null && f.reset <= now ? "expired" : f.status);
function verdict({ t }: Texts, f: PoolForecast, now: number): string {
  const state = stateOf(f, now);
  if (state === "short") return t("fc_short", { m: MIN_RATE_SPAN_S / 60 });
  if (state === "lasts") return t("fc_lasts", { p: f.at_reset! });
  if (state === "out") return f.reset ? t("fc_out", { d: `${((f.reset - f.out!) / 3600).toFixed(1)} h` }) : t("fc_out_nr");
  return t(`fc_${state}`);
}
const warns = (state: State): boolean => state === "out" || state === "full";

const tierOf = (env: Env, p: Platform, acct: Acct): string => (isClaude(p) ? tierText(planOf(env.pol, acct)) : "");
export const policyName = (env: Env, acct: Acct): string => policyOf(env.pol[acct ?? ""], env.now).policy;
/** Visible name of one owner. */
function ownerLabel(env: Env, p: Platform, acct: Acct, multi: boolean): string {
  if (isClaude(p)) return multi ? env.texts.t("acct_pol", { a: String(acct), pol: policyName(env, acct) }) : policyName(env, acct);
  return p === "antigravity" ? String(acct) : platformName(p);
}
const ownerMark = (env: Env, p: Platform, acct: Acct): string => icon(ownerMarks(p, acct), tierOf(env, p, acct));

/** One quota window of one owner. data-* = the numbers behind the texts. */
function meterTile(env: Env, p: Platform, acct: Acct, quota: QuotaKey, f: PoolForecast | undefined, label: string): string {
  const { texts, now } = env,
    { t } = texts;
  const head = `<div class="mk">${ownerMark(env, p, acct)}${esc(label)} · ${t(NAMES[quota])}</div>`,
    at = `data-block="meter" data-platform="${p}" data-acct="${esc(String(acct))}" data-quota="${quota}"`;
  if (!f) return `<div class="meter" ${at} data-state="none">${head}<div class="mv">${NONE}</div><div class="ms">${t("mt_none")}</div></div>`;
  const state = stateOf(f, now),
    live = f.reset !== null && f.reset > now,
    read = t("mt_read", { when: timeTag(f.read_t), age: duration(texts, now - f.read_t) });
  const open = `<div class="meter" ${at} data-state="${state}" data-used="${f.used.toFixed(4)}" data-left="${(100 - f.used).toFixed(4)}" data-reset="${live ? f.reset : ""}" data-read="${f.read_t}">${head}`;
  if (state === "expired") return `${open}<div class="mv">${NONE}</div><div class="ms"><span>${t("mt_expired", { when: timeTag(f.reset), p: usedText(f.used) })}</span><span>${read}</span></div></div>`; // that reading's window is over: not shown as current
  const reset = live ? t("mt_reset", { d: duration(texts, f.reset! - now), when: timeTag(f.reset) }) : t("mt_noreset"),
    warn = warns(state),
    rate = f.rate !== null && state !== "unstarted" ? t("mt_rate", { r: f.rate }) : "";
  const even = state === "unstarted" ? null : linearPct(quota, f.reset, now),
    tick = even === null ? "" : `<span class="mtick" style="left:${even.toFixed(2)}%" data-linear="${even.toFixed(4)}" title="${esc(t("mt_tick", { lin: even, diff: f.used - even }))}"></span>`;
  return (
    `${open}<div class="mv">${usedText(f.used)}<small>${t("col_used")} · ${t("mt_left", { p: usedText(100 - f.used) })}</small></div><div class="mbarw"><i style="width:${Math.min(100, f.used).toFixed(2)}%"></i>${tick}</div>` +
    `<div class="ms"><span>${reset}</span><span class="verdict${warn ? " warn" : ""}">${warn ? "&#9888; " : ""}${esc(verdict(texts, f, now))}${rate}</span><span>${read}</span></div></div>`
  );
}
const columns = (n: number, inner: string): string => `<div class="cols" style="--n:${n}">${inner}</div>`;
const columnAttrs = (block: string, p: Platform, acct: Acct, key: string): string => `data-block="${block}" data-platform="${p}" data-scope="acct" data-acct="${esc(String(acct))}" data-place="col" data-pool="${esc(key)}"`;

/** One card per owner with its 5 h and 7 d tiles. */
export function metersItem({ key, pool: { platform: p, accts, forecasts } }: View, env: Env): Item {
  if (!accts.length) return few("u_readings");
  const cards = accts.map(
    (ac) =>
      `<div class="acc" ${columnAttrs("acct-head", p, ac, key)}>${BOTH.map((q) =>
        meterTile(
          env,
          p,
          ac,
          q,
          forecasts.find((f) => f.acct === ac && f.quota === q),
          ownerLabel(env, p, ac, accts.length > 1),
        ),
      ).join("")}</div>`,
  );
  return ok(columns(Math.max(2, accts.length), cards.join("")));
}

// ---- today

/** Today's $ and MTok per model, each with its estimate. MTok counts priced and unpriced tokens. */
export function todayItem({ pool: { recs, terms, ctx, priced } }: View, { texts, now }: Env): Item {
  const midnight = new Date(now * 1000).setHours(0, 0, 0, 0) / 1000,
    mine = recs.filter((r) => r.t >= midnight),
    { t } = texts;
  if (!mine.length) return few("u_records");
  const models = [...spendGroups(mine, (r) => r.fam)].sort((a, b) => b[1].tok - a[1].tok),
    usd = sum(models.map(([, g]) => g.usd)),
    tok = tokensOf(mine);
  const each = models.map(([m, g]) => spendCell(texts, ctx, ofModel(terms.today, m), `${esc(m)} ${mega(g.tok)} MTok`, esc(m)).html).join(" &#183; "),
    head = priced ? `${spendCell(texts, ctx, terms.today, `$${usd.toFixed(2)}`).html} · ` : "";
  return ok(`<div class="tiles"><div class="tile ptoday" data-n="${mine.length}" data-usd="${usd.toFixed(4)}" data-mtok="${(tok / 1e6).toFixed(4)}"><div class="k">${t(priced ? "tile_today" : "tile_today_tok")}</div><div class="v">${head}${mega(tok)} MTok</div><div class="s">${each}</div></div></div>`);
}

/** Responses, priced $ (a dash when none is priced, "free" when all are), unpriced MTok, MTok, share of the tokens. */
export const groupCells = ({ t }: Texts, g: SpendGroup, all: number): Cell[] => [g.n, g.free === g.n ? t("ps_free") : g.unpriced < g.tok || g.usd ? g.usd.toFixed(2) : NONE, mega(g.unpriced), mega(g.tok), all ? share(g.tok / all) : NONE];

/** Main / sub-agent / delegated. */
export function splitItem({ pool: { platform: p, recs, sessions, terms, ctx, priced } }: View, { texts }: Env): Item {
  if (!CAPS[p].kinds) return cannot("why_nokinds");
  if (!recs.length) return few("u_records");
  const { t, list } = texts,
    of = (file: string): Scope => sessions.get(file)!.scope,
    by = spendGroups(recs, (r) => of(r.path)),
    files = group(new Set(recs.map((r) => r.path)), of),
    shown = SCOPES.filter((k) => by.has(k)),
    all = tokensOf(recs);
  const est = priced ? shown.map((k) => spendCell(texts, ctx, terms.scope.get(k)!, `${list.kind[k]} $${by.get(k)!.usd.toFixed(2)}`, list.kind[k]).html).join(" &#183; ") : "";
  return ok(
    table(
      list.th_pkind,
      shown.map((k) => [list.kind[k], files.get(k)!.length, ...groupCells(texts, by.get(k)!, all)]),
      { cls: "pkind" },
    ) +
      (est && muted(est)) +
      (isClaude(p) ? "" : muted(t(p === "codex" ? "pk_codex" : "pk_antigravity"))),
  );
}

/** What 1 % of the 5 h quota buys: the inverse of the pooled weight of the pool's reference model. */
export function dppItem(view: View, { texts: { t } }: Env): Item {
  const { ctx, fits } = view.pool,
    e = noPrice(view);
  if (e) return e;
  const ref = ctx.ref ?? "",
    row = fits["5h"].fit.res[ref];
  if (!row) return few("u_samples", fits["5h"].samples[ref] ?? 0, minIntervals());
  const [d, lo, hi] = perPct(row);
  return ok(`<div class="tiles"><div class="tile dpp" data-model="${esc(ref)}" data-w="${row[0].toFixed(6)}"><div class="k">${t("tile_dpp")}</div><div class="v">$${d.toFixed(2)}</div><div class="s">${t("tile_dpp_sub", { m: esc(ref), lo, hi: bound(hi), full: 100 * d })}</div></div></div>`);
}

// ---- charts per owner, one column each

const columnHeads = (env: Env, { key, pool: { platform: p, accts } }: View): string => accts.map((ac) => `<div class="colh" ${columnAttrs("col-head", p, ac, key)}>${ownerMark(env, p, ac)}${esc(ownerLabel(env, p, ac, accts.length > 1))}</div>`).join("");
/** Title over every column, one slot per owner, caption. */
const chartRow = ({ pool }: View, title: string, slot: (acct: Acct) => string, caption = ""): string => `<h3 class="rowh">${title}</h3>${pool.accts.map(slot).join("")}${caption && muted(caption, "cap rowc")}`;

export function quotaItem(view: View, env: Env): Item {
  const { key, pool } = view,
    { platform: p, accts, rows, recs, left, since } = pool,
    { t } = env.texts;
  if (!rows.length) return few("u_readings", 0, QUOTA_MIN_PTS);
  const grid = columnHeads(env, view) + chartRow(view, t("row_used5"), (ac) => slotDiv("quota-used5", ac, "line", "5h", "used5", p, key)) + chartRow(view, t("row_used7"), (ac) => slotDiv("quota-used7", ac, "line", "7d", "used7", p, key));
  const gone = Object.entries(left).sort(([a], [b]) => (a < b ? -1 : 1)),
    note = gone.length ? ` ${t("t3_left", { items: gone.map(([k, n]) => `${esc(k)} ${n}`).join(t("lsep")) })}` : "";
  const source = p === "claude" ? "" : `<p class="muted src" data-left="${sum(Object.values(left))}">${t(`src_${p}`)}${p === "antigravity" ? ` ${t(pool.priced ? "src_price" : "src_noprice")}` : ""}${note}</p>`;
  return ok(`<div class="pool" data-pool="${esc(key)}" data-platform="${p}" data-rows="${rows.length}" data-recs="${recs.length}" data-accts="${esc(accts.join("|"))}" data-since="${since}">${source}${columns(accts.length, grid)}</div>`);
}

function fewHours({ pool: { hours } }: View): Empty | null {
  const n = Math.max(...BOTH.map((q) => hours[q].n));
  return n < TREND_MIN_PTS ? few("u_hours", n, TREND_MIN_PTS) : null;
}
export function hourlyItem(view: View, env: Env): Item {
  const {
      key,
      pool: { platform: p, accts, hours },
    } = view,
    { t } = env.texts,
    e = noPrice(view) ?? fewHours(view);
  if (e) return e;
  const rows = BOTH.map((q) => chartRow(view, t(q === "5h" ? "h3_hourly5" : "h3_hourly7"), (ac) => slotDiv(`over-${q}`, ac, "hourly", q, q, p, key), t("ph_cap", { n: hours[q].n, left: hours[q].left, m: MIN_DOLLARS, k: TREND_MIN_PTS })));
  return ok(columns(accts.length, columnHeads(env, view) + rows.join("")) + muted(t("cap_hourly"), "cap") + muted(t("cap_hourly_usd"), "cap"));
}
export function todItem(view: View, env: Env): Item {
  const {
      key,
      pool: { platform: p, accts },
    } = view,
    { t } = env.texts,
    e = noPrice(view) ?? fewHours(view);
  if (e) return e;
  const rows = BOTH.map((q) => chartRow(view, t("h3_tod", { nm: t(NAMES[q]) }), (ac) => slotDiv(`tod-${q}`, ac, "tod", "", q, p, key), q === "5h" ? t("cap_tod") : ""));
  return ok(details(t("det_tod"), columns(accts.length, columnHeads(env, view) + rows.join("")), "chart"));
}

// ---- hourly stacks

/** By model over the hours: MTok of every response, $ of the priced ones, or the 5 h estimate, which is one pool's. All draws every pool's models on hues of its own. */
export function stackItem(tab: Tab, key: "mtok" | "usd" | "est", { texts }: Env): Item {
  const { t } = texts,
    { views } = tab,
    recs = views.flatMap((v) => v.pool.recs);
  if (key === "est" && tab.all) return cannot("why_pools");
  if (!recs.length) return few("u_records");
  if (key !== "mtok" && !views.some((v) => v.pool.priced)) return cannot("why_noprice");
  const [pool, platform, hues] = tab.all ? (["*all", ALL_TAB, modelHues(texts, recs, ALL_TAB)] as const) : ([views[0]!.key, views[0]!.pool.platform, views[0]!.hues] as const);
  const platformOf = new Map(views.flatMap((v) => v.pool.recs.map((r) => [r.fam, v.pool.platform] as const)));
  const first = Math.min(...views.map((v) => v.block.ranges["5h"].first)),
    early = key === "mtok" ? tokensOf(recs.filter((r) => Math.floor(r.t / 3600) * 3600 < first)) / 1e6 : 0; // the chart starts at the first reading: earlier records are in the tables only
  return ok(
    pooled(
      `stack-${key}`,
      `<h3 class="rowh">${t(`h_sp_${key}`)}</h3>${slotDiv(`spend-${key}`, "", "spend", "5h", key, platform, pool)}${key === "est" ? muted(t("sum_note"), "sumnote") : ""}` +
        legend(hues, (m) => {
          const p = platformOf.get(m);
          return p ? modelLabel(p, m).html : esc(m);
        }) +
        (early ? muted(t("sp_early", { when: timeTag(first), mt: early })) : ""),
    ),
  );
}
/** $ of one hour and model: priced responses, a free one has none. */
export const paidRecords = (recs: readonly UsageRecord[]): UsageRecord[] => recs.filter((r) => r.usd !== null && !(r.fam in CODEX_FREE));

// ---- forecasts

/** Each row carries its inputs and results as data-*. */
export function forecastItem({ pool: { platform: p, forecasts } }: View, { texts, now, rates }: Env): Item {
  const { t, list } = texts,
    FIELDS = ["acct", "quota", "used", "t", "reset", "t0", "u0", "rate", "out", "at_reset"] as const;
  if (!forecasts.length) return few("u_readings");
  const rows = forecasts.map((f) => {
    const data = FIELDS.map((k) => {
      const v = f[k];
      return `data-${k}="${v === null ? "" : typeof v === "number" ? Number(v.toFixed(4)) : esc(v)}"`;
    }).join(" ");
    const cells = [icon(ownerMarks(p, f.acct)) + esc(f.acct ?? "?"), f.quota, usedText(f.used), rateText(texts, f) || NONE, f.status === "out" ? timeTag(f.out) : NONE, timeTag(f.reset), verdict(texts, f, now)];
    return `<tr class="fc ${warns(f.status) ? "warn" : ""}" data-status="${f.status}" data-platform="${p}" ${data}>${cells.map((c) => `<td>${c}</td>`).join("")}</tr>`;
  });
  return ok(
    pooled(
      "fc-table",
      `<table class="fc" data-class="bounded"><thead><tr>${list.th_fc.map((h) => `<th>${h}</th>`).join("")}</tr></thead><tbody>${rows.join("")}</tbody></table>${muted(t(p === "antigravity" ? "fc_cap_win" : "fc_cap", { r5: rates["5h"] / 3600, r7: rates["7d"] / 3600, min: SAMPLERS.antigravity.cadenceS / 60 }))}`,
    ),
  );
}
