import {
  HARNESS,
  NO_RUN,
  accountRow,
  costOf,
  fuseLog
} from "./chunk-A2RWQFUF.mjs";
import {
  EFFORTS,
  cellStr,
  costTable,
  group,
  logitTable,
  mean
} from "./chunk-7BD7PJFE.mjs";
import {
  HARNESSES,
  KINDS,
  currentAttempts,
  harnessOf,
  modelKey,
  vendor
} from "./chunk-X4QKC55J.mjs";
import {
  Refusal
} from "./chunk-CPVQB5ZM.mjs";
import {
  offeredFamily,
  pctOf
} from "./chunk-6V7HAGVA.mjs";
import {
  quotaGroup
} from "./chunk-2TJH4FP6.mjs";

// plugins/agent-pm-kit/lib/routing/pick.ts
var N0_PRIOR = 3;
var N0_WALL = 1;
var P_REF = 0.9;
var OLD_DONE_PASS = 12 / 14;
var TRY_MAX_RESULTS = 5;
var TRY_MAX_SHARE = 0.8;
var OWN_MIN_N = 3;
var NOT_EVALUATED = "not open: not evaluated";
var LEVELS = EFFORTS.filter((e) => e !== "default");
var sum = (v) => v.reduce((a, b) => a + b, 0);
var by = (key) => (a, b) => {
  const p = key(a), q = key(b), i = p.findIndex((v, j) => v !== q[j]);
  return i < 0 ? 0 : p[i] < q[i] ? -1 : 1;
};
var first = (v, key) => [...v].sort(by(key))[0];
var near = (a, b) => Math.abs(a - b) <= Math.max(1e-9 * Math.max(Math.abs(a), Math.abs(b)), 1e-12);
var NO_BENCH = { kind_proxy: {}, tabs: /* @__PURE__ */ new Map(), scores: /* @__PURE__ */ new Map(), costs: /* @__PURE__ */ new Map() };
function keyed(cells) {
  const named = [...cells].map(({ cell: [m, e, h], v }) => ({ cell: [modelKey(m), e, h], v }));
  return new Map(
    [
      ...group(
        named,
        (x) => cellStr(x.cell),
        (x) => x
      )
    ].map(([k, list]) => [k, { cell: list[0].cell, v: mean(list.map((x) => x.v)) }])
  );
}
function benchView(doc) {
  if (!doc) return NO_BENCH;
  const per = (f) => new Map(doc.sources.map((s) => [s.id, keyed(f(s.id))]));
  return { kind_proxy: doc.kind_proxy, tabs: per((id) => logitTable(doc, id).values()), scores: per((id) => doc.rows.filter((r) => r.source === id).map((r) => ({ cell: [r.model, r.effort, r.harness], v: r.score }))), costs: costTable(doc) };
}
function lookup(table, [m, e, h]) {
  const own = table?.get(cellStr([m, e, h])) ?? table?.get(cellStr([m, e, "any"]));
  if (own) return { v: own.v, exact: true };
  const all = [...table?.values() ?? []].filter((x) => x.cell[0] === m), at = all.filter((x) => x.cell[1] === e), hit = at.length ? at : all;
  return hit.length ? { v: mean(hit.map((x) => x.v)), exact: false } : null;
}
function prior(bench, kind, cell) {
  const proxy = bench.kind_proxy[kind], fallback = proxy?.fallback ?? [];
  if (!proxy?.sources.some((s) => bench.tabs.get(s.id)?.size)) return { z: 0, from: "none" };
  const mix = (list) => {
    const hits = list.flatMap((s) => {
      const hit = lookup(bench.tabs.get(s.id), cell);
      return hit ? [{ ...s, ...hit }] : [];
    });
    return hits.length ? { z: sum(hits.map((x) => x.weight * x.v)) / sum(hits.map((x) => x.weight)), ids: hits.map((x) => x.id).join("+"), exact: hits.every((x) => x.exact) } : null;
  };
  const board = mix(proxy.sources), other = board ? null : mix(fallback);
  if (board) return { z: board.z, from: board.ids + (board.exact ? "" : "~") };
  if (other) return { z: other.z, from: `fallback:${other.ids}` };
  const low = [...proxy.sources, ...fallback].flatMap((s) => [...bench.tabs.get(s.id)?.values() ?? []]).filter((x) => vendor(x.cell[0]) === vendor(cell[0])).map((x) => x.v);
  return low.length ? { z: Math.min(...low), from: "unscored" } : { z: 0, from: "none" };
}
function ownResults(rows) {
  const out = /* @__PURE__ */ new Map();
  for (const a of currentAttempts(rows)) {
    if (!a.dispatch || !(a.outcome === "done" || a.outcome === "fail" && a.cause === "model")) continue;
    const cell = [modelKey(a.candidate.model), a.candidate.effort, a.candidate.harness], kind = a.dispatch.kind, key = `${cellStr(cell)} ${kind}`, o = out.get(key) ?? { cell, kind, pass: 0, fail: 0 }, y = a.outcome === "fail" ? 0 : a.first ? 1 : OLD_DONE_PASS;
    out.set(key, { ...o, pass: o.pass + y, fail: o.fail + 1 - y });
  }
  return [...out.values()];
}
function ladderOf(text) {
  const rungs = text.split("/").map((r) => r.split(/\s+/).filter(Boolean)), flat = rungs.flat();
  if (!flat.length || rungs.some((r) => !r.length) || new Set(flat).size !== flat.length || flat.some((k) => !KINDS.includes(k))) throw new Refusal(`route.ladder '${text}': rungs 'kind kind / kind', each of ${KINDS.join(", ")} in one rung at most`);
  return rungs;
}
function parseFallback(text) {
  const m = /^(\S+)\s+(\S+?)(?:@(\S+))?$/.exec(text.trim());
  if (!m) throw new Refusal(`route.fallback '${text}': want 'model effort[@harness]'`);
  const key = modelKey(m[1]), harness = m[3] ?? harnessOf(key, "");
  if (!HARNESSES.includes(harness)) throw new Refusal(`route.fallback '${text}': harness '${harness}' not one of ${HARNESSES.join(", ")}`);
  return [key, m[2], harness];
}
function offered(key, offer) {
  if (!offer) return true;
  const ids = offer.ids[offeredFamily(key) ?? ""];
  return ids?.length ? modelKey(ids[0]) === key : !offer.listed.includes(harnessOf(key));
}
var trustOf = (cfg) => new Map(Object.entries(cfg["route.trust"]).map(([m, cap]) => [modelKey(m), cap]));
var wallKey = (cell, kind) => `${cellStr(cell)} ${kind}`;
function buildTable({ kind, cfg, own = [], bench, fits, done = [], offer = null, extraCells = [], trials = {}, walls = { prior: null, own: /* @__PURE__ */ new Map() } }) {
  const bar = cfg["route.bar"], rungs = ladderOf(cfg["route.ladder"]), at = rungs.findIndex((r) => r.includes(kind)), rung = at < 0 ? null : at, fallback = parseFallback(cfg["route.fallback"][kind]), trust = trustOf(cfg), level = (e) => LEVELS.indexOf(e);
  const labels = new Map(Object.values(offer?.ids ?? {}).flatMap((ids) => ids.length ? [[modelKey(ids[0]), ids[0]]] : []));
  for (const m of Object.keys(cfg["route.trust"])) if (offered(modelKey(m), offer) && !labels.has(modelKey(m))) labels.set(modelKey(m), m);
  const allowed = (model) => {
    const cap = level(trust.get(model) ?? "");
    return cap < 0 ? LEVELS : LEVELS.slice(0, cap + 1);
  };
  const cells = /* @__PURE__ */ new Map();
  for (const [model, label] of labels)
    for (const effort of allowed(model)) {
      const cell = [model, effort, harnessOf(model)];
      cells.set(cellStr(cell), { cell, label, hidden: null });
    }
  for (const [model, effort, harness] of [...extraCells, fallback]) {
    const key = modelKey(model), cell = [key, effort, harness];
    if (!cells.has(cellStr(cell))) cells.set(cellStr(cell), { cell, label: model, hidden: !labels.has(key) ? NOT_EVALUATED : !allowed(key).includes(effort) && level(trust.get(key) ?? "") >= 0 ? "not open: over effort cap" : "not open: effort not offered" });
  }
  const cost = costOf(fits, bench.costs, done), zFallback = prior(bench, kind, fallback).z, results = new Map(own.map((o) => [wallKey(o.cell, o.kind), o]));
  const all = [...cells.values()].map(({ cell, label, hidden }) => {
    const [model, effort, harness] = cell, { pass, fail } = results.get(wallKey(cell, kind)) ?? { pass: 0, fail: 0 }, { z, from } = prior(bench, kind, cell), cap = trust.get(model) ?? null;
    const scores = [...bench.scores].flatMap(([source, t]) => {
      const hit = lookup(t, cell);
      return hit ? [{ source, ...hit }] : [];
    });
    const p0 = 1 / (1 + Math.exp(-(Math.log(P_REF / (1 - P_REF)) + z - zFallback))), own_results = Math.round(pass + fail), { usd, usd_src, own_n, benchmark_usd } = cost(kind, model, effort), logs = walls.own.get(wallKey(cell, kind)) ?? [];
    const times = (w) => usd === null || w == null ? null : pctOf(usd, w);
    const costs = Object.fromEntries(
      Object.entries(fits.plans).map(([plan, models]) => {
        const w = models?.[model], band = w?.w7_band;
        return [plan, { usd, usd_src, pct5h: times(w?.w5), pct7d: times(w?.w7), band7: band && usd !== null ? [pctOf(usd, band[0]), pctOf(usd, band[1])] : null, benchmark_usd, own_n }];
      })
    );
    const wall_min = walls.prior === null ? null : fuseLog(walls.prior, N0_WALL, logs);
    return {
      cell,
      model: label,
      effort,
      harness,
      visible: hidden === null,
      trusted: level(cap ?? "") >= 0,
      trust_cap: cap,
      off: cap === "off",
      P: own_results ? (N0_PRIOR * p0 + pass) / (N0_PRIOR + pass + fail) : p0,
      pass_weight: pass,
      fail_weight: fail,
      prior: from,
      source_scores: Object.fromEntries(scores.map((s) => [s.source, s.v])),
      effort_measured: own_results > 0 || scores.some((s) => s.exact),
      own_results,
      model_own_results: 0,
      own_cost_n: own_n,
      benchmark_usd,
      usd,
      usd_src,
      costs,
      wall_min,
      wall_n: logs.length,
      wall_src: wall_min === null ? null : logs.length ? `both ${logs.length}` : "prior",
      trial_state: trials[model] ?? null,
      trial_blocked: false,
      state: hidden ?? "",
      open: false,
      try_path: false
    };
  });
  for (const [model, rows] of group(
    all,
    (r) => r.cell[0],
    (r) => r
  )) {
    const visible = rows.filter((r) => r.visible), tried = visible.filter((r) => r.own_results > 0), mine = own.filter((o) => o.cell[0] === model), lower = rung ? mine.filter((o) => rungs[rung - 1].includes(o.kind)) : [];
    const pass = sum(lower.map((o) => o.pass)), total = sum(lower.map((o) => o.pass + o.fail)), climbed = total > 0 && total >= cfg["route.climb_n"] && pass / total >= bar, may = rung === 0 || climbed;
    const opened = new Set(tried.map((r) => r.cell)), lowest = (v) => {
      const r = first(v, (x) => [level(x.effort)]);
      if (r) opened.add(r.cell);
    };
    if (rung !== null && (tried.length || may)) {
      const passing = tried.filter((r) => r.P >= bar), untried = visible.filter((r) => r.own_results === 0 && r.benchmark_usd !== null);
      if (tried.length && !passing.length) lowest(untried.filter((r) => level(r.effort) > Math.max(...tried.map((x) => level(x.effort)))));
      else lowest(untried.filter((r) => r.prior !== "none" && r.prior !== "unscored" && r.P >= bar && level(r.effort) < Math.min(LEVELS.length, ...passing.map((x) => level(x.effort)))));
    }
    for (const r of rows) {
      Object.assign(r, { try_path: may, model_own_results: sum(mine.filter((o) => o.kind === kind).map((o) => o.pass + o.fail)) });
      if (!r.visible) continue;
      const trial = trialClosed(r, kind);
      r.trial_blocked = trial !== null && trial !== NOT_EVALUATED;
      r.state = trial ?? (r.off ? "not open: off" : !r.trusted ? "not trusted" : rung === null && !r.own_results ? "not open: kind has no rung" : rung && !tried.length && !climbed ? "not open: climb not met" : !opened.has(r.cell) ? "not open: effort not opened" : r.P < bar ? "not open: below route.bar" : "open");
      r.open = r.state === "open";
    }
  }
  return { kind, bar, fallback, rung, plans: Object.keys(fits.plans), rows: all.filter((r) => r.visible).sort(by((r) => [r.harness, r.model, level(r.effort)])), by_cell: new Map(all.map((r) => [cellStr(r.cell), r])) };
}
function trialClosed({ trial_state: t, effort }, kind) {
  if (t?.state === "ended") return "not open: trial ended";
  if (!t?.parts) return null;
  const parts = t.parts.filter((p) => p === kind || p === `${kind}:${effort}`);
  return !parts.length ? `not open: trial on ${t.parts.join(", ")} only` : parts.every((p) => t.closed_parts?.includes(p)) ? `not open: trial part ${parts.join(", ")} closed` : NOT_EVALUATED;
}
var sourceLabel = (source) => ["terminal", "frontiercode", "steering", "eci"].find((n) => source.toLowerCase().split("-").includes(n)) ?? source;
var g4 = (v) => {
  const e = Math.floor(Math.log10(Math.abs(v) || 1));
  return e < -4 || e > 3 ? v.toExponential(3).replace(/\.?0+e/, "e").replace(/e([+-])(\d)$/, "e$10$2") : String(Number(v.toPrecision(4)));
};
function tryFor(table, picked) {
  const chosen = picked?.cell && table.by_cell.get(cellStr(picked.cell)), plan = picked?.plan ?? null;
  if (!chosen) return null;
  const share = (r) => plan !== null ? r.costs[plan]?.pct7d ?? null : r.benchmark_usd ?? r.usd, base = share(chosen), options = [];
  for (const r of table.rows) {
    const t = r.trial_state;
    if (r === chosen || r.off || !r.try_path || r.model_own_results >= TRY_MAX_RESULTS || t?.state === "running" || t?.state === "ended" || t?.skip_try || r.own_results && r.P < table.bar) continue;
    if ((r.usd === null || !r.effort_measured) && r.effort !== LEVELS[0]) continue;
    for (const source of Object.keys(r.source_scores).filter((s) => s in chosen.source_scores).sort()) {
      const score = r.source_scores[source], other = chosen.source_scores[source], cost = share(r);
      if (r.usd === null ? score <= other : base === null || cost === null || cost > base * TRY_MAX_SHARE || score < other) continue;
      const why = r.state === "open" ? "" : ` (${r.state === "not trusted" ? "not trusted: ask the manager" : r.state})`;
      options.push({
        cell: r.cell,
        source,
        score,
        saving: r.usd === null ? 0 : base - cost,
        line: `TRY ${cellStr(r.cell)} instead of ${cellStr(chosen.cell)}: ${sourceLabel(source)} ${g4(score)} vs ${g4(other)}, ${r.usd === null ? "cost unknown" : `${cost.toFixed(2)} vs ${base.toFixed(2)} %7d`}, own results ${r.own_results} vs ${chosen.own_results}${why}`
      });
    }
  }
  return first(options, (o) => [-o.saving, -o.score]) ?? null;
}
var accountRuns = (a, cell) => a.harness === cell[2] && (a.harness !== HARNESS.antigravity || a.acct === quotaGroup(vendor(cell[0])));
function fallbackFor(harness, table, cfg, offer) {
  const ended = new Set(table.rows.filter((r) => r.trial_state?.state === "ended").map((r) => r.cell[0])), usable = (c, cap) => LEVELS.includes(cap) && LEVELS.indexOf(c[1]) <= LEVELS.indexOf(cap) && c[2] === harness && offered(c[0], offer) && !ended.has(c[0]) && !table.rows.some((r) => r.trial_blocked && cellStr(r.cell) === cellStr(c));
  const trust = trustOf(cfg), fb = table.fallback;
  if (usable(fb, trust.get(fb[0]) ?? "")) return fb;
  const fbIdx = LEVELS.indexOf(fb[1]);
  for (const [m, cap] of Object.entries(cfg["route.trust"])) {
    const capIdx = LEVELS.indexOf(cap);
    if (capIdx < 0) continue;
    const model = modelKey(m), cells = LEVELS.slice(0, capIdx + 1).map((e) => [model, e, harnessOf(model)]).filter((c) => usable(c, cap));
    if (!cells.length) continue;
    const maxIdx = fbIdx < 0 ? capIdx : Math.min(fbIdx, capIdx);
    const below = cells.filter((c) => LEVELS.indexOf(c[1]) <= maxIdx);
    return below.length ? below.at(-1) : cells[0];
  }
  return null;
}
var unfitted = (c, has5 = true) => c.pct7d === null || has5 && c.pct5h === null;
function place(a, r, rankable, run, spread) {
  const c = r.costs[a.plan] ?? { usd: r.usd, usd_src: r.usd_src, pct5h: null, pct7d: null, band7: null, benchmark_usd: r.benchmark_usd, own_n: r.own_cost_n }, { own_n, ...cost } = c;
  const task = { ...cost, cell: r.cell, P: r.P, pass_weight: r.pass_weight, fail_weight: r.fail_weight, prior: r.prior, uncosted: rankable(c) };
  return { ...accountRow(a, run, spread, task), wall_min: r.wall_min, wall_n: r.wall_n };
}
var byRoom = (r) => -(r.room ?? -1e9);
function pick({ kind, cfg, table, spread, accounts, running, providers = null, offer = null }) {
  const mine = accounts.filter((a) => !providers || providers.includes(a.harness)), good = table.rows.filter((r) => r.open), surplus = /* @__PURE__ */ new Map(), fb = table.fallback;
  const result = { kind, bar: table.bar, fallback: fb };
  if (!mine.length) {
    const u = unknownQuota(table, cfg, offer, providers);
    return { ...result, ...u, quota_unknown: true, surplus: null, try: tryFor(table, u.pick && { cell: u.pick.cell, plan: null }) };
  }
  const evaluate = (a, r, rankable) => place(a, r, rankable, running.get(a.acct) ?? NO_RUN, spread);
  const rows = mine.map((a) => {
    const cells = good.filter((r) => accountRuns(a, r.cell));
    if (!cells.length) {
      const r = accountRow(a, running.get(a.acct) ?? NO_RUN, spread);
      return { ...r, c7: null, c5: null, c5_p80: null, fit5: null, closed: r.closed || "no open cell", wall_min: null, wall_n: 0 };
    }
    const cheapest = (r) => [r.closed !== "", byRoom(r), r.uncosted ? r.benchmark_usd ?? Infinity : Infinity];
    const all = cells.map((r) => evaluate(a, r, (c) => c.usd === null && c.benchmark_usd !== null)).sort(by(cheapest)), low = all[0];
    if (low.closed || !low.surplus || low.bind5) return low;
    const timed = all.filter((r) => !r.closed && r.wall_min !== null), measured = timed.filter((r) => r.wall_n >= OWN_MIN_N), estimated = timed.filter((r) => r.wall_n < OWN_MIN_N), costKnown = (r) => r.uncosted ? r.benchmark_usd !== null : r.c7 !== null, compareCheap = by(cheapest), surviving = estimated.filter(
      (estimate2) => !measured.some((cell) => {
        if (cell.P === null || estimate2.P === null || !costKnown(cell) || !costKnown(estimate2)) return false;
        const cost = compareCheap(cell, estimate2);
        return cell.P >= estimate2.P && cost <= 0 && (cell.P > estimate2.P || cost < 0);
      })
    ), estimate = first(surviving, cheapest), fast = first([...measured, ...estimate ? [estimate] : []], (r) => [r.wall_min, ...cheapest(r)]);
    surplus.set(a.acct, { basis: !fast ? "no timed cell" : fast.wall_n >= OWN_MIN_N ? "wall" : "prior", wall_min: fast?.wall_min ?? null, wall_n: fast?.wall_n ?? 0, cheapest_cell: low.cell, cheapest_wall_min: low.wall_min, cheapest_wall_n: low.wall_n, pace_added7: a.pace_added7 ?? null });
    return fast ?? low;
  });
  const best = (v) => first(
    v.filter((r) => !r.closed),
    (r) => [!r.first, byRoom(r)]
  ) ?? null;
  let chosen = best(rows);
  const fallback_used = !chosen;
  chosen ??= best(
    mine.flatMap((a) => {
      const cell = fallbackFor(a.harness, table, cfg, offer), r = cell && accountRuns(a, cell) ? table.by_cell.get(cellStr(cell)) : void 0;
      return r ? [{ ...evaluate(a, r, unfitted), uncosted: r.usd === null, replaces: cellStr(r.cell) === cellStr(fb) ? null : cellStr(fb) }] : [];
    })
  );
  return { ...result, pick: chosen, fallback_used: fallback_used && chosen !== null, accounts: rows.sort(by((r) => [r.closed !== "", !r.first, byRoom(r)])), quota_unknown: false, surplus: !fallback_used && surplus.get(chosen.acct) || null, try: tryFor(table, chosen) };
}
function unknownQuota(table, cfg, offer, providers) {
  const usable = table.rows.filter((r) => !r.trial_blocked && (!providers || providers.includes(r.harness)));
  const cheapest = (v) => {
    const low2 = Math.min(...v.map((r) => r.benchmark_usd));
    return v.filter((r) => near(r.benchmark_usd, low2));
  };
  const found = [
    ...group(
      usable,
      (r) => r.harness,
      (r) => r
    )
  ].map(([harness, rows]) => {
    const cell = fallbackFor(harness, table, cfg, offer), text = cell && cellStr(cell), isFallback = (r) => cellStr(r.cell) === text, priced2 = rows.filter((r) => r.open && r.benchmark_usd !== null), level = (r) => LEVELS.indexOf(r.effort);
    const row = priced2.length ? first(cheapest(priced2), (r) => [!isFallback(r), level(r), r.model]) : text && table.by_cell.get(text) || first(rows, (r) => [!r.open, -r.P, level(r)]);
    const { usd, usd_src, benchmark_usd, wall_min, wall_n, P, pass_weight, fail_weight, prior: from } = row;
    const out = { cell: row.cell, P, pass_weight, fail_weight, prior: from, usd, usd_src, benchmark_usd, uncosted: usd === null, wall_min, wall_n, harness, acct: "quota-unknown", budget: "quota-unknown", name: `${harness} quota unknown`, quota_unknown: true, closed: "" };
    return { row, out, priced: priced2.length > 0, fallback: isFallback(row) };
  });
  const priced = found.filter((x) => x.priced), low = cheapest(priced.map((x) => x.row)), pool = priced.length ? priced.filter((x) => low.includes(x.row)) : found, chosen = pool.find((x) => x.out.harness === table.fallback[2]) ?? pool[0];
  return { accounts: found.map((x) => x.out), pick: chosen?.out ?? null, fallback_used: chosen?.fallback ?? false };
}

export {
  OWN_MIN_N,
  LEVELS,
  benchView,
  ownResults,
  wallKey,
  buildTable,
  g4,
  accountRuns,
  unfitted,
  place,
  pick
};
//# sourceMappingURL=chunk-YBQYJY6M.mjs.map
