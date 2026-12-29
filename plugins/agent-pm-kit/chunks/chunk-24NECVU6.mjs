import {
  run as run3
} from "./chunk-FQCH7HGO.mjs";
import {
  stopBudget
} from "./chunk-YAVM4K34.mjs";
import {
  replyLanguage
} from "./chunk-Y7BH2DLB.mjs";
import {
  STAGES,
  measure,
  medianOf,
  normPath
} from "./chunk-3LZP5LTJ.mjs";
import {
  run
} from "./chunk-FB4OEXC2.mjs";
import {
  run as run2
} from "./chunk-67EPH5TU.mjs";
import {
  findExecutable
} from "./chunk-E4ME4FE5.mjs";
import {
  COND_MAX,
  POOL_DEFAULTS,
  estimate,
  faultOf,
  group,
  loadRun,
  spendGroups,
  termsOf,
  thenPerNow
} from "./chunk-W3ZMLAQQ.mjs";
import {
  startDetached
} from "./chunk-LHWIBPF6.mjs";
import {
  PLATFORMS,
  STALE_MIN,
  buildAccounts,
  readFits,
  weights5
} from "./chunk-DLO3IZLU.mjs";
import {
  RATE_S,
  byAcct,
  forecast,
  kValue,
  liveRows
} from "./chunk-3PJRS6G7.mjs";
import {
  LEGACY,
  readRows
} from "./chunk-GVQPPAUL.mjs";
import {
  readLedger
} from "./chunk-GU7OSSWG.mjs";
import {
  CACHE_WRITE_1H_MULT,
  CACHE_WRITE_5M_MULT,
  CODEX_FREE,
  CODEX_PRICE,
  DEFAULT_PLATFORM,
  LOCAL,
  PARSER_VERSION,
  PRICE,
  QUOTAS,
  REFILL_NOISE_PCT,
  RESET_JITTER_S,
  SWEEP_EVERY_S,
  TREND_SPAN_S,
  VERSION_PRICE,
  WINDOW_S,
  antigravityDbs,
  antigravityPrices,
  antigravityUsageRoots,
  bankRows,
  bootBand,
  endAtEvenRate,
  endAtWindowReset,
  filesUnder,
  fit,
  isObj,
  latest7d,
  loadMeters,
  loadUsage,
  logRows,
  nameOf,
  pctOf,
  planOf,
  policies,
  rollouts,
  rowPlatform,
  sameSeries,
  sameWindow,
  stopEven,
  sweep,
  usageRoots,
  windowBound,
  windowS
} from "./chunk-USEWJK33.mjs";
import {
  effective,
  localDate,
  readJson
} from "./chunk-K3GZTREI.mjs";
import {
  alive,
  locked,
  writeFileAtomic
} from "./chunk-ENPIDIIG.mjs";
import {
  runToFiles
} from "./chunk-GZP7XJ4N.mjs";
import {
  configDir3 as configDir
} from "./chunk-ODCB5EOM.mjs";
import {
  PLUGIN_ROOT
} from "./chunk-5IZVCS4I.mjs";
import {
  accountsFile,
  docsPaths,
  stateRoot,
  usageLog
} from "./chunk-2PWBDHSI.mjs";

// plugins/agent-pm-kit/lib/quota/sample.ts
import fs5 from "node:fs";
import path5 from "node:path";
import { parseArgs } from "node:util";

// plugins/agent-pm-kit/lib/quota/report/history-data.ts
import fs3 from "node:fs";
import path3 from "node:path";

// plugins/agent-pm-kit/lib/quota/report/live-data.ts
import fs2 from "node:fs";
import path2 from "node:path";

// plugins/agent-pm-kit/lib/quota/report/text.ts
import fs from "node:fs";
import path from "node:path";

// plugins/agent-pm-kit/lib/quota/report/fill.ts
function formatted(v, format) {
  if (!format) return String(v);
  const m = /^(?:g|(\+?)\.(\d)([f%])|0(\d)d)$/.exec(format);
  if (!m || typeof v !== "number") throw new Error(`report text: format ${format} of ${v}`);
  if (!Number.isFinite(v)) return v > 0 ? "inf" : "-inf";
  if (format === "g") return String(Number(v.toPrecision(6)));
  if (m[4]) return String(v).padStart(Number(m[4]), "0");
  const digits = Number(m[2]);
  return `${m[1] && v >= 0 ? "+" : ""}${m[3] === "%" ? `${(100 * v).toFixed(digits)}%` : v.toFixed(digits)}`;
}
var fill = (text, fields) => text.replace(/\{(\w+)(?::([^}]+))?\}/g, (_, name, format = "") => {
  if (!Object.hasOwn(fields, name)) throw new Error(`report text: no value for {${name}} in: ${text}`);
  return formatted(fields[name], format);
});
var ENTITIES = { lt: "<", gt: ">", amp: "&", quot: '"' };
var plain = (text) => text.replace(/&(?:#(\d+)|(lt|gt|amp|quot));/g, (_, code, name) => code ? String.fromCodePoint(Number(code)) : ENTITIES[name]);

// plugins/agent-pm-kit/lib/quota/report/text.ts
var REPORT_DIR = path.join(PLUGIN_ROOT, "lib", "quota", "report");
var LANGUAGES = { en: "en", "zh-TW": "zh-Hant-TW" };
var resolveLang = (code) => (code ?? "").trim().toLowerCase().startsWith("zh") ? "zh-TW" : "en";
function textsOf(code) {
  const asked = (code ?? "").trim(), low = asked.toLowerCase(), name = resolveLang(code);
  const list = JSON.parse(fs.readFileSync(path.join(REPORT_DIR, "strings", `${name}.json`), "utf8"));
  return { lang: LANGUAGES[name], fallback: name === "en" && low && low.split("-")[0] !== "en" ? asked : null, list, t: (key, fields) => fields ? fill(list[key], fields) : list[key] };
}

// plugins/agent-pm-kit/lib/quota/report/live-data.ts
var LIVE_SCHEMA = 1;
var LOG_ORDER_MARGIN_S = 3600;
var LOG_OLD_RUN = 400;
var GEN_HEAD_BYTES = 4096;
var GEN_RE = /"gen"\s*:\s*(\d+)/;
var CONV_MONTH_RE = /^(\d{4}-\d{2})\.js$/;
var byText = (a, b) => a < b ? -1 : a > b ? 1 : 0;
var truncOrNull = (v) => v == null ? null : Math.trunc(v);
var reportDataDir = (root = stateRoot()) => path2.join(root, "reports", "quota", "data");
var formatDataScript = (payload) => `window.__quotaData(${JSON.stringify(payload.kind)}, ${JSON.stringify(payload).replaceAll("</", "<\\/")});
`;
function readDataGen(file) {
  let fd;
  try {
    fd = fs2.openSync(file, "r");
  } catch {
    return null;
  }
  try {
    const buf = Buffer.alloc(GEN_HEAD_BYTES);
    const n = fs2.readSync(fd, buf, 0, GEN_HEAD_BYTES, 0);
    const m = GEN_RE.exec(buf.subarray(0, n).toString("utf8"));
    if (m) return Number(m[1]);
    if (n < GEN_HEAD_BYTES) return null;
  } finally {
    fs2.closeSync(fd);
  }
  try {
    const m = GEN_RE.exec(fs2.readFileSync(file, "utf8"));
    return m ? Number(m[1]) : null;
  } catch {
    return null;
  }
}
function readLiveFile(file) {
  let src;
  try {
    src = fs2.readFileSync(file, "utf8");
  } catch {
    throw new Error(`no data file ${file}: open the report page once (quota_report) to build it`);
  }
  const m = /^window\.__quotaData\("live", ([\s\S]*)\);\s*$/.exec(src);
  let live;
  try {
    if (!m) throw new Error("not a live payload");
    live = JSON.parse(m[1]);
  } catch (e) {
    throw new Error(`${file}: unreadable (${e.message})`);
  }
  if (live.schema !== LIVE_SCHEMA) throw new Error(`${file}: schema ${live.schema}, this report reads ${LIVE_SCHEMA}`);
  return live;
}
function readConvMonths(dataDir) {
  let entries;
  try {
    entries = fs2.readdirSync(path2.join(dataDir, "conv"));
  } catch {
    return [];
  }
  return entries.flatMap((name) => {
    const m = CONV_MONTH_RE.exec(name);
    return m ? [m[1]] : [];
  }).sort((a, b) => byText(b, a));
}
function recentLog(log, since) {
  const out = /* @__PURE__ */ new Map();
  let old = 0;
  for (const r of logRows(log)) {
    old = r.t < since - LOG_ORDER_MARGIN_S ? old + 1 : 0;
    if (old === LOG_OLD_RUN) break;
    if (r.t < since) continue;
    const p = rowPlatform(r), mine = out.get(p);
    if (mine) mine.push(r);
    else out.set(p, [r]);
  }
  return out;
}
function localHourStart(t) {
  const d = new Date(t * 1e3);
  d.setMinutes(0, 0, 0);
  return Math.floor(d.getTime() / 1e3);
}
function windowUnstarted(t, used, reset, quota, lenS = WINDOW_S[quota]) {
  return used === 0 && (reset == null || Math.abs(reset - t - lenS) <= RESET_JITTER_S);
}
function buildRuns(rows, quota, usedField = QUOTAS[quota].used) {
  const { reset } = QUOTAS[quota], groups = [];
  for (const r of rows) {
    const u = r[usedField];
    if (u == null) continue;
    if (windowUnstarted(r.t, u, r[reset], quota, windowS(r, quota))) continue;
    const run4 = groups.at(-1), prev = run4?.at(-1);
    if (run4 && prev && sameSeries(r, prev) && sameWindow(r[reset], prev[reset]) && u >= prev[usedField] - REFILL_NOISE_PCT) run4.push(r);
    else groups.push([r]);
  }
  return groups.map((run4) => ({
    reset: truncOrNull(run4.at(-1)[reset]),
    readings: run4.filter((r, i) => i === 0 || i === run4.length - 1 || r[usedField] !== run4[i - 1][usedField]).map((r) => [Math.trunc(r.t), r[usedField]])
  }));
}
function rateOf(est, acct, quota, reset) {
  if (reset === null) return null;
  const f = forecast(est, acct, quota);
  if (!f || f.rate === null) return null;
  return { per_h: Math.max(0, f.rate), hours: (f.t - f.t0) / 3600 };
}
var PLATFORM_NAMES = { claude: "Claude", codex: "Codex", antigravity: "Antigravity" };
var TIER = /^([A-Za-z]+)[\s_-]*(\d+x)$/;
var platformName = (p) => PLATFORM_NAMES[p];
var planLabel = (plan) => {
  const m = TIER.exec(plan), text = m ? `${m[1].toLowerCase()} ${m[2]}` : plan.toLowerCase();
  return text.charAt(0).toUpperCase() + text.slice(1);
};
function planDisplay(platform, pol, acct) {
  if (platform === "antigravity") return platformName(platform);
  const p = planOf(pol, acct);
  return p ? `${platformName(platform)} ${planLabel(p)}` : null;
}
var accountName = (platform, acct, alias) => alias && !alias.includes("@") ? alias : platform === "codex" ? platformName("codex") : acct;
function buildToday(recs, plan, fits) {
  const byModel = /* @__PURE__ */ new Map(), byHour = /* @__PURE__ */ new Map();
  for (const r of recs) {
    const tok = r.tokens.reduce((s, n) => s + n, 0), m = byModel.get(r.fam) ?? { usd: 0, paid: false, tokens: 0 };
    m.tokens += tok;
    if (r.usd !== null) {
      m.paid = true;
      m.usd += r.usd;
      if (r.usd > 0) {
        const h = localHourStart(r.t);
        byHour.set(h, (byHour.get(h) ?? 0) + r.usd);
      }
    }
    byModel.set(r.fam, m);
  }
  const models = [...byModel].map(([model, m]) => ({ model, usd: m.paid ? m.usd : null, mtok: m.tokens / 1e6 })).sort((a, b) => Number(a.usd === null) - Number(b.usd === null) || (b.usd ?? 0) - (a.usd ?? 0) || b.mtok - a.mtok);
  const hours = [...byHour].filter(([, usd]) => usd > 0).sort((a, b) => a[0] - b[0]);
  let share = models.length ? 0 : null;
  if (share !== null) {
    const planFit = fits.plans[plan];
    for (const { fam, quotaUsd } of recs) {
      if (quotaUsd === 0) continue;
      const w7 = planFit?.[fam]?.w7;
      if (quotaUsd === null || w7 == null) {
        share = null;
        break;
      }
      share += pctOf(quotaUsd, w7);
    }
  }
  return { share_week: share, models, hours };
}
function buildQuota(raw, est, actualEst, acct, quota, reset, since, now, lenS = WINDOW_S[quota]) {
  const { used: usedKey, reset: resetKey } = QUOTAS[quota], r = est.findLast((x) => x[usedKey] != null), rActual = actualEst.findLast((x) => x[usedKey] != null), rawUsed = !r ? null : reset !== null && reset <= now ? rActual?.[usedKey] ?? r[usedKey] : r[usedKey], actualReset = rActual ? truncOrNull(rActual[resetKey]) : null, unstarted = rActual != null && windowUnstarted(rActual.t, rawUsed, actualReset, quota, lenS), effectiveReset = unstarted ? null : reset, expired = effectiveReset !== null && effectiveReset <= now, used = !r ? null : expired ? rActual?.[usedKey] ?? r[usedKey] : r[usedKey];
  return {
    used,
    reset: effectiveReset,
    length: lenS,
    rate: rateOf(expired ? actualEst : est, acct, quota, effectiveReset),
    runs: buildRuns(
      raw.filter((x) => x.t >= since),
      quota
    )
  };
}
async function buildLiveData(now = Date.now() / 1e3, opts = {}) {
  const logFile = opts.log ?? usageLog(), dataDir = opts.dataDir ?? reportDataDir(), dayStart = Math.floor(new Date(now * 1e3).setHours(0, 0, 0, 0) / 1e3), since7d = now - WINDOW_S["7d"], since5h = now - WINDOW_S["5h"], usageSince = Math.min(dayStart, now - RATE_S["7d"]);
  const byPlatform = recentLog(logFile, since7d);
  const meters = Object.fromEntries(PLATFORMS.map((p) => [p, loadMeters(since7d, p, byPlatform).filter((r) => r.t <= now)]));
  const fits = readFits(), pol = policies();
  const spend = {};
  await Promise.all(
    PLATFORMS.filter((p) => meters[p].length > 0).map(async (p) => {
      spend[p] = (await loadUsage(usageSince, p)).recs.filter((r) => r.t <= now);
    })
  );
  const built = buildAccounts(meters, now, fits, spend);
  const byBuilt = /* @__PURE__ */ new Map();
  for (const a of built) {
    const mine = byBuilt.get(a.platform);
    if (mine) mine.push(a);
    else byBuilt.set(a.platform, [a]);
  }
  const accounts = [];
  for (const platform of PLATFORMS) {
    const list = byBuilt.get(platform);
    if (!list?.length) continue;
    const rows = meters[platform].filter((r) => r.acct), rawBy = byAcct(rows), planBy = new Map(list.map((a) => [a.acct, a.plan])), estBy = byAcct(
      liveRows(
        rows,
        spend[platform] ?? null,
        (ac) => ac && planBy.has(ac) ? weights5(fits, planBy.get(ac)) : null,
        (ac) => ac && planBy.has(ac) ? kValue(fits.k75[planBy.get(ac)]) : null,
        platform,
        now,
        usageSince
      )
    ), spendBy = byAcct((spend[platform] ?? []).filter((r) => r.t >= dayStart));
    for (const a of list) {
      const raw = rawBy.get(a.acct), est = estBy.get(a.acct), actualEst = est.filter((r) => r.read_t === void 0), newest = raw.findLast((r) => r.used7 != null || r.used5 != null), r5 = est.findLast((r) => r.used5 != null);
      accounts.push({
        id: a.acct,
        name: accountName(platform, a.acct, a.name),
        plan: planDisplay(platform, pol, a.acct),
        platform,
        stopped: a.policy === "stop",
        read: newest ? Math.trunc(newest.t) : null,
        stale_after: STALE_MIN[platform] * 60,
        five: a.five === null ? null : buildQuota(raw, est, actualEst, a.acct, "5h", truncOrNull(r5?.reset5), since5h, now),
        week: buildQuota(raw, est, actualEst, a.acct, "7d", truncOrNull(a.week.reset), since7d, now, a.week.window_s),
        today: buildToday(spendBy.get(a.acct) ?? [], a.plan, fits),
        bank: a.bank && { count: a.bank.n, expires: Math.trunc(a.bank.expires), redeem: Math.trunc(a.bank.now ? now : a.bank.reset_at) }
      });
    }
  }
  accounts.sort((a, b) => Number(a.stopped) - Number(b.stopped) || PLATFORMS.indexOf(a.platform) - PLATFORMS.indexOf(b.platform) || byText(a.name, b.name) || byText(a.id, b.id));
  const prevGen = readDataGen(path2.join(dataDir, "live.js")), baseGen = Math.floor(now), gen = prevGen !== null && baseGen <= prevGen ? prevGen + 1 : baseGen;
  return {
    schema: LIVE_SCHEMA,
    kind: "live",
    gen,
    lang: resolveLang(opts.lang ?? replyLanguage()),
    history_gen: readDataGen(path2.join(dataDir, "history.js")),
    conv_months: readConvMonths(dataDir),
    day_start: dayStart,
    accounts
  };
}
async function writeLiveData(now = Date.now() / 1e3, opts = {}) {
  const dataDir = opts.dataDir ?? reportDataDir(), data = await buildLiveData(now, { ...opts, dataDir }), file = path2.join(dataDir, "live.js");
  fs2.mkdirSync(dataDir, { recursive: true });
  writeFileAtomic(file, formatDataScript(data));
  return { file, data };
}

// plugins/agent-pm-kit/lib/quota/report/history-data.ts
var HISTORY_SCHEMA = LIVE_SCHEMA;
var BY_HOUR_MIN_DAYS = 2;
var RECENT_DAYS = 6;
var TITLE_MAX = 80;
var TOKEN_MIN = 0.05;
var TREND_MIN_PTS = 3;
var TOD_GRID = 97;
var DAY_H = 24;
var TIERS = ["max20x", "max5x", "pro"];
var SCOPES = ["main", "subagent", "delegated", "guardian", "probe"];
var PARTS = ["lookup", "brief", ...STAGES, "total"];
var byText2 = (a, b) => a < b ? -1 : a > b ? 1 : 0;
var sum = (v) => {
  let s = 0;
  for (const x of v) s += x;
  return s;
};
var poolKey = ({ platform, plan }) => platform === DEFAULT_PLATFORM ? `${platform}:${plan}` : platform;
var rounded = (v, digits) => Number(v.toFixed(digits));
var inverse = (v) => v > 0 ? 1 / v : Infinity;
var curve = (v) => v.map((x) => x === null || x === Infinity ? null : rounded(x, 4));
function todTrend(hours) {
  if (hours.length < TREND_MIN_PTS) return null;
  const grid = Array.from({ length: TOD_GRID }, (_, i) => DAY_H * i / (TOD_GRID - 1)), inverted = (v) => curve(v.map((x) => x === null ? null : inverse(x)));
  const at = hours.map((h) => new Date(h.t * 1e3).getHours() + 0.5), clock = [...new Set(at)], span = TREND_SPAN_S / 3600;
  const drawn = grid.map(
    (g) => clock.filter((c) => {
      const d = Math.abs(c - g) % DAY_H;
      return Math.min(d, DAY_H - d) < span;
    }).length >= 2
  ), shown = (v) => inverted(v.map((x, i) => drawn[i] ? x : null));
  const b = bootBand(
    at,
    hours.map((h) => h.du / h.usd),
    hours.map((h) => h.usd),
    grid,
    { span, period: DAY_H }
  );
  return [curve(grid), shown(b.fit), shown(b.hi), shown(b.lo)];
}
function usdOf(recs, of = (r) => r.usd) {
  let s = 0, lost = 0;
  for (const r of recs) {
    const x = of(r) ?? 0, next = s + x;
    lost += Math.abs(s) >= Math.abs(x) ? s - next + x : x - next + s;
    s = next;
  }
  return s + lost;
}
var pad2 = (n) => String(n).padStart(2, "0");
var localDay = (t) => {
  const d = new Date(t * 1e3);
  return `${String(d.getFullYear()).padStart(4, "0")}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
};
function addDays(day, n) {
  const [y, m, d] = day.split("-").map(Number), dt = new Date(y, m - 1, d + n);
  return `${String(dt.getFullYear()).padStart(4, "0")}-${pad2(dt.getMonth() + 1)}-${pad2(dt.getDate())}`;
}
var toBanded = ([value, lo, hi]) => ({ value, lo, hi });
var nonEmpty = (runs) => runs.length ? runs : null;
function modelSpendsOf(recs) {
  const byModel = /* @__PURE__ */ new Map();
  for (const r of recs) {
    const tok = sum(r.tokens), m = byModel.get(r.fam) ?? { recs: [], paid: false, tokens: 0 };
    m.recs.push(r);
    m.tokens += tok;
    if (r.usd !== null) m.paid = true;
    byModel.set(r.fam, m);
  }
  return [...byModel].map(([model, m]) => ({ model, usd: m.paid ? usdOf(m.recs) : null, mtok: m.tokens / 1e6 })).sort((a, b) => Number(a.usd === null) - Number(b.usd === null) || (b.usd ?? 0) - (a.usd ?? 0) || b.mtok - a.mtok || byText2(a.model, b.model));
}
function mapFlag(kind) {
  return kind === "other" ? "other_machine" : kind === "outlier" ? "outlier" : null;
}
function mapExclusion(e) {
  if (e.flag) return e.flag.kind === "other" ? "other_machine" : "outlier";
  if (e.tag === "left") return "unpriced";
  if (e.tag === "spend") return "low_spend";
  if (e.tag === "nostep") return "no_step";
  return e.detail?.includes("reset") ? "reset" : "gap";
}
function unitPrices(p, model, now) {
  if (p === DEFAULT_PLATFORM) {
    const r2 = PRICE[model];
    return r2 ? { input: r2[0], output: r2[1], cache_read: r2[2], cache_write_5m: r2[0] * CACHE_WRITE_5M_MULT, cache_write_1h: r2[0] * CACHE_WRITE_1H_MULT } : null;
  }
  if (p === "codex") {
    const r2 = CODEX_PRICE[model]?.[0];
    return r2 ? { input: r2[0], output: r2[1], cache_read: r2[2] } : null;
  }
  const r = antigravityPrices(now)[model];
  return r ? { input: r[0], output: r[1], cache_read: r[2], ...r[3] > 0 ? { cache_write_5m: r[3] } : {} } : null;
}
function delegatedTaskUsd(pool) {
  const byModel = /* @__PURE__ */ new Map();
  for (const [file, rs] of group(pool.recs, (r) => r.path)) {
    const s = pool.sessions.get(file);
    if (s?.scope !== "delegated") continue;
    const perModel = /* @__PURE__ */ new Map();
    for (const r of rs) {
      if (r.usd === null || r.fam in CODEX_FREE) continue;
      const list = perModel.get(r.fam);
      if (list) list.push(r);
      else perModel.set(r.fam, [r]);
    }
    let topModel = null, topUsd = 0;
    for (const [m, list] of perModel) {
      const u = usdOf(list, (r) => r.quotaUsd);
      if (u > topUsd || u === topUsd && u > 0 && topModel !== null && m < topModel) {
        topModel = m;
        topUsd = u;
      }
    }
    if (topModel !== null && topUsd > 0) {
      const vals = byModel.get(topModel);
      if (vals) vals.push(topUsd);
      else byModel.set(topModel, [topUsd]);
    }
  }
  const out = /* @__PURE__ */ new Map();
  for (const [m, vals] of byModel) {
    const med = medianOf(vals);
    if ("median" in med) out.set(m, med.median);
  }
  return out;
}
function buildQuotaAnalysis(pool, quota, taskUsd) {
  const fitData = pool.fits[quota], min = pool.ctx.min, models = [...new Set(pool.recs.map((r) => r.fam))].sort(byText2);
  const weights = [];
  const free = [];
  for (const model of models) {
    const kind = pool.ctx.kinds[model] ?? "priced";
    if (kind === "free") {
      const c = pool.free[quota], samples2 = c?.n ?? 0;
      if (!c?.w) {
        free.push({ model, per_mtok: null, unusable: samples2 < min ? "few" : "zero", samples: samples2, needed: min });
      } else if (c.rule === "keep") {
        free.push({ model, per_mtok: toBanded(c.w), unusable: null, samples: samples2, needed: min });
      } else {
        const fault = faultOf(c.w);
        free.push({ model, per_mtok: fault ? null : toBanded(c.w), unusable: fault, samples: samples2, needed: min });
      }
      continue;
    }
    if (kind === "unpriced") {
      weights.push({ model, pct_per_usd: null, unusable: "unpriced", task_usd: null, samples: 0, needed: min });
      continue;
    }
    const samples = fitData.samples[model] ?? 0, raw = fitData.fit.res[model];
    let pct_per_usd = null, unusable = null;
    if (!raw) {
      unusable = "few";
    } else {
      const fault = faultOf(raw);
      if (fault) unusable = fault;
      else pct_per_usd = toBanded(raw);
    }
    weights.push({ model, pct_per_usd, unusable, task_usd: taskUsd.get(model) ?? null, samples, needed: min });
  }
  const hoursData = pool.hours[quota], hours = [], unflagged = [];
  const daysByHour = /* @__PURE__ */ new Map();
  for (const [acct, series] of hoursData.series) {
    const flagged = hoursData.flagged.get(acct) ?? {};
    for (const h of series) {
      const excl = mapFlag(flagged[h.t]);
      hours.push({ t: h.t, account: String(acct ?? ""), usd: h.usd, pct: h.du, excluded: excl });
      if (excl === null) {
        unflagged.push({ t: h.t, usd: h.usdNow, du: h.du });
        const hr = new Date(h.t * 1e3).getHours(), set = daysByHour.get(hr) ?? /* @__PURE__ */ new Set();
        set.add(localDay(h.t));
        daysByHour.set(hr, set);
      }
    }
  }
  hours.sort((a, b) => a.t - b.t || byText2(a.account, b.account));
  const trend = todTrend(unflagged);
  const by_hour = [];
  for (let hour = 0; hour < 24; hour++) {
    const days = daysByHour.get(hour)?.size ?? 0;
    if (!days) continue;
    let usd_per_pct2 = null;
    if (days >= BY_HOUR_MIN_DAYS && trend) {
      const idx = hour * 4 + 2, val = trend[1][idx], lo = trend[2][idx], hi = trend[3][idx];
      if (val != null && lo != null && hi != null) usd_per_pct2 = { value: val, lo, hi };
    }
    by_hour.push({ hour, usd_per_pct: usd_per_pct2, days, needed: BY_HOUR_MIN_DAYS });
  }
  const totalUsd = sum(unflagged.map((h) => h.usd)), totalDu = sum(unflagged.map((h) => h.du));
  const usd_per_pct = totalDu > 0 ? totalUsd / totalDu : null;
  const excluded = pool.excluded.filter((e) => e.window === quota).sort((a, b) => a.t0 - b.t0 || a.t1 - b.t1 || byText2(String(a.acct ?? ""), String(b.acct ?? ""))).map((e) => ({ from: e.t0, to: e.t1, account: String(e.acct ?? ""), usd: e.usd, pct: e.du, why: mapExclusion(e) }));
  return {
    length: windowS(pool.rows.at(-1), quota),
    weights,
    free,
    by_hour,
    usd_per_pct,
    hours,
    fit: { intervals: fitData.fit.n, rms_pct: fitData.fit.rms, excluded }
  };
}
function buildTokenTypes(pool, now) {
  const model = pool.ctx.ref;
  if (!model) return null;
  const entry = pool.tokens[model], samples = entry?.n ?? 0, needed = pool.ctx.min;
  if (!entry || samples < needed) return { model, samples, needed, identified: false, types: [] };
  const { res, cond } = fit(entry.ivs, { minDollars: TOKEN_MIN }), rows = Object.entries(res), identified = rows.length > 0 && cond !== null && cond < COND_MAX && rows.every(([, w]) => w[1] > 0), five = pool.fits["5h"].fit.res[model]?.[0], unit = unitPrices(pool.platform, model, now);
  const types = [];
  for (const [k, w] of rows) {
    const u = unit?.[k];
    if (five === void 0 || u === void 0) continue;
    types.push({ type: k, pct_per_mtok: toBanded(w), expected: five * u });
  }
  return { model, samples, needed, identified, types };
}
function buildLevels(pool) {
  const lists = [...pool.levels.values()].filter((l) => l.length > 0);
  if (!lists.length) return [];
  const chosen = lists.find((l) => l.length > 1) ?? lists[0];
  return chosen.map((l) => ({ from: l.from === -Infinity ? null : Math.trunc(l.from), factor: l.factor, samples: l.n }));
}
function buildPlanAnalysis(pool, pol, now) {
  const UNKNOWN = "unknown-", unknown = pool.platform === DEFAULT_PLATFORM && pool.plan.startsWith(UNKNOWN) && planOf(pol, pool.plan.slice(UNKNOWN.length)) === null, name = pool.platform === DEFAULT_PLATFORM ? unknown ? null : `${platformName(DEFAULT_PLATFORM)} ${planLabel(pool.plan)}` : platformName(pool.platform);
  const accounts = [.../* @__PURE__ */ new Set([...pool.accts, ...pool.recs.map((r) => r.acct)])].filter((a) => a !== null).sort(byText2);
  const taskUsd = delegatedTaskUsd(pool);
  const byScope = spendGroups(pool.recs, (r) => pool.sessions.get(r.path).scope), filesByScope = group(new Set(pool.recs.map((r) => r.path)), (f) => pool.sessions.get(f).scope);
  const kinds = SCOPES.filter((k) => byScope.has(k)).map((kind) => {
    const g = byScope.get(kind);
    return { kind, usd: g.usd, mtok: g.tok / 1e6, sessions: filesByScope.get(kind).length };
  });
  return {
    id: poolKey(pool),
    name,
    platform: pool.platform,
    accounts,
    five: buildQuotaAnalysis(pool, "5h", taskUsd),
    week: buildQuotaAnalysis(pool, "7d", taskUsd),
    levels: buildLevels(pool),
    token_types: buildTokenTypes(pool, now),
    kinds
  };
}
var isStage = (key) => STAGES.includes(key);
function partOf(d, key) {
  if (key === "lookup") return d.A;
  if (key === "brief") return d.B_tok === null ? null : { tok: d.B_tok, usd: null };
  return key === "total" ? d.D : d.cost?.stages?.[key] ?? null;
}
var settled = (ds, key) => ds.flatMap((d) => d.running && (key === "total" || isStage(key)) ? [] : partOf(d, key) ?? []);
function ledgersFromRoutingLog(routingLogFile) {
  const seen = /* @__PURE__ */ new Set(), out = [];
  for (const r of readRows(routingLogFile)) {
    const root = r.project;
    if (!root || root === LEGACY) continue;
    const ledger = docsPaths(root).ledger, key = normPath(ledger);
    if (seen.has(key)) continue;
    seen.add(key);
    if (fs3.existsSync(ledger)) out.push(ledger);
  }
  return out;
}
function buildDispatches(pools, ledger) {
  const rawList = ledger === null ? [] : typeof ledger === "string" ? [ledger] : [...ledger];
  const seenFiles = /* @__PURE__ */ new Set(), ledgers = [];
  for (const f of rawList) {
    const key = normPath(f);
    if (seenFiles.has(key) || !fs3.existsSync(f)) continue;
    seenFiles.add(key);
    ledgers.push(f);
  }
  if (!ledgers.length) return null;
  const claude = pools.filter((p) => p.platform === DEFAULT_PLATFORM && (p.rows.length || p.recs.length));
  if (!claude.length) return null;
  const allRecs = claude.flatMap((p) => p.recs), files = new Set(allRecs.map((r) => r.path)), sessions = new Map(claude.flatMap((p) => [...p.sessions])), rows = ledgers.flatMap((f) => readLedger(f)), seenIds = /* @__PURE__ */ new Set(), ds = measure(rows, { recs: allRecs, sessions }).filter((d) => {
    if (!files.has(d.pm) || seenIds.has(d.id)) return false;
    seenIds.add(d.id);
    return true;
  });
  if (!ds.length) return null;
  const inStages = sum(STAGES.flatMap((s) => settled(ds, s).map((x) => x.tok)));
  const stages = PARTS.map((stage) => {
    const parts = settled(ds, stage), m = medianOf(parts.map((x) => x.tok)), u = medianOf(parts.flatMap((x) => x.usd ?? []));
    return {
      stage,
      count: m.n,
      median_tokens: "median" in m ? m.median : null,
      median_usd: "median" in u ? u.median : null,
      token_share: isStage(stage) && inStages ? sum(parts.map((x) => x.tok)) / inStages * 100 : null
    };
  });
  return { count: ds.length, stages };
}
function buildPrices(pools, now) {
  const seen = /* @__PURE__ */ new Set(), out = [];
  const present = new Set(pools.filter((p) => p.rows.length || p.recs.length).map((p) => p.platform));
  const add = (model, input, output, cache_read, cache_write_5m, cache_write_1h) => {
    if (seen.has(model)) return;
    seen.add(model);
    out.push({ model, input, output, cache_read, cache_write_5m, cache_write_1h });
  };
  for (const p of PLATFORMS) {
    if (!present.has(p)) continue;
    if (p === "claude") for (const [m, [i, o, cr]] of [...Object.entries(PRICE), ...Object.entries(VERSION_PRICE)]) add(m, i, o, cr, i * CACHE_WRITE_5M_MULT, i * CACHE_WRITE_1H_MULT);
    else if (p === "codex") for (const [m, [[i, o, cr]]] of Object.entries(CODEX_PRICE)) add(m, i, o, cr, null, null);
    else for (const [m, [i, o, cr, cw5]] of Object.entries(antigravityPrices(now))) add(m, i, o, cr, cw5 > 0 ? cw5 : null, null);
  }
  return out;
}
function buildMachines(pools) {
  const merged = /* @__PURE__ */ new Map();
  for (const p of pools)
    for (const r of p.recs) {
      const name = p.sessions.get(r.path).machine, prev = merged.get(name) ?? { usd: 0, responses: 0, last: 0 };
      prev.usd += r.usd ?? 0;
      prev.responses++;
      prev.last = Math.max(prev.last, r.t);
      merged.set(name, prev);
    }
  return [...merged].map(([name, m]) => ({ name: name === LOCAL ? null : name, usd: m.usd, responses: m.responses, last: m.last ? Math.trunc(m.last) : null })).sort((a, b) => Number(a.name !== null) - Number(b.name !== null) || byText2(a.name ?? "", b.name ?? ""));
}
function buildHistoryData(pools, now, opts = {}) {
  const pol = opts.pol ?? policies(), aliasOf = opts.aliasOf ?? ((a) => nameOf(a)), today = localDay(now), gen = opts.gen ?? Math.floor(now);
  let minT = Infinity;
  for (const p of pools) {
    for (const r of p.recs) if (r.t < minT) minT = r.t;
    for (const r of p.rows) if (r.t < minT) minT = r.t;
  }
  const since = Number.isFinite(minT) ? localDay(minT) : null;
  const acctData = /* @__PURE__ */ new Map();
  const slot = (platform, id) => {
    const key = `${platform}\0${id}`, cur = acctData.get(key) ?? { platform, id, rows: [], recs: [] };
    acctData.set(key, cur);
    return cur;
  };
  for (const p of pools) {
    for (const r of p.rows) if (r.acct) slot(p.platform, r.acct).rows.push(r);
    for (const r of p.recs) if (r.acct) slot(p.platform, r.acct).recs.push(r);
  }
  const accounts = [...acctData.values()].flatMap(({ platform, id, rows, recs }) => {
    rows.sort((a, b) => a.t - b.t);
    const five = buildRuns(rows, "5h"), week = buildRuns(rows, "7d"), fable = platform === DEFAULT_PLATFORM ? nonEmpty(buildRuns(rows, "7d", "fable7")) : null, hasTokens = recs.some((r) => sum(r.tokens) > 0);
    if (!five.length && !week.length && !fable && !hasTokens) return [];
    const byDay = /* @__PURE__ */ new Map();
    for (const r of recs) {
      const day = localDay(r.t);
      if (day >= today) continue;
      const list = byDay.get(day);
      if (list) list.push(r);
      else byDay.set(day, [r]);
    }
    const days = [...byDay].sort(([a], [b]) => byText2(a, b)).map(([day, list]) => ({ day, models: modelSpendsOf(list) }));
    return [
      {
        id,
        name: accountName(platform, id, aliasOf(id)),
        plan: planDisplay(platform, pol, id),
        platform,
        five,
        week,
        fable,
        days
      }
    ];
  }).sort((a, b) => PLATFORMS.indexOf(a.platform) - PLATFORMS.indexOf(b.platform) || byText2(a.name, b.name) || byText2(a.id, b.id));
  const UNKNOWN = "unknown-", rank = (plan) => {
    const i = TIERS.indexOf(plan);
    return i < 0 ? TIERS.length : i;
  };
  const livePools = pools.filter((p) => p.rows.length || p.recs.length).sort((a, b) => {
    const au = a.platform === DEFAULT_PLATFORM && a.plan.startsWith(UNKNOWN) && planOf(pol, a.plan.slice(UNKNOWN.length)) === null, bu = b.platform === DEFAULT_PLATFORM && b.plan.startsWith(UNKNOWN) && planOf(pol, b.plan.slice(UNKNOWN.length)) === null;
    return PLATFORMS.indexOf(a.platform) - PLATFORMS.indexOf(b.platform) || Number(au) - Number(bu) || rank(a.plan) - rank(b.plan) || byText2(a.plan, b.plan);
  });
  const plans = livePools.map((p) => buildPlanAnalysis(p, pol, now));
  return {
    schema: HISTORY_SCHEMA,
    kind: "history",
    gen,
    since,
    accounts,
    plans,
    dispatches: buildDispatches(pools, opts.ledger ?? null),
    prices: buildPrices(pools, now),
    machines: buildMachines(pools)
  };
}
var cleanTitle = (raw) => [...raw.trim().split(/\s+/).join(" ")].slice(0, TITLE_MAX).join("");
var rowTotals = (row) => {
  let usd = 0, mtok = 0;
  for (const d of row.days) {
    usd += d.usd ?? 0;
    mtok += d.mtok;
  }
  return { usd, mtok };
};
var sortConvRows = (rows) => rows.sort((a, b) => {
  const x = rowTotals(a), y = rowTotals(b);
  return y.usd - x.usd || y.mtok - x.mtok || byText2(a.id, b.id);
});
function buildConvFiles(pools, now, gen = Math.floor(now)) {
  const today = localDay(now), from = addDays(today, -RECENT_DAYS), allRows = [];
  for (const pool of pools) {
    for (const [file, rs] of group(pool.recs, (r) => r.path)) {
      const s = pool.sessions.get(file);
      const byKey = /* @__PURE__ */ new Map();
      for (const r of rs) {
        const day = localDay(r.t), account = String(r.acct ?? ""), model = r.fam, key = `${day}\0${account}\0${model}`, cur = byKey.get(key) ?? { day, account, model, recs: [], paid: false, tokens: 0 };
        cur.recs.push(r);
        cur.tokens += sum(r.tokens);
        if (r.usd !== null) cur.paid = true;
        byKey.set(key, cur);
      }
      const days = [...byKey.values()].map((g) => {
        const levels = pool.levels.get(g.account) ?? [], byLimit = [...group(g.recs, (r) => thenPerNow(levels, r.t))].map(([ratio, recs]) => ({ ratio, terms: termsOf(recs) }));
        const share = (quota) => byLimit.reduce((total, { ratio, terms }) => {
          const { value } = estimate(pool.ctx, quota, terms);
          return total === null || value === null ? null : total + value * ratio;
        }, 0);
        return {
          day: g.day,
          account: g.account,
          model: g.model,
          usd: g.paid ? usdOf(g.recs) : null,
          mtok: g.tokens / 1e6,
          share_five: share("5h"),
          share_week: share("7d")
        };
      }).sort((a, b) => byText2(a.day, b.day) || byText2(a.account, b.account) || byText2(a.model, b.model));
      allRows.push({
        id: s.id,
        platform: pool.platform,
        kind: s.scope,
        project: s.project || null,
        title: cleanTitle(s.title || s.prompt || s.id),
        days
      });
    }
  }
  const recentRows = [], byMonth = /* @__PURE__ */ new Map();
  for (const row of allRows) {
    const recDays = row.days.filter((d) => d.day >= from);
    if (recDays.length) recentRows.push({ ...row, days: recDays });
    const monthGroups = group(row.days, (d) => d.day.slice(0, 7));
    for (const [month, mDays] of monthGroups) {
      const list = byMonth.get(month) ?? [];
      list.push({ ...row, days: mDays });
      byMonth.set(month, list);
    }
  }
  const recent = { schema: HISTORY_SCHEMA, kind: "conv-recent", gen, from, rows: sortConvRows(recentRows) };
  const months = [...byMonth].sort(([a], [b]) => byText2(a, b)).map(([month, rows]) => ({ schema: HISTORY_SCHEMA, kind: "conv", gen, month, rows: sortConvRows(rows) }));
  return { recent, months };
}
function readConvMonthPayload(file) {
  let text;
  try {
    text = fs3.readFileSync(file, "utf8");
  } catch {
    return null;
  }
  const comma = text.indexOf(", "), end = text.lastIndexOf(");");
  if (comma < 0 || end <= comma) return null;
  try {
    const parsed = JSON.parse(text.slice(comma + 2, end));
    return parsed && parsed.kind === "conv" && Array.isArray(parsed.rows) ? parsed : null;
  } catch {
    return null;
  }
}
async function writeHistoryFiles(now = Date.now() / 1e3, opts = {}) {
  const dataDir = opts.dataDir ?? reportDataDir(), convDir = path3.join(dataDir, "conv"), historyFile = path3.join(dataDir, "history.js"), recentFile = path3.join(dataDir, "conv-recent.js"), pools = opts.pools ?? await loadRun(opts.poolOpts ?? POOL_DEFAULTS), ledger = opts.ledger === void 0 ? ledgersFromRoutingLog() : opts.ledger;
  const prevHistoryGen = readDataGen(historyFile), prevRecentGen = readDataGen(recentFile), baseGen = Math.floor(now), maxPrev = Math.max(prevHistoryGen ?? -1, prevRecentGen ?? -1), gen = maxPrev >= baseGen ? maxPrev + 1 : baseGen;
  const conv = buildConvFiles(pools, now, gen), history = buildHistoryData(pools, now, { ...opts.pol ? { pol: opts.pol } : {}, ledger, gen, ...opts.aliasOf ? { aliasOf: opts.aliasOf } : {} });
  fs3.mkdirSync(convDir, { recursive: true });
  const existingMonths = new Set(readConvMonths(dataDir)), builtMonths = new Set(conv.months.map((m) => m.month)), writtenMonths = [], unchangedMonths = [], keptMonths = [];
  for (const m of conv.months) {
    const file = path3.join(convDir, `${m.month}.js`), prev = readConvMonthPayload(file);
    if (prev && JSON.stringify(prev.rows) === JSON.stringify(m.rows)) {
      unchangedMonths.push(m.month);
      continue;
    }
    const prevMonthGen = prev?.gen ?? readDataGen(file), monthPayload = prevMonthGen !== null && m.gen <= prevMonthGen ? { ...m, gen: prevMonthGen + 1 } : m;
    writeFileAtomic(file, formatDataScript(monthPayload));
    writtenMonths.push(m.month);
  }
  for (const m of [...existingMonths].sort(byText2)) {
    if (builtMonths.has(m)) continue;
    keptMonths.push(m);
    opts.out?.(`history: kept data/conv/${m}.js (sources gone; left untouched)`);
  }
  writeFileAtomic(recentFile, formatDataScript(conv.recent));
  writeFileAtomic(historyFile, formatDataScript(history));
  return { historyFile, recentFile, writtenMonths, unchangedMonths, keptMonths, history, conv };
}

// plugins/agent-pm-kit/lib/quota/report/install.ts
import fs4 from "node:fs";
import os from "node:os";
import path4 from "node:path";
import { pathToFileURL } from "node:url";
var reportDir = (root = stateRoot()) => path4.join(root, "reports", "quota");
var SHIPPED_REL = path4.join("lib", "quota", "report", "web", "index.html");
function maxMtime(p) {
  const st = fs4.statSync(p, { throwIfNoEntry: false });
  if (!st) return 0;
  if (!st.isDirectory()) return st.mtimeMs;
  let hi = st.mtimeMs;
  for (const e of fs4.readdirSync(p, { withFileTypes: true })) {
    const m = maxMtime(path4.join(p, e.name));
    if (m > hi) hi = m;
  }
  return hi;
}
function newestPageSource(pluginRoot, buildTool) {
  return Math.max(maxMtime(path4.join(pluginRoot, "lib", "quota", "report")), maxMtime(buildTool));
}
async function installReportPage(opts = {}) {
  const dir = opts.reportDir ?? reportDir(), pluginRoot = opts.pluginRoot ?? PLUGIN_ROOT, target = path4.join(dir, "index.html"), shipped = path4.join(pluginRoot, SHIPPED_REL);
  if (fs4.existsSync(shipped)) {
    const next = fs4.readFileSync(shipped), same = fs4.existsSync(target) && fs4.readFileSync(target).equals(next);
    if (!same) {
      fs4.mkdirSync(dir, { recursive: true });
      writeFileAtomic(target, next);
    }
    return { file: target, installed: !same, source: "shipped" };
  }
  const buildTool = opts.buildTool ?? path4.resolve(pluginRoot, "..", "..", "tools", "build_page.ts");
  if (!fs4.existsSync(buildTool)) throw new Error(`built report page not found at ${shipped} and no tools/build_page.ts to build it`);
  const targetStat = fs4.statSync(target, { throwIfNoEntry: false });
  if (targetStat && targetStat.mtimeMs >= newestPageSource(pluginRoot, buildTool)) return { file: target, installed: false, source: "cached" };
  const mod = await import(pathToFileURL(buildTool).href);
  const tmp = fs4.mkdtempSync(path4.join(os.tmpdir(), "quota-page-"));
  try {
    const built = await mod.buildPage(tmp), next = fs4.readFileSync(built), same = fs4.existsSync(target) && fs4.readFileSync(target).equals(next);
    if (!same) {
      fs4.mkdirSync(dir, { recursive: true });
      writeFileAtomic(target, next);
    } else {
      const now = /* @__PURE__ */ new Date();
      fs4.utimesSync(target, now, now);
    }
    return { file: target, installed: !same, source: "built" };
  } finally {
    fs4.rmSync(tmp, { recursive: true, force: true });
  }
}

// plugins/agent-pm-kit/lib/quota/sample.ts
var SCRIPTS = path5.join(PLUGIN_ROOT, "skills", "delegation-orchestrator", "scripts");
var ENTRY = path5.join(SCRIPTS, "quota_sample.mjs");
var RUNNERS = { claude: run3, codex: run2, antigravity: run };
var command = (p, args, log) => [process.execPath, ENTRY, "--sampler", p, ...args, ...log ? ["--log", log] : []];
var SAMPLERS = {
  // per-minute readings, to fit quota use against token counts; 40 s poll bound, accounts in parallel
  claude: { cadenceS: 60, timeoutS: 50, argv: (log) => command("claude", ["--force", "--log-every", "50", "--all-accounts"], log) },
  // account/rateLimits/read of the codex app-server (no model call), 20 s exchange bound; its request limit is unknown, 300 s is what other clients poll at. Only with the codex CLI: a Claude-only host gets no failure every 5 min
  codex: {
    cadenceS: 300,
    timeoutS: 30,
    on: () => {
      const { exe, shim } = findExecutable("codex", { toolsJson: true });
      return (exe ?? shim) !== null;
    },
    argv: (log) => command("codex", ["--write"], log)
  },
  // agy's /usage (slash command, 0 tokens, ~2 s), 40 s bound, opt-in. 60 readings per 5 h window suffice for the fit at a fifth of the starts of 60 s; cost: a reset shows up to 5 min late
  antigravity: { cadenceS: 300, timeoutS: 50, on: () => readJson(path5.join(stateRoot(), "setup.json")).antigravity === true, argv: (log) => command("antigravity", ["--write"], log) }
};
var DUE_SLACK_S = 15;
var LOCK_STALE_S = 600;
var OVERRUN_KEEP = 100;
var FIT_REASON_CHARS = 200;
var FIT_TIMEOUT_S = 340;
var OUTDATED_FIT_RETRY_S = 3600;
var HISTORY_EVERY_S = 3600;
var HISTORY_TIMEOUT_S = 340;
var LIVE_SKIP_S = 45;
var HELP = `usage: quota_sample [--write] [--platform P]... [--log FILE] [--state-dir DIR]

Runs every platform's quota sampler that is due: one scheduled task for all platforms. Samples only; the verdict is quota_status.mjs.

Claude: every account, each ${SAMPLERS.claude.cadenceS} s (usage_refresh.mjs --all-accounts). Codex: each ${SAMPLERS.codex.cadenceS} s, only with \`codex\` installed; one login, its home $CODEX_HOME else ~/.codex. Antigravity: each ${SAMPLERS.antigravity.cadenceS} s, only when setup recorded your yes.
Rows -> <state>/usage-log.jsonl: t, used7, reset, used5, reset5, acct (12 hex of SHA-256 of the account uuid); codex and antigravity rows add platform.
Due: now - max(newest row of the platform in the log, its last attempt) >= cadence - ${DUE_SLACK_S} s. The log survives a lost state file; the attempt keeps a failing sampler at its own cadence.
Due samplers run in parallel, each with its own timeout (its process tree is killed); one failure never stops the others. Only platform, exit code and last stderr line print: a sampler's stdout carries account keys. Exit 1 if any due sampler failed.
Overlap: a lock file holding the pid; a run that finds a live holder exits 0; a lock whose pid is gone, or older than ${LOCK_STALE_S} s, is taken over = that run was killed at the task limit or crashed -> one row in overruns.jsonl + a printed line.
Fit: \`quota_fit.mjs --write-fits\` is due every fit.refresh_h, and at once (retried hourly) when fits.json was made by another parser version; starts detached, one at a time and not beside the hourly history build, ${FIT_TIMEOUT_S} s limit, never in the exit code. Its result is fit.log; a failed one is shown by route.mjs rank, quota_status and the pace hook.
After any sampling, accounts.json is rewritten when an override ended at a budget's 7 d reset or at stop's even rate, and when a subscription's last day (\`config.mjs accounts NAME ends DATE\`) has passed: that budget goes to policy stop, once per date, with one printed line.
Once a day, after the samplers, it removes from <state>/cache/quota-report/ the parses of deleted transcripts, fits unused for 30 days, and the old cache.bin.
Scheduled each minute by tools/schedule.mjs: \`node <state>/launch.mjs sample --write\`, 3 min limit, only while the user is logged on (Linux: linger).

Options:
  --write          run the due samplers (default: print what is due, run nothing)
  --platform P     only this platform (repeatable): ${Object.keys(SAMPLERS).join(", ")}
  --log FILE       usage log the samplers append to and due is read from (default <state>/usage-log.jsonl)
  --state-dir DIR  lock, attempts, overruns.jsonl, fit.lock, fit.log, history.lock, history.log (default <state>/cache/quota-sample)
Internal: --sampler P ARGS = one platform's sampler, as its child process; --fit-job = the detached fit; --history-job = the detached history build; --write-history = run writeHistoryFiles once
Reads: the usage log, the state directory, <state>/{accounts,setup,tools}.json, <state>/routing/fits.json
Writes: with --write the above; default nothing
Default: dry-run
`;
var nowS = () => Date.now() / 1e3;
var isNum = (v) => typeof v === "number" && Number.isFinite(v);
var reason = (e) => e?.message ?? String(e);
var lastLine = (s) => s.trim().split(/\r?\n/).at(-1);
var stateFile = (dir) => path5.join(dir, "state.json");
var writeJson = (file, v) => writeFileAtomic(file, `${JSON.stringify(v, null, 2)}
`);
var updateState = (dir, change) => writeJson(stateFile(dir), { ...readJson(stateFile(dir)), ...change });
var time = (v) => isNum(v) ? v : 0;
function newestRows(log, platforms) {
  const want = new Set(platforms), out = {};
  if (want.size)
    for (const r of logRows(log)) {
      const p = rowPlatform(r);
      if (want.delete(p)) out[p] = r.t;
      if (!want.size) break;
    }
  return out;
}
var dueAt = (now, last, everyS) => last ? { age: now - last, due: now - last >= everyS - DUE_SLACK_S } : { age: null, due: true };
var ageText = (age) => age === null ? "never" : `${age.toFixed(0)} s`;
function lockHeld(file, now, staleS = LOCK_STALE_S) {
  if (!fs5.existsSync(file)) return false;
  const rec = readJson(file), pid = time(rec.pid);
  return pid > 0 && alive(pid) && now - time(rec.t) < staleS;
}
function takeLock(file, now, due, staleS = LOCK_STALE_S) {
  let prev = null;
  for (let i = 0; i < 2; i++) {
    try {
      fs5.writeFileSync(file, JSON.stringify({ pid: process.pid, t: Math.trunc(now), due }), { flag: "wx" });
      return { held: true, prev };
    } catch (e) {
      if (e.code !== "EEXIST") throw e;
    }
    const rec = readJson(file), pid = time(rec.pid);
    if (pid > 0 && alive(pid) && now - time(rec.t) < staleS) return { held: false, prev: null };
    prev = rec;
    fs5.rmSync(file, { force: true });
  }
  return { held: false, prev };
}
function recordOverrun(dir, prev, now) {
  const file = path5.join(dir, "overruns.jsonl"), started = isNum(prev.t) ? prev.t : null, row = { t: Math.trunc(now), pid: prev.pid ?? null, started, due: prev.due ?? null };
  const msg = `previous run did not finish (pid ${row.pid}, started ${started ? `${(now - started).toFixed(0)} s ago` : "unknown"}, due ${JSON.stringify(row.due)}): killed at the task time limit or crashed`;
  try {
    const old = fs5.existsSync(file) ? fs5.readFileSync(file, "utf8").split("\n").filter(Boolean).slice(-(OVERRUN_KEEP - 1)) : [];
    fs5.writeFileSync(file, [...old, JSON.stringify(row)].map((l) => `${l}
`).join(""));
    return msg;
  } catch (e) {
    return `${msg}; overruns.jsonl not written: ${reason(e)}`;
  }
}
function endWindowOverrides(log, now) {
  const file = accountsFile(), entries = readJson(file).accounts, pending = isObj(entries) ? Object.keys(entries).filter((a) => windowBound(entries[a])) : [];
  const latest = latest7d(pending, null, log);
  if (!Object.keys(latest).length) return false;
  const bank = Object.fromEntries(
    Object.keys(latest).filter((a) => stopEven(entries, a)).map((a) => [a, bankRows(latest[a].row, log)])
  );
  return locked(`${file}.lock`, () => {
    const obj = readJson(file);
    if (!isObj(obj.accounts)) return false;
    const pol = obj.accounts, reset = endAtWindowReset(pol, latest), even = endAtEvenRate(pol, latest, now, bank);
    if (reset || even) writeJson(file, obj);
    return reset || even;
  });
}
function stopEnded(dir, now, out) {
  const entries = readJson(accountsFile()).accounts, today = localDate(now), done = readJson(stateFile(dir)).ended ?? {};
  for (const [budget, e] of Object.entries(isObj(entries) ? entries : {})) {
    const ends = isObj(e) ? e.ends : null;
    if (typeof ends !== "string" || ends >= today || done[budget] === ends || !stopBudget(budget, void 0, now)) continue;
    done[budget] = ends;
    updateState(dir, { ended: done });
    out(`accounts: ${nameOf(budget) ?? budget}: subscription ended ${ends} -> policy stop`);
  }
}
var fitsFile = () => path5.join(stateRoot(), "routing", "fits.json");
var startJob = (flag, dir) => {
  startDetached(process.execPath, [ENTRY, flag, "--state-dir", path5.resolve(dir)]);
};
var fitDetached = (dir) => startJob("--fit-job", dir);
var historyDetached = (dir) => startJob("--history-job", dir);
async function detachedJob(dir, { name, argv, now = nowS(), timeoutS, yieldTo }) {
  fs5.mkdirSync(dir, { recursive: true });
  const staleS = Math.max(LOCK_STALE_S, timeoutS + 60);
  if (yieldTo && lockHeld(path5.join(dir, yieldTo), now, staleS)) return 0;
  const lock = path5.join(dir, `${name}.lock`), { held, prev } = takeLock(lock, now, [name], staleS);
  if (!held) return 0;
  const msgs = prev ? [recordOverrun(dir, prev, now)] : [];
  try {
    const r = await runToFiles(argv, { timeoutMs: timeoutS * 1e3 }), rc = r.status ?? 1, tail = lastLine(r.stderr);
    msgs.push(r.timedOut ? `timeout after ${timeoutS} s` : r.error ? `start failed: ${r.error}` : `rc ${rc}`);
    if (rc && tail) msgs.push(tail);
    writeJson(path5.join(dir, `${name}.log`), { t: Math.trunc(now), rc, msg: msgs.join("; ").slice(0, FIT_REASON_CHARS) });
    return rc;
  } finally {
    fs5.rmSync(lock, { force: true });
  }
}
async function fitJob(dir, { now = nowS(), argv = [process.execPath, path5.join(SCRIPTS, "quota_fit.mjs"), "--write-fits"], timeoutS = FIT_TIMEOUT_S } = {}) {
  return detachedJob(dir, { name: "fit", argv, now, timeoutS });
}
async function historyJob(dir, { now = nowS(), argv = [process.execPath, ENTRY, "--write-history"], timeoutS = HISTORY_TIMEOUT_S } = {}) {
  return detachedJob(dir, { name: "history", argv, now, timeoutS, yieldTo: "fit.lock" });
}
async function sourcesMoved(since, logFile) {
  if (!since) return fs5.existsSync(logFile);
  const logStat = fs5.statSync(logFile, { throwIfNoEntry: false });
  if (logStat && logStat.mtimeMs / 1e3 > since) return true;
  for (const { dir } of usageRoots()) {
    for (const s of await filesUnder(dir, (n) => n.endsWith(".jsonl"))) if (s.mtime > since) return true;
  }
  for (const s of await rollouts(configDir())) if (s.mtime > since) return true;
  for (const d of antigravityDbs(antigravityUsageRoots())) if (d.mtime > since) return true;
  return false;
}
async function sample({
  platforms,
  log = null,
  dir,
  write,
  now = nowS(),
  out = (l) => {
    process.stdout.write(`${l}
`);
  },
  samplers = SAMPLERS,
  startFit = fitDetached,
  startHistory = historyDetached,
  historyMoved = sourcesMoved,
  writeLive = async (t, logFile) => {
    await writeLiveData(t, { log: logFile });
  },
  elapsedS
}) {
  const started = Date.now(), elapsed = elapsedS ?? (() => (Date.now() - started) / 1e3);
  const wanted = platforms ?? Object.keys(samplers), on = wanted.filter((p) => samplers[p].on?.() ?? true), logFile = log ?? usageLog();
  for (const p of wanted) if (!on.includes(p)) out(`${p}: off (not installed, or no yes recorded by setup)`);
  const state = readJson(stateFile(dir)), newest = newestRows(logFile, on);
  const names = on.filter((p) => {
    const every = samplers[p].cadenceS, { age, due } = dueAt(now, Math.max(newest[p] ?? 0, time(state[p])), every);
    out(`${p}: ${due ? "due" : "not due"} (age ${ageText(age)}, cadence ${every} s)`);
    return due;
  });
  const refreshH = effective("delegation-orchestrator")["fit.refresh_h"], fits = readJson(fitsFile()), outdated = time(fits.written) > 0 && fits.parser !== PARSER_VERSION, fit2 = outdated ? dueAt(now, time(state.fit), OUTDATED_FIT_RETRY_S) : dueAt(now, Math.max(time(state.fit), time(fits.written)), refreshH * 3600);
  out(`fit: ${fit2.due ? "due" : "not due"} (age ${ageText(fit2.age)}, ${outdated ? "fits.json of another version, retry 1 h" : `refresh ${refreshH} h`})`);
  const lastHistory = Math.max(time(state.history), readDataGen(path5.join(reportDataDir(), "history.js")) ?? 0), hist = dueAt(now, lastHistory, HISTORY_EVERY_S);
  out(`history: ${hist.due ? "due" : "not due"} (age ${ageText(hist.age)}, refresh 1 h)`);
  if (!write) {
    out("dry-run: nothing run (add --write)");
    return 0;
  }
  fs5.mkdirSync(dir, { recursive: true });
  let fitStarted = false;
  if (fit2.due && lockHeld(path5.join(dir, "history.lock"), now)) {
    out("fit: waits (history running)");
  } else if (fit2.due && fs5.existsSync(logFile)) {
    try {
      updateState(dir, { fit: Math.trunc(now) });
      startFit(dir);
      fitStarted = true;
      out("fit: started (detached)");
    } catch (e) {
      out(`fit: start failed: ${reason(e)}`);
    }
  }
  if (hist.due && fs5.existsSync(logFile)) {
    if (fitStarted || lockHeld(path5.join(dir, "fit.lock"), now)) {
      out("history: skipped (fit running)");
    } else if (await historyMoved(lastHistory, logFile)) {
      try {
        updateState(dir, { history: Math.trunc(now) });
        startHistory(dir);
        out("history: started (detached)");
      } catch (e) {
        out(`history: start failed: ${reason(e)}`);
      }
    } else {
      out("history: skipped (no source moved)");
    }
  }
  if (!names.length) return 0;
  const lock = path5.join(dir, "lock"), { held, prev } = takeLock(lock, now, names);
  if (prev) out(recordOverrun(dir, prev, now));
  if (!held) {
    out("another run holds the lock: exit 0");
    return 0;
  }
  try {
    updateState(dir, Object.fromEntries(names.map((p) => [p, Math.trunc(now)])));
    let rc = 0;
    const failed = {};
    const results = await Promise.all(names.map((p) => runToFiles(samplers[p].argv(log), { timeoutMs: samplers[p].timeoutS * 1e3 })));
    for (const [i, r] of results.entries()) {
      const p = names[i], tail = lastLine(r.stderr), code = r.status ?? 1;
      const why = r.timedOut ? `timeout after ${samplers[p].timeoutS} s${tail ? `: ${tail}` : ""}` : r.error ? `start failed: ${r.error}` : tail;
      out(`${p}: rc ${code}${code && why ? ` (${why})` : ""}`);
      if (code) {
        rc = 1;
        failed[p] = { t: Math.trunc(now), rc: code, msg: (why || `rc ${code}`).slice(0, FIT_REASON_CHARS) };
      }
    }
    if (Object.keys(failed).length) {
      const cur = readJson(stateFile(dir));
      const prevFailed = isObj(cur.failed) ? cur.failed : {};
      updateState(dir, { failed: { ...prevFailed, ...failed } });
    }
    for (const [what, step] of [
      [
        "window-reset end",
        () => {
          if (endWindowOverrides(logFile, now)) out("accounts: 7d window reset -> ended overrides / reset-at written");
        }
      ],
      ["subscription end", () => stopEnded(dir, now, out)]
    ]) {
      try {
        step();
      } catch (e) {
        out(`accounts: ${what} not written: ${reason(e)}`);
        rc = 1;
      }
    }
    const spent = elapsed();
    if (spent > LIVE_SKIP_S) {
      out(`live: skipped (run took ${spent.toFixed(0)} s > ${LIVE_SKIP_S} s)`);
    } else {
      try {
        await writeLive(now + spent, logFile);
      } catch (e) {
        out(`live: not written: ${reason(e)}`);
      }
    }
    if (now - time(state.sweep) >= SWEEP_EVERY_S) {
      updateState(dir, { sweep: Math.trunc(now) });
      const n = sweep(now);
      if (n) out(`cache: ${n} unused file(s) removed`);
    }
    return rc;
  } finally {
    fs5.rmSync(lock, { force: true });
  }
}
async function main(argv) {
  if (argv[0] === "--sampler") {
    const runner = RUNNERS[argv[1]];
    return runner ? runner(argv.slice(2)) : 2;
  }
  let v;
  try {
    v = parseArgs({
      args: [...argv],
      options: { write: { type: "boolean" }, platform: { type: "string", multiple: true }, log: { type: "string" }, "state-dir": { type: "string" }, "fit-job": { type: "boolean" }, "history-job": { type: "boolean" }, "write-history": { type: "boolean" }, help: { type: "boolean", short: "h" } }
    }).values;
    const unknown = (v.platform ?? []).filter((p) => !Object.hasOwn(SAMPLERS, p));
    if (unknown.length) throw new Error(`unknown platform ${unknown.join(", ")}; known: ${Object.keys(SAMPLERS).join(", ")}`);
  } catch (e) {
    process.stderr.write(`quota_sample: ${reason(e)}
`);
    return 2;
  }
  if (v.help) {
    process.stdout.write(HELP);
    return 0;
  }
  const dir = v["state-dir"] ?? path5.join(stateRoot(), "cache", "quota-sample");
  if (v["fit-job"]) {
    await fitJob(dir);
    return 0;
  }
  if (v["history-job"]) {
    await historyJob(dir);
    return 0;
  }
  if (v["write-history"]) {
    try {
      await installReportPage();
    } catch (e) {
      process.stdout.write(`page: not installed: ${reason(e)}
`);
    }
    await writeHistoryFiles(nowS(), {
      out: (l) => {
        process.stdout.write(`${l}
`);
      }
    });
    return 0;
  }
  return sample({ ...v.platform ? { platforms: v.platform } : {}, log: v.log ?? null, dir, write: v.write ?? false });
}

export {
  fill,
  plain,
  resolveLang,
  textsOf,
  reportDataDir,
  readDataGen,
  readLiveFile,
  writeLiveData,
  writeHistoryFiles,
  reportDir,
  installReportPage,
  LOCK_STALE_S,
  HISTORY_TIMEOUT_S,
  lockHeld,
  takeLock,
  main
};
//# sourceMappingURL=chunk-24NECVU6.mjs.map
