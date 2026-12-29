import {
  kValue,
  windowRatios
} from "./chunk-ONS622AP.mjs";
import {
  CODEX_FREE,
  DEFAULT_PLATFORM,
  LOCAL,
  bucket,
  byPlan,
  fit,
  flag,
  huber,
  intervalsByAcct,
  latestWindowRows,
  loadMeters,
  loadSamples,
  loadUsage,
  logByPlatform,
  planKey,
  policies,
  spendBuckets,
  splitPriced,
  tokenBuckets
} from "./chunk-SJGHPX3U.mjs";
import {
  effective
} from "./chunk-NNQ42KBT.mjs";

// plugins/agent-pm-kit/lib/quota/level.ts
var WINDOW = 14;
var FAR_UP = 12;
var FAR_DOWN = 10;
var STEP = 1.25;
var CHANCE = 1e-4;
var MIN_PRED = 1;
var REGROW = 1.1;
var ROUNDS = 4;
var byNumber = (a, b) => a - b;
var quantile = (v, q) => [...v].sort(byNumber)[Math.min(v.length - 1, Math.floor(q * v.length))];
var levelOf = (pts) => huber(
  pts.map((p) => [p.pred]),
  pts.map((p) => p.du)
)[0];
function chanceOf(k, p) {
  let sum2 = 0;
  for (let i = 0, ways = 1; i <= WINDOW; ways = ways * (WINDOW - i) / (i + 1), i++) if (i >= k) sum2 += ways * p ** i * (1 - p) ** (WINDOW - i);
  return sum2;
}
function scaledCost(pts) {
  const s = pts.map((p) => [p.du / p.pred, p.pred]).sort((a, b) => a[0] - b[0]), half = s.reduce((a, x) => a + x[1], 0) / 2;
  let sum2 = 0;
  const m = s.find((x) => (sum2 += x[1]) >= half)?.[0] ?? 0;
  return pts.reduce((a, p) => a + Math.abs(p.du - m * p.pred), 0);
}
function addedOnTop(pts, level) {
  const rest = pts.map((p) => p.du - level * p.pred), c = quantile(rest, 0.5);
  return rest.reduce((a, r) => a + Math.abs(r - c), 0) <= scaledCost(pts);
}
function splitAt(pts, from, to, near) {
  const a = Math.max(from, near - 3 * WINDOW), b = Math.min(to, near + 3 * WINDOW);
  let best = Infinity, at = near;
  for (let s = Math.max(from + 1, near - WINDOW); s <= Math.min(to - WINDOW / 2, near + WINDOW); s++) {
    const cost = scaledCost(pts.slice(a, s)) + scaledCost(pts.slice(s, b));
    if (cost < best) {
      best = cost;
      at = s;
    }
  }
  return at;
}
function stretchStarts(pts) {
  const starts = [0];
  const low = (p, level2) => p.du * STEP < level2 * p.pred, high = (p, level2) => p.du > level2 * p.pred * STEP;
  let level = 0, fitted = 0;
  for (let end = 2 * WINDOW; end <= pts.length; end++) {
    const from = starts.at(-1), base = end - WINDOW - from, recent = pts.slice(end - WINDOW, end);
    if (base < WINDOW) continue;
    if (!fitted || base >= REGROW * fitted) {
      level = levelOf(pts.slice(from, end - WINDOW));
      fitted = base;
    }
    const beyond = (far, need) => {
      const n = recent.filter((p) => far(p, level)).length;
      return n >= need && chanceOf(n, (pts.slice(from, end - WINDOW).filter((p) => far(p, level)).length + 1) / (base + 2)) < CHANCE;
    };
    const drop = beyond(low, FAR_DOWN), rise = beyond(high, FAR_UP);
    if (!drop && (!rise || addedOnTop(recent, level))) continue;
    starts.push(splitAt(pts, from, end, end - WINDOW));
    fitted = 0;
  }
  for (let j = 1; j < starts.length; j++) starts[j] = splitAt(pts, starts[j - 1], starts[j + 1] ?? pts.length, starts[j]);
  return starts;
}
var pointsOf = (ivs, { res, flags }) => ivs.flatMap(([t, , x, du], i) => {
  const used = Object.entries(x).filter(([, usd]) => usd > 0);
  if (flags[i]?.kind === "other" || used.some(([k]) => !res[k])) return [];
  const pred = used.reduce((s, [k, usd]) => s + usd * res[k][0], 0);
  return pred >= MIN_PRED ? [{ t, pred, du }] : [];
});
var factorAt = (levels, t) => levels.findLast((l) => t >= l.from)?.factor ?? 1;
var thenPerNow = (levels, t) => levels.length ? factorAt(levels, t) / levels.at(-1).factor : 1;
var normalised = (ivs, levels) => ivs.map(([t0, t1, x, du]) => {
  const f = factorAt(levels, t0);
  return [t0, t1, f === 1 ? x : Object.fromEntries(Object.entries(x).map(([k, usd]) => [k, usd * f])), du];
});
var atNow = (ivs, levels) => {
  const now = levels.at(-1).factor;
  return normalised(
    ivs,
    levels.map((l) => ({ ...l, factor: l.factor / now }))
  );
};
var LEVEL_BOOTS = 20;
function levelsOf(ivs, fit2) {
  let levels = [{ from: -Infinity, factor: 1, n: ivs.length }];
  for (let round = 0; round < ROUNDS; round++) {
    const pts = pointsOf(ivs, fit2(normalised(ivs, levels))), starts = stretchStarts(pts);
    if (starts.length === 1) return [{ from: -Infinity, factor: 1, n: pts.length }];
    const parts = starts.map((s, j) => pts.slice(s, starts[j + 1])), main = levelOf(parts.reduce((a, b) => b.length > a.length ? b : a));
    const next = parts.map((part, j) => {
      const ratios = part.map((p) => p.du / (p.pred * main)), same = quantile(ratios, 0.25) <= 1 && quantile(ratios, 0.75) >= 1;
      return { from: j ? part[0].t : -Infinity, factor: same ? 1 : levelOf(part) / main, n: part.length };
    });
    const settled = next.length === levels.length && next.every((l, j) => l.from === levels[j].from && Math.abs(l.factor / levels[j].factor - 1) < 1e-3);
    levels = next;
    if (settled) break;
  }
  return levels;
}

// plugins/agent-pm-kit/lib/quota/pool.ts
var MIN_DOLLARS = 3;
var FREE_COL = "(free MTok)";
var WEIGHT_DP = 3;
var EST_BAND_MAX = 2;
var COND_MAX = 30;
var per = (f) => ({ "5h": f("5h"), "7d": f("7d") });
var sum = (v) => {
  let s = 0;
  for (const x of v) s += x;
  return s;
};
var dollars = (iv) => sum(Object.values(iv[2]));
var mtok = (r) => sum(r.tokens) / 1e6;
function group(items, key) {
  const out = /* @__PURE__ */ new Map();
  for (const x of items) {
    const k = key(x), mine = out.get(k);
    if (mine) mine.push(x);
    else out.set(k, [x]);
  }
  return out;
}
var termKind = (r) => r.usd === null ? "unpriced" : r.fam in CODEX_FREE ? "free" : "priced";
var priced = (recs) => recs.filter((r) => termKind(r) === "priced");
function spendGroups(recs, key) {
  const out = /* @__PURE__ */ new Map();
  for (const r of recs) {
    const k = key(r);
    if (k === null) continue;
    const g = out.get(k) ?? { n: 0, usd: 0, tok: 0, unpriced: 0, free: 0 }, tok = sum(r.tokens), kind = termKind(r);
    g.n++;
    g.tok += tok;
    g.usd += r.usd ?? 0;
    if (kind === "unpriced") g.unpriced += tok;
    if (kind === "free") g.free++;
    out.set(k, g);
  }
  return out;
}
function termsOf(recs) {
  const out = [];
  let term;
  for (const r of recs) {
    if (term?.fam !== r.fam || term.acct !== r.acct) {
      term = out.find((x) => x.fam === r.fam && x.acct === r.acct);
      if (!term) out.push(term = { acct: r.acct, fam: r.fam, amount: 0 });
    }
    term.amount += termKind(r) === "priced" ? r.quotaUsd : mtok(r);
  }
  return out;
}
var scaled = (ivs, acct, levels) => {
  const own = levels.get(acct);
  return own ? atNow(ivs, own) : [...ivs];
};
var pooledNow = (by, levels) => [...by].flatMap(([acct, ivs]) => scaled(ivs, acct, levels)).sort((a, b) => a[0] - b[0]);
function levelsIn({ platform, rows, recs, sessions }, window) {
  const mine = group(recs, (r) => r.acct), by = new Map([...intervalsByAcct(rows, localSpend(recs, sessions), { window }).by].map(([ac, ivs]) => [ac, splitPriced(ivs, mine.get(ac) ?? []).kept]));
  const find = (ivs) => levelsOf(ivs, (v) => fit(v, { boots: LEVEL_BOOTS }));
  if (platform === "antigravity") return new Map([...by].map(([ac, ivs]) => [ac, find(ivs)]));
  const plan = find(pooledNow(by, /* @__PURE__ */ new Map()));
  return new Map([...by.keys()].map((ac) => [ac, plan]));
}
var holding = (ivs, models) => Object.fromEntries(models.map((m) => [m, ivs.filter((iv) => (iv[2][m] ?? 0) > 0).length]));
var byStart = (a, b) => a.iv[0] - b.iv[0];
var localSpend = (recs, sessions) => spendBuckets(priced(recs).filter((r) => sessions.get(r.path).machine === LOCAL));
function poolFits(rows, recs, sessions, windows, rules, min, levels = /* @__PURE__ */ new Map()) {
  const paid = priced(recs), models = [...new Set(paid.map((r) => r.fam))].sort(), spend = localSpend(recs, sessions), mine = group(recs, (r) => r.acct), owners = new Set(rows.map((r) => r.acct ?? null)).size;
  const windowFits = (quota) => {
    const every = intervalsByAcct(rows, spend, { quota, window: windows[quota] }).by, by = new Map([...every].map(([ac, ivs2]) => [ac, splitPriced(ivs2, mine.get(ac) ?? [], rules[quota]).kept]).filter(([, ivs2]) => ivs2.length));
    const pooled = [...by].flatMap(([acct, ivs2]) => ivs2.map((iv) => ({ acct, iv }))).sort(byStart), ivs = pooled.map((x) => x.iv);
    const today = pooledNow(by, levels), own = [...by].filter(([, v]) => owners > 1 && v.length >= min).map(([ac, v]) => [ac, { fit: fit(scaled(v, ac, levels)), samples: holding(v, models) }]);
    return { all: sum([...every.values()].map((v) => v.length)), ivs, accts: pooled.map((x) => x.acct), by, samples: holding(ivs, models), fit: fit(today), own: new Map(own) };
  };
  return { ...per(windowFits), spend };
}
function poolHours(rows, recs, fits, rules, levels = /* @__PURE__ */ new Map()) {
  const excluded = [], mine = group(recs, (r) => r.acct);
  const out = (iv, tag, acct, window, f = null) => {
    excluded.push({ t0: iv[0], t1: iv[1], usd: dollars(iv), du: iv[3], tag, acct, window, flag: f, detail: null });
  };
  const hoursOf = (quota) => {
    const w = fits[quota], h = { series: /* @__PURE__ */ new Map(), flagged: /* @__PURE__ */ new Map(), n: 0, left: 0, marked: [] };
    for (const [i, f] of Object.entries(w.fit.flags)) {
      const iv = w.ivs[Number(i)], acct = w.accts[Number(i)];
      out(iv, "fit", acct, quota, f);
      h.marked.push({ t0: iv[0], t1: iv[1], flag: f, acct });
    }
    const { by, skipped } = intervalsByAcct(rows, fits.spend, { quota, clock: true });
    for (const [acct, every] of by) {
      const { kept, left } = splitPriced(every, mine.get(acct) ?? [], rules[quota]), today = scaled(kept, acct, levels), flags = flag(today, w.fit.res, w.fit.sigma);
      for (const iv of left) {
        out(iv, "left", acct, quota);
        if (dollars(iv) > MIN_DOLLARS) h.left++;
      }
      h.flagged.set(acct, Object.fromEntries(Object.entries(flags).map(([i, f]) => [kept[Number(i)][0], f.kind])));
      for (const [i, iv] of kept.entries()) {
        const f = flags[i], enough = dollars(iv) > MIN_DOLLARS;
        if (f) {
          out(iv, "hourly", acct, quota, f);
          if (!h.marked.some((m) => Math.abs(m.t1 - iv[1]) < 1800 && m.acct === acct)) h.marked.push({ t0: iv[0], t1: iv[1], flag: f, acct });
        } else if (!enough) {
          if (quota === "5h") out(iv, "spend", acct, quota);
        } else if (iv[3] < 1) out(iv, "nostep", acct, quota);
      }
      const series = kept.map((iv, i) => ({ t: iv[0], usd: dollars(iv), usdNow: dollars(today[i]), du: iv[3] })).filter((h2) => h2.usd > MIN_DOLLARS);
      h.series.set(acct, series);
      h.n += series.length;
    }
    excluded.push(...skipped.map(({ t0, t1, why, acct }) => ({ t0, t1, usd: null, du: null, tag: "skip", acct, window: quota, flag: null, detail: why })));
    return h;
  };
  return { excluded, hours: per(hoursOf) };
}
var shown = (row) => row.map((v) => Number(v.toFixed(WEIGHT_DP)));
var shownAll = (rows) => Object.fromEntries(Object.entries(rows).map(([m, row]) => [m, shown(row)]));
function faultOf(row) {
  const [w, lo, hi] = shown(row);
  return w <= 0 || lo <= 0 ? "zero" : hi > EST_BAND_MAX * lo ? "wide" : null;
}
var usable = (row) => row != null && faultOf(row) === null;
function refModel(recs) {
  const usd = [...group(priced(recs), (r) => r.fam)].map(([fam, rs]) => ({ fam, usd: sum(rs.map((r) => r.quotaUsd)) }));
  return usd.sort((a, b) => b.usd - a.usd || (a.fam < b.fam ? -1 : 1))[0]?.fam ?? null;
}
var fitRatio = (five, week) => usable(five) && usable(week) ? [five[0] / week[0], five[1] / week[2], five[2] / week[1]] : null;
function weightContext(fits, recs, k, free, min) {
  const of = per((q) => ({ pool: shownAll(fits[q].fit.res), own: new Map([...fits[q].own].map(([ac, x]) => [ac, shownAll(x.fit.res)])), samples: fits[q].samples, free: !free[q] || free[q].rule === "keep" ? [0, 0, 0] : free[q].w && shown(free[q].w) }));
  const ref = refModel(recs), a = of["5h"].pool[ref ?? ""], b = of["7d"].pool[ref ?? ""];
  return { ...of, ref, ratio: kValue(k) === null ? null : [1 / k.value, 1 / k.hi, 1 / k.lo], fitRatio: fitRatio(a, b), kinds: Object.fromEntries(recs.map((r) => [r.fam, termKind(r)])), min };
}
var banded = (key, row) => [key, row[1], row[2], faultOf(row)];
function resolve(ctx, quota, acct, model) {
  const kind = ctx.kinds[model] ?? "priced", c = ctx[quota], none = (...why2) => ({ row: null, basis: "none", why: why2 });
  if (kind === "unpriced") return none(["unp"]);
  if (kind === "free") return c.free === null ? none(["free"]) : c.free.every((v) => v === 0) || usable(c.free) ? { row: c.free, basis: "free", why: [] } : none(banded("free_band", c.free));
  const own = c.own.get(acct)?.[model], pooled = c.pool[model];
  if (usable(own)) return { row: own, basis: "own", why: [] };
  if (usable(pooled)) return { row: pooled, basis: own ? "fallback" : "pooled", why: [] };
  const why = [...own ? [banded("own_band", own)] : [], pooled ? banded("band", pooled) : ["nofit"]];
  if (quota === "5h") return none(...why);
  const five = ctx["5h"].pool[model], r = ctx.ratio;
  if (!usable(five)) return none(...why, ["no5h"]);
  if (!r) return none(...why, ["noratio"]);
  const row = [five[0] / r[0], five[1] / r[2], five[2] / r[1]];
  return usable(row) ? { row, basis: "derived", why: [] } : none(...why, banded("derived_band", row));
}
function estimate(ctx, quota, terms) {
  const details = terms.map((t) => {
    const r = resolve(ctx, quota, t.acct, t.fam);
    return { ...t, ...r, value: r.row && t.amount * r.row[0] };
  });
  return { value: details.some((d) => d.value === null) ? null : sum(details.map((d) => d.value)), details, bases: [...new Set(details.map((d) => d.basis))].sort() };
}
var withColumn = (recs, kind, column) => bucket(recs, (r) => {
  const k = termKind(r);
  return k === "priced" ? [[r.fam, r.quotaUsd]] : k === kind ? [[column, mtok(r)]] : [];
});
function freeCheck(rows, recs, quota, window, levels = /* @__PURE__ */ new Map()) {
  if (!recs.some((r) => termKind(r) === "free")) return null;
  const ivs = pooledNow(intervalsByAcct(rows, withColumn(recs, "free", FREE_COL), { quota, window }).by, levels), { res, rms, n, cond } = fit(ivs), w = res[FREE_COL] ?? null;
  return { n: ivs.length, used: n, cond, rms, w, rule: w && w[1] <= 0 && w[2] >= 0 ? "keep" : "exclude" };
}
function tokenIntervals(rows, recs, window, rule, levels = /* @__PURE__ */ new Map()) {
  const paid = recs.some((r) => r.usd !== null), mine = group(recs, (r) => r.acct), models = [...new Set((paid ? priced(recs) : recs).map((r) => r.fam))].sort();
  return Object.fromEntries(
    models.map((m) => {
      const ivs = [...intervalsByAcct(rows, tokenBuckets(recs, m), { window }).by].flatMap(([ac, v]) => scaled(paid ? splitPriced(v, mine.get(ac) ?? [], rule).kept : v, ac, levels)).sort((a, b) => a[0] - b[0]);
      return [m, { ivs, n: ivs.filter((iv) => dollars(iv) > 0).length }];
    })
  );
}
var POOL_DEFAULTS = { since: null, windows: { "5h": 1800, "7d": 3600 }, levels: true };
function poolOf(source, { windows, levels: byLevel }) {
  const { rows, recs, sessions } = source, min = effective("delegation-orchestrator")["fit.min_intervals"], ks = windowRatios(rows), levels = byLevel ? levelsIn(source, windows["5h"]) : /* @__PURE__ */ new Map();
  const free = per((q) => freeCheck(rows, recs, q, windows[q], levels)), rules = per((q) => free[q]?.rule ?? "exclude"), fits = poolFits(rows, recs, sessions, windows, rules, min, levels), ctx = weightContext(fits, recs, ks.pooled, free, min);
  return {
    ...source,
    levels,
    accts: [...new Set(rows.map((r) => r.acct ?? null))],
    free,
    fits,
    ctx,
    ...poolHours(rows, recs, fits, rules, levels),
    tokens: tokenIntervals(rows, recs, windows["5h"], rules["5h"], levels)
  };
}
async function loadRun(opts) {
  const pol = policies(), log = logByPlatform(), startOf = (rows) => opts.since ?? (rows.find((r) => r.used5 != null) ?? rows[0]).t;
  const plans = [...byPlan(loadSamples(0, DEFAULT_PLATFORM, log), pol)].map(([plan, rows]) => ({ plan, since: startOf(rows), rows })).filter((p) => p.rows.at(-1).t >= p.since);
  const usage = plans.length ? await loadUsage(Math.min(...plans.map((p) => p.since))) : null, pools = [];
  const recsOf = group(usage?.recs ?? [], (r) => planKey(pol, r.acct));
  for (const { plan, since, rows } of plans) pools.push(poolOf({ platform: DEFAULT_PLATFORM, plan, since, rows: latestWindowRows(rows.filter((r) => r.t >= since)), recs: (recsOf.get(plan) ?? []).filter((r) => r.t >= since), sessions: usage.sessions }, opts));
  for (const platform of ["codex", "antigravity"]) {
    const since = opts.since ?? 0, { recs, sessions } = await loadUsage(since, platform), allRows = loadMeters(since, platform, log);
    if (platform === "codex" && allRows.some((r) => r.plan)) {
      for (const [plan, rows] of byPlan(allRows, pol)) pools.push(poolOf({ platform, plan, since, rows: latestWindowRows(rows), recs, sessions }, opts));
    } else pools.push(poolOf({ platform, plan: platform, since, rows: latestWindowRows(allRows), recs, sessions }, opts));
  }
  return pools;
}

export {
  thenPerNow,
  atNow,
  LEVEL_BOOTS,
  levelsOf,
  MIN_DOLLARS,
  COND_MAX,
  group,
  spendGroups,
  termsOf,
  faultOf,
  refModel,
  fitRatio,
  estimate,
  POOL_DEFAULTS,
  loadRun
};
//# sourceMappingURL=chunk-HREEI4CC.mjs.map
