import {
  CHARS_PER_TOKEN,
  STAGES,
  ktok,
  measure,
  medianOf
} from "./chunk-LGT6IOU6.mjs";
import {
  COND_MAX,
  EST_BAND_MAX,
  FABLE,
  MIN_DOLLARS,
  UNPRICED_COL,
  estimate,
  faultOf,
  fitRatio,
  group,
  holding,
  modelSpend,
  ownerShares,
  spendGroups,
  termsOf
} from "./chunk-DOMKS5HW.mjs";
import {
  MIN_RATE_SPAN_S,
  RATE_S
} from "./chunk-HGRCO6YZ.mjs";
import {
  readLedger
} from "./chunk-GU7OSSWG.mjs";
import {
  CACHE_WRITE_1H_MULT,
  CACHE_WRITE_5M_MULT,
  CODEX_FREE,
  CODEX_PRICE,
  DEFAULT_PLATFORM,
  EXCLUDE,
  FABLE_ALLOWANCE_PCT,
  HUBER_C,
  LOCAL,
  OTHER_LOCAL_SHARE,
  OTHER_TAIL_K,
  OUTLIER_K,
  PRICE,
  QUOTAS,
  RATIO_MIN_DPCT,
  ROUND_BOUND,
  ROUND_SD,
  T3_PRICE,
  TOKEN_TYPES,
  TREND_SPAN_S,
  bootBand,
  fit,
  linearPct,
  lowerBound,
  planOf,
  policies,
  ratioBand,
  sameWindow,
  usageRoots
} from "./chunk-BNF2776E.mjs";
import {
  effective,
  policyOf
} from "./chunk-I3RYAIOW.mjs";
import {
  quotaGroup
} from "./chunk-G4PVGOS6.mjs";
import {
  PLUGIN_ROOT
} from "./chunk-5IZVCS4I.mjs";
import {
  NAME,
  stateRoot
} from "./chunk-2PWBDHSI.mjs";

// plugins/agent-pm-kit/lib/quota/report/text.ts
import fs from "node:fs";
import path from "node:path";
var REPORT_DIR = path.join(PLUGIN_ROOT, "lib", "quota", "report");
var LANGUAGES = { en: "en", "zh-TW": "zh-Hant-TW" };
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
function textsOf(code) {
  const asked = (code ?? "").trim(), low = asked.toLowerCase(), name = low.startsWith("zh") ? "zh-TW" : "en";
  const list = JSON.parse(fs.readFileSync(path.join(REPORT_DIR, "strings", `${name}.json`), "utf8"));
  return { lang: LANGUAGES[name], fallback: name === "en" && low && low.split("-")[0] !== "en" ? asked : null, list, t: (key, fields) => fields ? fill(list[key], fields) : list[key] };
}
var reasonText = ({ list }, reason) => Object.entries(list.reasons).find(([k]) => reason.startsWith(k))?.[1] ?? reason;
var ENTITIES = { lt: "<", gt: ">", amp: "&", quot: '"' };
var plain = (text) => text.replace(/&(?:#(\d+)|(lt|gt|amp|quot));/g, (_, code, name) => code ? String.fromCodePoint(Number(code)) : ENTITIES[name]);

// plugins/agent-pm-kit/lib/quota/report/icons.ts
import fs2 from "node:fs";
import path2 from "node:path";
var MARKS = ["claude", "openai", "gemini", "antigravity"];
var GLYPH = { claude: "C", openai: "O", gemini: "G", antigravity: "A" };
var BRANDS = [
  ["claude", /claude|opus|fable|haiku|sonnet/i],
  ["openai", /gpt|codex|openai/i],
  ["gemini", /gemini/i]
];
var PLATFORM_MARK = { claude: "claude", codex: "openai", antigravity: "antigravity" };
var brandMarks = (name) => BRANDS.filter(([, rx]) => rx.test(name)).map(([mark]) => mark);
var orPlatform = (marks, platform) => marks.length ? marks : [PLATFORM_MARK[platform]];
var modelMarks = (platform, model) => orPlatform(brandMarks(model), platform);
var ownerMarks = (platform, owner) => orPlatform(platform === "antigravity" ? brandMarks(owner ?? "") : [], platform);
var NAME_RX = "[A-Za-z_][\\w.-]*(?::[A-Za-z_][\\w.-]*)?";
var TOKEN = new RegExp(`<!--(?:(?!--)[\\s\\S])*-->|<!\\[CDATA\\[[\\s\\S]*?\\]\\]>|<\\?[\\s\\S]*?\\?>|</(${NAME_RX})\\s*>|<(${NAME_RX})((?:\\s+${NAME_RX}\\s*=\\s*(?:"[^"<]*"|'[^'<]*'))*)\\s*(/?)>|[^<]+`, "y");
var ATTR = new RegExp(`(${NAME_RX})\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "g");
var XML_ENTITY = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };
var Malformed = class extends Error {
};
function decoded(text) {
  return text.replace(/&(?:#x([\da-fA-F]+)|#(\d+)|(\w+));|&/g, (whole, hex, dec, name) => {
    const code = hex ? parseInt(hex, 16) : dec ? Number(dec) : null;
    if (code !== null ? code === 0 || code > 1114111 : !Object.hasOwn(XML_ENTITY, name ?? "")) throw new Malformed(whole);
    return code !== null ? String.fromCodePoint(code) : XML_ENTITY[name];
  });
}
function parseXml(source) {
  const text = source.replace(/^\uFEFF/, ""), top = { tag: "", attrs: /* @__PURE__ */ new Map(), children: [] }, open = [{ el: top, prefixes: /* @__PURE__ */ new Set(["xml"]) }];
  for (TOKEN.lastIndex = 0; TOKEN.lastIndex < text.length; ) {
    const m = TOKEN.exec(text);
    if (!m) throw new Malformed("token");
    const [all, closed, tag, rawAttrs, selfClosed] = m, { el, prefixes } = open.at(-1);
    if (closed !== void 0) {
      if (open.length < 2 || el.tag !== closed) throw new Malformed(closed);
      open.pop();
    } else if (tag !== void 0) {
      const attrs = /* @__PURE__ */ new Map();
      for (const [, name, a, b] of rawAttrs.matchAll(ATTR)) {
        if (attrs.has(name)) throw new Malformed(name);
        attrs.set(name, decoded((a ?? b).replace(/[\t\r\n]/g, " ")));
      }
      const known = /* @__PURE__ */ new Set([...prefixes, ...[...attrs.keys()].filter((k) => k.startsWith("xmlns:")).map((k) => k.slice(6))]);
      if ([tag, ...attrs.keys()].some((n) => n.includes(":") && !n.startsWith("xmlns:") && !known.has(n.split(":")[0]))) throw new Malformed(tag);
      const child = { tag, attrs, children: [] };
      if (open.length === 1 && top.children.length) throw new Malformed("second root");
      el.children.push(child);
      if (!selfClosed) open.push({ el: child, prefixes: known });
    } else if (!all.startsWith("<")) {
      if (open.length === 1 && all.trim()) throw new Malformed("text outside the root");
      decoded(all);
    } else if (all.startsWith("<![CDATA[") && open.length === 1) throw new Malformed("CDATA outside the root");
  }
  if (open.length !== 1 || !top.children.length) throw new Malformed("end");
  return top.children[0];
}
var NUMBERS = "[-+0-9.eE%\\s,]*";
var SHAPES = /* @__PURE__ */ new Set(["path", "circle", "ellipse", "rect", "line", "polyline", "polygon", "g"]);
var SHAPE_ATTRS = Object.fromEntries(
  Object.entries({
    ...Object.fromEntries(["cx", "cy", "r", "rx", "ry", "x", "y", "width", "height", "x1", "y1", "x2", "y2", "points", "opacity", "fill-opacity"].map((k) => [k, NUMBERS])),
    d: "[MmLlHhVvCcSsQqTtAaZz0-9.eE,+\\-\\s]*",
    "fill-rule": "(?:nonzero|evenodd)",
    "clip-rule": "(?:nonzero|evenodd)",
    transform: `(?:\\s*(?:matrix|translate|scale|rotate|skewX|skewY)\\s*\\(${NUMBERS}\\)\\s*,?)*\\s*`
  }).map(([k, v]) => [k, new RegExp(`^${v}$`)])
);
var MARK_MAX = 64 << 10;
var LENGTH = /^\s*[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?\s*$/;
var IMAGE_ATTRS = { x: LENGTH, y: LENGTH, width: LENGTH, height: LENGTH, preserveAspectRatio: /^\s*(?:defer\s+)?(?:none|x(?:Min|Mid|Max)Y(?:Min|Mid|Max)(?:\s+(?:meet|slice))?)\s*$/ };
var IMAGE_HREF = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=\s]+)$/;
var BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
var MAGIC = {
  png: (b) => b.subarray(0, 8).equals(Buffer.from("\x89PNG\r\n\n", "latin1")),
  jpeg: (b) => b.subarray(0, 3).equals(Buffer.from([255, 216, 255])),
  webp: (b) => b.toString("latin1", 0, 4) === "RIFF" && b.toString("latin1", 8, 12) === "WEBP"
};
var HTML_ENTITY = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#x27;" };
var escapeHtml = (s) => s.replace(/[&<>"']/g, (c) => HTML_ENTITY[c]);
function rasterImage({ attrs }, xlink) {
  const isHref = (k) => k === "href" || xlink(k), names = [...attrs.keys()].filter((k) => k !== "xmlns" && !k.startsWith("xmlns:")), hrefs = names.filter(isHref);
  if (hrefs.length !== 1 || names.some((k) => !isHref(k) && !Object.hasOwn(IMAGE_ATTRS, k))) return "";
  const m = IMAGE_HREF.exec(attrs.get(hrefs[0])), data = m?.[2].replace(/\s+/g, "") ?? "";
  if (!m || !BASE64.test(data)) return "";
  const bytes = Buffer.from(data, "base64");
  if (!MAGIC[m[1]](bytes)) return "";
  let geometry = "";
  for (const [k, allowed] of Object.entries(IMAGE_ATTRS)) {
    const v = attrs.get(k);
    if (v === void 0) continue;
    if (!allowed.test(v)) return "";
    geometry += ` ${k}="${escapeHtml(v.trim().split(/\s+/).join(" "))}"`;
  }
  return `<image${geometry} href="data:image/${m[1]};base64,${bytes.toString("base64")}"/>`;
}
var XLINK = "http://www.w3.org/1999/xlink";
var localName = (tag) => tag.slice(tag.indexOf(":") + 1);
function shapesIn(el, xlinks) {
  return el.children.map((c) => {
    const tag = localName(c.tag), bound2 = new Set(xlinks);
    for (const [k, v] of c.attrs)
      if (k.startsWith("xmlns:")) {
        if (v === XLINK) bound2.add(k.slice(6));
        else bound2.delete(k.slice(6));
      }
    if (tag === "image") return rasterImage(c, (k) => k.endsWith(":href") && bound2.has(k.split(":")[0]));
    if (!SHAPES.has(tag)) return "";
    const attrs = [...c.attrs].filter(([k, v]) => Object.hasOwn(SHAPE_ATTRS, k) && SHAPE_ATTRS[k].test(v)).map(([k, v]) => ` ${k}="${escapeHtml(v)}"`).join("");
    if (tag !== "g") return `<${tag}${attrs}/>`;
    const inner = shapesIn(c, bound2);
    return inner && `<g${attrs}>${inner}</g>`;
  }).join("");
}
function markSymbol(name, text) {
  if ([...text].length > MARK_MAX || /<!\s*(DOCTYPE|ENTITY)/i.test(text)) return null;
  let root;
  try {
    root = parseXml(text);
  } catch (e) {
    if (e instanceof Malformed) return null;
    throw e;
  }
  if (localName(root.tag) !== "svg") return null;
  const box = (root.attrs.get("viewBox") ?? "").replaceAll(",", " ").trim().split(/\s+/);
  if (box.length !== 4 || !box.every((v) => LENGTH.test(v)) || Number(box[2]) <= 0 || Number(box[3]) <= 0) return null;
  const body = shapesIn(root, new Set([...root.attrs].filter(([k, v]) => k.startsWith("xmlns:") && v === XLINK).map(([k]) => k.slice(6))));
  if (!body) return null;
  return `<symbol id="ic-${name}" viewBox="${box.map((v) => Number(Number(v).toPrecision(6))).join(" ")}"><g fill="currentColor">${body}</g></symbol>`;
}
var letterSymbol = (name) => `<symbol id="ic-${name}" viewBox="0 0 16 16"><rect x="1" y="1" width="14" height="14" rx="3" fill="none" stroke="currentColor" stroke-width="1.5"/><text x="8" y="12" text-anchor="middle" font-family="sans-serif" font-size="10" font-weight="700" fill="currentColor">${GLYPH[name]}</text></symbol>`;
var iconsDir = () => path2.join(stateRoot(), "icons");
function userMark(name, dir = iconsDir()) {
  try {
    return markSymbol(name, new TextDecoder("utf-8", { fatal: true }).decode(fs2.readFileSync(path2.join(dir, `${name}.svg`))));
  } catch {
    return null;
  }
}
var iconDefs = (dir = iconsDir()) => `<svg class="icdefs" aria-hidden="true">${MARKS.map((m) => userMark(m, dir) ?? letterSymbol(m)).join("")}</svg>`;
function icon(marks, tier = "") {
  const s = marks.map((m) => `<svg class="ic" aria-hidden="true"><use href="#ic-${m}"/></svg>`).join("");
  return tier ? `<span class="icw" data-tier="${escapeHtml(tier)}">${s}</span>` : s;
}
var SIMPLE_ICONS_VERSION = "16.39.0";
var SLUG = { claude: "claude", gemini: "googlegemini" };
var iconUrl = (slug) => `https://cdn.jsdelivr.net/npm/simple-icons@${SIMPLE_ICONS_VERSION}/icons/${slug}.svg`;
var FETCH_MS = 3e4;
async function download(url) {
  const r = await fetch(url, { headers: { "User-Agent": `${NAME}-quota-report` }, signal: AbortSignal.timeout(FETCH_MS) });
  if (!r.ok) throw new Error(`HTTP ${r.status} ${r.statusText}`);
  const parts = [];
  let size = 0;
  for await (const part of r.body) {
    parts.push(part);
    if ((size += part.length) > 4 * MARK_MAX) break;
  }
  return Buffer.concat(parts);
}
async function fetchIcons(dir = iconsDir(), get = download) {
  const lines = [];
  let saved = 0;
  fs2.mkdirSync(dir, { recursive: true });
  for (const mark of MARKS) {
    const slug = SLUG[mark];
    if (!slug) {
      lines.push(`missing ${mark}: no Simple Icons slug, letter mark kept`);
      continue;
    }
    const url = iconUrl(slug);
    let text;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(await get(url));
    } catch (e) {
      lines.push(`missing ${mark}: ${url}: ${e.message}, letter mark kept`);
      continue;
    }
    if (markSymbol(mark, text) === null) {
      lines.push(`missing ${mark}: ${url}: not a usable SVG, letter mark kept`);
      continue;
    }
    const file = path2.join(dir, `${mark}.svg`);
    fs2.writeFileSync(file, text);
    saved++;
    lines.push(`saved ${file} (${url})`);
  }
  return { saved, lines };
}

// plugins/agent-pm-kit/lib/quota/report/data.ts
var per = (f) => ({ "5h": f("5h"), "7d": f("7d") });
var sum = (v) => {
  let s = 0;
  for (const x of v) s += x;
  return s;
};
var mtok = (recs) => sum(recs.map((r) => sum(r.tokens))) / 1e6;
function usdOf(recs) {
  let s = 0, lost = 0;
  for (const { usd } of recs) {
    const x = usd ?? 0, next = s + x;
    lost += Math.abs(s) >= Math.abs(x) ? s - next + x : x - next + s;
    s = next;
  }
  return s + lost;
}
var hourOf = (t) => Math.floor(t / 3600) * 3600;
var rounded = (v, digits) => Number(v.toFixed(digits));
var byText = (a, b) => a < b ? -1 : a > b ? 1 : 0;
var byOwner = (accts, f) => Object.fromEntries(accts.map((ac) => [String(ac), f(ac)]));
var FAMILIES = ["opus", "fable", "haiku", "sonnet"];
var HUES = Array.from({ length: 7 }, (_, i) => `--d${i + 1}`);
var OTHER_HUE = "--mu";
var TREND_MIN_PTS = 3;
var QUOTA_MIN_PTS = 2;
var TREND_GRID = 60;
var TOD_GRID = 97;
var DAY_H = 24;
var GEOMETRY = { H: 220, PAD_L: 52, PAD_R: 16, PAD_T: 14, PAD_B: 34, MIN_W: 420 };
var rules = () => ({ TREND_MIN_PTS, QUOTA_MIN_PTS, PCT_HEADROOM: 0.1, HOURLY_YMAX_Q: 0.95, RESET_PAD: 0.02, TOD_DAYS: 7, TZ_DEFAULT: ZONES[0], MIN_ACCT_INTERVALS: effective("delegation-orchestrator")["fit.min_intervals"], EST_FLOOR });
var EST_FLOOR = 0.01;
var RANGE_PRESETS = [
  ["24h", 86400],
  ["3d", 3 * 86400],
  ["7d", 7 * 86400],
  ["30d", 30 * 86400],
  ["all", null]
];
var defaultRange = () => effective("delegation-orchestrator")["report.default_range"];
var ZONES = ["local", "utc", "pt"];
var PACIFIC_HOUR = new Intl.DateTimeFormat("en-GB", { timeZone: "America/Los_Angeles", hour: "2-digit", hourCycle: "h23" });
var HOUR_IN = { local: (t) => new Date(t * 1e3).getHours(), utc: (t) => new Date(t * 1e3).getUTCHours(), pt: (t) => Number(PACIFIC_HOUR.format(t * 1e3)) };
var localDay = (t) => {
  const d = new Date(t * 1e3), two = (v) => String(v).padStart(2, "0");
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
};
var flagName = ({ t }, kind) => t(`flag_${kind}`);
var flagWhy = ({ t }, f) => f.rule === "bound" ? t("why_bound", { du: f.du, hi: f.hi, share: OTHER_LOCAL_SHARE, upper: f.upper }) : t("why_resid", { r: f.du - f.pred, k: OUTLIER_K, sigma: f.sigma });
function steps(rows, value, reset) {
  const runs = [];
  for (const r of rows) {
    if (r[value] == null) continue;
    const run = runs.at(-1);
    if (run && sameWindow(r[reset], run.at(-1)[reset])) run.push(r);
    else runs.push([r]);
  }
  return runs.map((run) => run.filter((r, i) => i === 0 || i === run.length - 1 || r[value] !== run[i - 1][value]).map((r) => [r.t, r[value]]));
}
function lineData(texts, rows, quota, marked = []) {
  const { used, reset } = QUOTAS[quota], accts = [...new Set(rows.map((r) => r.acct ?? null))], own = new Map(accts.map((ac) => [ac, rows.filter((r) => (r.acct ?? null) === ac)]));
  const fable = quota === "7d" ? accts.map((a) => ({ a, win: steps(own.get(a), "fable7", reset) })).filter((f) => f.win.length) : [];
  const read = new Map(
    accts.filter((ac) => ac !== null).map((ac) => [
      ac,
      own.get(ac).filter((r) => r[used] != null).sort((a, b) => a.t - b.t)
    ])
  );
  const times = new Map([...read].map(([ac, rs]) => [ac, rs.map((r) => r.t)]));
  const flags = marked.flatMap(({ t0, t1, flag, acct }) => {
    const mine = read.get(acct);
    if (!mine?.length) return [];
    const next = lowerBound(times.get(acct), t1), before = mine[lowerBound(times.get(acct), mine[Math.max(next - 1, 0)].t)], near = next < mine.length && mine[next].t - t1 < Math.abs(before.t - t1) ? mine[next] : before;
    return [[t1, near[used], flag.kind, acct, texts.t("flag_tip_k", { kind: flagName(texts, flag.kind), why: flagWhy(texts, flag) }), t0]];
  });
  return { ser: accts.map((a, i) => ({ a, cls: `s${i + 1}`, win: steps(own.get(a), used, reset) })), fable, caps: fable.length ? [[FABLE_ALLOWANCE_PCT, texts.t("fable_cap", { v: FABLE_ALLOWANCE_PCT })]] : [], flags };
}
function forecastEnd(f) {
  if (f.quota === "5h" && f.status === "out") return [f.out, 100];
  return (f.quota === "7d" || f.status === "lasts" || f.status === "idle") && f.reset !== null && f.at_reset !== null ? [f.reset, f.at_reset] : null;
}
var rateText = ({ t }, f) => f.rate === null ? "" : t("fc_rate", { r: f.rate, h: (f.t - f.t0) / 3600 });
var forecastRows = (texts, fcs) => fcs.map((f) => {
  const end = forecastEnd(f);
  return { acct: f.acct, quota: f.quota, st: f.status, t: f.t, u: f.used, t0: f.t0, reset: f.reset, out: f.out, et: end?.[0] ?? null, eu: end?.[1] ?? null, rt: rateText(texts, f) };
});
var inverse = (v) => v > 0 ? 1 / v : Infinity;
var perPct = ([w, lo, hi]) => [inverse(w), inverse(hi), inverse(lo)];
var curve = (v) => v.map((x) => x === null || x === Infinity ? null : rounded(x, 4));
var hourPoint = (t, usd, du) => [t, rounded(usd, 4), du, ...du < 1 ? [null, null, null] : [rounded(usd / du, 4), rounded(usd / (du + 1), 4), du > 1 ? rounded(usd / (du - 1), 4) : null]];
function hourlyData(hours, flagged = {}, window = 3600) {
  const runs = [];
  for (const h of hours) {
    if (flagged[h.t]) continue;
    const run = runs.at(-1);
    if (run && h.t - run.at(-1).t <= TREND_SPAN_S) run.push(h);
    else runs.push([h]);
  }
  return {
    pts: hours.map((h) => [...hourPoint(h.t, h.usd, h.du), flagged[h.t] ?? ""]),
    window,
    runs: runs.map((run) => {
      const at = run.map((h) => h.t + window / 2), first = at[0], last = at.at(-1);
      if (run.length < TREND_MIN_PTS) return [run.length, [first, last], null, null, null];
      const grid2 = Array.from({ length: TREND_GRID }, (_, i) => first + (last - first) * i / (TREND_GRID - 1)), b = ratioBand(
        at,
        run.map((h) => h.usd),
        run.map((h) => h.du),
        grid2
      );
      return [run.length, curve(grid2), curve(b.fit), curve(b.lo), curve(b.hi)];
    })
  };
}
function todData(hours, flagged = {}) {
  const fitted = hours.filter((h) => !flagged[h.t]), days = [...new Set(hours.filter((h) => h.du >= 1).map((h) => localDay(h.t)))].sort().reverse();
  const grid2 = Array.from({ length: TOD_GRID }, (_, i) => DAY_H * i / (TOD_GRID - 1)), inverted = (v) => curve(v.map((x) => x === null ? null : inverse(x)));
  const trend = (zone) => {
    if (fitted.length < TREND_MIN_PTS) return null;
    const at = fitted.map((h) => HOUR_IN[zone](h.t) + 0.5), clock = [...new Set(at)], span = TREND_SPAN_S / 3600;
    const drawn = grid2.map(
      (g) => clock.filter((c) => {
        const d = Math.abs(c - g) % DAY_H;
        return Math.min(d, DAY_H - d) < span;
      }).length >= 2
    ), shown2 = (v) => inverted(v.map((x, i) => drawn[i] ? x : null));
    const b = bootBand(
      at,
      fitted.map((h) => h.du / h.usd),
      fitted.map((h) => h.usd),
      grid2,
      { span, period: DAY_H }
    );
    return [curve(grid2), shown2(b.fit), shown2(b.hi), shown2(b.lo)];
  };
  return { pts: hours.map((h) => [...hourPoint(h.t, h.usd, h.du), h.du >= 1 ? days.indexOf(localDay(h.t)) : -1]), days: days.map((d) => d.slice(5)), ndays: new Set(fitted.map((h) => localDay(h.t))).size, ntr: fitted.length, n_all: hours.length, trend: { local: trend("local"), utc: trend("utc"), pt: trend("pt") } };
}
function modelHues({ t }, recs, platform) {
  if (platform === DEFAULT_PLATFORM) return FAMILIES.flatMap((f, i) => recs.some((r) => r.fam === f) ? [[f, `--m${i + 1}`]] : []);
  const models = [...new Set([...recs].sort((a, b) => a.t - b.t).map((r) => r.fam))];
  return [...models.slice(0, HUES.length).map((m, i) => [m, HUES[i]]), ...models.length > HUES.length ? [[t("sp_other"), OTHER_HUE]] : []];
}
function hourStacks({ t }, recs, hues, pool) {
  const names = hues.map(([m]) => m), slot = (m) => names.includes(m) ? m : t("sp_other");
  const stack = (items, value) => {
    const hours = /* @__PURE__ */ new Map();
    for (const [h, model, item] of items) {
      const by = hours.get(h) ?? /* @__PURE__ */ new Map(), mine = by.get(slot(model)) ?? [];
      mine.push(item);
      by.set(slot(model), mine);
      hours.set(h, by);
    }
    return [...hours].sort((a, b) => a[0] - b[0]).map(([h, by]) => [
      h,
      names.map((m) => {
        const v = by.has(m) ? value(by.get(m)) : 0;
        return v === null ? null : rounded(v, 4);
      })
    ]);
  };
  const entry = (r) => [hourOf(r.t), r.fam, r];
  return {
    mtok: stack(recs.map(entry), (rs) => sum(rs.map((r) => sum(r.tokens) / 1e6))),
    usd: stack(recs.filter((r) => r.usd !== null && !(r.fam in CODEX_FREE)).map(entry), (rs) => sum(rs.map((r) => r.usd))),
    ...pool && {
      est: stack(
        [...pool.terms.hour].flatMap(([h, terms]) => terms.map((x) => [h, x.fam, x])),
        (terms) => estimate(pool.ctx, "5h", terms).value
      )
    }
  };
}
function modelBars({ recs, terms, ctx }) {
  const paid = modelSpend(
    recs.filter((r) => !(r.fam in CODEX_FREE)),
    0
  ).filter((m) => (m.usd ?? 0) > 0), all = sum(paid.map((m) => m.usd)), est = (quota, fam) => estimate(
    ctx,
    quota,
    terms.total.filter((x) => x.fam === fam)
  ).value;
  return paid.map(({ model, usd }) => ({ fam: model, usd, share: usd / all, e5: est("5h", model), e7: est("7d", model) }));
}
var packed = (shares) => Object.fromEntries(shares.map((s) => [String(s.acct), [s.value === null ? null : rounded(s.value, 8), s.why ?? "", Object.entries(s.few)]]));
var NAME_MAX = 80;
function conversations({ platform, recs, sessions, accts, ctx }) {
  const by = group(recs, (r) => r.path), shares = (rs) => {
    const terms = termsOf(rs);
    return per((q) => ownerShares(ctx, q, terms));
  };
  const facts = (rs) => ({ models: [...new Set(rs.map((r) => r.fam))], usd: usdOf(rs), priced: rs.some((r) => r.usd !== null), mtok: mtok(rs) });
  return [...by].map(([file, rs]) => {
    const s = sessions.get(file), bins = [...group(rs, (r) => hourOf(r.t))].sort((a, b) => a[0] - b[0]).map(([h, hrs]) => {
      const f = facts(hrs), own = shares(hrs), five = packed(own["5h"]), week = packed(own["7d"]);
      return [h, rounded(f.usd, 6), f.priced ? 1 : 0, rounded(f.mtok, 6), f.models, own["5h"].map(({ acct }) => [acct, five[String(acct)], week[String(acct)]])];
    });
    return { platform, ...facts(rs), project: s.project, name: [...(s.title || s.prompt || s.id).trim().split(/\s+/).join(" ")].slice(0, NAME_MAX).join(""), shares: shares(rs), bins, multi: accts.length > 1, seg: platform === "antigravity" ? "grp" : "acct", min: ctx.min };
  });
}
var pctText = ({ t }, v) => v === null ? t("qm_none") : v < EST_FLOOR ? t("qm_small") : `${v.toFixed(2)} %`;
function shareText(texts, { value, why, few: few2 }, k) {
  const { t } = texts, lacking = Object.entries(few2);
  if (why === null) return pctText(texts, value);
  if (why !== "few") return t(`conv_${why}`);
  return lacking.length ? t("conv_few", { items: lacking.map(([m, n]) => t("conv_few_m", { m, n, k })).join(t("sep")) }) : t("conv_band");
}
var sharesText = (texts, c, quota) => c.shares[quota].map((s) => (c.multi ? fill(plain(texts.t(`${c.seg}_seg`)), { a: String(s.acct) }) : "") + plain(shareText(texts, s, c.min))).join(plain(texts.t("seg_sep")));
var bySpend = (a, b) => b.usd - a.usd || b.mtok - a.mtok;
var conversationData = (texts, rows) => [...rows].sort(bySpend).map((c) => ({
  p: c.platform,
  proj: c.project,
  name: c.name,
  multi: c.multi,
  seg: c.seg,
  nonadd: 0,
  models: c.models,
  usd: rounded(c.usd, 6),
  priced: c.priced ? 1 : 0,
  mtok: rounded(c.mtok, 6),
  p5: sharesText(texts, c, "5h"),
  p7: sharesText(texts, c, "7d"),
  bins: c.bins
}));
var inTokens = (views) => {
  const rows = views.flatMap((v) => v.conversations);
  return rows.length > 0 && !rows.some((c) => c.priced);
};
var poolKey = ({ platform, plan }) => platform === DEFAULT_PLATFORM ? `${platform}:${plan}` : platform;
function poolBlock(texts, pool, hues, rows, now) {
  const { platform, accts, hours } = pool, preset = defaultRange();
  const hourly = per((q) => byOwner(accts, (ac) => hourlyData(hours[q].series.get(ac) ?? [], hours[q].flagged.get(ac))));
  const tod = per(
    (q) => byOwner(
      accts,
      (ac) => todData(
        (hours[q].series.get(ac) ?? []).map((h) => ({ t: h.t, usd: h.usdNow, du: h.du })),
        hours[q].flagged.get(ac)
      )
    )
  );
  return {
    ranges: per((q) => ({ def: preset[q], first: pool.rows.find((r) => r[QUOTAS[q].used] != null)?.t ?? (pool.since || pool.rows[0]?.t || now) })),
    accts,
    icons: byOwner(accts, (ac) => ownerMarks(platform, ac)),
    line: { used5: lineData(texts, pool.rows, "5h", hours["5h"].marked), used7: lineData(texts, pool.rows, "7d", hours["7d"].marked) },
    fc: forecastRows(texts, pool.forecasts),
    hourly,
    platform,
    tod,
    fams: hues.map(([m]) => m),
    cols: hues.map(([, c]) => c),
    spend: hourStacks(texts, pool.recs, hues, pool),
    models: modelBars(pool),
    conv: conversationData(texts, rows)
  };
}
function viewOf(texts, pool, now) {
  const hues = modelHues(texts, pool.recs, pool.platform), rows = conversations(pool);
  return { key: poolKey(pool), pool, hues, conversations: rows, block: poolBlock(texts, pool, hues, rows, now) };
}
var PLATFORM_NAMES = { claude: "Claude", codex: "Codex", antigravity: "Antigravity" };
var platformName = (p) => PLATFORM_NAMES[p];
var TIERS = ["max20x", "max5x", "pro"];
var TIER = /^([A-Za-z]+)[\s_-]*(\d+x)$/;
var tierText = (plan) => {
  const m = TIER.exec(plan ?? "");
  return m ? `${m[1].toLowerCase()} ${m[2]}` : plan ?? "";
};
var planLabel = (plan) => {
  const text = TIER.test(plan) ? tierText(plan) : plan.toLowerCase();
  return text.charAt(0).toUpperCase() + text.slice(1);
};
var ALL_TAB = "all";
function tabsOf({ t }, views, pol) {
  const UNKNOWN = "unknown-", rank = (plan) => {
    const i = TIERS.indexOf(plan);
    return i < 0 ? TIERS.length : i;
  }, order = Object.keys(PLATFORM_NAMES);
  const live = views.filter((v) => v.pool.rows.length || v.pool.recs.length).map((view) => ({ view, platform: view.pool.platform, plan: view.pool.plan, unknown: view.pool.plan.startsWith(UNKNOWN) && planOf(pol, view.pool.plan.slice(UNKNOWN.length)) === null }));
  live.sort((a, b) => order.indexOf(a.platform) - order.indexOf(b.platform) || Number(a.unknown) - Number(b.unknown) || rank(a.plan) - rank(b.plan) || byText(a.plan, b.plan));
  let n = 0;
  const tabs = live.map(({ view, platform, plan, unknown }) => {
    const name = platformName(platform), claude = platform === DEFAULT_PLATFORM, tier = unknown ? t("tab_unknown", { n: ++n }) : planLabel(plan);
    return { key: view.key, label: claude ? t("tab_plan", { p: name, tier }) : name, marks: [PLATFORM_MARK[platform]], tier: claude && !unknown ? tierText(plan) : "", views: [view], all: false };
  });
  return [{ key: ALL_TAB, label: t("tab_all"), marks: [...new Set(tabs.flatMap((x) => x.marks))], tier: "", views: live.map((x) => x.view), all: true }, ...tabs];
}
var SCRIPT_KEYS = [
  "no_samples",
  "no_spend",
  "nochart_few",
  "nochart_nostep",
  "leg_older",
  "leg_days",
  "leg_mean",
  "leg_other",
  "leg_outlier",
  "leg_fable7",
  "flag_other",
  "flag_outlier",
  "qm_hour_gap",
  "now",
  "leg_fc",
  "fc_end_out",
  "fc_end_at",
  "fc_reset",
  "key_used",
  "key_fc",
  "key_run",
  "key_rst",
  "key_cap",
  "key_hour",
  "key_trend",
  "leg_now",
  "leg_band",
  "leg_off",
  "lbl_used",
  "mb_usd",
  "mb_share",
  "mb_none",
  "mb_win5",
  "mb_win7",
  "h_conv_bars",
  "aria_conv_bars",
  "h_conv_bars_tok",
  "aria_conv_bars_tok",
  "conv_open",
  "conv_other",
  "conv_empty",
  "conv_nonadd",
  "conv_unp",
  "conv_free",
  "conv_band",
  "leg_other_sess",
  "qm_none",
  "cd_all",
  "cd_shown",
  "acct_seg",
  "grp_seg",
  "conv_few",
  "conv_few_m",
  "conv_bar_tip",
  "conv_other_tip",
  "sep",
  "seg_sep",
  "pt_tip"
];
function scriptTexts({ t }) {
  const some = (key, fields) => t(key).replace(/\{(\w+)(?::[^}]+)?\}/g, (field, name) => name in fields ? fill(field, fields) : field);
  const none = t("trend_none"), min = TREND_MIN_PTS, span = TREND_SPAN_S / 3600;
  return {
    ...Object.fromEntries(SCRIPT_KEYS.map((k) => [k, t(k)])),
    nochart_none: t("nochart_none", { m: MIN_DOLLARS }),
    leg_trend: t("leg_trend", { h: span }),
    notrend_few: some("notrend_few", { none, min, span }),
    notrend_nostep: some("notrend_nostep", { none, floor: RATIO_MIN_DPCT }),
    notrend_tod: some("notrend_tod", { none, min }),
    leg_tod_trend: some("leg_tod_trend", { h: span }),
    shown: t("rng_shown"),
    mean_tip: t("mean_tip_js"),
    qm_small: plain(t("qm_small"))
  };
}
function allBlock(texts, views) {
  const recs = views.flatMap((v) => v.pool.recs), hues = modelHues(texts, recs, ALL_TAB), preset = defaultRange();
  return { ranges: per((q) => ({ def: preset[q], first: Math.min(...views.map((v) => v.block.ranges[q].first)) })), fc: views.flatMap((v) => v.block.fc), accts: [], icons: {}, platform: ALL_TAB, fams: hues.map(([m]) => m), cols: hues.map(([, c]) => c), spend: hourStacks(texts, recs, hues) };
}
function pageData(texts, tabs, now, top = 15) {
  const live = tabs[0].views;
  return { now, geom: GEOMETRY, rules: rules(), presets: RANGE_PRESETS, T: scriptTexts(texts), pools: Object.fromEntries(live.map((v) => [v.key, v.block])), tabs: Object.fromEntries(tabs.map((x) => [x.key, { pools: x.views.map((v) => v.key), tok: inTokens(x.views) }])), all: allBlock(texts, live), conv_top: top };
}

// plugins/agent-pm-kit/lib/quota/report/html.ts
var W = 720;
var { PAD_T, PAD_B, PAD_R } = GEOMETRY;
var NONE = "\u2013";
var sum2 = (v) => {
  let s = 0;
  for (const x of v) s += x;
  return s;
};
var short = (v, digits = 6) => Number.isFinite(v) ? String(Number(v.toPrecision(digits))) : v > 0 ? "inf" : "-inf";
var share = (v) => `${(100 * v).toFixed(1)}%`;
var bound = (v) => v === Infinity ? "\u221E" : v.toFixed(2);
var mega = (tokens) => (tokens / 1e6).toFixed(2);
function when(t, form = "m") {
  const d = new Date(t * 1e3), two = (v) => String(v).padStart(2, "0"), day = `${two(d.getMonth() + 1)}-${two(d.getDate())}`, at = `${two(d.getHours())}:${two(d.getMinutes())}`;
  return form === "m" ? `${day} ${at}` : form === "d" ? `${d.getFullYear()}-${day}` : `${d.getFullYear()}-${day} ${at}`;
}
var timeTag = (t) => t ? `<time data-t="${t.toFixed(0)}">${when(t)}</time>` : NONE;
var band3 = ({ t }, [w, lo, hi]) => `${w.toFixed(3)}${t("lp")}${lo.toFixed(3)}..${hi.toFixed(3)}${t("rp")}`;
function niceMax(v) {
  if (v <= 0) return 1;
  for (let e = -4; e < 6; e++)
    for (const m of [1, 2, 2.5, 5]) {
      const c = Number(`${m}e${e}`);
      if (c >= v) return c;
    }
  return v;
}
var raw = (html) => ({ html });
var cellHtml = (c) => typeof c === "object" ? c.html : escapeHtml(String(c));
var OPEN = { chart: true, growing: false, reference: false };
var details = (summary, inner, cls) => `<details data-class="${cls}"${OPEN[cls] ? " open" : ""}><summary>${escapeHtml(summary)}</summary>${inner}</details>`;
var tableBlock = (markup, summary, lead = "") => summary === null ? lead + markup : details(summary, lead + markup, "growing");
function table(head, rows, { cls = "", summary = null, lead = "" } = {}) {
  const th = head.map((h) => `<th>${cellHtml(h)}</th>`).join(""), tr = rows.map((r) => `<tr>${r.map((c) => `<td>${cellHtml(c)}</td>`).join("")}</tr>`).join("");
  return tableBlock(`<table class="${cls}" data-class="${summary === null ? "bounded" : "growing"}"><thead><tr>${th}</tr></thead><tbody>${tr}</tbody></table>`, summary, lead);
}
var pooled = (name, inner) => `<div class="full" data-block="${name}" data-scope="pooled" data-place="full">${inner}</div>`;
var muted = (html, cls = "") => `<p class="muted${cls && ` ${cls}`}">${html}</p>`;
function slotDiv(slot, acct, kind, range, key, platform, pool) {
  return `<figure class="slot" data-slot="${slot}" data-acct="${escapeHtml(String(acct))}" data-kind="${kind}" data-g="${range}" data-key="${escapeHtml(key)}" data-platform="${platform}" data-pool="${escapeHtml(pool)}" data-scope="${acct === "" ? "pooled" : "acct"}" data-place="${acct === "" ? "full" : "col"}"></figure>`;
}
var modelLabel = (platform, model) => raw(icon(modelMarks(platform, model)) + escapeHtml(model));
var legendOf = (items) => `<div class="legend">${items.join("")}</div>`;
var legend = (hues, label) => legendOf(hues.map(([m, c]) => `<span><i style="background:var(${c})"></i>${label(m)}</span>`));
var barLegend = (items) => legendOf(items.map(([cls, marks, text]) => `<span><i class="${cls}"></i>${icon(marks)}${text}</span>`));
function hueClass(hues, model) {
  const css = hues.find(([m]) => m === model)?.[1] ?? "--mu";
  return css.startsWith("--m") && css !== "--mu" ? `f-${escapeHtml(model)}` : css === "--mu" ? "dold" : `d${css.slice(3)}`;
}
var MARK_PX = 13;
var svgMarks = (marks, x, y) => [...marks].reverse().map((m, k) => `<use href="#ic-${m}" x="${(x - MARK_PX * (k + 1)).toFixed(1)}" y="${y.toFixed(1)}" width="${MARK_PX}" height="${MARK_PX}"/>`).join("");
var svg = (body, label, w, h) => `<svg class="srv" viewBox="0 0 ${w} ${h}" role="img" aria-label="${escapeHtml(label)}">${body}</svg>`;
var grid = (x0, span, h, label) => [0, 1, 2, 3, 4].map((i) => {
  const x = (x0 + span * i / 4).toFixed(1);
  return `<line class="grid" x1="${x}" x2="${x}" y1="${PAD_T}" y2="${h - PAD_B}"/><text class="ax" x="${x}" y="${h - PAD_B + 16}" text-anchor="middle">${escapeHtml(label(i / 4))}</text>`;
}).join("");
var rowLabel = (marks, x0, mid, text) => `${svgMarks(marks, x0 - 8, mid - 7)}<text class="lb" x="${x0 - 8 - 16 * marks.length}" y="${mid + 4}" text-anchor="end">${escapeHtml(text)}</text>`;
function dotWhisker({ t }, items, label, unit) {
  const RH = 34, L = 110, h = PAD_T + RH * items.length + PAD_B, wide = W - L - PAD_R;
  const xmax = niceMax(Math.max(...items.flatMap(({ row: [w, , hi] }) => [w, hi]).filter((v) => v !== Infinity)) * 1.1), xmin = Math.min(0, ...items.map(({ row }) => row[1]));
  const sx = (v) => L + (Math.min(v, xmax) - xmin) / (xmax - xmin) * wide;
  const rows = items.map(({ name, cls, row: [w, lo, hi] }, k) => {
    const y = PAD_T + RH * k + RH / 2;
    return `${rowLabel(brandMarks(name), L, y, name)}<line class="band ${cls}" x1="${sx(lo).toFixed(1)}" x2="${sx(hi).toFixed(1)}" y1="${y}" y2="${y}"/><circle class="pt ${cls}" cx="${sx(w).toFixed(1)}" cy="${y}" r="5"/><text class="val" x="${(sx(hi) + 8).toFixed(1)}" y="${y + 4}">${short(w, 3)}</text><rect class="hit" x="${L}" y="${y - RH / 2}" width="${wide}" height="${RH}" data-tip="${escapeHtml(t("dw_tip", { name, w, unit, lo, hi }))}"/>`;
  });
  return svg(grid(L, wide, h, (part) => short(xmin + (xmax - xmin) * part, 3)) + rows.join(""), label, W, h);
}
var NAME_MAX2 = 46;
function hbar(items, label, format, { w = W, L = 300, R = 60 } = {}) {
  const RH = 24, h = PAD_T + RH * items.length + PAD_B, xmax = niceMax(Math.max(...items.map((it) => it.value))), wide = w - L - R;
  const rows = items.map(({ name, value, cls, tip, label: text = escapeHtml(format(value)), marks, attrs }, k) => {
    const y = PAD_T + RH * k, mid = y + RH / 2, bw = value / xmax * wide, chars = [...name];
    return `${rowLabel(marks, L, mid, chars.length <= NAME_MAX2 ? name : `${chars.slice(0, NAME_MAX2 - 1).join("")}\u2026`)}<rect class="${cls}" x="${L}" y="${y + 4}" width="${Math.max(bw, 1).toFixed(1)}" height="${RH - 8}" rx="2"/><text class="val" x="${(L + bw + 6).toFixed(1)}" y="${mid + 4}">${text}</text><rect class="hit" x="0" y="${y}" width="${w}" height="${RH}" data-tip="${escapeHtml(tip)}"${attrs ? ` ${attrs}` : ""}/>`;
  });
  return svg(grid(L, wide, h, (part) => format(xmax * part)) + rows.join(""), label, w, h);
}
function faultText({ t }, row) {
  const f = faultOf(row);
  return f && ruleText(t, f);
}
var ruleText = (t, fault) => fault === "zero" ? t("qm_rule_zero") : t("qm_rule_wide", { band: EST_BAND_MAX });
var WHY = { nofit: "qm_why_nofit", no5h: "qm_why_no5h", noratio: "qm_why_noratio", unp: "qm_why_unp", free: "qm_why_free" };
function whyText({ t }, reasons) {
  return reasons.map(([key, lo, hi, fault]) => {
    if (key in WHY) return t(WHY[key]);
    const band2 = { lo, hi, why: ruleText(t, fault) };
    return key === "derived_band" ? t("qm_why_derived_band", band2) : t("qm_why_band", band2) + (key === "free_band" ? t("sep") + t("qm_why_free") : "");
  }).join(t("sep"));
}
function basisText({ t }, ctx, basis, acct) {
  const a = String(acct);
  return basis === "derived" ? t("qm_basis_derived", { r: ctx.ratio[0] }) : basis === "own" || basis === "fallback" ? t(`qm_basis_${basis}`, { a }) : t(`qm_basis_${basis}`);
}
function termLine(texts, ctx, quota, d) {
  const { t } = texts, head = `${quota} ${d.fam} \xB7 ${basisText(texts, ctx, d.basis, d.acct)}`;
  if (d.row === null) return `${head}: ${whyText(texts, d.why)}`;
  const [w, lo, hi] = d.row, v = d.value;
  return `${head}: ${d.basis === "free" ? t("qm_term_free", { w, lo, hi, mt: d.amount, v }) : t("qm_term", { w, lo, hi, usd: d.amount, v })}`;
}
var BOTH = ["5h", "7d"];
function dual(texts, ctx, terms, usd, label = "") {
  const owners = [...group(terms, (x) => x.acct)].map(([acct, mine]) => ({ acct, est: BOTH.map((q) => ({ q, ...estimate(ctx, q, mine) })) }));
  const parts = owners.map(({ acct, est }) => (owners.length > 1 ? fill(texts.t("acct_seg"), { a: escapeHtml(String(acct)) }) : "") + est.map(({ q, value }) => `${q} ${pctText(texts, value)}`).join(" \xB7 "));
  const tips = owners.flatMap(({ est }) => est.flatMap(({ q, details: ds }) => ds.map((d) => termLine(texts, ctx, q, d)))).join(" \xB7 ");
  const basis = BOTH.map((q, i) => `${q}=${[...new Set(owners.flatMap(({ est }) => est[i].bases))].sort().join(",")}`).join(";"), spend = JSON.stringify(terms.map((x) => [x.acct, x.fam, Number(x.amount.toFixed(6))]));
  return raw(`<span class="q-usd">${usd}</span><span class="q-est" data-spend="${escapeHtml(spend)}" data-basis="${escapeHtml(basis)}" data-tip="${escapeHtml(tips)}">${label && `${label} `}${parts.join(texts.t("seg_sep"))}</span>`);
}
var spendCell = (texts, ctx, terms, usd, label = "") => terms.length ? dual(texts, ctx, terms, usd, label) : raw(usd);
function estimateBar(texts, ctx, terms, name, cls, marks) {
  const five = estimate(ctx, "5h", terms), p5 = pctText(texts, five.value), p7 = pctText(texts, estimate(ctx, "7d", terms).value);
  return { name, value: five.value ?? 0, cls, marks, label: p5, tip: [texts.t("sess_est_tip", { lab: name, p5: plain(p5), p7: plain(p7) }), ...five.details.map((d) => termLine(texts, ctx, "5h", d))].join(" \xB7 ") };
}
var isClaude = (p) => p === DEFAULT_PLATFORM;

// plugins/agent-pm-kit/lib/quota/report/item.ts
var ok = (html) => ({ html });
var cannot = (why) => ({ kind: "cannot", why });
var few = (why, n = 0, k = 1) => ({ kind: "few", why, n, k });
var CAPS = {
  claude: { kinds: true, machines: true, extra: true, free: false, unpriced: false, dispatch: true },
  codex: { kinds: true, machines: false, extra: false, free: true, unpriced: true, dispatch: false },
  antigravity: { kinds: true, machines: false, extra: true, free: false, unpriced: true, dispatch: false }
};
var STATE_SHOWN = `~/.${NAME}`;
var minIntervals = () => effective("delegation-orchestrator")["fit.min_intervals"];
var BOTH2 = ["5h", "7d"];
function itemHtml({ t }, name, item) {
  if ("html" in item) return `<div class="item" data-item="${name}">${item.html}</div>`;
  const lacks = item.kind === "few", text = lacks ? t("empty_few", { n: item.n, k: item.k, unit: t(item.why) }) : t("empty_cannot", { why: t(item.why) });
  return `<div class="item" data-item="${name}"><div class="frame"><div class="empty" data-empty="${item.kind}" data-why="${item.why}"${lacks ? ` data-n="${item.n}" data-k="${item.k}"` : ""}>${escapeHtml(text)}</div></div></div>`;
}
function poolHead(env, { key, pool }) {
  const tab = env.names.get(key);
  return `<h3 class="plath" data-pool="${escapeHtml(key)}">${icon([PLATFORM_MARK[pool.platform]], tab.tier)}${escapeHtml(tab.label)}</h3>`;
}
function perPool(env, tab, of, poolsRule = false) {
  if (tab.all && poolsRule) return cannot("why_pools");
  const items = tab.views.map(of);
  if (tab.key !== ALL_TAB) return items[0];
  const got = items.flatMap((item, i) => "html" in item ? [poolHead(env, tab.views[i]) + item.html] : []);
  return got.length ? ok(got.join("")) : items.find((item) => "kind" in item && item.kind === "few") ?? items[0] ?? few("u_readings");
}
var noPrice = ({ pool }) => pool.priced ? null : cannot("why_noprice");

// plugins/agent-pm-kit/lib/quota/report/items-conv.ts
var BAR = { claude: "s1", codex: "s2", antigravity: "s3" };
var PRESETS = ["today", "yesterday", "7d", "30d", "all"];
var valueText = (usd, mtok2, tok) => tok ? `${mtok2.toFixed(2)} MTok` : `$${usd.toFixed(2)}`;
var columns = (s) => [...s].reduce((n, c) => n + (c.codePointAt(0) >= 11904 ? 2 : 1), 0);
function cutColumns(s, most) {
  let n = 0, out = "";
  for (const c of s) {
    n += columns(c);
    if (n > most) break;
    out += c;
  }
  return out;
}
function barName(name, models, most = 46) {
  const tail = ` \xB7 ${models.join(", ")}`, room = most - columns(tail);
  return room >= columns(name) ? name + tail : room >= 8 ? `${cutColumns(name, room - 1)}\u2026${tail}` : cutColumns(`${cutColumns(name, 14)}\u2026${tail}`, most);
}
function filterHtml({ t }, rows, tok) {
  const usd = sum2(rows.map((c) => c.usd)), mtok2 = sum2(rows.map((c) => c.mtok)), buttons = PRESETS.map((k) => `<button type="button" data-cd="${k}"${k === "all" ? ' class="on"' : ""}>${t(`cd_${k}`)}</button>`).join("");
  return pooled(
    "conv-filter",
    `<div class="cdpick" data-cd="all"><span class="muted">${t("cd_label")}</span>${buttons}<span class="cust"><input type="date" class="cd-from"> \u2013 <input type="date" class="cd-to"><button type="button" data-cd="custom">${t("rng_apply")}</button></span><span class="muted cd-shown" data-n="${rows.length}" data-usd="${usd.toFixed(6)}" data-mtok="${mtok2.toFixed(6)}">${escapeHtml(t("cd_shown", { rng: t("cd_all"), n: rows.length, tot: valueText(usd, mtok2, tok) }))}</span></div>`
  );
}
function barsHtml(texts, all, top, tok) {
  const { t } = texts, rows = tok ? [...all].sort((a, b) => b.mtok - a.mtok || b.usd - a.usd) : all, head = rows.slice(0, top), rest = rows.slice(top);
  const attrs = (kind, p, usd, mtok2, priced, models, n) => `data-bar="${kind}" data-platform="${p}" data-usd="${usd.toFixed(6)}" data-mtok="${mtok2.toFixed(6)}" data-priced="${Number(priced)}" data-models="${escapeHtml(models)}" data-n="${n}"`;
  const bars = head.map((c) => {
    const value = tok || c.priced ? valueText(c.usd, c.mtok, tok) : NONE, p5 = sharesText(texts, c, "5h"), p7 = sharesText(texts, c, "7d");
    return {
      name: barName(c.name, c.models),
      value: tok ? c.mtok : c.usd,
      cls: BAR[c.platform],
      marks: [PLATFORM_MARK[c.platform]],
      label: escapeHtml(`${value} \xB7 5h ${p5} \xB7 7d ${p7}`),
      attrs: attrs("conv", c.platform, c.usd, c.mtok, c.priced, c.models.join("|"), 1),
      tip: t("conv_bar_tip", { p: platformName(c.platform), lab: c.name, models: c.models.join(", "), usd: value, p5, p7 })
    };
  });
  if (rest.length) {
    const usd = sum2(rest.map((c) => c.usd)), mtok2 = sum2(rest.map((c) => c.mtok)), value = valueText(usd, mtok2, tok), n = rest.length;
    bars.push({ name: t("conv_other", { n }), value: tok ? mtok2 : usd, cls: "s4", marks: [], label: escapeHtml(value), tip: t("conv_other_tip", { n, c: value }), attrs: attrs("other", "", usd, mtok2, true, "", n) });
  }
  const digits = niceMax(Math.max(...bars.map((b) => b.value))) >= 4 ? 0 : 2, platforms = [...new Set(head.map((c) => c.platform))];
  return pooled(
    "conv-bars",
    `<h3>${t(tok ? "h_conv_bars_tok" : "h_conv_bars")}</h3>${hbar(bars, t(tok ? "aria_conv_bars_tok" : "aria_conv_bars"), (v) => tok ? `${v.toFixed(digits)} MTok` : `$${v.toFixed(digits)}`, { w: 960, L: 320, R: 300 })}` + barLegend([...platforms.map((p) => [BAR[p], [PLATFORM_MARK[p]], platformName(p)]), ...rest.length ? [["s4", [], t("leg_other_sess")]] : []])
  );
}
function tableHtml({ t, list }, n) {
  const head = list.th_conv.map((h) => `<th>${escapeHtml(h)}</th>`).join("");
  return pooled("conv", muted(t("conv_cap", { k: minIntervals() })) + tableBlock(`<table class="conv wide" data-class="growing"><thead><tr>${head}</tr></thead><tbody class="conv-body"></tbody></table>`, t("conv_open", { n })));
}
function conversationItems(tab, { texts, top }) {
  const rows = tab.views.flatMap((v) => v.conversations).sort(bySpend), tok = inTokens(tab.views), none = few("u_records");
  return { "conv-filter": ok(filterHtml(texts, rows, tok)), "conv-bars": rows.length ? ok(barsHtml(texts, rows, top, tok)) : none, conv: rows.length ? ok(tableHtml(texts, rows.length)) : none };
}

// plugins/agent-pm-kit/lib/quota/report/items-dispatch.ts
var PARTS = ["lookup", "brief", ...STAGES, "total"];
function partOf(d, key) {
  if (key === "lookup") return d.A;
  if (key === "brief") return d.B_tok === null ? null : { tok: d.B_tok, usd: null };
  return key === "total" ? d.D : d.cost?.stages?.[key] ?? null;
}
var isStage = (key) => STAGES.includes(key);
var settled = (ds, key) => ds.flatMap((d) => d.running && (key === "total" || isStage(key)) ? [] : partOf(d, key) ?? []);
var shown = (key, tok) => key === "brief" ? tok.toFixed(0) : ktok(tok);
var median = (key, ds) => {
  const m = medianOf(settled(ds, key).map((x) => x.tok));
  return "median" in m ? shown(key, m.median) : NONE;
};
function dispatchItem(tab, { texts: { t, list }, dispatch, ledger }) {
  const pools = tab.views.map((v) => v.pool).filter((p) => CAPS[p.platform].dispatch), files = new Set(pools.flatMap((p) => p.recs.map((r) => r.path))), ds = dispatch.filter((d) => files.has(d.pm));
  if (!pools.length) return cannot("why_nodispatch");
  if (!ds.length) return few("u_dispatch");
  const inStages = sum2(STAGES.flatMap((s) => settled(ds, s).map((x) => x.tok)));
  const summary = PARTS.map((key) => {
    const parts = settled(ds, key), m = medianOf(parts.map((x) => x.tok)), usd = medianOf(parts.flatMap((x) => x.usd ?? []));
    return [t(`dph_${key}`), m.n, ..."median" in m ? [m.median, m.min, m.max].map((v) => shown(key, v)) : [NONE, NONE, NONE], "median" in usd ? usd.median.toFixed(2) : NONE, isStage(key) && inStages ? share(sum2(parts.map((x) => x.tok)) / inStages) : NONE];
  });
  const days = [...group(ds, (d) => d.t === null ? "?" : when(d.t, "d"))].map(([day, mine]) => [day, mine.length, ...PARTS.map((key) => median(key, mine))]);
  const rows = [...ds].reverse().map((d) => {
    const [lookup, ...own] = PARTS.map((key) => {
      const x = partOf(d, key);
      return x === null ? NONE : shown(key, x.tok) + (key === "total" && d.running ? ` (${t("d_running")})` : "");
    });
    return [d.t === null ? NONE : when(d.t), d.task ?? "?", d.role ?? "?", d.model ?? "?", lookup, d.shared ?? NONE, ...own, d.calls ?? NONE, d.wall_s === null ? NONE : `${d.wall_s.toFixed(0)} s`];
  });
  return ok(
    pooled(
      "dispatch",
      muted(escapeHtml(t("d_cap", { ledger: ledger ?? "", cpt: CHARS_PER_TOKEN }))) + table(list.th_dsum, summary, { cls: "dsum" }) + table(list.th_dday, days, { cls: "dday", summary: t("dday_open", { n: days.length }) }) + table(list.th_drow, rows, { cls: "drow", summary: t("drow_open", { n: rows.length }) })
    )
  );
}

// plugins/agent-pm-kit/lib/quota/report/items-fit.ts
var NAMES = { "5h": "nm5", "7d": "nm7" };
var byText2 = (a, b) => a < b ? -1 : a > b ? 1 : 0;
var band = (lo, hi) => `${lo.toFixed(3)}..${hi.toFixed(3)}`;
function fitDotsItem(view, { texts }) {
  const {
    hues,
    pool: { fits }
  } = view, { t } = texts, e = noPrice(view);
  if (e) return e;
  if (!BOTH2.some((q) => Object.keys(fits[q].fit.res).length)) return few("u_samples", Math.max(0, ...BOTH2.flatMap((q) => Object.values(fits[q].samples))), minIntervals());
  return ok(
    BOTH2.map((q) => {
      const items = Object.entries(fits[q].fit.res).map(([m, row]) => ({ name: `${q} ${m}`, cls: hueClass(hues, m), row: perPct(row) }));
      return pooled(`fit-${q}`, items.length ? dotWhisker(texts, items, t(q === "5h" ? "aria_fit5" : "aria_fit7"), "$/%") : muted(t("pf_none", { nm: t(NAMES[q]) })));
    }).join("")
  );
}
function fitTableItem(view, { texts }) {
  const {
    pool: { platform: p, fits, free }
  } = view, { t, list } = texts, e = noPrice(view), min = minIntervals();
  if (e) return e;
  const row = (kind, m, w, { n, rms }, samples) => {
    const [d, lo, hi] = perPct(w), fault = faultText(texts, w);
    return [kind, modelLabel(p, m), bound(d), bound(lo), bound(hi), d === Infinity ? bound(d) : (100 * d).toFixed(0), w[0].toFixed(3), band(w[1], w[2]), n, (rms ?? 0).toFixed(2) + (fault ? t("sep") + fault : ""), samples[m] ?? 0];
  };
  const all = (kind, f, samples) => Object.entries(f.res).map(([m, w]) => row(kind, m, w, f, samples)), { fable } = fits;
  const rows = BOTH2.flatMap((q) => {
    const { samples, fit: f } = fits[q], lacking = Object.entries(samples).filter(([m]) => !f.res[m]).sort(([a, x], [b, y]) => y - x || byText2(a, b));
    return [...all(q, f, samples), ...lacking.map(([m, n]) => [q, modelLabel(p, m), n < min ? t("pf_few", { n, k: min }) : t("pf_nofit"), ...Array(7).fill(NONE), n])];
  });
  for (const q of BOTH2) rows.push(...all(t("ls_old", { k: q }), fits[q].ls, fits[q].samples));
  const direct = fable.directFit.res[FABLE];
  if (direct) rows.push(row(t("fable_lab"), FABLE, direct, fable.directFit, holding(fable.direct, [FABLE])));
  for (const m of FAMILIES) if (fable.restFit.res[m]) rows.push(row(t("fable_rem_lab"), m, fable.restFit.res[m], fable.restFit, holding(fable.rest, [m])));
  for (const q of BOTH2) for (const [ac, own] of fits[q].own) rows.push(...all(t(p === "antigravity" ? "grp_row" : "acct_row", { k: q, a: String(ac) }), own.fit, own.samples));
  for (const q of BOTH2) {
    const c = free[q];
    if (c?.w) rows.push([q, t("fr_col"), NONE, NONE, NONE, NONE, c.w[0].toFixed(3), band(c.w[1], c.w[2]), c.n, (c.rms ?? 0).toFixed(2) + t("sep") + t(c.rule === "keep" ? "fr_keep" : "fr_excl"), NONE]);
  }
  const flagged = (q, kind) => Object.values(fits[q].fit.flags).filter((f) => f.kind === kind).length;
  const note = t("fit_note", { c: HUBER_C, sd: ROUND_SD }) + BOTH2.map((q) => t("fit_note_q", { nm: q, other: flagged(q, "other"), out: flagged(q, "outlier"), n: fits[q].ivs.length, sg: fits[q].fit.sigma ?? 0 })).join(t("sep")) + t("fit_rules", { rb: ROUND_BOUND, k: OUTLIER_K, share: OTHER_LOCAL_SHARE, tail: OTHER_TAIL_K });
  const head = BOTH2.map((q) => t("pf_kept", { nm: t(NAMES[q]), k: fits[q].ivs.length, n: fits[q].all, out: fits[q].all - fits[q].ivs.length })).join(t("sep"));
  return ok(details(t("fit_open"), muted(t("fit_cap") + note), "reference") + pooled("fit-table", muted(head + t("pf_rule", { k: min })) + table(list.th_fit, rows, { cls: "fit" })));
}
function freeItem({ pool: { platform: p, free, pairs } }, { texts }) {
  const { t, list } = texts;
  if (!CAPS[p].free) return cannot("why_nofree");
  const rows = BOTH2.flatMap((q) => {
    const c = free[q];
    return c ? [[q, t("fr_col"), c.n, c.cond?.toFixed(2) ?? NONE, c.w ? band3(texts, c.w) : NONE, t(!c.w ? "fr_none" : c.rule === "keep" ? "fr_keep" : "fr_excl")]] : [];
  });
  if (!rows.length) return ok(muted(t("fr_nofree")));
  const rates = pairs ? BOTH2.flatMap(
    (q) => ["free", "other"].map((k) => {
      const { pairs: n, rise, mtok: mtok2 } = pairs[q][k];
      return [q, t(`pair_${k}`), n, rise.toFixed(0), mtok2.toFixed(2), mtok2 ? (rise / mtok2).toFixed(3) : NONE];
    })
  ) : [];
  return ok(pooled("free", `<h3>${t("h_free")}</h3>${muted(t("fr_claim"))}${table(list.th_free, rows, { cls: "pfree" })}${table(list.th_pair, rates, { cls: "pfreepair" })}${muted(t("pair_note"))}`));
}
function checkText({ t }, [key, a, b, c, d, e]) {
  if (key === "cond") return t("pu_cond", { c: a, m: COND_MAX });
  if (key === "band") return t("pu_band", { why: ruleText(t, a) });
  if (key === "neg") return t("pu_neg", { m: a });
  if (key === "differs") return t("pu_differs", { m: a, a: b, b: c, c: d, d: e });
  return key === "few" ? t("pu_few", { n: a, k: minIntervals() }) : t("pu_none");
}
function unpricedItem({ pool: { platform: p, unpriced } }, { texts }) {
  const { t, list } = texts, checks = BOTH2.flatMap((q) => unpriced[q] ? [[q, unpriced[q]]] : []);
  if (!CAPS[p].unpriced) return cannot("why_allpriced");
  if (!checks.length) return ok(muted(t("pu_nounp")));
  const rows = checks.flatMap(
    ([q, c]) => [
      UNPRICED_COL,
      ...Object.keys(c.fit).filter((m) => m !== UNPRICED_COL).sort()
    ].map((m) => {
      const own = m === UNPRICED_COL, clean = c.clean[m], w = c.fit[m];
      return [q, own ? t("pu_col") : modelLabel(p, m), c.n, c.cond?.toFixed(2) ?? NONE, w ? band3(texts, w) : NONE, clean ? band3(texts, clean.row) + t("pu_n", { n: clean.n }) : NONE, own ? c.why.map((w2) => checkText(texts, w2)).join(t("sep")) || t("pu_ok") : ""];
    })
  );
  const used = checks.some(([, c]) => !c.why.length);
  return ok(pooled("unp", `<h3>${t("h_pu")}</h3>${muted(t("pu_cap", { k: minIntervals(), c: COND_MAX, b: EST_BAND_MAX }))}${table(list.th_pu, rows, { cls: "punp" })}<p class="${used ? "ok" : "warn"} puv" data-used="${Number(used)}">${t(used ? "pu_used" : "pu_notused")}</p>`));
}
var TOKEN_MIN = 0.05;
function unitPrices(p, model) {
  const price = isClaude(p) ? PRICE[model] : p === "codex" ? CODEX_PRICE[model]?.[0] : T3_PRICE[model];
  if (!price) return null;
  const [input, output, cache_read] = price;
  return { input, output, cache_read, ...isClaude(p) ? { cache_write_5m: input * CACHE_WRITE_5M_MULT, cache_write_1h: input * CACHE_WRITE_1H_MULT } : {} };
}
function tokenBlock(texts, { platform: p, fits, recs }, model, ivs) {
  const { t, list } = texts, { res, rms, n, cond } = fit(ivs, { minDollars: TOKEN_MIN }), rows = Object.entries(res), found = rows.length > 0 && cond !== null && cond < COND_MAX && rows.every(([, w]) => w[1] > 0);
  const five = fits["5h"].fit.res[model]?.[0], unit = unitPrices(p, model), known = Boolean(five && unit && rows.every(([k]) => unit[k] !== void 0)), pred = (k) => five * unit[k], inside = (k, [, lo, hi]) => lo <= pred(k) && pred(k) <= hi;
  const off = known ? rows.filter(([k, w]) => !inside(k, w)).map(([k]) => k) : [], tokens = TOKEN_TYPES.map((_, i) => sum2(recs.filter((r) => r.fam === model).map((r) => r.tokens[i]))), all = sum2(tokens) || 1;
  const verdict2 = found ? t("tok_ok", { c: COND_MAX, rest: off.length ? t("tok_off", { ks: off.join(", ") }) : t("tok_in") }) : t("tok_bad", {
    c: cond ? cond.toFixed(0) : "n/a",
    cm: COND_MAX,
    ks: rows.filter(([, w]) => w[1] <= 0).map(([k]) => k).join(", ") || t("tok_none")
  });
  const name = escapeHtml(model), chart = found ? dotWhisker(
    texts,
    rows.map(([k, row]) => ({ name: k, cls: isClaude(p) ? `f-${name}` : "s1", row })),
    t("aria_tok", { fam: model }),
    "%/MTok"
  ) : "";
  return `<div class="tokm" data-fam="${name}" data-block="tok-${name}" data-scope="pooled" data-place="full"><h3>${modelLabel(p, model).html}</h3><p class="${found ? "ok" : "warn"}"><b>${found ? "&#10003;" : "&#9888;"}</b> ${escapeHtml(verdict2)}</p>${chart}${muted(t("tok_raw") + (found ? "" : t("tok_raw_bad")))}` + table(
    list.th_tok,
    rows.map(([k, w]) => [k, ...w.map((v) => v.toFixed(3)), ...known ? [pred(k).toFixed(3), t(inside(k, w) ? "yes" : "no")] : ["", ""]])
  ) + muted(t("tok_foot", { n, rms: rms ?? 0, c: cond ?? 0 })) + muted(t("tok_mix")) + table(
    list.th_mix,
    TOKEN_TYPES.map((k, i) => [k, (tokens[i] / 1e6).toFixed(1), share(tokens[i] / all)])
  ) + "</div>";
}
function tokensItem({ key, pool }, { texts }) {
  const { t } = texts, { platform: p, tokens } = pool, models = Object.entries(tokens), id = `tk-${key.replace(/[^\p{L}\p{N}_]/gu, "-")}`, min = minIntervals();
  if (!models.length) return few("u_records");
  const body = models.map(([m, { ivs, n }], i) => {
    const attrs = `class="ptok" data-model="${escapeHtml(m)}" data-n="${n}" data-fit="${Number(n >= min)}" data-i="${i}"`;
    return n < min ? `<p ${attrs}>${modelLabel(p, m).html}${t("colon")}${t("pf_few", { n, k: min })}</p>` : `<div ${attrs}>${tokenBlock(texts, pool, m, ivs)}</div>`;
  });
  const pick = [["all", escapeHtml(t("tok_all"))], ...models.map(([m], i) => [String(i), modelLabel(p, m).html])].map(([k, label]) => `<input type="radio" name="${id}" id="${id}-${k}" class="qm-in" data-i="${k}"${k === "0" ? " checked" : ""}><label for="${id}-${k}">${label}</label>`);
  return ok(`${details(t("tok_open"), muted(t("tok_cap")), "reference")}<div class="tokpick">${pick.join("")}${body.join("")}</div>`);
}
function fableHtml(texts, { fits }) {
  const { t } = texts, { direct, directFit, restFit } = fits.fable, n = direct.length, n7 = sum2([...fits["7d"].by.values()].map((v) => v.length)), min = minIntervals(), few2 = n && n < min ? t("fable_insuf", { n, min }) : "";
  const a = directFit.res[FABLE], b = restFit.res["opus"], round = (w) => w?.map((v) => Number(v.toFixed(3))), m = fitRatio(round(a), round(b));
  const [pi, po, pcr] = PRICE[FABLE].map((v, i) => v / PRICE["opus"][i]), none = n ? t("fable_why_nofit", { band: EST_BAND_MAX }) : t("fable_none", { n7 });
  const head = m ? t("fable_head", { m: m[0], lo: m[1], hi: m[2], pi, po, pcr }) + few2 : t("fable_head_none", { why: none, pi, po, pcr }), cap = (text) => `<p class="muted fable-cap" data-n="${n}" data-min="${min}">${text}</p>`;
  const items = [...a ? [{ name: t("fable_dot"), cls: "f-fable", row: perPct(a) }] : [], ...FAMILIES.flatMap((f) => restFit.res[f] ? [{ name: t("rem_dot", { fam: f }), cls: `f-${f}`, row: perPct(restFit.res[f]) }] : [])];
  const body = n ? cap(t("fable_cap_txt", { n, n7, t0: when(direct[0][0]), t1: when(direct.at(-1)[1]) }) + few2) + (items.length ? dotWhisker(texts, items, t("aria_fable"), "$/%") : muted(none)) : cap(none);
  return muted(escapeHtml(head), "fable-head") + pooled("fable", `<h3>${t("h_fable")}</h3>${body}`);
}
function extraItem({ pool }, { texts }) {
  const { t, list } = texts, models = [...new Set(pool.recs.map((r) => r.fam))].sort();
  if (isClaude(pool.platform)) return ok(fableHtml(texts, pool));
  return models.length ? ok(
    pooled(
      "groups",
      `<h3>${t("h_groups")}</h3>${table(
        list.th_groups,
        models.map((m) => [modelLabel(pool.platform, m), quotaGroup(m)]),
        { cls: "groups" }
      )}`
    )
  ) : few("u_records");
}
var PACIFIC = new Intl.DateTimeFormat("en-GB", { timeZone: "America/Los_Angeles", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
function seriesItem(view, { texts: { t, list } }) {
  const e = noPrice(view), hours = [...view.pool.hours["5h"].series].flatMap(([acct, hs]) => hs.map((h) => ({ acct, ...h }))).sort((a, b) => a.t - b.t || a.usd - b.usd);
  if (e) return e;
  if (!hours.length) return few("u_hours");
  const rows = hours.map(({ acct, t: at, usd, du }) => [String(acct), when(at), PACIFIC.format(at * 1e3), usd.toFixed(1), du, du >= 1 ? (usd / du).toFixed(2) : NONE]);
  return ok(pooled("hourly-series", table(list.th_series, rows, { summary: t("hourly_open", { n: rows.length }), lead: muted(t("hourly_cap", { m: MIN_DOLLARS })) })));
}
function excludedWhy(texts, { tag, window, flag, detail }) {
  const { t } = texts, pre = window === "5h" ? "" : t("r_7d");
  if (flag) {
    const why = { kind: flagName(texts, flag.kind), why: flagWhy(texts, flag) };
    return tag === "fit" ? t("r_fit", { nm: window, ...why }) + (EXCLUDE.includes(flag.kind) ? "" : t("r_kept")) : t("r_hourly", { pre, ...why });
  }
  return tag === "spend" ? t("r_spend", { m: MIN_DOLLARS }) : pre + (tag === "left" ? t("r_left") : tag === "nostep" ? t("r_nostep") : reasonText(texts, detail ?? ""));
}
function excludedItem(view, { texts }) {
  const { t, list } = texts, { excluded, accts } = view.pool, e = noPrice(view), pre = (acct) => accts.length > 1 ? t("acct_pre", { a: String(acct) }) : "";
  if (e) return e;
  const rows = [...excluded].sort((a, b) => a.t0 - b.t0).map((x) => [when(x.t0), when(x.t1), x.usd?.toFixed(1) ?? "", x.du ?? "", pre(x.acct) + plain(excludedWhy(texts, x))]);
  return ok(pooled("excl-table", table(list.th_excl, rows, { cls: "excl", summary: t("excl_open", { n: rows.length }), lead: muted(t("excl_cap"), "excl") })));
}
var STALE_IMPORT_S = 1800;
function machinesItem({
  pool: {
    platform: p,
    rows,
    totals: { machine }
  }
}, { texts: { t, list }, machines }) {
  if (!CAPS[p].machines) return cannot("why_local_only");
  if (!rows.length) return few("u_readings");
  const all = sum2([...machine.values()].map((m) => m.usd)) || 1, newest = rows.at(-1).t, stale = [];
  const out = [.../* @__PURE__ */ new Set([...machines, ...[...machine.keys()].sort()])].map((name) => {
    const { usd, n, last } = machine.get(name) ?? { usd: 0, n: 0, last: 0 }, lag = last ? newest - last : null, old = name !== LOCAL && (lag === null || lag > STALE_IMPORT_S);
    if (old) stale.push(name);
    return [name === LOCAL ? t("machine_local") : t("machine_remote", { h: name }), usd.toFixed(2), share(usd / all), n, last ? when(last) : NONE, name === LOCAL ? "" : lag === null ? t("m_empty") : old ? t("m_stale", { h: lag / 3600 }) : t("m_fresh")];
  });
  const warning = stale.length ? `<p class="warn machines-stale"><b>&#9888;</b> ${t("m_warn", { hosts: escapeHtml(stale.join(", ")), m: STALE_IMPORT_S / 60 })}</p>` : "";
  return ok(warning + pooled("machines", table(list.th_machines, out, { cls: "machines" }) + muted(t("m_cap", { state: STATE_SHOWN }))));
}
function weightsText({ t }, ctx, fits) {
  const list = (rows) => Object.entries(rows).map(([fam, w]) => t("qm_item", { fam, w: w[0], lo: w[1], hi: w[2], mark: faultOf(w) ? t("qm_not_used") : "" })).join(t("lsep"));
  const parts = BOTH2.flatMap((q) => [...Object.keys(ctx[q].pool).length ? [t("qm_pool", { win: q, items: list(ctx[q].pool) })] : [], ...[...ctx[q].own].map(([ac, rows]) => t("qm_acct", { a: String(ac), win: q, items: list(rows) }))]);
  const windows = BOTH2.map((q) => {
    const { ivs } = fits[q];
    return ivs.length ? t("qm_win", { win: q, n: ivs.length, t0: when(ivs[0][0]), t1: when(ivs.at(-1)[1]) }) : t("qm_win_none", { win: q });
  }).join(t("sep")), r = ctx.ratio;
  return t("qm_head", { weights: parts.join(t("sep")) || t("qm_none"), ratio: r ? t("qm_ratio", { r: r[0], lo: r[1], hi: r[2] }) : t("qm_ratio_none"), windows, band: EST_BAND_MAX });
}
var SAMPLE_STEP = 10;
function methodsItem(tab, env) {
  const { texts } = env, { t } = texts, num = (v) => v == null ? NONE : short(v);
  const parts = tab.views.map((view) => {
    const { rows, ctx, fits, fableShare, platform } = view.pool, window = rows.length ? t("m_window", { a: when(rows[0].t, "y"), b: when(rows.at(-1).t, "y") }) : t("no_samples"), sample = rows.filter((_, i) => i % SAMPLE_STEP === 0);
    const fable = isClaude(platform) ? `<li>${t("m_fable", { allow: FABLE_ALLOWANCE_PCT, xchk: t("xchk", { n: fableShare.n, bad: fableShare.off }) })}</li>` : "";
    return `${tab.all ? poolHead(env, view) : ""}${muted(escapeHtml(weightsText(texts, ctx, fits)), "qhead")}<ul>${fable}<li>${window}</li></ul>${table(
      [t("th_time"), "used5", "used7", t("th_fable7")],
      sample.map((r) => [when(r.t), num(r.used5), num(r.used7), num(r.fable7)]),
      { summary: t("samples_tbl", { n: sample.length }) }
    )}`;
  });
  const notes = ["m_round", "m_inv", "m_clients", "m_price", "m_jitter", "m_est", "m_range"].map((k) => `<li>${t(k)}</li>`).join("");
  return ok(pooled("methods", details(t("methods_open"), `<ul>${notes}</ul>${parts.join("")}`, "reference")));
}
function pricesItem(tab, { texts: { t, list } }) {
  const rows = [...new Set(tab.views.map((v) => v.pool.platform))].flatMap(
    (p) => p === "claude" ? Object.entries(PRICE).map(([m, v]) => [modelLabel(p, m), ...v, short(v[0] * CACHE_WRITE_5M_MULT), short(v[0] * CACHE_WRITE_1H_MULT)]) : p === "codex" ? Object.entries(CODEX_PRICE).map(([m, [v]]) => [modelLabel(p, m), ...v, NONE, NONE]) : Object.entries(T3_PRICE).map(([m, v]) => [modelLabel(p, m), ...v])
  );
  return ok(pooled("price-table", `<h3>${t("h_price")}</h3>${table(list.th_price, rows, { cls: "prices" })}`));
}

// plugins/agent-pm-kit/lib/quota/report/items-use.ts
var NAMES2 = { "5h": "nm5", "7d": "nm7" };
var SCOPES = ["main", "subagent", "delegated", "guardian", "probe"];
var tokensOf = (recs) => sum2(recs.map((r) => sum2(r.tokens)));
var ofModel = (terms, model) => terms.filter((x) => x.fam === model);
var usedText = (v) => Number.isInteger(v) ? `${v}%` : `${v.toFixed(2)}%`;
function duration({ t }, s) {
  const m = Math.floor(s / 60);
  return m >= 1440 ? t("dur_dh", { d: Math.floor(m / 1440), h: Math.floor(m % 1440 / 60) }) : m >= 60 ? t("dur_hm", { h: Math.floor(m / 60), m: m % 60 }) : t("dur_m", { m });
}
var stateOf = (f, now) => f.reset === null && f.used === 0 ? "unstarted" : f.reset !== null && f.reset <= now ? "expired" : f.status;
function verdict({ t }, f, now) {
  const state = stateOf(f, now);
  if (state === "short") return t("fc_short", { m: MIN_RATE_SPAN_S / 60 });
  if (state === "lasts") return t("fc_lasts", { p: f.at_reset });
  if (state === "out") return f.reset ? t("fc_out", { d: `${((f.reset - f.out) / 3600).toFixed(1)} h` }) : t("fc_out_nr");
  return t(`fc_${state}`);
}
var warns = (state) => state === "out" || state === "full";
var tierOf = (env, p, acct) => isClaude(p) ? tierText(planOf(env.pol, acct)) : "";
var policyName = (env, acct) => policyOf(env.pol[acct ?? ""], env.now).policy;
function ownerLabel(env, p, acct, multi) {
  if (isClaude(p)) return multi ? env.texts.t("acct_pol", { a: String(acct), pol: policyName(env, acct) }) : policyName(env, acct);
  return p === "antigravity" ? String(acct) : platformName(p);
}
var ownerMark = (env, p, acct) => icon(ownerMarks(p, acct), tierOf(env, p, acct));
function meterTile(env, p, acct, quota, f, label) {
  const { texts, now } = env, { t } = texts;
  const head = `<div class="mk">${ownerMark(env, p, acct)}${escapeHtml(label)} \xB7 ${t(NAMES2[quota])}</div>`, at = `data-block="meter" data-platform="${p}" data-acct="${escapeHtml(String(acct))}" data-quota="${quota}"`;
  if (!f) return `<div class="meter" ${at} data-state="none">${head}<div class="mv">${NONE}</div><div class="ms">${t("mt_none")}</div></div>`;
  const state = stateOf(f, now), live = f.reset !== null && f.reset > now, read = t("mt_read", { when: timeTag(f.read_t), age: duration(texts, now - f.read_t) });
  const open = `<div class="meter" ${at} data-state="${state}" data-used="${f.used.toFixed(4)}" data-left="${(100 - f.used).toFixed(4)}" data-reset="${live ? f.reset : ""}" data-read="${f.read_t}">${head}`;
  if (state === "expired") return `${open}<div class="mv">${NONE}</div><div class="ms"><span>${t("mt_expired", { when: timeTag(f.reset), p: usedText(f.used) })}</span><span>${read}</span></div></div>`;
  const reset = live ? t("mt_reset", { d: duration(texts, f.reset - now), when: timeTag(f.reset) }) : t("mt_noreset"), warn = warns(state), rate = f.rate !== null && state !== "unstarted" ? t("mt_rate", { r: f.rate }) : "";
  const even = state === "unstarted" ? null : linearPct(quota, f.reset, now), tick = even === null ? "" : `<span class="mtick" style="left:${even.toFixed(2)}%" data-linear="${even.toFixed(4)}" title="${escapeHtml(t("mt_tick", { lin: even, diff: f.used - even }))}"></span>`;
  return `${open}<div class="mv">${usedText(f.used)}<small>${t("col_used")} \xB7 ${t("mt_left", { p: usedText(100 - f.used) })}</small></div><div class="mbarw"><i style="width:${Math.min(100, f.used).toFixed(2)}%"></i>${tick}</div><div class="ms"><span>${reset}</span><span class="verdict${warn ? " warn" : ""}">${warn ? "&#9888; " : ""}${escapeHtml(verdict(texts, f, now))}${rate}</span><span>${read}</span></div></div>`;
}
var columns2 = (n, inner) => `<div class="cols" style="--n:${n}">${inner}</div>`;
var columnAttrs = (block, p, acct, key) => `data-block="${block}" data-platform="${p}" data-scope="acct" data-acct="${escapeHtml(String(acct))}" data-place="col" data-pool="${escapeHtml(key)}"`;
function metersItem({ key, pool: { platform: p, accts, forecasts } }, env) {
  if (!accts.length) return few("u_readings");
  const cards = accts.map(
    (ac) => `<div class="acc" ${columnAttrs("acct-head", p, ac, key)}>${BOTH2.map(
      (q) => meterTile(
        env,
        p,
        ac,
        q,
        forecasts.find((f) => f.acct === ac && f.quota === q),
        ownerLabel(env, p, ac, accts.length > 1)
      )
    ).join("")}</div>`
  );
  return ok(columns2(Math.max(2, accts.length), cards.join("")));
}
function todayItem({ pool: { recs, terms, ctx, priced } }, { texts, now }) {
  const midnight = new Date(now * 1e3).setHours(0, 0, 0, 0) / 1e3, mine = recs.filter((r) => r.t >= midnight), { t } = texts;
  if (!mine.length) return few("u_records");
  const models = [...spendGroups(mine, (r) => r.fam)].sort((a, b) => b[1].tok - a[1].tok), usd = sum2(models.map(([, g]) => g.usd)), tok = tokensOf(mine);
  const each = models.map(([m, g]) => spendCell(texts, ctx, ofModel(terms.today, m), `${escapeHtml(m)} ${mega(g.tok)} MTok`, escapeHtml(m)).html).join(" &#183; "), head = priced ? `${spendCell(texts, ctx, terms.today, `$${usd.toFixed(2)}`).html} \xB7 ` : "";
  return ok(`<div class="tiles"><div class="tile ptoday" data-n="${mine.length}" data-usd="${usd.toFixed(4)}" data-mtok="${(tok / 1e6).toFixed(4)}"><div class="k">${t(priced ? "tile_today" : "tile_today_tok")}</div><div class="v">${head}${mega(tok)} MTok</div><div class="s">${each}</div></div></div>`);
}
var groupCells = ({ t }, g, all) => [g.n, g.free === g.n ? t("ps_free") : g.unpriced < g.tok || g.usd ? g.usd.toFixed(2) : NONE, mega(g.unpriced), mega(g.tok), all ? share(g.tok / all) : NONE];
function splitItem({ pool: { platform: p, recs, sessions, terms, ctx, priced } }, { texts }) {
  if (!CAPS[p].kinds) return cannot("why_nokinds");
  if (!recs.length) return few("u_records");
  const { t, list } = texts, of = (file) => sessions.get(file).scope, by = spendGroups(recs, (r) => of(r.path)), files = group(new Set(recs.map((r) => r.path)), of), shown2 = SCOPES.filter((k) => by.has(k)), all = tokensOf(recs);
  const est = priced ? shown2.map((k) => spendCell(texts, ctx, terms.scope.get(k), `${list.kind[k]} $${by.get(k).usd.toFixed(2)}`, list.kind[k]).html).join(" &#183; ") : "";
  return ok(
    table(
      list.th_pkind,
      shown2.map((k) => [list.kind[k], files.get(k).length, ...groupCells(texts, by.get(k), all)]),
      { cls: "pkind" }
    ) + (est && muted(est)) + (isClaude(p) ? "" : muted(t(p === "codex" ? "pk_codex" : "pk_antigravity")))
  );
}
function dppItem(view, { texts: { t } }) {
  const { ctx, fits } = view.pool, e = noPrice(view);
  if (e) return e;
  const ref = ctx.ref ?? "", row = fits["5h"].fit.res[ref];
  if (!row) return few("u_samples", fits["5h"].samples[ref] ?? 0, minIntervals());
  const [d, lo, hi] = perPct(row);
  return ok(`<div class="tiles"><div class="tile dpp" data-model="${escapeHtml(ref)}" data-w="${row[0].toFixed(6)}"><div class="k">${t("tile_dpp")}</div><div class="v">$${d.toFixed(2)}</div><div class="s">${t("tile_dpp_sub", { m: escapeHtml(ref), lo, hi: bound(hi), full: 100 * d })}</div></div></div>`);
}
var columnHeads = (env, { key, pool: { platform: p, accts } }) => accts.map((ac) => `<div class="colh" ${columnAttrs("col-head", p, ac, key)}>${ownerMark(env, p, ac)}${escapeHtml(ownerLabel(env, p, ac, accts.length > 1))}</div>`).join("");
var chartRow = ({ pool }, title, slot, caption = "") => `<h3 class="rowh">${title}</h3>${pool.accts.map(slot).join("")}${caption && muted(caption, "cap rowc")}`;
function quotaItem(view, env) {
  const { key, pool } = view, { platform: p, accts, rows, recs, left, since } = pool, { t } = env.texts;
  if (!rows.length) return few("u_readings", 0, QUOTA_MIN_PTS);
  const grid2 = columnHeads(env, view) + chartRow(view, t("row_used5"), (ac) => slotDiv("quota-used5", ac, "line", "5h", "used5", p, key)) + chartRow(view, t("row_used7"), (ac) => slotDiv("quota-used7", ac, "line", "7d", "used7", p, key));
  const gone = Object.entries(left).sort(([a], [b]) => a < b ? -1 : 1), note = gone.length ? ` ${t("t3_left", { items: gone.map(([k, n]) => `${escapeHtml(k)} ${n}`).join(t("lsep")) })}` : "";
  const source = p === "claude" ? "" : `<p class="muted src" data-left="${sum2(Object.values(left))}">${t(`src_${p}`)}${p === "antigravity" ? ` ${t(pool.priced ? "src_price" : "src_noprice")}` : ""}${note}</p>`;
  return ok(`<div class="pool" data-pool="${escapeHtml(key)}" data-platform="${p}" data-rows="${rows.length}" data-recs="${recs.length}" data-accts="${escapeHtml(accts.join("|"))}" data-since="${since}">${source}${columns2(accts.length, grid2)}</div>`);
}
function fewHours({ pool: { hours } }) {
  const n = Math.max(...BOTH2.map((q) => hours[q].n));
  return n < TREND_MIN_PTS ? few("u_hours", n, TREND_MIN_PTS) : null;
}
function hourlyItem(view, env) {
  const {
    key,
    pool: { platform: p, accts, hours }
  } = view, { t } = env.texts, e = noPrice(view) ?? fewHours(view);
  if (e) return e;
  const rows = BOTH2.map((q) => chartRow(view, t(q === "5h" ? "h3_hourly5" : "h3_hourly7"), (ac) => slotDiv(`over-${q}`, ac, "hourly", q, q, p, key), t("ph_cap", { n: hours[q].n, left: hours[q].left, m: MIN_DOLLARS, k: TREND_MIN_PTS })));
  return ok(columns2(accts.length, columnHeads(env, view) + rows.join("")) + muted(t("cap_hourly"), "cap") + muted(t("cap_hourly_usd"), "cap"));
}
function todItem(view, env) {
  const {
    key,
    pool: { platform: p, accts }
  } = view, { t } = env.texts, e = noPrice(view) ?? fewHours(view);
  if (e) return e;
  const rows = BOTH2.map((q) => chartRow(view, t("h3_tod", { nm: t(NAMES2[q]) }), (ac) => slotDiv(`tod-${q}`, ac, "tod", "", q, p, key), q === "5h" ? t("cap_tod") : ""));
  return ok(details(t("det_tod"), columns2(accts.length, columnHeads(env, view) + rows.join("")), "chart"));
}
function stackItem(tab, key, { texts }) {
  const { t } = texts, { views } = tab, recs = views.flatMap((v) => v.pool.recs);
  if (key === "est" && tab.all) return cannot("why_pools");
  if (!recs.length) return few("u_records");
  if (key !== "mtok" && !views.some((v) => v.pool.priced)) return cannot("why_noprice");
  const [pool, platform, hues] = tab.all ? ["*all", ALL_TAB, modelHues(texts, recs, ALL_TAB)] : [views[0].key, views[0].pool.platform, views[0].hues];
  const platformOf = new Map(views.flatMap((v) => v.pool.recs.map((r) => [r.fam, v.pool.platform])));
  const first = Math.min(...views.map((v) => v.block.ranges["5h"].first)), early = key === "mtok" ? tokensOf(recs.filter((r) => Math.floor(r.t / 3600) * 3600 < first)) / 1e6 : 0;
  return ok(
    pooled(
      `stack-${key}`,
      `<h3 class="rowh">${t(`h_sp_${key}`)}</h3>${slotDiv(`spend-${key}`, "", "spend", "5h", key, platform, pool)}${key === "est" ? muted(t("sum_note"), "sumnote") : ""}` + legend(hues, (m) => {
        const p = platformOf.get(m);
        return p ? modelLabel(p, m).html : escapeHtml(m);
      }) + (early ? muted(t("sp_early", { when: timeTag(first), mt: early })) : "")
    )
  );
}
var paidRecords = (recs) => recs.filter((r) => r.usd !== null && !(r.fam in CODEX_FREE));
function forecastItem({ pool: { platform: p, forecasts } }, { texts, now, rates }) {
  const { t, list } = texts, FIELDS = ["acct", "quota", "used", "t", "reset", "t0", "u0", "rate", "out", "at_reset"];
  if (!forecasts.length) return few("u_readings");
  const rows = forecasts.map((f) => {
    const data = FIELDS.map((k) => {
      const v = f[k];
      return `data-${k}="${v === null ? "" : typeof v === "number" ? Number(v.toFixed(4)) : escapeHtml(v)}"`;
    }).join(" ");
    const cells = [icon(ownerMarks(p, f.acct)) + escapeHtml(f.acct ?? "?"), f.quota, usedText(f.used), rateText(texts, f) || NONE, f.status === "out" ? timeTag(f.out) : NONE, timeTag(f.reset), verdict(texts, f, now)];
    return `<tr class="fc ${warns(f.status) ? "warn" : ""}" data-status="${f.status}" data-platform="${p}" ${data}>${cells.map((c) => `<td>${c}</td>`).join("")}</tr>`;
  });
  return ok(pooled("fc-table", `<table class="fc" data-class="bounded"><thead><tr>${list.th_fc.map((h) => `<th>${h}</th>`).join("")}</tr></thead><tbody>${rows.join("")}</tbody></table>${muted(t(p === "antigravity" ? "fc_cap_win" : "fc_cap", { r5: rates["5h"] / 3600, r7: rates["7d"] / 3600 }))}`));
}

// plugins/agent-pm-kit/lib/quota/report/items-spend.ts
var money = (v) => `$${v.toFixed(2)}`;
function modelBarsItem(view, { texts: { t } }) {
  const e = noPrice(view), { key, pool, hues } = view, bars = e ? [] : modelBars(pool), css = new Map(hues);
  if (e) return e;
  if (!bars.length) return few("u_records");
  const box = (q, title) => `<div class="mbar"><h3>${title}</h3><div class="mbox" data-win="${q}" data-pool="${escapeHtml(key)}"></div></div>`;
  return ok(
    pooled(
      "model-bars",
      `<div class="mbars">${box("5h", t("mb_5h"))}${box("7d", t("mb_7d"))}${muted(t("mb_cap"), "cap")}</div>${legend(
        bars.map((m) => [m.fam, css.get(m.fam) ?? "--mu"]),
        (m) => modelLabel(pool.platform, m).html
      )}`
    )
  );
}
function modelTableItem({ hues, pool: { platform: p, recs, ctx, terms } }, { texts, now }) {
  if (!recs.length) return few("u_records");
  const { t, list } = texts, all = modelSpend(recs, now), isFree = (m) => m.model in CODEX_FREE && m.usd !== null, tokens = (m) => sum2(m.tok);
  const priced = all.filter((m) => m.usd !== null && !isFree(m)), unpriced = all.filter((m) => m.usd === null), models = [...priced, ...all.filter(isFree), ...unpriced], usd = sum2(priced.map((m) => m.usd));
  const kinds = ["input", "cache_read", "output"].map((k) => TOKEN_TYPES.indexOf(k)), est = (x) => x.length ? dual(texts, ctx, x, "") : "";
  const line = (m) => {
    const spend = m.usd === null ? [t("ps_unpriced"), NONE, NONE, NONE] : isFree(m) ? [t("ps_free"), NONE, NONE, NONE] : [m.usd.toFixed(2), usd ? share(m.usd / usd) : NONE, m.d1.toFixed(2), m.d7.toFixed(2)];
    return [modelLabel(p, m.model), m.n, ...kinds.map((i) => mega(m.tok[i])), ...spend, est(ofModel(terms.total, m.model))];
  };
  const total = priced.length ? [t("ps_total"), sum2(priced.map((m) => m.n)), ...kinds.map((i) => mega(sum2(priced.map((m) => m.tok[i])))), usd.toFixed(2), usd ? "100%" : NONE, sum2(priced.map((m) => m.d1)).toFixed(2), sum2(priced.map((m) => m.d7)).toFixed(2), est(terms.total)] : [t("ps_total"), 0, ...Array(8).fill(NONE)];
  const bar = (m, value, tip) => ({ name: m.model, value, cls: hueClass(hues, m.model), tip, marks: modelMarks(p, m.model) });
  const bars = priced.length ? hbar(
    priced.map((m) => bar(m, m.usd, t("ps_tip", { m: m.model, c: m.usd, n: m.n }))),
    t("aria_ps"),
    money
  ) : hbar(
    models.map((m) => bar(m, tokens(m) / 1e6, t("ps_tip_tok", { m: m.model, mt: tokens(m) / 1e6, n: m.n }))),
    t("aria_ps_tok"),
    (v) => v.toFixed(2)
  );
  const open = unpriced.length ? `<p class="unpriced" data-n="${sum2(unpriced.map((m) => m.n))}"><b>&#9888;</b> ${t("ps_unp", { items: unpriced.map((m) => t("ps_unp_item", { m: escapeHtml(m.model), n: m.n, mt: tokens(m) / 1e6 })).join(t("lsep")) })}</p>` : "";
  const first = recs.reduce((a, r) => Math.min(a, r.t), Infinity), last = recs.reduce((a, r) => Math.max(a, r.t), 0);
  return ok(pooled("permodel-table", `<div class="q-usd">${bars}</div>${table([...list.th_ps, raw(`<span class="q-est">${t("qm_th")}</span>`)], [...models.map(line), total], { cls: "pspend" })}${open}${muted(t("ps_cap", { a: when(first, "d"), b: when(last, "y") }))}`));
}
function modelHoursItem({ hues, pool: { platform: p, recs, terms } }, { texts: { t } }) {
  const hours = [...terms.hour.keys()].sort((a, b) => a - b), usd = /* @__PURE__ */ new Map();
  if (!hours.length) return few("u_hours");
  for (const r of paidRecords(recs)) {
    const k = `${Math.floor(r.t / 3600) * 3600} ${r.fam}`;
    usd.set(k, (usd.get(k) ?? 0) + r.usd);
  }
  const rows = hours.map((h) => [`${when(h).slice(0, 8)}:00`, ...hues.map(([m]) => usd.get(`${h} ${m}`)?.toFixed(2) ?? NONE)]);
  return ok(pooled("permodel-hourly", table([t("th_hour"), ...hues.map(([m]) => modelLabel(p, m))], rows, { summary: t("tbl_hour", { n: rows.length }) })));
}
function ownersItem({ pool: { platform: p, rows, recs, accts, ctx, terms, fits } }, env) {
  const { texts, pol } = env, { t, list } = texts, spend = spendGroups(recs, (r) => String(r.acct)), owners = [.../* @__PURE__ */ new Set([...accts, ...recs.map((r) => r.acct)])], claude = isClaude(p);
  if (!owners.length) return few("u_readings");
  const all = sum2([...spend.values()].map((g) => g.usd));
  const out = owners.map((ac) => {
    const usd = spend.get(String(ac))?.usd ?? 0, last = rows.findLast((r) => (r.acct ?? null) === ac), own = fits["5h"].own.get(ac)?.fit.res[ctx.ref ?? ""], used = (v) => v == null ? NONE : usedText(v);
    return [
      String(ac),
      claude ? String(pol[ac ?? ""]?.cfg ?? "") : "",
      claude ? policyName(env, ac) : NONE,
      spendCell(
        texts,
        ctx,
        terms.total.filter((x) => x.acct === ac),
        usd.toFixed(2)
      ),
      share(usd / (all || 1)),
      used(last?.used5),
      used(last?.used7),
      own ? perPct(own)[0].toFixed(2) : NONE
    ];
  });
  out.push([t("acct_total"), "", "", spendCell(texts, ctx, terms.total, all.toFixed(2)), "100%", "", "", ""]);
  const [first, ...more] = list.th_accts, head = [p === "antigravity" ? t("th_group") : first, ...more.slice(0, 2), raw(`<span class="q-usd">$</span><span class="q-est">${t("qm_th")}</span>`), ...more.slice(3)];
  return ok(pooled("accts-table", table(head, out, { cls: "accts" }) + (claude ? muted(t("accts_cap", { state: STATE_SHOWN })) : "")));
}
var named = (s) => (s.title || s.prompt || s.id).trim().split(/\s+/).join(" ");
var cut = (s, n) => [...s].slice(0, n).join("");
var ranked = (by) => [...by].sort(([a, x], [b, y]) => y.usd - x.usd || y.tok - x.tok || (String(a) < String(b) ? -1 : 1));
function sessionBarsItem({ pool: { platform: p, sessions, totals, terms, ctx } }, { texts, top }) {
  const { t, list } = texts, marks = [PLATFORM_MARK[p]], all = ranked(totals.session), rest = all.slice(top);
  if (!all.length) return few("u_records");
  const usd = sum2(all.map(([, x]) => x.usd)) || 1, tok = sum2(all.map(([, x]) => x.tok)) || 1, bars = [], ests = [];
  for (const [file, x] of all.slice(0, top)) {
    const s = sessions.get(file), name = `${cut(named(s), 40)} \xB7 ${cut(s.project.split("-").at(-1), 18)}`, cls = { main: "s1", subagent: "s2", delegated: "s3", guardian: "s4", probe: "s4" }[s.scope];
    bars.push({ name, value: x.usd, cls, marks, tip: t("sess_tip", { kind: list.kind[s.scope], lab: name, c: x.usd, pc: x.usd / usd, pt: x.tok / tok }) });
    ests.push(estimateBar(texts, ctx, terms.session.get(file) ?? [], name, cls, marks));
  }
  const folded = /* @__PURE__ */ new Map();
  for (const x of rest.flatMap(([file]) => terms.session.get(file) ?? [])) {
    const k = `${x.acct} ${x.fam}`, sofar = folded.get(k);
    folded.set(k, { ...x, amount: x.amount + (sofar?.amount ?? 0) });
  }
  if (rest.length) {
    const name = t("sess_other", { n: rest.length }), value = sum2(rest.map(([, x]) => x.usd));
    bars.push({ name, value, cls: "s4", marks, tip: t("sess_other_tip", { c: value }) });
    ests.push(estimateBar(texts, ctx, [...folded.values()], name, "s4", marks));
  }
  const highest = Math.max(...bars.map((b) => b.value)), paid = highest > 0 ? hbar(bars, t("aria_sess"), highest >= 4 ? (v) => `$${v.toFixed(0)}` : money) : muted(t("no_spend"), "nochart");
  const note = new Set([...folded.values()].map((x) => x.acct)).size > 1 ? muted(t("sum_note"), "sumnote") : "";
  return ok(
    pooled(
      "sess-bars",
      `<div class="q-usd">${paid}</div><div class="q-est">${hbar(ests, t("aria_sess_est"), (v) => `${v.toFixed(2)} %`)}${note}</div>${barLegend([
        ["s1", marks, t("leg_main")],
        ["s2", marks, t("leg_subagent")],
        ["s3", marks, t("leg_delegated")],
        ["s4", marks, t("leg_other_sess")]
      ])}`
    )
  );
}
var added = (gs) => {
  const of = (k) => sum2(gs.map((g) => g[k]));
  return { n: of("n"), usd: of("usd"), tok: of("tok"), unpriced: of("unpriced"), free: of("free") };
};
var tokensIn = (by) => sum2([...by.values()].map((g) => g.tok));
function sessionTableItem({ pool: { recs, sessions } }, { texts, top }) {
  const by = spendGroups(recs, (r) => r.path), all = ranked(by), rest = all.slice(top), tok = tokensIn(by), { t, list } = texts;
  if (!recs.length) return few("u_records");
  const rows = all.slice(0, top).map(([file, g]) => {
    const s = sessions.get(file);
    return [list.kind[s.scope], s.project, cut(named(s), 60), s.id.slice(0, 13), ...groupCells(texts, g, tok)];
  });
  if (rest.length) rows.push(["", "", t("sess_other", { n: rest.length }), "", ...groupCells(texts, added(rest.map(([, g]) => g)), tok)]);
  return ok(pooled("sess-table", table(list.th_psess, rows, { cls: "psess", summary: t("tbl", { n: rows.length }) })));
}
function tasksItem({ pool: { recs, sessions } }, { texts }) {
  const { t, list } = texts, taskOf = (file) => sessions.get(file).task, by = spendGroups(recs, (r) => taskOf(r.path)), tok = sum2(recs.map((r) => sum2(r.tokens))), files = [...new Set(recs.map((r) => r.path))].map(taskOf);
  if (!by.size) return few("u_tagged");
  const rows = ranked(by).map(([k, g]) => [k, files.filter((f) => f === k).length, ...groupCells(texts, g, tok)]);
  return ok(pooled("task", table(list.th_ptask, rows, { cls: "ptask", summary: t("ptask_open", { n: rows.length }) }) + muted(t("pt_cap", { a: tok ? tokensIn(by) / tok : 0 }))));
}

// plugins/agent-pm-kit/lib/quota/report/page.ts
import fs3 from "node:fs";
import path3 from "node:path";
var UPLOT_VERSION = "1.6.32";
var UPLOT_DIR = path3.join(PLUGIN_ROOT, "skills", "delegation-orchestrator", "scripts", "vendor", "uplot");
var TOK_MAX = 24;
var TOK_CSS = Array.from({ length: TOK_MAX }, (_, i) => `.tokpick>input[data-i="${i}"]:checked~.ptok[data-i="${i}"]{display:block}`).join("");
var HIDE_TOK = '.tokpick>input:checked:not([data-i="all"])~.ptok{display:none}';
var inScript = (text) => text.replaceAll("</", "<\\/");
var asset = (name) => fs3.readFileSync(path3.join(REPORT_DIR, "page", name), "utf8").replaceAll("\r\n", "\n");
function uplot(name, dir = UPLOT_DIR) {
  const text = fs3.readFileSync(path3.join(dir, name), "utf8");
  if (name.endsWith(".js") && !text.slice(0, 200).includes(`v${UPLOT_VERSION})`)) throw new Error(`vendor/uplot/${name} is not uPlot ${UPLOT_VERSION}`);
  return text.replaceAll("</script", "<\\/script");
}
function pageHtml(p) {
  const places = {
    LANG: p.lang,
    TITLE: p.title,
    GEN: p.gen,
    ICONS: p.icons,
    MODE: p.mode,
    TABS: p.tabs,
    TABCSS: p.tabCss,
    CONTROLS: p.controls,
    BODY: p.body,
    DATA: inScript(JSON.stringify(p.qdata)),
    CSS: asset("page.css") + HIDE_TOK + TOK_CSS,
    JS: asset("page.js"),
    ULIBCSS: uplot("uplot.min.css"),
    ULIBJS: uplot("uplot.min.js")
  };
  return asset("page.html").replace(/%([A-Z]+)%/g, (whole, name) => places[name] ?? whole);
}

// plugins/agent-pm-kit/lib/quota/report/items.ts
var POOL_ITEMS = {
  meters: metersItem,
  today: todayItem,
  split: splitItem,
  dpp: dppItem,
  quota: quotaItem,
  hourly: hourlyItem,
  tod: todItem,
  forecast: forecastItem,
  "model-bars": modelBarsItem,
  "model-table": modelTableItem,
  "model-hours": modelHoursItem,
  owners: ownersItem,
  "sess-bars": sessionBarsItem,
  "sess-table": sessionTableItem,
  tasks: tasksItem,
  "fit-dots": fitDotsItem,
  "fit-table": fitTableItem,
  free: freeItem,
  unpriced: unpricedItem,
  tok: tokensItem,
  series: seriesItem,
  excluded: excludedItem,
  machines: machinesItem
};
var TAB_ITEMS = {
  "stack-mtok": (tab, env) => stackItem(tab, "mtok", env),
  "stack-usd": (tab, env) => stackItem(tab, "usd", env),
  "stack-est": (tab, env) => stackItem(tab, "est", env),
  dispatch: dispatchItem,
  methods: methodsItem,
  prices: pricesItem
};
var SECTIONS = [
  ["sec-meters", "h_meters", ["meters"]],
  ["sec-today", "h_today", ["today", "split", "dpp"]],
  ["sec-conv", "h_conv", ["conv-filter", "conv-bars", "conv"]],
  ["sec-quota", "h_qsec", ["quota"]],
  ["sec-hourly", "h_hourly_d", ["hourly"]],
  ["sec-tod", "h_tod", ["tod"]],
  ["sec-stack", "h_stack", ["stack-mtok", "stack-usd", "stack-est"]],
  ["sec-forecast", "h_fc", ["forecast"]],
  ["sec-models", "h_permodel", ["model-bars", "model-table", "model-hours"]],
  ["sec-owners", "h_accts", ["owners"]],
  ["sec-sess", "h_sess", ["sess-bars", "sess-table", "tasks"]],
  ["sec-dispatch", "h_dispatch", ["dispatch"]],
  ["sec-fit", "h_fit", ["fit-dots", "fit-table", "free", "unpriced"]],
  ["sec-tok", "h_tok", ["tok"]],
  ["sec-extra", "h_extra", ["extra"]],
  ["sec-series", "h_hourly", ["series", "excluded"]],
  ["sec-machines", "h_machines", ["machines"]],
  ["sec-methods", "h_methods", ["methods", "prices"]]
];
var poolItems = (env) => {
  const done = /* @__PURE__ */ new Map();
  return (view, name) => {
    const k = `${name} ${view.key}`, item = done.get(k) ?? POOL_ITEMS[name](view, env);
    done.set(k, item);
    return item;
  };
};
function extraOf(tab, env) {
  const items = tab.views.filter((v) => CAPS[v.pool.platform].extra).map((v) => [v, extraItem(v, env)]), got = items.flatMap(([v, item]) => "html" in item ? [(tab.all ? poolHead(env, v) : "") + item.html] : []);
  return got.length ? ok(got.join("")) : items[0][1];
}
function tabSections(tab, i, env, poolItem = poolItems(env)) {
  const talks = conversationItems(tab, env), { t } = env.texts;
  const itemOf = (name) => {
    if (name === "extra") return extraOf(tab, env);
    if (name in TAB_ITEMS) return TAB_ITEMS[name](tab, env);
    return name in talks ? talks[name] : perPool(env, tab, (v) => poolItem(v, name), name === "model-bars");
  };
  return SECTIONS.filter(([id]) => id !== "sec-extra" || tab.views.some((v) => CAPS[v.pool.platform].extra)).map(([id, head, names]) => {
    const items = names.map((name) => itemHtml(env.texts, name, itemOf(name))).join(""), body = id === "sec-meters" ? muted(t("mt_cap")) + items : id === "sec-conv" ? `<div class="convroot" data-tab="${escapeHtml(tab.key)}">${items}</div>` : items;
    return `<section class="sec" data-sec="${id}"><h2 id="t${i}-${id}" data-sec="${id}">${t(head)}</h2>${body}</section>`;
  }).join("");
}
function tabParts(tabs) {
  return {
    radios: tabs.map((x, i) => `<input type="radio" name="tab" id="tb-${i}" class="qm-in tab-in" value="${escapeHtml(x.key)}"${i ? "" : " checked"}>`).join(""),
    row: `<nav class="tabs">${tabs.map((x, i) => `<label for="tb-${i}" data-tab="${escapeHtml(x.key)}">${icon(x.marks, x.tier)}${escapeHtml(x.label)}</label>`).join("")}</nav>`,
    css: tabs.map((_, i) => `#tb-${i}:checked~main .tabp[data-tabi="${i}"]{display:block}#tb-${i}:checked~main .tabs label[for=tb-${i}]{color:var(--t1);border-bottom-color:var(--t1)}`).join("")
  };
}
var MODES = '<input type="radio" name="qmode" id="qm-est" class="qm-in" checked><input type="radio" name="qmode" id="qm-usd" class="qm-in">';
var rangeRow = ({ t }, quota) => `<div class="rng" data-g="${quota}"><span class="muted">${t("ctl_range_g", { g: t(quota === "5h" ? "nm5" : "nm7") })}</span>${RANGE_PRESETS.map(([k]) => `<button type="button" data-r="${k}">${t(`rng_${k}`)}</button>`).join("")}<span class="cust"><input type="datetime-local" class="r-from"> \u2013 <input type="datetime-local" class="r-to"><button type="button" data-r="custom">${t("rng_apply")}</button></span><span class="muted r-shown"></span></div>`;
function controlsHtml(texts) {
  const { t } = texts, tz = escapeHtml(Intl.DateTimeFormat().resolvedOptions().timeZone);
  return `<div class="controls"><div class="ctl-row" id="ctl-mode"><div class="qmode"><span class="muted">${t("ctl_mode")}</span><label for="qm-est">${t("qm_est")}</label><label for="qm-usd">${t("qm_usd")}</label></div><div class="tzpick"><span class="muted">${t("ctl_tz")}</span>${ZONES.map((k) => `<button type="button" data-tz="${k}">${t(`tz_${k}`, { tz })}</button>`).join("")}</div></div><div class="ctl-row" id="ctl-range5">${rangeRow(texts, "5h")}</div><div class="ctl-row" id="ctl-range7">${rangeRow(texts, "7d")}</div></div>`;
}
function reportHtml(texts, pools, { now, ledger = null, top = 15, rates = RATE_S, pol = policies(), machines = usageRoots().map((r) => r.machine), icons = iconsDir() }) {
  const { t } = texts, tabs = tabsOf(
    texts,
    pools.map((p) => viewOf(texts, p, now)),
    pol
  ), live = tabs[0].views;
  if (!live.length) return null;
  const claude = live.map((v) => v.pool).filter((p) => p.platform === DEFAULT_PLATFORM), others = live.map((v) => v.pool).filter((p) => p.platform !== DEFAULT_PLATFORM);
  const dispatch = ledger !== null && claude.length ? measure(readLedger(ledger), { recs: claude.flatMap((p) => p.recs), sessions: claude[0].sessions }) : [];
  const env = { texts, now, pol, names: new Map(tabs.slice(1).map((x) => [x.key, x])), rates, top, machines, ledger, dispatch }, poolItem = poolItems(env), parts = tabParts(tabs);
  const count = (of) => claude.reduce((n, p) => n + of(p), 0);
  const gen = [t("gen", { when: when(now, "y"), n: count((p) => p.rows.length), calls: count((p) => p.recs.length) }), ...others.map((p) => t("gen_p", { p: platformName(p.platform), n: p.rows.length })), ...texts.fallback ? [t("lang_fallback", { lang: escapeHtml(texts.fallback) })] : []];
  return pageHtml({
    lang: texts.lang,
    title: t("title", { date: when(now, "d") }),
    gen: gen.join(" &#183; "),
    icons: iconDefs(icons),
    mode: MODES + parts.radios,
    tabs: parts.row,
    tabCss: parts.css,
    controls: controlsHtml(texts),
    body: tabs.map((x, i) => `<div class="tabp" data-tab="${escapeHtml(x.key)}" data-tabi="${i}">${tabSections(x, i, env, poolItem)}</div>`).join(""),
    qdata: pageData(texts, tabs, now, top)
  });
}

export {
  SIMPLE_ICONS_VERSION,
  fetchIcons,
  textsOf,
  when,
  reportHtml
};
//# sourceMappingURL=chunk-KLCW4ZKU.mjs.map
