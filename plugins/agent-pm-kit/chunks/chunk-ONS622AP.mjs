import {
  QUOTAS,
  WINDOW_S,
  lastSpan,
  pctOf,
  refilled,
  sameSeries,
  sameSpan,
  sameWindow,
  windowS
} from "./chunk-SJGHPX3U.mjs";

// plugins/agent-pm-kit/lib/quota/meter.ts
var MIN_RATE_SPAN_S = 600;
var RATE_S = { "5h": 3600, "7d": 86400 };
var WINDOW_RATIO_MIN_D5 = 20;
var METER_ERR = 0.5;
var METER_BASE = 0.5;
var EST_ERR = { claude: 0.25, codex: 0.45, antigravity: 0 };
var H5 = WINDOW_S["5h"] / 3600;
var max0 = (v) => Math.max(0, v);
var num = (v) => typeof v === "number";
function upperBound(v, x) {
  let lo = 0, hi = v.length;
  while (lo < hi) {
    const m = lo + hi >> 1;
    if (v[m] <= x) lo = m + 1;
    else hi = m;
  }
  return lo;
}
function burnOf(recs, w5) {
  const out = { ts: [], pct: [0], bad: [0] };
  for (const r of [...recs].sort((a, b) => a.t - b.t)) {
    const w = w5[r.fam], $ = r.quotaUsd, known = $ === 0 || $ !== null && w !== void 0;
    out.ts.push(r.t);
    out.pct.push(out.pct.at(-1) + (known && $ ? pctOf($, w) : 0));
    out.bad.push(out.bad.at(-1) + (known ? 0 : 1));
  }
  return out;
}
function crossing(own, n, quota) {
  const { used, reset } = QUOTAS[quota], last = own[n - 1], value = last[used], end = last[reset] ?? null;
  let first = last;
  for (let i = n - 1; i >= 0; i--) {
    const r = own[i], v = r[used];
    if (!sameWindow(r[reset], end) || !sameSeries(r, last)) break;
    if (v < value || i + 1 < n && refilled(r, own[i + 1], quota)) return 0.5 * (r.t + first.t);
    if (v === value) first = r;
  }
  return value === 0 && end !== null ? end - windowS(last, quota) : null;
}
function crossings(own, quota) {
  const { used, reset } = QUOTAS[quota];
  let at = 0, known = null;
  return (n) => {
    const r = own[n - 1], prev = own[n - 2];
    if (!(at === n - 1 && prev && prev[used] === r[used] && (prev[reset] ?? null) === (r[reset] ?? null) && sameSeries(prev, r) && !refilled(prev, r, quota))) known = crossing(own, n, quota);
    at = n;
    return known;
  };
}
function estimate(own, n, crossed, burn, k, err, t, quota, since) {
  const v = own[n - 1][QUOTAS[quota].used];
  if (err === 0) return [v, 0];
  if (v >= 100) return [100, METER_ERR];
  if (!burn || !k || k <= 0) return [v, METER_ERR];
  const from = crossed(n);
  if (from === null || since !== null && from < since) return [v, METER_ERR];
  const a = upperBound(burn.ts, from), b = Math.max(a, upperBound(burn.ts, t));
  if (burn.bad[b] > burn.bad[a]) return [v, METER_ERR];
  return [Math.min((v === 0 ? 0 : v - METER_BASE) + k * (burn.pct[b] - burn.pct[a]), v + 0.5), err];
}
var weighed = (spend, w5, acct) => spend && w5 && Object.keys(w5).length ? burnOf(
  spend.filter((r) => acct === null || r.acct === acct),
  w5
) : null;
function liveUsed(rows, spend, w5, k, err, t, { quota = "5h", since = null } = {}) {
  const own = rows.filter((r) => r.t <= t && r[QUOTAS[quota].used] != null);
  return own.length ? estimate(own, own.length, crossings(own, quota), weighed(spend, w5, own.at(-1).acct ?? null), quota === "7d" ? k : 1, err, t, quota, since) : null;
}
var byAcct = (items) => {
  const out = /* @__PURE__ */ new Map();
  for (const x of items) {
    const mine = out.get(x.acct ?? null);
    if (mine) mine.push(x);
    else out.set(x.acct ?? null, [x]);
  }
  return out;
};
function liveRows(rows, spend, w5Of, kOf, platform, now, since = null) {
  const err = EST_ERR[platform], mine = byAcct(spend ?? []), out = [];
  for (const [acct, unsorted] of byAcct(rows)) {
    const own = [...unsorted].sort((a, b) => a.t - b.t), burn = weighed(spend && (mine.get(acct) ?? []), w5Of(acct), null), k = kOf(acct);
    const read = { "5h": own.filter((r2) => r2.used5 != null), "7d": own.filter((r2) => r2.used7 != null) }, at = { "5h": 0, "7d": 0 }, crossed = { "5h": crossings(read["5h"], "5h"), "7d": crossings(read["7d"], "7d") };
    const est = (quota, n, t) => estimate(read[quota], n, crossed[quota], burn, quota === "7d" ? k : 1, err, t, quota, since);
    const fill = (r2, t, n52, n72) => {
      if (n52) {
        r2.meter5 = read["5h"][n52 - 1].used5;
        [r2.used5, r2.err5] = est("5h", n52, t);
      }
      if (n72) {
        r2.meter7 = read["7d"][n72 - 1].used7;
        [r2.used7, r2.err7] = est("7d", n72, t);
      }
    };
    let past = null, n5 = 0, n7 = 0;
    for (const r2 of own) {
      const live = { ...r2 };
      if (r2.used5 != null) at["5h"]++;
      if (r2.used7 != null) at["7d"]++;
      fill(live, r2.t, r2.used5 != null ? at["5h"] : 0, r2.used7 != null ? at["7d"] : 0);
      if (r2.t <= now) {
        past = r2;
        n5 = at["5h"];
        n7 = at["7d"];
      }
      out.push(live);
    }
    if (!past || past.t >= now) continue;
    const r = { t: now, read_t: past.t, platform, acct, used5: null, reset5: null, used7: null, reset: null, ...past.no5h ? { no5h: true } : {}, ...past.win7 != null ? { win7: past.win7 } : {}, ...past.plan != null ? { plan: past.plan } : {} };
    const use5 = !past.no5h && n5 > 0 && sameSeries(read["5h"][n5 - 1], past) ? n5 : 0, use7 = n7 > 0 && sameSeries(read["7d"][n7 - 1], past) ? n7 : 0;
    fill(r, now, use5, use7);
    if (use5) r.reset5 = read["5h"][use5 - 1].reset5 ?? null;
    if (use7) {
      const last = read["7d"][use7 - 1];
      r.reset = last.reset ?? null;
      if (last.scoped != null) r.scoped = last.scoped;
    }
    out.push(r);
  }
  return out.sort((a, b) => a.t - b.t);
}
function forecast(rows, acct, quota, rateS = RATE_S[quota]) {
  const { used, reset } = QUOTAS[quota], errOf = (r) => (quota === "5h" ? r.err5 : r.err7) ?? null;
  const own = rows.filter((r) => (r.acct ?? null) === acct && r[used] != null), last = own.at(-1);
  if (!last) return null;
  const span = lastSpan(own, quota), base = span.findLast((r) => r.t <= last.t - rateS) ?? span[0], u = last[used], u0 = base[used], end = last[reset] ?? null;
  const f = { acct, quota, used: u, t: last.t, reset: end, t0: base.t, u0, err: errOf(last), err0: errOf(base), rate: null, out: null, at_reset: null };
  if (u >= 100) return { ...f, status: "full" };
  if (last.t - base.t < MIN_RATE_SPAN_S) return { ...f, status: "short" };
  const perS = (u - u0) / (last.t - base.t), rate = Math.max(0, perS * 3600);
  if (perS <= 0) return { ...f, rate, status: "idle", at_reset: u };
  const out = last.t + (100 - u) / perS;
  return end !== null && out >= end ? { ...f, rate, out, status: "lasts", at_reset: Math.min(100, u + perS * (end - last.t)) } : { ...f, rate, out, status: "out" };
}
var kValue = (k) => k && (k.n ?? 0) > 0 && num(k.value) && k.value > 0 ? k.value : null;
function quantile(v, p) {
  const x = p * (v.length - 1), i = Math.min(Math.floor(x), v.length - 1);
  return v[i] + (x - i) * ((v[i + 1] ?? v[i]) - v[i]);
}
function ratioOf(d) {
  if (!d.length) return null;
  const ks = d.map(([d5, d7]) => d7 / d5).sort((a, b) => a - b);
  return { value: d.reduce((s, x) => s + x[1], 0) / d.reduce((s, x) => s + x[0], 0), lo: quantile(ks, 0.1), hi: quantile(ks, 0.9), n: d.length };
}
function windowRatios(rows) {
  const by = /* @__PURE__ */ new Map(), all = [];
  for (const [acct, unsorted] of byAcct(rows.filter((r) => r.used5 != null && r.used7 != null && r.reset5 != null))) {
    const spans = [];
    for (const r of [...unsorted].sort((a, b) => a.t - b.t)) {
      const span = spans.at(-1);
      if (span && sameSpan(r, span.at(-1), "5h") && sameSpan(r, span.at(-1), "7d")) span.push(r);
      else spans.push([r]);
    }
    const d = spans.map((s) => [s.at(-1).used5 - s[0].used5, s.at(-1).used7 - s[0].used7]).filter(([d5, d7]) => d5 >= WINDOW_RATIO_MIN_D5 && d7 >= 0), k = ratioOf(d);
    if (k) by.set(acct, k);
    all.push(...d);
  }
  return { by, pooled: ratioOf(all) };
}
function windowsAt(r7, r5, resetAt, now) {
  const win7_s = windowS(r7, "7d"), has5 = !r7.no5h, r5Same = has5 && r5 && sameSeries(r7, r5) ? r5 : void 0, reset = resetAt !== null && resetAt > now ? resetAt : r7.reset ?? null, end5 = r5Same?.reset5 ?? null, open7 = reset !== null && reset > now, open5 = has5 && end5 !== null && end5 > now;
  return { reset, open7, open5, has5, win7_s, used7: open7 ? r7.used7 : 0, h7: (open7 ? Math.max(reset - now, 1) : win7_s) / 3600, used5: open5 ? r5Same.used5 : 0, h5: open5 ? (end5 - now) / 3600 : 0 };
}
var added7 = (k, w, rate) => k * ((w.h5 > 0 ? Math.min(max0(100 - w.used5), max0(rate) * Math.min(w.h5, w.h7)) : 0) + max0(w.h7 - w.h5) / H5 * Math.min(100, H5 * max0(rate)));
function fullAt7(k, w, rate, now) {
  const end = now + w.h7 * 3600, before = (t) => t < end ? t : null;
  let need = (100 - w.used7) / k;
  if (need <= 0) return before(now);
  if (rate <= 0) return null;
  let start = now;
  if (w.h5 > 0) {
    const h = Math.min(w.h5, w.h7), got = Math.min(max0(100 - w.used5), rate * h);
    if (need <= got) return before(now + need / rate * 3600);
    need -= got;
    start += h * 3600;
    if (h < w.h5) return null;
  }
  for (; start < end; start += H5 * 3600) {
    const got = Math.min(100, rate * Math.min(H5, (end - start) / 3600));
    if (need <= got) return before(start + need / rate * 3600);
    need -= got;
  }
  return null;
}
function projection(w, fc5, k, r7, now, canSurplus) {
  const left7 = max0(100 - w.used7);
  if (w.has5 === false) {
    const out2 = { k: null, k_n: 0, r5: null, r5_hi: null, target7: left7 / w.h7, cap7: null, clamp7: null, pace_added7: null, at_reset7: null, full_at7: null, now7: null, surplus: false, bind5: false };
    if (r7 === null) return out2;
    const rate2 = max0(r7), added2 = rate2 * w.h7, end = now + w.h7 * 3600, full = left7 <= 0 ? now < end ? now : null : rate2 > 0 && now + left7 / rate2 * 3600 < end ? now + left7 / rate2 * 3600 : null;
    Object.assign(out2, { pace_added7: added2, at_reset7: Math.min(100, w.used7 + added2), full_at7: full, now7: rate2, surplus: canSurplus && w.used7 < 100 && added2 < left7 });
    return out2;
  }
  const kv = kValue(k), r5 = fc5?.rate ?? null;
  const hours = fc5 ? (fc5.t - fc5.t0) / 3600 : 0, r5_hi = r5 === null ? null : hours > 0 ? r5 + ((fc5.err ?? METER_ERR) + (fc5.err0 ?? METER_ERR)) / hours : r5;
  const out = { k: kv, k_n: k?.n ?? 0, r5, r5_hi, target7: left7 / w.h7, cap7: null, clamp7: null, pace_added7: null, at_reset7: null, full_at7: null, now7: null, surplus: false, bind5: w.h5 > 0 && (w.used5 >= 100 || r5 !== null && r5 * w.h5 >= 100 - w.used5) };
  if (kv === null) return out;
  out.cap7 = kv * ((w.h5 > 0 ? max0(100 - w.used5) : 0) + 100 * max0(w.h7 - w.h5) / H5);
  const deliverable = Math.min(left7, out.cap7);
  out.clamp7 = deliverable / w.h7;
  const r24 = r7 === null ? null : r7 / kv, rates = [r5, r24].filter(num);
  if (!rates.length) return out;
  const rate = max0(Math.max(...rates)), added = added7(kv, w, rate);
  Object.assign(out, { pace_added7: added, at_reset7: Math.min(100, w.used7 + added), full_at7: fullAt7(kv, w, rate, now), now7: added / w.h7 });
  out.surplus = canSurplus && w.used7 < 100 && w.used5 < 100 && [r5_hi, r24].filter(num).every((r) => added7(k.hi ?? kv, w, r) < deliverable);
  return out;
}

export {
  RATE_S,
  METER_ERR,
  EST_ERR,
  liveUsed,
  byAcct,
  liveRows,
  forecast,
  kValue,
  windowRatios,
  windowsAt,
  projection
};
//# sourceMappingURL=chunk-ONS622AP.mjs.map
