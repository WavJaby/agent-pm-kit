import {
  KINDS,
  harnessOf,
  modelKey
} from "./chunk-X4QKC55J.mjs";
import {
  isObj,
  parseJson
} from "./chunk-6V7HAGVA.mjs";
import {
  PLUGIN_ROOT
} from "./chunk-5IZVCS4I.mjs";
import {
  stateRoot
} from "./chunk-2PWBDHSI.mjs";

// plugins/agent-pm-kit/lib/routing/bench.ts
import fs from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
var SHIPPED = path.join(PLUGIN_ROOT, "skills", "delegation-orchestrator", "data", "benchmarks.json");
var EFFORTS = ["low", "medium", "high", "xhigh", "max", "default"];
var HARNESSES = ["any", "claude-code", "codex", "antigravity"];
var QUALITY = ["good", "fair", "poor", "none"];
var CI_LEVELS = ["95", "unstated"];
var SHIPPABLE = ["CC-BY-4.0"];
var STALE_DAYS = 60;
var FORBIDDEN = /artificial|vals\.ai|\bvals\b/i;
var SHIPPED_FORBIDDEN = /terminal-?bench|tbench/i;
var P_CLIP = 0.01;
var MAP_MIN = 3;
var SCALES = ["percent", "linear", "map"];
var TOP = ["v", "sources", "kind_proxy", "unscored", "rows", "anchor", "cost", "task_cost"];
var LOCAL = ["v", "sources", "rows", "cost", "optional", "task_cost"];
var SOURCE = ["id", "url", "subset", "licence", "attribution", "fetched", "source_date", "unit", "ci_level", "scaffold", "scale"];
var DATES = ["fetched", "source_date"];
var ANCHOR = ["high", "low", "logit_gap", "basis"];
var ROW = ["model", "effort", "harness", "source", "source_name", "score", "ci", "licence"];
var PROXY = ["quality", "sources", "fallback"];
var COST = ["licence", "attribution", "fetched", "source_date", "basis", "table"];
var COST_ROW = ["model", "effort", "cost_p50_usd"];
var TASK_COST = ["model", "effort", "harness", "source", "usd", "per"];
var TASK_COST_PER = ["task", "trial"];
var BenchError = class extends Error {
};
var BENCHLM_LICENCE = "CC-BY-NC-4.0";
var BENCHLM_ATTRIBUTION = "Data from BenchLM.ai (https://benchlm.ai); CC BY-NC 4.0, non-commercial use only, commercial use needs a BenchLM license";
var overlay = (id) => ({ quality: "poor", sources: [{ id, weight: 1 }], fallback: [{ id: "epoch-eci", weight: 1 }] });
var OPTIONAL = {
  benchlm: {
    sources: [
      {
        id: "benchlm-frontiercode-2",
        url: "https://benchlm.ai/data/models.json",
        subset: "frontierCode2 (models.json) + model pages, Scores by reasoning effort",
        licence: BENCHLM_LICENCE,
        attribution: `${BENCHLM_ATTRIBUTION}; FrontierCode 2.0 run by Cognition`,
        fetched: null,
        source_date: null,
        unit: "percent of tasks solved, higher is better",
        ci_level: "unstated",
        scaffold: "vendor CLI per effort row (Claude Code / Codex / Antigravity CLI); models.json value: unstated",
        scale: { type: "percent" }
      },
      {
        id: "benchlm-terminal-bench-4-1",
        url: "https://benchlm.ai/data/models.json",
        subset: "terminalBench41 (models.json) + model pages, Scores by reasoning effort",
        licence: BENCHLM_LICENCE,
        attribution: `${BENCHLM_ATTRIBUTION}; Terminal-Bench 4.1 run by tbench.ai`,
        fetched: null,
        source_date: null,
        unit: "percent of tasks passed, higher is better",
        ci_level: "unstated",
        scaffold: "Terminal-Bench harness; agent per effort row (e.g. Codex); models.json value: unstated",
        scale: { type: "percent" }
      }
    ],
    kind_proxy: { bounded: overlay("benchlm-frontiercode-2"), unknown: overlay("benchlm-terminal-bench-4-1"), test: overlay("benchlm-terminal-bench-4-1") }
  }
};
var localPath = (state = stateRoot()) => path.join(state, "routing", "benchmarks.local.json");
function readDoc(file) {
  const doc = parseJson(fs.readFileSync(file, "utf8"));
  if (!isObj(doc)) throw new BenchError("not a JSON object");
  return doc;
}
var isDate = (v) => typeof v === "string" && /^\d{4}-\d\d-\d\d$/.test(v) && !Number.isNaN(Date.parse(v)) && new Date(v).toISOString().startsWith(v);
var isNum = (v) => typeof v === "number" && Number.isFinite(v);
var text = (v) => typeof v === "string" && v !== "";
var show = (v) => typeof v === "string" ? `'${v}'` : JSON.stringify(v) ?? "none";
var sum = (v) => v.reduce((a, b) => a + b, 0);
var mean = (v) => sum(v) / v.length;
function group(items, key, value) {
  const out = /* @__PURE__ */ new Map();
  for (const x of items) {
    const k = key(x), v = out.get(k);
    if (v) v.push(value(x));
    else out.set(k, [value(x)]);
  }
  return out;
}
var keyErrs = (o, allowed, where) => [
  ...Object.keys(o).filter((k) => !allowed.includes(k)).sort().map((k) => `${where}: unknown key ${show(k)}`),
  ...allowed.filter((k) => !(k in o)).map((k) => `${where}: missing ${show(k)}`)
];
var topErrs = (doc, allowed) => Object.keys(doc).filter((k) => !allowed.includes(k)).sort().map((k) => `unknown top-level key ${show(k)}`);
var decl = (s) => Object.fromEntries(Object.entries(s).filter(([k]) => !DATES.includes(k)));
function listErrs(list, at, allowed, key, check) {
  const errs = [], seen = /* @__PURE__ */ new Set();
  list.forEach((r, i) => {
    const w = `${at}[${i}]`, bad = (why) => void errs.push(`${w}: ${why}`);
    if (!isObj(r)) return bad("not an object");
    errs.push(...keyErrs(r, allowed, w));
    if (!text(r.model)) bad("model empty");
    if (!EFFORTS.includes(r.effort)) bad(`effort ${show(r.effort)} not in ${EFFORTS.join(", ")}`);
    if (allowed.includes("harness") && !HARNESSES.includes(r.harness)) bad(`harness ${show(r.harness)} not in ${HARNESSES.join(", ")}`);
    check(r, bad);
    const id = JSON.stringify(key.map((k) => r[k] ?? null));
    if (seen.has(id)) bad(`duplicate ${key.map((k) => show(r[k])).join(" ")}`);
    seen.add(id);
  });
  return errs;
}
function problems(doc, shipped) {
  if (!isObj(doc)) return ["not a JSON object"];
  const errs = topErrs(doc, TOP), { sources, rows, kind_proxy, unscored, anchor } = doc;
  if (doc.v !== 1) errs.push("v must be 1");
  if (!(Array.isArray(sources) && Array.isArray(rows) && isObj(kind_proxy) && isObj(unscored))) return [...errs, "sources and rows must be lists; kind_proxy and unscored objects"];
  if (anchor != null || shipped) {
    if (!isObj(anchor)) errs.push("anchor: missing or not an object");
    else {
      errs.push(...keyErrs(anchor, ANCHOR, "anchor"));
      if (!(text(anchor.high) && typeof anchor.low === "string" && anchor.high !== anchor.low)) errs.push("anchor: high and low must be two model ids");
      if (!(isNum(anchor.logit_gap) && anchor.logit_gap > 0)) errs.push("anchor: logit_gap must be a number > 0");
      if (!text(anchor.basis)) errs.push("anchor: basis empty");
    }
  }
  const ids = /* @__PURE__ */ new Map();
  sources.forEach((s, i) => {
    const w = `sources[${i}]`, bad = (why) => void errs.push(`${w}: ${why}`);
    if (!isObj(s)) return bad("not an object");
    errs.push(...keyErrs(s, SOURCE, w));
    if (!(typeof s.id === "string" && /^[a-z0-9][a-z0-9-]*$/.test(s.id))) bad(`bad id ${show(s.id)}`);
    else if (ids.has(s.id)) bad(`duplicate id ${s.id}`);
    else ids.set(s.id, s);
    for (const k of ["url", "subset", "licence", "attribution", "unit", "scaffold"]) if (!text(s[k])) bad(`${k} empty`);
    for (const k of DATES) {
      if (shipped && s[k] != null) bad(`${k} must be null in the shipped file (the download sets it)`);
      else if (!shipped && !isDate(s[k])) bad(`${k} not YYYY-MM-DD: ${show(s[k])}`);
    }
    const sc = s.scale;
    if (!(isObj(sc) && SCALES.includes(sc.type) && isDeepStrictEqual(Object.keys(sc).sort(), sc.type === "map" ? ["onto", "type"] : ["type"]))) bad(`scale ${show(sc)} not {type: percent | linear} or {type: map, onto: source id}`);
    if (!CI_LEVELS.includes(s.ci_level)) bad(`ci_level ${show(s.ci_level)} not in ${CI_LEVELS.join(", ")}`);
    if (shipped && !SHIPPABLE.includes(s.licence)) bad(`licence ${show(s.licence)} not shippable`);
    const all = ["id", "url", "subset", "attribution"].map((k) => String(s[k] ?? "")).join(" ");
    if (FORBIDDEN.test(all) || shipped && SHIPPED_FORBIDDEN.test(all)) bad("forbidden source (AA / Vals never; Terminal-Bench never shipped)");
  });
  if (shipped && rows.length) errs.push("rows: none shipped (setup step 7 downloads them to <state>/routing/benchmarks.local.json)");
  errs.push(
    ...listErrs(rows, "rows", ROW, ["model", "effort", "harness", "source"], (r, bad) => {
      if (!ids.has(r.source)) bad(`source ${show(r.source)} not in sources`);
      if (!text(r.source_name)) bad("source_name empty");
      if (!isNum(r.score)) bad("score not a finite number");
      if (r.ci != null && !(Array.isArray(r.ci) && r.ci.length === 2 && r.ci.every(isNum) && r.ci[0] <= r.ci[1])) bad("ci must be null or [lo, hi] with lo <= hi");
      if (!text(r.licence)) bad("licence missing");
      else if (ids.has(r.source) && r.licence !== ids.get(r.source).licence) bad(`licence ${show(r.licence)} differs from source ${r.source}`);
      if (shipped && !SHIPPABLE.includes(r.licence)) bad(`licence ${show(r.licence)} not shippable`);
    })
  );
  errs.push(
    ...Object.keys(kind_proxy).filter((k) => !KINDS.includes(k)).map((k) => `kind_proxy: unknown kind ${show(k)}`)
  );
  if (shipped) errs.push(...KINDS.filter((k) => !(k in kind_proxy)).map((k) => `kind_proxy: missing kind ${show(k)}`));
  for (const [k, p] of Object.entries(kind_proxy)) {
    const w = `kind_proxy.${k}`;
    if (!isObj(p)) {
      errs.push(`${w}: not an object`);
      continue;
    }
    errs.push(...keyErrs(p, PROXY, w));
    if (!QUALITY.includes(p.quality)) errs.push(`${w}: quality ${show(p.quality)} not in ${QUALITY.join(", ")}`);
    for (const part of ["sources", "fallback"]) {
      const list = p[part];
      if (!Array.isArray(list)) {
        errs.push(`${w}: ${part} not a list`);
        continue;
      }
      for (const x of list) if (!(isObj(x) && ids.has(x.id) && isNum(x.weight) && x.weight > 0)) errs.push(`${w}: ${part} entry ${show(x)} needs a known source id and weight > 0`);
      const weights = list.map((x) => isObj(x) ? x.weight : null);
      if (list.length && weights.every(isNum) && Math.abs(sum(weights) - 1) > 1e-9) errs.push(`${w}: ${part} weights sum to ${Number(sum(weights).toPrecision(6))}, not 1`);
    }
    if (p.quality === "none" && (p.sources?.length || p.fallback?.length)) errs.push(`${w}: quality none takes no sources or fallback`);
    if (p.quality != null && p.quality !== "none" && !p.sources?.length) errs.push(`${w}: quality ${p.quality} needs sources`);
  }
  if (!errs.length && anchor != null) {
    for (const sid of ids.keys())
      try {
        logitTable(doc, sid);
      } catch (e) {
        if (!(e instanceof BenchError)) throw e;
        errs.push(`sources ${sid}: ${e.message}`);
      }
  }
  for (const [m, reason] of Object.entries(unscored)) {
    if (!text(reason)) errs.push(`unscored.${m}: reason empty`);
    if (rows.some((r) => isObj(r) && r.model === m)) errs.push(`unscored.${m}: model also has rows`);
  }
  if ("cost" in doc) errs.push(...shipped ? ["cost: not shipped (the download writes it)"] : costErrs(doc.cost));
  return errs;
}
function costErrs(c) {
  if (!isObj(c)) return ["cost: not an object"];
  const errs = keyErrs(c, COST, "cost");
  for (const k of ["licence", "attribution", "basis"]) if (!text(c[k])) errs.push(`cost: ${k} empty`);
  for (const k of DATES) if (!isDate(c[k])) errs.push(`cost: ${k} not YYYY-MM-DD: ${show(c[k])}`);
  if (!Array.isArray(c.table)) return [...errs, "cost: table not a list"];
  return [
    ...errs,
    ...listErrs(c.table, "cost.table", COST_ROW, ["model", "effort"], (r, bad) => {
      if (!(isNum(r.cost_p50_usd) && r.cost_p50_usd > 0)) bad("cost_p50_usd must be a number > 0");
    })
  ];
}
function localProblems(local, base) {
  const errs = [...topErrs(local, LOCAL), ...["v", "sources", "rows"].filter((k) => !(k in local)).map((k) => `missing ${show(k)}`)], { sources, rows, optional = [] } = local;
  if (local.v !== 1) errs.push("v must be 1");
  if (!(Array.isArray(sources) && Array.isArray(rows))) return [...errs, "sources and rows must be lists"];
  if (!isFamilies(optional)) return [...errs, `optional: must be a list of distinct families from ${Object.keys(OPTIONAL).join(", ")}`];
  const declared = new Map([...base.sources, ...optional.flatMap((f) => OPTIONAL[f].sources)].map((s) => [s.id, decl(s)]));
  for (const f of optional) for (const k of Object.keys(OPTIONAL[f].kind_proxy)) if (base.kind_proxy[k]?.quality !== "none") errs.push(`optional ${f}: kind_proxy.${k} would override a shipped proxy (overlays fill quality-none kinds only)`);
  sources.forEach((s, i) => {
    if (!(isObj(s) && declared.has(s.id))) errs.push(`sources[${i}]: not declared in data/benchmarks.json or an opted-in optional family`);
    else if (!isDeepStrictEqual(decl(s), declared.get(s.id))) errs.push(`sources[${i}] ${s.id}: declaration differs from its declaration (refresh)`);
  });
  if ("task_cost" in local) {
    const ids = new Set(sources.filter(isObj).map((s) => s.id));
    errs.push(
      ...Array.isArray(local.task_cost) ? listErrs(local.task_cost, "task_cost", TASK_COST, ["model", "effort", "harness", "source"], (r, bad) => {
        if (!ids.has(r.source)) bad(`source ${show(r.source)} not in the download's sources`);
        if (!(isNum(r.usd) && r.usd > 0)) bad("usd must be a number > 0");
        if (!TASK_COST_PER.includes(r.per)) bad(`per ${show(r.per)} not in ${TASK_COST_PER.join(", ")}`);
      }) : ["task_cost: not a list"]
    );
  }
  return errs.length ? errs : problems(merge(base, local), false);
}
var isFamilies = (v) => Array.isArray(v) && v.every((f) => typeof f === "string" && Object.hasOwn(OPTIONAL, f)) && new Set(v).size === v.length;
function merge(base, local) {
  const families = (local.optional ?? []).map((f) => OPTIONAL[f]), dated = new Map(local.sources.map((s) => [s.id, s]));
  return {
    v: 1,
    sources: [...base.sources, ...families.flatMap((f) => f.sources)].map((s) => ({ ...dated.get(s.id) ?? s })),
    kind_proxy: Object.assign({}, base.kind_proxy, ...families.map((f) => f.kind_proxy)),
    unscored: { ...base.unscored },
    rows: [...base.rows, ...local.rows],
    anchor: { ...base.anchor },
    ...local.cost && { cost: { ...local.cost } },
    ...local.task_cost && { task_cost: local.task_cost.map((r) => ({ ...r })) }
  };
}
function shippedDoc(file = SHIPPED) {
  const base = readDoc(file), errs = problems(base, true);
  if (errs.length) throw new BenchError(`shipped benchmarks.json invalid: ${errs.join("; ")}`);
  return base;
}
function load(state = stateRoot()) {
  const base = shippedDoc(), file = localPath(state);
  if (!fs.existsSync(file)) return { doc: base, local: null };
  const local = readDoc(file), errs = localProblems(local, base);
  if (errs.length) throw new BenchError(errs.map((e) => `local: ${e}`).join("; "));
  return { doc: merge(base, local), local: file };
}
var cellStr = (c) => c.join(" ");
var pctLogit = (score) => {
  const p = Math.min(Math.max(score / 100, P_CLIP), 1 - P_CLIP);
  return Math.log(p / (1 - p));
};
var byModel = (t) => new Map(
  [
    ...group(
      t.values(),
      (x) => x.cell[0],
      (x) => x.v
    )
  ].map(([m, v]) => [m, mean(v)])
);
function logitTable(doc, sid) {
  const { scale } = doc.sources.find((s) => s.id === sid), { high, low, logit_gap } = doc.anchor, rows = doc.rows.filter((r) => r.source === sid);
  if (!rows.length) return /* @__PURE__ */ new Map();
  const table = (f) => new Map(
    rows.map((r) => {
      const cell = [r.model, r.effort, r.harness];
      return [cellStr(cell), { cell, v: f(r.score) }];
    })
  );
  const means = new Map(
    [
      ...group(
        rows,
        (r) => r.model,
        (r) => r.score
      )
    ].map(([m, v]) => [m, mean(v)])
  ), hi = means.get(high), lo = means.get(low);
  if (scale.type === "percent") {
    const raw = table(pctLogit), of = byModel(raw), zero = hi !== void 0 && lo !== void 0 ? (of.get(high) + of.get(low)) / 2 : mean([...raw.values()].map((x) => x.v));
    return new Map([...raw].map(([k, x]) => [k, { ...x, v: x.v - zero }]));
  }
  if (scale.type === "linear") {
    if (hi === void 0 || lo === void 0) throw new BenchError(`scale linear needs rows for both anchors ${high} and ${low}`);
    if (hi <= lo) throw new BenchError(`scale linear: anchor ${high} scores ${hi} <= ${low} ${lo}`);
    const k = logit_gap / (hi - lo), mid = (hi + lo) / 2;
    return table((score) => k * (score - mid));
  }
  const onto = doc.sources.find((s) => s.id === scale.onto);
  if (!onto || onto.id === sid || onto.scale.type === "map") throw new BenchError(`scale map onto ${show(scale.onto)}: needs another source with scale percent or linear`);
  const target = byModel(logitTable(doc, onto.id)), common = [...means.keys()].filter((m) => target.has(m)).sort();
  if (common.length < MAP_MIN) throw new BenchError(`scale map onto ${onto.id}: ${common.length} common models, needs >= ${MAP_MIN}`);
  const xs = common.map((m) => means.get(m)), ys = common.map((m) => target.get(m)), mx = mean(xs), my = mean(ys), sxx = sum(xs.map((x) => (x - mx) ** 2));
  if (sxx === 0) throw new BenchError(`scale map onto ${onto.id}: common models all score the same`);
  const b = sum(xs.map((x, i) => (x - mx) * (ys[i] - my))) / sxx;
  return table((score) => my + b * (score - mx));
}
function stale(doc, today, days = STALE_DAYS) {
  return doc.sources.flatMap((s) => {
    const age = s.fetched ? (Date.parse(today) - Date.parse(s.fetched)) / 864e5 : 0;
    return age > days ? [`source ${s.id}: fetched ${s.fetched}, ${age} d ago (> ${days} d): refresh`] : [];
  });
}
var cellKey = (model, effort) => `${model} ${effort}`;
function costTable(doc) {
  const rows = (v) => Array.isArray(v) ? v.filter((r) => isObj(r) && typeof r.model === "string") : [], key = (r) => cellKey(modelKey(r.model), r.effort), median = (values) => {
    const sorted = [...values].sort((a, b) => a - b), middle = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
  };
  const out = /* @__PURE__ */ new Map(), arena = /* @__PURE__ */ new Map();
  for (const [k, list] of group(rows(doc?.task_cost), key, (r) => r)) {
    const basis = list.some((r) => r.per === "task") ? "task" : "trial";
    out.set(k, { usd: mean(list.filter((r) => r.per === basis).map((r) => r.usd)), basis });
  }
  for (const r of rows(isObj(doc?.cost) ? doc.cost.table : null)) {
    const k = key(r);
    if (!arena.has(k)) arena.set(k, { usd: r.cost_p50_usd, harness: harnessOf(modelKey(r.model)) });
  }
  const taskByHarness = /* @__PURE__ */ new Map(), ratios = /* @__PURE__ */ new Map();
  for (const [k, list] of group(
    rows(doc?.task_cost).filter((r) => r.per === "task" && typeof r.harness === "string" && r.harness !== "any"),
    (r) => `${key(r)}\0${r.harness}`,
    (r) => r
  )) {
    taskByHarness.set(k, mean(list.map((r) => r.usd)));
  }
  for (const [id, taskUsd] of taskByHarness) {
    const split = id.lastIndexOf("\0"), k = id.slice(0, split), harness = id.slice(split + 1), listed = arena.get(k);
    if (listed?.harness !== harness || listed.usd <= 0 || taskUsd <= 0) continue;
    const values = ratios.get(harness) ?? [];
    values.push(taskUsd / listed.usd);
    ratios.set(harness, values);
  }
  const scaleByHarness = /* @__PURE__ */ new Map();
  for (const [harness, values] of ratios) scaleByHarness.set(harness, median(values));
  for (const [k, listed] of arena) if (!out.has(k)) out.set(k, { usd: listed.usd * (scaleByHarness.get(listed.harness) ?? 1), basis: "arena" });
  return out;
}
function taskCosts(file = localPath()) {
  let doc;
  try {
    doc = parseJson(fs.readFileSync(file, "utf8"));
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
  }
  return costTable(doc);
}

export {
  EFFORTS,
  BenchError,
  BENCHLM_LICENCE,
  OPTIONAL,
  localPath,
  readDoc,
  isDate,
  isNum,
  show,
  mean,
  group,
  localProblems,
  isFamilies,
  shippedDoc,
  load,
  cellStr,
  logitTable,
  stale,
  cellKey,
  costTable,
  taskCosts
};
//# sourceMappingURL=chunk-7BD7PJFE.mjs.map
