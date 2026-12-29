import {
  HOST,
  JOBS,
  osKind,
  probe
} from "./chunk-EIA3ZEAD.mjs";
import {
  LEVELS,
  OWN_MIN_N,
  accountRuns,
  benchView,
  buildTable,
  g4,
  ownResults,
  pick,
  place,
  unfitted,
  wallKey
} from "./chunk-LA5BMGPO.mjs";
import {
  UsageError,
  finishTempSub,
  setTemp
} from "./chunk-XXT5RFNS.mjs";
import {
  AgyError,
  runAgy
} from "./chunk-SIUXEFJU.mjs";
import {
  agyPath
} from "./chunk-R5ZCWLDJ.mjs";
import {
  refresh
} from "./chunk-CTUYUW3S.mjs";
import {
  NO_RUN,
  PLATFORMS,
  doneTasks,
  fitLine,
  fitState,
  readAccounts,
  readFits,
  running
} from "./chunk-PLTQ22NA.mjs";
import {
  BenchError,
  cellStr,
  load,
  localPath,
  readDoc,
  stale
} from "./chunk-4A6IKVR7.mjs";
import {
  CAUSES,
  HARNESSES,
  KINDS,
  LEGACY,
  OUTCOMES,
  PROVIDERS,
  append,
  attempts,
  budgetId,
  callerProject,
  currentAttempts,
  currentVersions,
  liveTasks,
  logFile,
  main,
  modelKey,
  pickRow,
  readLog,
  readRows
} from "./chunk-NCCBNZQR.mjs";
import {
  Refusal
} from "./chunk-GU7OSSWG.mjs";
import {
  isObj,
  offeredFamily,
  windowLabel
} from "./chunk-6HMMKTTL.mjs";
import {
  effective,
  isDict,
  live,
  localDate,
  permanent,
  readJson,
  temps
} from "./chunk-K3GZTREI.mjs";
import {
  locked,
  writeFileAtomic
} from "./chunk-ENPIDIIG.mjs";
import {
  PLUGIN_ROOT
} from "./chunk-5IZVCS4I.mjs";
import {
  codexHomes,
  home,
  nodeRun,
  stateNotePath,
  stateRoot
} from "./chunk-2PWBDHSI.mjs";

// plugins/agent-pm-kit/lib/routing/route.ts
import fs2 from "node:fs";
import path3 from "node:path";
import { parseArgs } from "node:util";

// plugins/agent-pm-kit/lib/routing/offer.ts
import fs from "node:fs";
import path from "node:path";
var AGY_CACHE_S = 3600;
var EFFORT_SUFFIX = /-(?:low|medium|high|xhigh|max)$/;
var stateFile = (name) => path.join(stateRoot(), "routing", name);
var agyCache = () => stateFile("agy-models.json");
var agyTried = () => stateFile("agy-models-tried.json");
var noticesFile = () => stateFile("notices.json");
function writeJson(file, v) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  writeFileAtomic(file, `${JSON.stringify(v, null, 2)}
`);
}
var strings = (v) => Array.isArray(v) ? v.filter((x) => typeof x === "string") : [];
var slugs = (file, keep = () => true) => {
  const { models } = readJson(file);
  return Array.isArray(models) ? models.filter((m) => isObj(m) && typeof m.slug === "string" && keep(m)).map((m) => m.slug) : [];
};
function t3Lists() {
  const dir = path.join(home(), ".t3", "caches"), out = /* @__PURE__ */ new Map();
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch {
    return out;
  }
  for (const name of names.filter((n) => n.endsWith(".json") && !n.startsWith(".")).sort()) {
    const harness = PROVIDERS.find(([prefix]) => name.startsWith(prefix))?.[1], ids = harness ? slugs(path.join(dir, name)) : [];
    if (harness && ids.length) out.set(harness, [...out.get(harness) ?? [], ...ids]);
  }
  return out;
}
function agyCached() {
  const { models, fetched } = readJson(agyCache());
  return Array.isArray(models) && Number.isInteger(fetched) ? { ids: strings(models), fetched } : { ids: [], fetched: null };
}
var others = (ids) => ids.filter((i) => !i.toLowerCase().startsWith("claude") && offeredFamily(i));
async function refreshAgy() {
  const out = await runAgy((log) => ["--log-file", log, "models"], "agy-models.log");
  const ids = [
    ...new Set(
      out.split(/\r?\n/).filter((l) => l.includes("	")).map((l) => l.split("	")[0].trim().replace(EFFORT_SUFFIX, ""))
    )
  ];
  if (!others(ids).length) throw new AgyError("agy models listed no usable id");
  writeJson(agyCache(), { fetched: Math.trunc(Date.now() / 1e3), models: ids });
  return ids.length;
}
async function refreshStaleAgy(now = Date.now() / 1e3) {
  if (agyPath() === null || t3Lists().has("antigravity")) return;
  const times = [agyCached().fetched, readJson(agyTried()).t].filter((t) => typeof t === "number");
  if (times.length && now - Math.max(...times) < AGY_CACHE_S) return;
  writeJson(agyTried(), { t: Math.trunc(now) });
  await refreshAgy();
}
var version = (id) => id.split(/[-.]/).filter((t) => /^\d+$/.test(t)).map(Number);
function compare(a, b) {
  const [x, y] = [version(a), version(b)], i = x.findIndex((v, k) => v !== y[k]);
  if (i >= 0) return y[i] === void 0 ? 1 : x[i] - y[i];
  return x.length - y.length || (a < b ? -1 : a > b ? 1 : 0);
}
function discover() {
  const t3 = t3Lists(), usable = (harness, fallback) => others(t3.get(harness) ?? fallback());
  const codex = usable("codex", () => codexHomes().flatMap((h) => slugs(path.join(h, "models_cache.json"), (m) => m.visibility !== "hide"))), agy = usable("antigravity", () => agyCached().ids), claude = (t3.get("claude-code") ?? []).filter((i) => offeredFamily(i));
  const ids = {};
  for (const id of [.../* @__PURE__ */ new Set([...codex, ...agy, ...claude])].sort((a, b) => compare(b, a))) (ids[offeredFamily(id)] ??= []).push(id);
  const listed = [
    ["codex", codex],
    ["antigravity", agy],
    ["claude-code", claude]
  ].filter(([, v]) => v.length).map(([harness]) => harness);
  return {
    offer: { ids, listed },
    missing: [...listed.includes("codex") ? [] : ["codex (no T3 cache and no readable models_cache.json in a Codex home)"], ...listed.includes("antigravity") ? [] : ["antigravity (no T3 cache and no cached list: route.mjs offer --refresh)"]]
  };
}
function readNotices() {
  const { new_models, reminded, seen } = readJson(noticesFile());
  return { new_models: strings(new_models), reminded: typeof reminded === "string" ? reminded : null, seen: Array.isArray(seen) ? strings(seen) : null };
}
var writeNotices = (n) => writeJson(noticesFile(), n);
function withNew(n) {
  const ids = Object.values(discover().offer.ids).flat(), fresh = n.seen === null ? [] : ids.filter((i) => !n.seen.includes(i));
  return ids.length ? { ...n, new_models: [.../* @__PURE__ */ new Set([...n.new_models, ...fresh])], seen: [.../* @__PURE__ */ new Set([...n.seen ?? [], ...ids])].sort() } : n;
}

// plugins/agent-pm-kit/lib/routing/trials.ts
import path2 from "node:path";
import { isDeepStrictEqual } from "node:util";
var SKILL = "delegation-orchestrator";
var PASS_LIMIT = 5;
var MISS_LIMIT = 2;
var TRIAL_S = 14 * 86400;
var ANSWERS = ["yes", "later", "never", "keep", "drop"];
var counted = (t) => t?.state === "running" || t?.state === "ended";
var trialsFile = () => path2.join(stateRoot(), "routing", "trials.json");
var isNum = (v) => typeof v === "number";
var split = (part) => {
  const [kind, effort] = part.split(":");
  return { kind, effort: effort ?? null };
};
var effortOrder = (a, b) => LEVELS.indexOf(a.effort) - LEVELS.indexOf(b.effort);
var scoresOf = (bench, model) => Object.fromEntries(
  [...bench.scores].flatMap(([source, t]) => {
    const own = [...t.values()].filter((x) => x.cell[0] === model).map((x) => [`${x.cell[1]}@${x.cell[2]}`, x.v]);
    return own.length ? [[source, Object.fromEntries(own)]] : [];
  })
);
function parseParts(given) {
  if (!Array.isArray(given) || !given.length) throw new Refusal("--part needs at least one KIND[:EFFORT]");
  for (const part of given) {
    const [kind, effort, more] = String(part).split(":");
    if (typeof part !== "string" || !KINDS.includes(kind) || effort !== void 0 && !LEVELS.includes(effort) || more !== void 0) throw new Refusal(`invalid trial part '${part}'; use KIND[:${LEVELS.join("|")}]`);
  }
  if (new Set(given).size !== given.length) throw new Refusal("duplicate trial parts");
  const overlap = given.filter((p) => p.includes(":") && given.includes(split(p).kind));
  if (overlap.length) throw new Refusal(`overlapping trial parts: ${overlap.join(", ")}`);
  return given;
}
function count(all, model, started, parts) {
  const out = { passes: 0, misses: 0, open: 0, by_kind: {}, by_part: {} };
  for (const a of all) {
    if (modelKey(a.candidate.model) !== model) continue;
    const part = parts?.find((p) => {
      const { kind, effort } = split(p);
      return a.kind === kind && (effort === null || a.candidate.effort === effort);
    });
    if (parts && part === void 0) continue;
    if (a.outcome === null) {
      if (a.t_open >= started) out.open++;
      continue;
    }
    if (a.t_close === null || a.t_close < started) continue;
    const i = a.outcome === "done" && a.first ? 0 : a.outcome === "fail" && (a.cause ?? "model") === "model" ? 1 : null;
    if (i === null) continue;
    if (i === 0) out.passes++;
    else out.misses++;
    if (a.kind) (out.by_kind[a.kind] ??= [0, 0])[i]++;
    if (a.kind && part !== void 0) (out.by_part[part] ??= [0, 0])[i]++;
  }
  return out;
}
var good = (r, bar) => r.trusted && !r.off && r.P >= bar;
function partCells(model, parts, input) {
  return Object.fromEntries(
    parts.map((part) => {
      const { kind, effort } = split(part), { rows, bar } = buildTable({ kind, ...input });
      return [part, rows.filter((r) => r.cell[0] === model && good(r, bar) && (effort === null || r.effort === effort)).sort(effortOrder)[0]?.cell ?? null];
    })
  );
}
function handSet() {
  const own = Object.fromEntries(Object.entries(permanent(SKILL)["route.trust"]).map(([m, cap]) => [modelKey(m), cap]));
  return temps(SKILL).flatMap(({ addr, value, until }) => (addr === "route.trust" && isDict(value) ? Object.entries(value) : addr.startsWith("route.trust.") ? [[addr.slice("route.trust.".length), value]] : []).map(([m, cap]) => ({ model: modelKey(m), cap, until }))).filter(({ model, cap }) => own[model] !== cap && LEVELS.includes(cap));
}
function trialStates(rows, now, input) {
  const all = attempts(rows), out = {}, { models } = readJson(trialsFile());
  for (const [name, rec] of Object.entries(isDict(models) ? models : {})) {
    if (!isDict(rec)) continue;
    const model = modelKey(name), { answer, at, started } = rec, base = { ...rec, model, answer };
    if (answer === "yes") {
      if (!isNum(started)) continue;
      let parts = null;
      if (rec.parts != null)
        try {
          parts = parseParts(rec.parts);
        } catch (e) {
          if (e instanceof Refusal) continue;
          throw e;
        }
      const part_cells = partCells(model, parts ?? [], input), closed_parts = (parts ?? []).filter((p) => part_cells[p] === null), c = count(all, model, started, parts), until = "until" in rec ? rec.until : started + TRIAL_S;
      const ended = c.passes >= PASS_LIMIT || (parts ? closed_parts.length === parts.length : c.misses >= MISS_LIMIT) || !live(until, now);
      out[model] = { ...base, ...c, parts, state: ended ? "ended" : "running", started, until, manual: false, skip_try: true, part_cells, closed_parts };
    } else if (answer === "later") {
      const today = isNum(at) && localDate(at) === localDate(now);
      out[model] = { ...base, state: today ? "later today" : "later elapsed", skip_try: today };
    } else if (answer === "never" || answer === "drop") {
      const scores_changed = isDict(rec.scores) && !isDeepStrictEqual(rec.scores, scoresOf(input.bench, model));
      out[model] = { ...base, state: scores_changed ? "scores changed" : answer, scores_changed, skip_try: !scores_changed };
    } else if (answer === "keep") out[model] = { ...base, state: "kept", skip_try: false };
  }
  for (const { model, cap, until } of handSet()) {
    const sent = all.filter((a) => a.dispatch && modelKey(a.candidate.model) === model).map((a) => a.t_open);
    if (Object.hasOwn(out, model) || !sent.length) continue;
    const started = Math.min(...sent), c = count(all, model, started, null), ended = c.passes >= PASS_LIMIT || c.misses >= MISS_LIMIT || !live(until, now);
    out[model] = { ...c, answer: "yes", model, started, until, cap, parts: null, state: ended ? "ended" : "running", manual: true, skip_try: true, part_cells: {}, closed_parts: [] };
  }
  return out;
}
var progress = (t) => `${t.passes}/${PASS_LIMIT} passes, ${t.misses}${t.parts ? "" : `/${MISS_LIMIT}`} misses`;
var scoresText = (t) => `${t.answer}; benchmark scores ${t.scores_changed ? "changed" : "unchanged"}`;
var endedLine = (t) => {
  const of = (names, by) => names.map((n) => `${n} ${(by[n] ?? [0, 0]).join("/")}`).join(", ");
  return `TRIAL ${t.model} ended: ${t.passes} passes, ${t.misses} misses (${t.parts ? of(t.parts, t.by_part) : of(
    KINDS.filter((k) => k in t.by_kind),
    t.by_kind
  ) || "none"}): ask the manager to keep or drop`;
};
function trialLine(kind, table, states, runnable) {
  const old = (a, b) => a.started - b.started || (a.model < b.model ? -1 : 1), all = Object.values(states).filter(counted).sort(old), ended = all.find((t) => t.state === "ended");
  if (ended) return { model: ended.model, state: "ended", line: endedLine(ended) };
  for (const t of all) {
    if (t.open >= PASS_LIMIT - t.passes) continue;
    const cells = t.parts?.filter((p) => split(p).kind === kind).map((p) => t.part_cells[p] ?? null).filter((c) => c !== null);
    const rows = (cells ? cells.flatMap((c) => table.by_cell.get(cellStr(c)) ?? []) : table.rows.filter((r) => r.cell[0] === t.model && r.try_path)).filter((r) => good(r, table.bar) && runnable(r)).sort(effortOrder);
    if (!rows.length) continue;
    const cell = (t.parts ? rows : rows.slice(0, 1)).map((r) => cellStr(r.cell)).join(", ");
    return { model: t.model, cell, state: "running", line: `TRIAL ${cell}: ${progress(t)}; use it for this task` };
  }
  return null;
}
function boardState(row) {
  const t = row.trial_state;
  if (!t || /^not open: trial (on|part) /.test(row.state)) return row.state;
  if (t.state === "ended") return "not open: trial ended";
  return `${row.state}; ${counted(t) ? `trial running${t.parts ? ` on ${t.parts.join(", ")}` : ""} ${progress(t)}, ${t.open} open` : t.answer === "never" || t.answer === "drop" ? scoresText(t) : t.state}`;
}
function listing(states) {
  const all = Object.values(states).sort((a, b) => a.model < b.model ? -1 : 1);
  return !all.length ? ["no trials"] : all.map((t) => !counted(t) ? `TRIAL ${t.model}: ${t.answer === "never" || t.answer === "drop" ? scoresText(t) : t.state}` : t.state === "ended" ? endedLine(t) : `TRIAL ${t.model} running: ${progress(t)}, ${t.open} open${t.parts ? `; parts ${t.parts.join(", ")}` : ""}; until ${minute(t.until)}`);
}
var minute = (t) => {
  const d = new Date(t * 1e3);
  return `${localDate(t)} ${[d.getHours(), d.getMinutes()].map((n) => String(n).padStart(2, "0")).join(":")}`;
};
function writeTrial(model, record) {
  const file = trialsFile();
  locked(`${file}.lock`, () => {
    const doc = readJson(file);
    writeJson(file, { ...doc, models: { ...isDict(doc.models) ? doc.models : {}, [model]: record } });
  });
}

// plugins/agent-pm-kit/lib/routing/route.ts
var script = (name) => path3.join(PLUGIN_ROOT, "skills", SKILL, "scripts", name);
var OFFER_REFRESH = nodeRun(script("route.mjs"), "offer --refresh");
var BENCH_REFRESH = nodeRun(script("bench_fetch.mjs"), "refresh");
var nowS = () => Date.now() / 1e3;
var say = (line) => {
  process.stdout.write(`${line}
`);
};
var complain = (line) => {
  process.stderr.write(`${line}
`);
};
function inputs(now) {
  const { rows, bad } = readLog(), { doc, local } = load(), { offer: offer2, missing } = discover(), base = { cfg: effective(SKILL, now), own: ownResults(rows), bench: benchView(doc), fits: readFits(), offer: offer2 };
  return { ...base, now, rows, bad, doc, bench_local: local !== null, missing, trials: trialStates(rows, now, base) };
}
function wallsOf(rows) {
  const own = /* @__PURE__ */ new Map();
  for (const a of currentAttempts(rows))
    if (a.outcome === "done" && a.kind && a.wall > 0) {
      const key = wallKey([modelKey(a.candidate.model), a.candidate.effort, a.candidate.harness], a.kind);
      own.set(key, [...own.get(key) ?? [], Math.log(a.wall / 60)]);
    }
  const all = [...own.values()].flat();
  return { prior: all.length ? Math.exp(all.reduce((s, v) => s + v, 0) / all.length) : null, own };
}
var tables = (i) => {
  const done = doneTasks(i.rows), walls = wallsOf(i.rows);
  return (kind) => buildTable({ ...i, kind, done, walls });
};
function modelNote(model) {
  const file = path3.join(stateRoot(), "workers", "models", `${model}.md`);
  let text;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(fs2.readFileSync(file));
  } catch {
    return null;
  }
  const summary = text.split(/\r?\n/).map((l) => l.trim()).find((l) => l && !l.startsWith("#"));
  return summary === void 0 ? null : { model, summary, path: file };
}
function rank(kind, providers, i, table, accounts, run) {
  const { spread } = i.fits, res = pick({ kind, cfg: i.cfg, table, spread, accounts, running: run, providers, offer: i.offer });
  const runnable = (r) => (!providers || providers.includes(r.harness)) && (!accounts.length || accounts.some((a) => accountRuns(a, r.cell) && !place(a, r, (c) => unfitted(c, a.five !== null), run.get(a.acct) ?? NO_RUN, spread).closed));
  const trial2 = trialLine(kind, table, i.trials, runnable), tried = trial2 ? null : res.try;
  const models = [res.pick?.cell?.[0], trial2?.model, tried?.cell[0]].filter((m) => m !== void 0);
  return { ...res, try: tried, trial: trial2, notes: [...new Set(models)].flatMap((m) => modelNote(m) ?? []), fit: fitState(i.now, i.fits.written), bench_local: i.bench_local, bench_stale: stale(i.doc, localDate()), offer_missing: i.missing, bad_rows: i.bad };
}
function repairs(r) {
  const fit = fitLine(r.fit);
  return [
    ...r.quota_unknown ? ["no quota readings (quota unknown); repair: /agent-pm-kit:setup step 7"] : [],
    ...fit ? [fit] : [],
    ...r.bench_local ? [] : [`no benchmark download (no prior): repair: ${BENCH_REFRESH}`],
    ...r.bench_stale.map((w) => `benchmark ${w}; repair: ${BENCH_REFRESH}`),
    ...r.offer_missing.map((m) => `no offered list from ${m}; repair: ${m.startsWith("antigravity") ? OFFER_REFRESH : "open codex once (writes its models_cache.json)"}`)
  ];
}
var fixed = (v, digits = 0) => v == null ? "-" : v.toFixed(digits);
var wallText = ({ wall_min: w, wall_n: n }) => w === null ? "-" : n >= OWN_MIN_N ? `t ${w.toFixed(0)} m (${n})` : `~t ${w.toFixed(0)} m (${n || "prior"})`;
var label = (r) => r.name || r.budget;
function surplusLine(p, s, cell) {
  const left = p.left_pct === null ? null : p.cap7 === null ? p.left_pct : Math.min(p.left_pct, p.cap7);
  const time = s.basis === "prior" ? `~${fixed(s.wall_min)} min (${s.wall_n ? `n ${s.wall_n} + prior` : "prior"})` : `${fixed(s.wall_min)} min (n ${s.wall_n})`;
  const how = s.basis === "no timed cell" ? "(no timed cell)" : `${time} vs cheapest ${cellStr(s.cheapest_cell)} ${s.cheapest_wall_min === null ? "-" : `${s.cheapest_wall_min.toFixed(0)} min`}`;
  return `SURPLUS ${label(p)}: at reset ${fixed(s.pace_added7)} % of ${fixed(left)} % (now7 ${fixed(p.now7, 2)} %/h < clamp7 ${fixed(p.clamp7, 2)} %/h): ${cell} ${how}`;
}
function rankText(r) {
  const out = repairs(r), p = r.pick;
  if (!p) out.push(`PICK none (${r.kind}): no open account`);
  else {
    const cell = cellStr(p.cell), passes = `passes ${p.P.toFixed(2)} (own ${p.pass_weight.toFixed(1)}/${(p.pass_weight + p.fail_weight).toFixed(1)}, bar ${r.bar.toFixed(2)})`;
    if (p.quota_unknown) out.push(`PICK ${cell} @quota unknown: ${passes}; quota unknown${p.uncosted ? "; uncosted" : ""}`);
    else {
      const a = p, s = r.surplus, win = windowLabel(a.window7_s), why = `${r.fallback_used ? " [fallback]" : ""}${a.replaces ? ` [${a.replaces} is off or not trusted: first trusted model on this account]` : ""}`;
      const fivePart = a.used5 === null ? "" : `; 5h ${a.c5_p80 === null ? "-" : [a.used5, a.run5, a.c5_p80].map((v) => fixed(v)).join("+")} of 100`;
      const cost = a.c7 === null ? "uncosted (no fit)" : `${s && s.basis !== "no timed cell" ? "fastest there" : "cheapest there"} ${a.c7.toFixed(2)}${a.band7 ? ` (${a.band7.map((v) => v.toFixed(2)).join("-")})` : ""} %${win}${fivePart}`;
      out.push(`PICK ${cell} @${label(a)}${why}: ${passes}; most room ${fixed(a.room, 2)} (${fixed(a.left_pct)} % left, ${fixed(a.time_left_pct)} % ${win === "7d" ? "of the week left" : `of ${win} left`}); ${cost}`);
      if (s) out.push(surplusLine(a, s, cell));
    }
  }
  for (const row of r.accounts) {
    const cell = (row.cell ? cellStr(row.cell) : "-").padEnd(34), wall = wallText(row).padStart(14);
    if (row.quota_unknown) {
      out.push(`  ${row.harness.padEnd(18)} ${cell} ${wall}  quota unknown`);
      continue;
    }
    const a = row;
    out.push(`  ${label(a).padEnd(18)} ${cell} room ${fixed(a.room, 2).padStart(6)}  5h ${fixed(a.fit5).padStart(4)}  ${wall}  ${a.closed ? `closed: ${a.closed}` : a.first ? "first" : "open"}`);
  }
  return [...out, ...r.trial ? [r.trial.line] : [], ...r.try ? [r.try.line] : [], ...r.notes.map((n) => `NOTE ${n.model}: ${n.summary} (${n.path})`)];
}
function rankJson(r) {
  const row = (x) => x && { ...x, cell: x.cell?.join(" ") ?? null };
  return {
    kind: r.kind,
    bar: r.bar,
    fallback_used: r.fallback_used,
    fallback: cellStr(r.fallback),
    pick: row(r.pick),
    accounts: r.accounts.map((a) => row(a)),
    ...r.surplus ? { surplus: { ...r.surplus, cheapest_cell: cellStr(r.surplus.cheapest_cell) } } : {},
    ...r.trial ? { trial: r.trial } : {},
    try: r.try,
    notes: r.notes,
    quota_unknown: r.quota_unknown,
    fits_age_h: r.fit.age_h,
    fits_stale: r.fit.stale,
    fit_failure: r.fit.failure,
    bench_local: r.bench_local,
    offer_missing: r.offer_missing,
    bench_stale: r.bench_stale,
    bad_rows: r.bad_rows,
    quota_known: !r.quota_unknown
  };
}
async function freshOffer() {
  try {
    await refreshStaleAgy();
  } catch (e) {
    if (!(e instanceof AgyError)) throw e;
    complain(`antigravity refresh failed, cache kept: ${e.message}`);
  }
}
async function rankNow(kind, providers = null, onLogError = (e) => complain(`routing log append failed; the PICK output is still available: ${e.message}`)) {
  const i = inputs(nowS()), { accounts, meters, spend } = await readAccounts(PLATFORMS, i.now, i.fits), run = running(accounts, i.rows, meters, i.fits, i.bench.costs, i.now, spend);
  const r = rank(kind, providers, i, tables(i)(kind), accounts, run), p = r.pick;
  try {
    const cand = p && { model: p.cell[0], effort: p.cell[1], harness: p.cell[2], budget: budgetId(p.budget) };
    append([pickRow(i.now, kind, callerProject(), cand, p?.P, p && !p.quota_unknown ? p.room : null, r.surplus && { basis: r.surplus.basis, n: r.surplus.wall_n }, r.fallback_used)]);
  } catch (e) {
    onLogError(e);
  }
  return r;
}
async function rankCommand([kind], o) {
  await freshOffer();
  const r = await rankNow(kind, o.providers ?? null);
  if (o.json) return say(JSON.stringify(rankJson(r), null, 1));
  for (const line of rankText(r)) say(line);
  if (r.bad_rows) complain(`${r.bad_rows} log line(s) not a v1 routing row, skipped`);
}
function board([only], o) {
  const i = inputs(nowS()), build = tables(i), versions = currentVersions(i.rows), all = (only ? [only] : KINDS).map(build);
  if (o.json) {
    const row = ({ cell, model, effort, harness, P, pass_weight, fail_weight, benchmark_usd, usd: usd2, usd_src, costs, own_cost_n, wall_min, wall_n, wall_src, prior, source_scores, trusted, effort_measured }) => ({
      cell: cellStr(cell),
      model,
      effort,
      harness,
      P,
      pass_weight,
      fail_weight,
      benchmark_usd,
      usd: usd2,
      cost: usd_src ?? "cost unknown",
      costs,
      own_cost_n,
      wall_min,
      wall_n,
      wall_src,
      prior,
      source_scores,
      trusted,
      effort_measured
    });
    return say(JSON.stringify(Object.fromEntries(all.map((t) => [t.kind, { bar: t.bar, fallback: cellStr(t.fallback), rows: t.rows.map((r) => ({ ...row(r), state: boardState(r) })) }])), null, 1));
  }
  const usd = (v, none) => v === null ? none : `$${v.toFixed(4)}`;
  const line = (c, rest) => `  ${c[0].padEnd(28)} ${c[1].padEnd(8)} ${c[2].padEnd(13)} ${c[3].padStart(5)} ${c[4].padStart(11)} ${c[5].padStart(10)} ${c[6].padStart(11)} ${c[7].padStart(5)} ${c[8].padStart(14)}  ${rest}`;
  for (const t of all) {
    say(`${t.kind} (bar ${t.bar.toFixed(2)}; fallback ${cellStr(t.fallback)})`);
    say(line(["MODEL", "EFFORT", "HARNESS", "P", "OWN P/F", "BENCH $", "STD $", "OWN N", "TIME"], "%7D by plan / scores / prior / state"));
    for (const r of t.rows) {
      const plans = Object.entries(r.costs).filter(([, c]) => c.pct7d !== null).map(([plan, c]) => `${plan} ${c.pct7d.toFixed(2)}`).join(", ") || "no plan fit", scores = Object.entries(r.source_scores).map(([s, v]) => `${s} ${g4(v)}`).join(", ") || "no benchmark score", version2 = versions.get(modelKey(r.model));
      say(
        line(
          [r.model, r.effort, r.harness, r.P.toFixed(2), `${r.pass_weight.toFixed(1)}/${r.fail_weight.toFixed(1)}`, usd(r.benchmark_usd, "-"), usd(r.usd, "cost unknown"), String(r.own_cost_n), wallText(r)],
          `${plans}; ${scores}; ${r.prior}; ${boardState(r)}${r.effort_measured ? "" : "; effort not measured"}${version2 ? `; own ${version2.join("-")}` : ""}`
        )
      );
    }
  }
}
function trial([given, answer], o) {
  const now = nowS(), i = inputs(now);
  if (given === void 0) {
    if (o.cap !== void 0 || o.part) throw new Refusal("trial list takes no answer, --cap, or --part");
    return listing(i.trials).forEach(say);
  }
  if (answer === void 0) throw new Refusal("trial MODEL needs an answer");
  choice("answer", answer, ANSWERS);
  if (answer !== "yes" && o.part) throw new Refusal("--part is only for continuing a trial with yes");
  if (answer !== "yes" && o.cap !== void 0) throw new Refusal("--cap is only for yes");
  if (o.cap !== void 0 && o.part) throw new Refusal("--cap cannot change the effort cap when continuing a trial");
  const model = modelKey(given), t = Object.hasOwn(i.trials, model) ? i.trials[model] : void 0, trust = `route.trust.${model}`, cap = t?.cap || i.cfg["route.trust"][model];
  let record = { answer, at: now };
  if (answer === "keep" || answer === "drop") {
    if (t?.state !== "ended") throw new Refusal(`${model}: no ended trial to ${answer}`);
    finishTempSub(trust, answer === "keep" ? cap ?? null : null, SKILL, now);
    if (answer === "drop") record.scores = scoresOf(i.bench, model);
  } else if (o.part) {
    if (t?.state !== "ended") throw new Refusal(`${model}: --part needs an ended trial`);
    if (t.passes >= PASS_LIMIT) throw new Refusal(`${model}: trial already has ${PASS_LIMIT} passes`);
    const parts = parseParts(o.part);
    if (cap === void 0 || !LEVELS.includes(cap)) throw new Refusal(`${model}: no trial effort cap to continue`);
    const cells = partCells(model, parts, { ...i, cfg: { ...i.cfg, "route.trust": { ...i.cfg["route.trust"], [model]: cap } } }), closed = parts.filter((p) => cells[p] === null);
    if (closed.length) throw new Refusal(`${model}: trial part under route.bar already: ${closed.join(", ")}`);
    setTemp(trust, cap, now + TRIAL_S, SKILL, now);
    record = { ...record, started: t.started, until: now + TRIAL_S, cap, parts };
  } else {
    if (t?.state === "running" || t?.state === "ended") throw new Refusal(`${model}: trial is ${t.state}; answer keep or drop first`);
    if (answer === "never") record.scores = scoresOf(i.bench, model);
    if (answer === "yes") {
      const top = o.cap ?? "max";
      setTemp(trust, top, now + TRIAL_S, SKILL, now);
      record = { ...record, started: now, until: now + TRIAL_S, cap: top };
    }
  }
  writeTrial(model, record);
  say(`trial ${model}: ${answer}${o.part ? `; continued on ${o.part.join(", ")}` : ""}`);
}
var refreshed = async () => say(`antigravity: ${await refreshAgy()} id(s) cached in ${agyCache()}`);
async function offer(_, o) {
  let failed = null;
  if (o.refresh)
    try {
      await refreshed();
    } catch (e) {
      if (!(e instanceof AgyError)) throw e;
      failed = `antigravity refresh failed, cache unchanged: ${e.message}`;
    }
  else if (!o.cached) await freshOffer();
  const { offer: offer2, missing } = discover(), { fetched } = agyCached();
  if (fetched) say(`antigravity list fetched ${minute(fetched)}`);
  for (const m of missing) say(`no list from ${m}`);
  for (const f of Object.keys(offer2.ids).sort()) say(`${f}: ${offer2.ids[f].join(" ")}`);
  if (!Object.keys(offer2.ids).length) say("discovered: nothing (no filter)");
  if (failed) complain(failed);
  return failed ? 1 : 0;
}
var REFRESH_MSG_CHARS = 200;
var refreshLog = (state = stateRoot()) => path3.join(state, "routing", "refresh.log");
function writeRefreshLog(rc, errors) {
  const file = refreshLog();
  fs2.mkdirSync(path3.dirname(file), { recursive: true });
  const msg = (rc && errors.length ? `rc ${rc}; ${errors.join("; ")}` : `rc ${rc}`).slice(0, REFRESH_MSG_CHARS);
  writeFileAtomic(file, `${JSON.stringify({ t: Math.trunc(nowS()), rc, msg }, null, 2)}
`);
}
async function refresh2() {
  let rc = 0;
  const errors = [];
  if (agyPath() === null) say("offer refresh skipped: agy not found");
  else
    try {
      await refreshed();
    } catch (e) {
      if (!(e instanceof AgyError)) throw e;
      complain(`error: antigravity refresh failed, cache unchanged: ${e.message}`);
      errors.push(`antigravity: ${e.message}`);
      rc = 1;
    }
  if (!fs2.existsSync(localPath())) {
    say("benchmark refresh skipped: no benchmark download");
    writeRefreshLog(rc, errors);
    return rc;
  }
  try {
    const { file, lines } = await refresh();
    [...lines, `written ${file}`].forEach(say);
    writeRefreshLog(rc, errors);
    return rc;
  } catch (e) {
    if (!(e instanceof BenchError) && !e.code) throw e;
    complain(`error: ${e.message}`);
    say("verdict: FAIL (nothing written)");
    errors.push(`benchmark: ${e.message}`);
    writeRefreshLog(1, errors);
    return 1;
  }
}
function sessionNotices(now = nowS(), host = HOST) {
  const n = withNew(readNotices()), days = JOBS.weekly.intervalS / 86400, old = [], { fetched } = agyCached();
  const lines = n.new_models.map((m) => `new model offered: ${m}; trial with route.mjs trial`);
  if (fetched !== null && (now - fetched) / 86400 > days) old.push({ what: `offered list ${localDate(fetched)}`, key: `agy:${fetched}` });
  let sources;
  if (fs2.existsSync(localPath()))
    try {
      sources = readDoc(localPath()).sources;
    } catch (e) {
      if (!(e instanceof BenchError) && !e.code) throw e;
    }
  if (Array.isArray(sources) && stale({ sources }, localDate(now), days).length) {
    const oldest = sources.map((s) => s.fetched).filter(Boolean).sort()[0];
    old.push({ what: `benchmark download ${oldest}`, key: `bench:${oldest}` });
  }
  const key = old.length && !probe(osKind(), "weekly", void 0, host).installed ? old.map((x) => x.key).join("|") : null;
  if (key !== null && key !== n.reminded)
    lines.push(
      `routing inputs stale (${old.map((x) => x.what).join(", ")}) and the weekly refresh job is not installed. Tell the Manager once, in this turn's closing message: refresh now with \`${OFFER_REFRESH}\` and \`${BENCH_REFRESH}\`, or install the job with \`${nodeRun(path3.join(PLUGIN_ROOT, "tools", "schedule.mjs"), "install --job weekly")}\` (the Manager decides). Do not run them yourself.`
    );
  writeNotices({ ...n, new_models: [], reminded: key });
  return lines;
}
function note(tasks, o) {
  const root = callerProject(o.project);
  if (root === LEGACY) throw new Refusal("note: --project wants a repo dir");
  const files = tasks.map((t) => {
    try {
      return stateNotePath(root, t);
    } catch (e) {
      throw new Refusal(e.message);
    }
  });
  if (o.remove) {
    const live2 = liveTasks(root, readRows(logFile())), busy = [...new Set(tasks)].filter((t) => live2.has(t)).sort();
    if (busy.length) throw new Refusal(`note --remove: open attempt or running dispatch of ${busy.join(", ")}; nothing deleted`);
    for (const f of files) fs2.rmSync(f, { force: true });
  }
  for (const f of files) say(f.split(path3.sep).join("/"));
}
var pass = (o, ...names) => names.flatMap((n) => o[n] === void 0 ? [] : [`--${n}`, o[n]]);
var HELP = `usage: route rank KIND | board [KIND] | trial [MODEL ANSWER] | offer | refresh | notice | record TASK --outcome done|fail|abandoned | audit | note TASK...

Pick a worker model and account, show the model table, record outcomes and audit.
  rank      pick model, effort and account for a kind and append the pick row: PICK, one row per account, at most one TRIAL or TRY line, model notes
              [--providers H...] harnesses this session offers (${HARNESSES.join(", ")}; default all) [--json]
  board     every offered model and effort with P, cost (STD $ = at the standard rate, no long-prompt tier: what the weights take), quota share per plan and state (default: every kind); read-only: [--json]
  trial     list the trials, or record the manager's answer ${ANSWERS.join("|")}; yes starts ${TRIAL_S / 86400} days of temporary trust
              [--cap EFFORT] highest effort for yes (default max) [--part KIND[:EFFORT]]... continue an ended trial on these parts
  offer     the offered models; an agy list older than an hour is read again: [--refresh] read it now [--cached] never run agy
  refresh   body of the weekly job: offer --refresh when agy is installed, the benchmark download when there is one (its BenchLM answer kept); a skip is one line, a failure exits 1
  notice    PM session-note lines: each newly offered model once; routing inputs older than the weekly job's interval while that job is not installed, once per stale period
  record    append an outcome (route_log outcome): [--cause ${CAUSES.join("|")}] required for fail [--candidate 'model effort harness @budget'] [--project DIR|'?']
  audit     the project's open attempts (route_log audit): [--all] [--project DIR|'?']
  note      print each task's state-note path for the brief: [--project DIR] [--remove] delete a leftover; refused while a named task has an open attempt or a running dispatch
Kinds: ${KINDS.join(", ")}
Reads: <state>/routing/, <state>/usage-log.jsonl, <state>/accounts.json, <state>/cache/quota-sample/fit.log, <state>/workers/models/<key>.md, the ${SKILL} config (route.*), T3 and Codex model caches; rank and audit also transcripts
Writes: <state>/routing/log.jsonl (rank, record); trials.json and the ${SKILL} config (trial answer); agy-models*.json (rank, offer, refresh); benchmarks.local.json (refresh); notices.json (notice); state notes (record, note --remove); parses in <state>/cache/quota-report/v3
Default: mutating
`;
var TEXT = { type: "string" };
var FLAG = { type: "boolean" };
var LIST = { type: "string", multiple: true };
var COMMANDS = {
  rank: { options: { json: FLAG, providers: LIST }, words: [1, 1], run: rankCommand },
  board: { options: { json: FLAG }, words: [0, 1], run: board },
  trial: { options: { cap: TEXT, part: LIST }, words: [0, 2], run: trial },
  offer: { options: { refresh: FLAG, cached: FLAG }, words: [0, 0], run: offer },
  refresh: { options: {}, words: [0, 0], run: refresh2 },
  notice: { options: {}, words: [0, 0], run: () => sessionNotices().forEach(say) },
  record: { options: { outcome: TEXT, cause: TEXT, candidate: TEXT, project: TEXT }, words: [1, 1], run: ([task], o) => main(["outcome", ...pass(o, "outcome", "cause", "candidate", "project"), "--", task]) },
  audit: { options: { all: FLAG, project: TEXT }, words: [0, 0], run: (_, o) => main(["audit", ...o.all ? ["--all"] : [], ...pass(o, "project")]) },
  note: { options: { remove: FLAG, project: TEXT }, words: [1, Infinity], run: note }
};
function choice(name, v, allowed) {
  if (v !== void 0 && !allowed.includes(v)) throw new Refusal(`${name} '${v}': want one of ${allowed.join(", ")}`);
}
async function main2(argv) {
  const known = Object.assign({}, ...Object.values(COMMANDS).map((c) => c.options));
  try {
    const { tokens, values } = parseArgs({ args: [...argv], options: { ...known, help: { ...FLAG, short: "h" } }, allowPositionals: true, tokens: true });
    if (values.help) {
      process.stdout.write(HELP);
      return 0;
    }
    const words = [], providers = [];
    let into = words;
    for (const t of tokens) {
      if (t.kind === "positional") {
        into.push(t.value);
        continue;
      }
      into = t.kind === "option" && t.name === "providers" ? providers : words;
      if (into === providers && t.kind === "option") providers.push(String(t.value));
    }
    const cmd = words.shift(), c = cmd !== void 0 && Object.hasOwn(COMMANDS, cmd) ? COMMANDS[cmd] : null, o = { ...values, ...providers.length ? { providers } : {} };
    if (!c) throw new Refusal(cmd === void 0 ? "a command is required" : `invalid command '${cmd}'`);
    const foreign = Object.keys(values).find((k) => !(k in c.options));
    if (foreign) throw new Refusal(`${cmd} takes no --${foreign}`);
    if (words.length < c.words[0] || words.length > c.words[1]) throw new Refusal(`${cmd}: ${words.length < c.words[0] ? "missing argument" : `unrecognized arguments: ${words.slice(c.words[1]).join(" ")}`}`);
    if (cmd === "rank" || cmd === "board") choice("kind", words[0], KINDS);
    if (cmd === "record") {
      if (o.outcome === void 0) throw new Refusal("record needs --outcome");
      choice("--outcome", o.outcome, OUTCOMES);
      choice("--cause", o.cause, CAUSES);
    }
    choice("--cap", o.cap, LEVELS);
    for (const p of providers) choice("--providers", p, HARNESSES);
    return await c.run(words, o) ?? 0;
  } catch (e) {
    if (!(e instanceof Refusal || e instanceof UsageError || e instanceof BenchError) && !String(e.code).startsWith("ERR_PARSE_ARGS")) throw e;
    complain(`route: error: ${e.message}`);
    return 2;
  }
}

export {
  rankText,
  rankNow,
  sessionNotices,
  main2 as main
};
//# sourceMappingURL=chunk-BDTMZ34D.mjs.map
