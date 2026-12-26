// SPDX-License-Identifier: MIT
// Sections on the measurement behind the estimates: weights, free and unpriced models, token types, the platform's own block, hours and what was left out, machines, methods, prices.
import { quotaGroup } from "../../platform/antigravity.ts";
import { antigravityPrices } from "../../platform/antigravity-usage.ts";
import { CODEX_PRICE, type QuotaKey } from "../../platform/codex-usage.ts";
import { FABLE_ALLOWANCE_PCT, LOCAL, fit, type Platform } from "../lib.ts";
import { EXCLUDE, HUBER_C, OTHER_LOCAL_SHARE, OTHER_TAIL_K, OUTLIER_K, ROUND_BOUND, ROUND_SD, type Fit, type FlagKind, type Interval, type Weight } from "../numeric.ts";
import { CACHE_WRITE_1H_MULT, CACHE_WRITE_5M_MULT, PRICE, TOKEN_TYPES } from "../parse.ts";
import { COND_MAX, EST_BAND_MAX, FABLE, MIN_DOLLARS, UNPRICED_COL, faultOf, fitRatio, holding, type Excluded, type Pool, type Reason, type WeightContext } from "../pool.ts";
import { FAMILIES, flagName, flagWhy, perPct, type Tab, type View } from "./data.ts";
import { NONE, band3, bound, details, dotWhisker, faultText, hueClass, isClaude, modelLabel, muted, pooled, ruleText, share, short, sum, table, when, type Acct, type Cell } from "./html.ts";
import { escapeHtml as esc } from "./icons.ts";
import { BOTH, CAPS, STATE_SHOWN, cannot, few, minIntervals, noPrice, ok, poolHead, type Env, type Item } from "./item.ts";
import { plain } from "./fill.ts";
import { reasonText, type Texts } from "./text.ts";

const NAMES = { "5h": "nm5", "7d": "nm7" } as const;
const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const band = (lo: number, hi: number): string => `${lo.toFixed(3)}..${hi.toFixed(3)}`;

// ---- weights

/** Pooled weights as $/%, one dot and band per model. */
export function fitDotsItem(view: View, { texts }: Env): Item {
  const {
      hues,
      pool: { fits },
    } = view,
    { t } = texts,
    e = noPrice(view);
  if (e) return e;
  if (!BOTH.some((q) => Object.keys(fits[q].fit.res).length)) return few("u_samples", Math.max(0, ...BOTH.flatMap((q) => Object.values(fits[q].samples))), minIntervals());
  return ok(
    BOTH.map((q) => {
      const items = Object.entries(fits[q].fit.res).map(([m, row]) => ({ name: `${q} ${m}`, cls: hueClass(hues, m), row: perPct(row) }));
      return pooled(`fit-${q}`, items.length ? dotWhisker(texts, items, t(q === "5h" ? "aria_fit5" : "aria_fit7"), "$/%") : muted(t("pf_none", { nm: t(NAMES[q]) })));
    }).join(""),
  );
}

/** Every weight an estimate may use is a row: pooled, least squares beside it, Fable's 7 d fits, per owner, the free models'. A priced model without one says why. */
export function fitTableItem(view: View, { texts }: Env): Item {
  const {
      pool: { platform: p, fits, free },
    } = view,
    { t, list } = texts,
    e = noPrice(view),
    min = minIntervals();
  if (e) return e;
  const row = (kind: string, m: string, w: Weight, { n, rms }: Fit, samples: Record<string, number>): Cell[] => {
    const [d, lo, hi] = perPct(w),
      fault = faultText(texts, w);
    return [kind, modelLabel(p, m), bound(d), bound(lo), bound(hi), d === Infinity ? bound(d) : (100 * d).toFixed(0), w[0].toFixed(3), band(w[1], w[2]), n, (rms ?? 0).toFixed(2) + (fault ? t("sep") + fault : ""), samples[m] ?? 0];
  };
  const all = (kind: string, f: Fit, samples: Record<string, number>): Cell[][] => Object.entries(f.res).map(([m, w]) => row(kind, m, w, f, samples)),
    { fable } = fits;
  const rows = BOTH.flatMap((q) => {
    const { samples, fit: f } = fits[q],
      lacking = Object.entries(samples)
        .filter(([m]) => !f.res[m])
        .sort(([a, x], [b, y]) => y - x || byText(a, b));
    return [...all(q, f, samples), ...lacking.map(([m, n]): Cell[] => [q, modelLabel(p, m), n < min ? t("pf_few", { n, k: min }) : t("pf_nofit"), ...Array<string>(7).fill(NONE), n])];
  });
  for (const q of BOTH) rows.push(...all(t("ls_old", { k: q }), fits[q].ls, fits[q].samples));
  const direct = fable.directFit.res[FABLE];
  if (direct) rows.push(row(t("fable_lab"), FABLE, direct, fable.directFit, holding(fable.direct, [FABLE])));
  for (const m of FAMILIES) if (fable.restFit.res[m]) rows.push(row(t("fable_rem_lab"), m, fable.restFit.res[m], fable.restFit, holding(fable.rest, [m])));
  for (const q of BOTH) for (const [ac, own] of fits[q].own) rows.push(...all(t(p === "antigravity" ? "grp_row" : "acct_row", { k: q, a: String(ac) }), own.fit, own.samples));
  for (const q of BOTH) {
    const c = free[q];
    if (c?.w) rows.push([q, t("fr_col"), NONE, NONE, NONE, NONE, c.w[0].toFixed(3), band(c.w[1], c.w[2]), c.n, (c.rms ?? 0).toFixed(2) + t("sep") + t(c.rule === "keep" ? "fr_keep" : "fr_excl"), NONE]);
  }
  const flagged = (q: QuotaKey, kind: FlagKind): number => Object.values(fits[q].fit.flags).filter((f) => f.kind === kind).length;
  const note =
    t("fit_note", { c: HUBER_C, sd: ROUND_SD }) + BOTH.map((q) => t("fit_note_q", { nm: q, other: flagged(q, "other"), out: flagged(q, "outlier"), n: fits[q].ivs.length, sg: fits[q].fit.sigma ?? 0 })).join(t("sep")) + t("fit_rules", { rb: ROUND_BOUND, k: OUTLIER_K, share: OTHER_LOCAL_SHARE, tail: OTHER_TAIL_K });
  const head = BOTH.map((q) => t("pf_kept", { nm: t(NAMES[q]), k: fits[q].ivs.length, n: fits[q].all, out: fits[q].all - fits[q].ivs.length })).join(t("sep"));
  return ok(details(t("fit_open"), muted(t("fit_cap") + note), "reference") + pooled("fit-table", muted(head + t("pf_rule", { k: min })) + table(list.th_fit, rows, { cls: "fit" })));
}

// ---- free and unpriced models

/** Measured cost of the free responses beside the official claim, and the rate over pairs of readings. */
export function freeItem({ pool: { platform: p, free, pairs } }: View, { texts }: Env): Item {
  const { t, list } = texts;
  if (!CAPS[p].free) return cannot("why_nofree");
  const rows = BOTH.flatMap((q): Cell[][] => {
    const c = free[q];
    return c ? [[q, t("fr_col"), c.n, c.cond?.toFixed(2) ?? NONE, c.w ? band3(texts, c.w) : NONE, t(!c.w ? "fr_none" : c.rule === "keep" ? "fr_keep" : "fr_excl")]] : [];
  });
  if (!rows.length) return ok(muted(t("fr_nofree")));
  const rates = pairs
    ? BOTH.flatMap((q) =>
        (["free", "other"] as const).map((k): Cell[] => {
          const { pairs: n, rise, mtok } = pairs[q][k];
          return [q, t(`pair_${k}`), n, rise.toFixed(0), mtok.toFixed(2), mtok ? (rise / mtok).toFixed(3) : NONE];
        }),
      )
    : [];
  return ok(pooled("free", `<h3>${t("h_free")}</h3>${muted(t("fr_claim"))}${table(list.th_free, rows, { cls: "pfree" })}${table(list.th_pair, rates, { cls: "pfreepair" })}${muted(t("pair_note"))}`));
}

function checkText({ t }: Texts, [key, a, b, c, d, e]: Reason): string {
  if (key === "cond") return t("pu_cond", { c: a!, m: COND_MAX });
  if (key === "band") return t("pu_band", { why: ruleText(t, a!) });
  if (key === "neg") return t("pu_neg", { m: a! });
  if (key === "differs") return t("pu_differs", { m: a!, a: b!, b: c!, c: d!, d: e! });
  return key === "few" ? t("pu_few", { n: a!, k: minIntervals() }) : t("pu_none");
}
/** Could the unpriced tokens be a fitted column: its weight and each priced model's beside its clean measurement. */
export function unpricedItem({ pool: { platform: p, unpriced } }: View, { texts }: Env): Item {
  const { t, list } = texts,
    checks = BOTH.flatMap((q) => (unpriced[q] ? [[q, unpriced[q]] as const] : []));
  if (!CAPS[p].unpriced) return cannot("why_allpriced");
  if (!checks.length) return ok(muted(t("pu_nounp")));
  const rows = checks.flatMap(([q, c]) =>
    [
      UNPRICED_COL,
      ...Object.keys(c.fit)
        .filter((m) => m !== UNPRICED_COL)
        .sort(),
    ].map((m): Cell[] => {
      // the first row holds the verdict, also when the fit dropped the column
      const own = m === UNPRICED_COL,
        clean = c.clean[m],
        w = c.fit[m];
      return [q, own ? t("pu_col") : modelLabel(p, m), c.n, c.cond?.toFixed(2) ?? NONE, w ? band3(texts, w) : NONE, clean ? band3(texts, clean.row) + t("pu_n", { n: clean.n }) : NONE, own ? c.why.map((w) => checkText(texts, w)).join(t("sep")) || t("pu_ok") : ""];
    }),
  );
  const used = checks.some(([, c]) => !c.why.length);
  return ok(pooled("unp", `<h3>${t("h_pu")}</h3>${muted(t("pu_cap", { k: minIntervals(), c: COND_MAX, b: EST_BAND_MAX }))}${table(list.th_pu, rows, { cls: "punp" })}<p class="${used ? "ok" : "warn"} puv" data-used="${Number(used)}">${t(used ? "pu_used" : "pu_notused")}</p>`));
}

// ---- token types

const TOKEN_MIN = 0.05; // MTok a column needs
/** List price per token type; null = none, so no prediction. */
function unitPrices(p: Platform, model: string): Partial<Record<string, number>> | null {
  const price = isClaude(p) ? PRICE[model] : p === "codex" ? CODEX_PRICE[model]?.[0] : antigravityPrices(Date.now() / 1000)[model];
  if (!price) return null;
  const [input, output, cache_read] = price;
  return { input, output, cache_read, ...(isClaude(p) ? { cache_write_5m: input * CACHE_WRITE_5M_MULT, cache_write_1h: input * CACHE_WRITE_1H_MULT } : {}) };
}
/** One model's 5 h fit on its MTok per type. Prediction = its pooled weight x each type's price: a band holding it is no evidence of another quota weight. */
function tokenBlock(texts: Texts, { platform: p, fits, recs }: Pool, model: string, ivs: Interval[]): string {
  const { t, list } = texts,
    { res, rms, n, cond } = fit(ivs, { minDollars: TOKEN_MIN }),
    rows = Object.entries(res),
    found = rows.length > 0 && cond !== null && cond < COND_MAX && rows.every(([, w]) => w[1] > 0);
  const five = fits["5h"].fit.res[model]?.[0],
    unit = unitPrices(p, model),
    known = Boolean(five && unit && rows.every(([k]) => unit[k] !== undefined)),
    pred = (k: string): number => five! * unit![k]!,
    inside = (k: string, [, lo, hi]: Weight): boolean => lo <= pred(k) && pred(k) <= hi;
  const off = known ? rows.filter(([k, w]) => !inside(k, w)).map(([k]) => k) : [],
    tokens = TOKEN_TYPES.map((_, i) => sum(recs.filter((r) => r.fam === model).map((r) => r.tokens[i]!))),
    all = sum(tokens) || 1;
  const verdict = found
    ? t("tok_ok", { c: COND_MAX, rest: off.length ? t("tok_off", { ks: off.join(", ") }) : t("tok_in") })
    : t("tok_bad", {
        c: cond ? cond.toFixed(0) : "n/a",
        cm: COND_MAX,
        ks:
          rows
            .filter(([, w]) => w[1] <= 0)
            .map(([k]) => k)
            .join(", ") || t("tok_none"),
      });
  const name = esc(model),
    chart = found
      ? dotWhisker(
          texts,
          rows.map(([k, row]) => ({ name: k, cls: isClaude(p) ? `f-${name}` : "s1", row })),
          t("aria_tok", { fam: model }),
          "%/MTok",
        )
      : "";
  return (
    `<div class="tokm" data-fam="${name}" data-block="tok-${name}" data-scope="pooled" data-place="full"><h3>${modelLabel(p, model).html}</h3><p class="${found ? "ok" : "warn"}"><b>${found ? "&#10003;" : "&#9888;"}</b> ${esc(verdict)}</p>${chart}${muted(t("tok_raw") + (found ? "" : t("tok_raw_bad")))}` +
    table(
      list.th_tok,
      rows.map(([k, w]) => [k, ...w.map((v) => v.toFixed(3)), ...(known ? [pred(k).toFixed(3), t(inside(k, w) ? "yes" : "no")] : ["", ""])]),
    ) +
    muted(t("tok_foot", { n, rms: rms ?? 0, c: cond ?? 0 })) +
    muted(t("tok_mix")) +
    table(
      list.th_mix,
      TOKEN_TYPES.map((k, i) => [k, (tokens[i]! / 1e6).toFixed(1), share(tokens[i]! / all)]),
    ) +
    "</div>"
  );
}
/** A switch shows one model (the first) or all. */
export function tokensItem({ key, pool }: View, { texts }: Env): Item {
  const { t } = texts,
    { platform: p, tokens } = pool,
    models = Object.entries(tokens),
    id = `tk-${key.replace(/[^\p{L}\p{N}_]/gu, "-")}`,
    min = minIntervals();
  if (!models.length) return few("u_records");
  const body = models.map(([m, { ivs, n }], i) => {
    const attrs = `class="ptok" data-model="${esc(m)}" data-n="${n}" data-fit="${Number(n >= min)}" data-i="${i}"`;
    return n < min ? `<p ${attrs}>${modelLabel(p, m).html}${t("colon")}${t("pf_few", { n, k: min })}</p>` : `<div ${attrs}>${tokenBlock(texts, pool, m, ivs)}</div>`;
  });
  const pick = [["all", esc(t("tok_all"))], ...models.map(([m], i) => [String(i), modelLabel(p, m).html])].map(([k, label]) => `<input type="radio" name="${id}" id="${id}-${k}" class="qm-in" data-i="${k}"${k === "0" ? " checked" : ""}><label for="${id}-${k}">${label}</label>`);
  return ok(`${details(t("tok_open"), muted(t("tok_cap")), "reference")}<div class="tokpick">${pick.join("")}${body.join("")}</div>`);
}

// ---- the platform's own block

/** Fable's 7 d share: its multiplier against Opus, and both fits. */
function fableHtml(texts: Texts, { fits }: Pool): string {
  const { t } = texts,
    { direct, directFit, restFit } = fits.fable,
    n = direct.length,
    n7 = sum([...fits["7d"].by.values()].map((v) => v.length)),
    min = minIntervals(),
    few = n && n < min ? t("fable_insuf", { n, min }) : "";
  const a = directFit.res[FABLE],
    b = restFit.res["opus"],
    round = (w: Weight | undefined): Weight | undefined => w?.map((v) => Number(v.toFixed(3))) as Weight | undefined,
    m = fitRatio(round(a), round(b)); // the rule and precision of the page's other ratios
  const [pi, po, pcr] = PRICE[FABLE]!.map((v, i) => v / PRICE["opus"]![i]!) as [number, number, number],
    none = n ? t("fable_why_nofit", { band: EST_BAND_MAX }) : t("fable_none", { n7 });
  const head = m ? t("fable_head", { m: m[0], lo: m[1], hi: m[2], pi, po, pcr }) + few : t("fable_head_none", { why: none, pi, po, pcr }),
    cap = (text: string): string => `<p class="muted fable-cap" data-n="${n}" data-min="${min}">${text}</p>`;
  const items = [...(a ? [{ name: t("fable_dot"), cls: "f-fable", row: perPct(a) }] : []), ...FAMILIES.flatMap((f) => (restFit.res[f] ? [{ name: t("rem_dot", { fam: f }), cls: `f-${f}`, row: perPct(restFit.res[f]) }] : []))];
  const body = n ? cap(t("fable_cap_txt", { n, n7, t0: when(direct[0]![0]), t1: when(direct.at(-1)![1]) }) + few) + (items.length ? dotWhisker(texts, items, t("aria_fable"), "$/%") : muted(none)) : cap(none);
  return muted(esc(head), "fable-head") + pooled("fable", `<h3>${t("h_fable")}</h3>${body}`);
}
/** Claude: Fable's allowance; Antigravity: the quota group each model draws on. Called only where CAPS has it. */
export function extraItem({ pool }: View, { texts }: Env): Item {
  const { t, list } = texts,
    models = [...new Set(pool.recs.map((r) => r.fam))].sort();
  if (isClaude(pool.platform)) return ok(fableHtml(texts, pool));
  return models.length
    ? ok(
        pooled(
          "groups",
          `<h3>${t("h_groups")}</h3>${table(
            list.th_groups,
            models.map((m) => [modelLabel(pool.platform, m), quotaGroup(m)]),
            { cls: "groups" },
          )}`,
        ),
      )
    : few("u_records");
}

// ---- hours and what was left out

const PACIFIC = new Intl.DateTimeFormat("en-GB", { timeZone: "America/Los_Angeles", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
export function seriesItem(view: View, { texts: { t, list } }: Env): Item {
  const e = noPrice(view),
    hours = [...view.pool.hours["5h"].series].flatMap(([acct, hs]) => hs.map((h) => ({ acct, ...h }))).sort((a, b) => a.t - b.t || a.usd - b.usd);
  if (e) return e;
  if (!hours.length) return few("u_hours");
  const rows = hours.map(({ acct, t: at, usd, du }): Cell[] => [String(acct), when(at), PACIFIC.format(at * 1000), usd.toFixed(1), du, du >= 1 ? (usd / du).toFixed(2) : NONE]);
  return ok(pooled("hourly-series", table(list.th_series, rows, { summary: t("hourly_open", { n: rows.length }), lead: muted(t("hourly_cap", { m: MIN_DOLLARS })) })));
}

function excludedWhy(texts: Texts, { tag, window, flag, detail }: Excluded): string {
  const { t } = texts,
    pre = window === "5h" ? "" : t("r_7d");
  if (flag) {
    const why = { kind: flagName(texts, flag.kind), why: flagWhy(texts, flag) };
    return tag === "fit" ? t("r_fit", { nm: window, ...why }) + (EXCLUDE.includes(flag.kind) ? "" : t("r_kept")) : t("r_hourly", { pre, ...why });
  }
  return tag === "spend" ? t("r_spend", { m: MIN_DOLLARS }) : pre + (tag === "left" ? t("r_left") : tag === "nostep" ? t("r_nostep") : reasonText(texts, detail ?? ""));
}
/** None is content too: a table of 0 rows. */
export function excludedItem(view: View, { texts }: Env): Item {
  const { t, list } = texts,
    { excluded, accts } = view.pool,
    e = noPrice(view),
    pre = (acct: Acct): string => (accts.length > 1 ? t("acct_pre", { a: String(acct) }) : "");
  if (e) return e;
  const rows = [...excluded].sort((a, b) => a.t0 - b.t0).map((x): Cell[] => [when(x.t0), when(x.t1), x.usd?.toFixed(1) ?? "", x.du ?? "", pre(x.acct) + plain(excludedWhy(texts, x))]);
  return ok(pooled("excl-table", table(list.th_excl, rows, { cls: "excl", summary: t("excl_open", { n: rows.length }), lead: muted(t("excl_cap"), "excl") })));
}

// ---- machines

const STALE_IMPORT_S = 1800; // an import whose newest response is this far behind the newest reading lacks spend the fits need
export function machinesItem(
  {
    pool: {
      platform: p,
      rows,
      totals: { machine },
    },
  }: View,
  { texts: { t, list }, machines }: Env,
): Item {
  if (!CAPS[p].machines) return cannot("why_local_only");
  if (!rows.length) return few("u_readings");
  const all = sum([...machine.values()].map((m) => m.usd)) || 1,
    newest = rows.at(-1)!.t,
    stale: string[] = [];
  const out = [...new Set([...machines, ...[...machine.keys()].sort()])].map((name): Cell[] => {
    const { usd, n, last } = machine.get(name) ?? { usd: 0, n: 0, last: 0 },
      lag = last ? newest - last : null,
      old = name !== LOCAL && (lag === null || lag > STALE_IMPORT_S);
    if (old) stale.push(name);
    return [name === LOCAL ? t("machine_local") : t("machine_remote", { h: name }), usd.toFixed(2), share(usd / all), n, last ? when(last) : NONE, name === LOCAL ? "" : lag === null ? t("m_empty") : old ? t("m_stale", { h: lag / 3600 }) : t("m_fresh")];
  });
  const warning = stale.length ? `<p class="warn machines-stale"><b>&#9888;</b> ${t("m_warn", { hosts: esc(stale.join(", ")), m: STALE_IMPORT_S / 60 })}</p>` : "";
  return ok(warning + pooled("machines", table(list.th_machines, out, { cls: "machines" }) + muted(t("m_cap", { state: STATE_SHOWN }))));
}

// ---- methods

/** Every weight the estimates use and the period of the intervals behind them. */
function weightsText({ t }: Texts, ctx: WeightContext, fits: Pool["fits"]): string {
  const list = (rows: Record<string, Weight>): string =>
    Object.entries(rows)
      .map(([fam, w]) => t("qm_item", { fam, w: w[0], lo: w[1], hi: w[2], mark: faultOf(w) ? t("qm_not_used") : "" }))
      .join(t("lsep"));
  const parts = BOTH.flatMap((q) => [...(Object.keys(ctx[q].pool).length ? [t("qm_pool", { win: q, items: list(ctx[q].pool) })] : []), ...[...ctx[q].own].map(([ac, rows]) => t("qm_acct", { a: String(ac), win: q, items: list(rows) }))]);
  const windows = BOTH.map((q) => {
      const { ivs } = fits[q];
      return ivs.length ? t("qm_win", { win: q, n: ivs.length, t0: when(ivs[0]![0]), t1: when(ivs.at(-1)![1]) }) : t("qm_win_none", { win: q });
    }).join(t("sep")),
    r = ctx.ratio;
  return t("qm_head", { weights: parts.join(t("sep")) || t("qm_none"), ratio: r ? t("qm_ratio", { r: r[0], lo: r[1], hi: r[2] }) : t("qm_ratio_none"), windows, band: EST_BAND_MAX });
}
const SAMPLE_STEP = 10; // every nth reading is listed
export function methodsItem(tab: Tab, env: Env): Item {
  const { texts } = env,
    { t } = texts,
    num = (v: number | null | undefined): string => (v == null ? NONE : short(v));
  const parts = tab.views.map((view) => {
    const { rows, ctx, fits, fableShare, platform } = view.pool,
      window = rows.length ? t("m_window", { a: when(rows[0]!.t, "y"), b: when(rows.at(-1)!.t, "y") }) : t("no_samples"),
      sample = rows.filter((_, i) => i % SAMPLE_STEP === 0);
    const fable = isClaude(platform) ? `<li>${t("m_fable", { allow: FABLE_ALLOWANCE_PCT, xchk: t("xchk", { n: fableShare.n, bad: fableShare.off }) })}</li>` : "";
    return `${tab.all ? poolHead(env, view) : ""}${muted(esc(weightsText(texts, ctx, fits)), "qhead")}<ul>${fable}<li>${window}</li></ul>${table(
      [t("th_time"), "used5", "used7", t("th_fable7")],
      sample.map((r) => [when(r.t), num(r.used5), num(r.used7), num(r.fable7)]),
      { summary: t("samples_tbl", { n: sample.length }) },
    )}`;
  });
  const notes = (["m_round", "m_inv", "m_clients", "m_price", "m_jitter", "m_est", "m_range"] as const).map((k) => `<li>${t(k)}</li>`).join("");
  return ok(pooled("methods", details(t("methods_open"), `<ul>${notes}</ul>${parts.join("")}`, "reference")));
}

/** List prices per MTok; cache writes where the platform has them. */
export function pricesItem(tab: Tab, { texts: { t, list } }: Env): Item {
  const rows = [...new Set(tab.views.map((v) => v.pool.platform))].flatMap((p): Cell[][] =>
    p === "claude"
      ? Object.entries(PRICE).map(([m, v]) => [modelLabel(p, m), ...v, short(v[0] * CACHE_WRITE_5M_MULT), short(v[0] * CACHE_WRITE_1H_MULT)])
      : p === "codex"
        ? Object.entries(CODEX_PRICE).map(([m, [v]]) => [modelLabel(p, m), ...v, NONE, NONE])
        : Object.entries(antigravityPrices(Date.now() / 1000)).map(([m, v]) => [modelLabel(p, m), ...v]),
  );
  return ok(pooled("price-table", `<h3>${t("h_price")}</h3>${table(list.th_price, rows, { cls: "prices" })}`));
}
