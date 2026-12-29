#!/usr/bin/env node
import "../../../chunks/chunk-ADJ62FA4.mjs";
import {
  HISTORY_TIMEOUT_S,
  LOCK_STALE_S,
  fill,
  installReportPage,
  lockHeld,
  plain,
  readDataGen,
  readLiveFile,
  reportDataDir,
  reportDir,
  resolveLang,
  takeLock,
  textsOf,
  writeHistoryFiles,
  writeLiveData
} from "../../../chunks/chunk-NLLTL4HK.mjs";
import "../../../chunks/chunk-57ERNUD6.mjs";
import "../../../chunks/chunk-XXT5RFNS.mjs";
import "../../../chunks/chunk-ZR7IVQEX.mjs";
import {
  replyLanguage
} from "../../../chunks/chunk-Y7BH2DLB.mjs";
import "../../../chunks/chunk-KUNCY5O4.mjs";
import "../../../chunks/chunk-SGP6P5SK.mjs";
import "../../../chunks/chunk-SIUXEFJU.mjs";
import "../../../chunks/chunk-R5ZCWLDJ.mjs";
import "../../../chunks/chunk-O3NKRSHX.mjs";
import "../../../chunks/chunk-DIXLJPTE.mjs";
import "../../../chunks/chunk-ORD7BCIW.mjs";
import {
  cmdArgv
} from "../../../chunks/chunk-E4ME4FE5.mjs";
import "../../../chunks/chunk-FVVDQTIR.mjs";
import "../../../chunks/chunk-JQOVGNNW.mjs";
import "../../../chunks/chunk-HUOHXK5H.mjs";
import "../../../chunks/chunk-LHWIBPF6.mjs";
import "../../../chunks/chunk-ERBDCAKR.mjs";
import "../../../chunks/chunk-PLTQ22NA.mjs";
import "../../../chunks/chunk-D7YNAJDC.mjs";
import "../../../chunks/chunk-4A6IKVR7.mjs";
import "../../../chunks/chunk-NCCBNZQR.mjs";
import "../../../chunks/chunk-GU7OSSWG.mjs";
import "../../../chunks/chunk-6HMMKTTL.mjs";
import "../../../chunks/chunk-K3GZTREI.mjs";
import "../../../chunks/chunk-KTE6LR7M.mjs";
import "../../../chunks/chunk-ENPIDIIG.mjs";
import "../../../chunks/chunk-GZP7XJ4N.mjs";
import "../../../chunks/chunk-ODCB5EOM.mjs";
import "../../../chunks/chunk-NZAMWIVQ.mjs";
import "../../../chunks/chunk-4NKKRRMP.mjs";
import "../../../chunks/chunk-5IZVCS4I.mjs";
import {
  stateRoot
} from "../../../chunks/chunk-2PWBDHSI.mjs";
import "../../../chunks/chunk-FLGC65SR.mjs";

// plugins/agent-pm-kit/lib/quota/report/cli.ts
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";

// plugins/agent-pm-kit/lib/quota/report/format.ts
var DAY_S = 86400;
var date = (loc, s, options) => new Intl.DateTimeFormat(loc.lang, options).format(s * 1e3);
var t = (loc, key, fields = {}) => plain(fill(loc.list[key], fields));
var hm = (loc, s) => date(loc, s, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
var day = (loc, s) => date(loc, s, { month: "2-digit", day: "2-digit" });
var longDay = (loc, s) => date(loc, s, { month: "2-digit", day: "2-digit", weekday: "short" });
var midnight = (s, days = 0) => {
  const d = new Date(s * 1e3);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + days).getTime();
};
var daysFrom = (loc, s) => Math.round((midnight(s) - midnight(loc.now)) / (DAY_S * 1e3));
function when(loc, s) {
  const days = daysFrom(loc, s);
  return days === 0 ? t(loc, "lv_today", { hm: hm(loc, s) }) : days === 1 ? t(loc, "lv_tomorrow", { hm: hm(loc, s) }) : `${longDay(loc, s)} ${hm(loc, s)}`;
}
var shortWhen = (loc, s) => daysFrom(loc, s) === 0 ? hm(loc, s) : `${day(loc, s)} ${hm(loc, s)}`;
function dur(loc, s) {
  const min = Math.max(0, Math.round(s / 60)), d = Math.floor(min / 1440), h = Math.floor(min % 1440 / 60);
  return d ? t(loc, h ? "dur_dh" : "lv_dur_d", { d, h }) : h ? t(loc, min % 60 ? "dur_hm" : "lv_dur_h", { h, m: min % 60 }) : t(loc, "dur_m", { m: min });
}
var NONE = "\u2013";
var pct = (v) => v === null ? NONE : `${Math.round(v)}%`;
var ago = (loc, a) => a.age === null ? t(loc, "lv_noread") : a.age < 60 ? t(loc, "lv_justnow") : t(loc, "lv_ago", { d: dur(loc, a.age) });
var readAt = (loc, a) => a.read === null ? t(loc, "lv_noread") : t(loc, "lv_read", { when: shortWhen(loc, a.read), ago: ago(loc, a) });
function verdict(loc, a, q) {
  if (q.state === "unread") return t(loc, "mt_none");
  if (q.state === "over") return t(loc, "lv_v_over", { when: when(loc, q.reset) });
  if (q.state === "idle") return t(loc, "fc_unstarted");
  if (a.stale) return t(loc, "lv_v_old", { when: shortWhen(loc, a.read) });
  if (q.left <= 0) return t(loc, "fc_full");
  if (!q.forecast) return t(loc, "lv_v_new");
  const { out, left } = q.forecast;
  return out === null ? t(loc, "lv_v_lasts", { p: pct(left) }) : t(loc, "lv_v_out", { when: when(loc, out), d: dur(loc, q.reset - out) });
}
var firstEstimate = (loc, q) => q.forecast?.first ? t(loc, "lv_first", { h: q.forecast.rate.hours.toFixed(1) }) : "";
var longDays = (q) => Math.round(q.length / DAY_S);
var longName = (loc, q) => {
  const d = longDays(q);
  return d === 7 ? t(loc, "nm7") : t(loc, "nm_d", { d });
};

// plugins/agent-pm-kit/lib/quota/report/chart.ts
var FONT = '"Segoe UI", Roboto, Helvetica, Arial, "Microsoft JhengHei", "PingFang TC", "Noto Sans CJK TC", sans-serif';
var LIGHT = { background: "#fdf8fd", ink: "#1c1b1e", muted: "#49454e", rule: "#cac4cf", outline: "#7a757f", primary: "#6750a4", surface: "#fdf8fd", error: "#ba1a1a", font: FONT };
var DARK = { background: "#141316", ink: "#e6e1e6", muted: "#cac4cf", rule: "#49454e", outline: "#948f99", primary: "#cfbcff", surface: "#141316", error: "#ffb4ab", font: FONT };
var CHART_HEIGHT = 132;
var TOP = 8;
var PLOT_H = 96;
var LABEL_Y = TOP + PLOT_H + 18;
var M = 8;
var LEFT = 220;
var GAP = 16;
var BLOCK = CHART_HEIGHT + 18;
var FULL_HEAD = 44;
var FULL_MIN_W = 640;
var FULL_DEFAULT_W = 960;
var BOARD_MIN = { w: 320, h: 200 };
var BOARD_DEFAULT = { w: 384, h: 256 };
var TEXT_PX = 12;
var esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
var attrs = (a) => Object.entries(a).filter(([, v]) => v !== void 0 && v !== null).map(([k, v]) => ` ${k}="${esc(String(v))}"`).join("");
var el = (tag, a, inner) => inner === void 0 ? `<${tag}${attrs(a)}/>` : `<${tag}${attrs(a)}>${inner}</${tag}>`;
var n = (v) => Number.isFinite(v) ? String(Math.round(v * 10) / 10) : "0";
var widthOf = (s, size) => [...s].reduce((sum, c) => sum + (/[\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef]/.test(c) ? size : size * 0.6), 0);
function fit(s, size, px) {
  if (widthOf(s, size) <= px) return s;
  let cut = s;
  while (cut.length > 1 && widthOf(`${cut}\u2026`, size) > px) cut = cut.slice(0, -1);
  return `${cut}\u2026`;
}
var text = (x, y, s, a) => el("text", { x: n(x), y: n(y), "font-size": TEXT_PX, ...a }, esc(s));
var anchorOf = (f) => f < 0.36 ? "start" : f > 0.6 ? "end" : "middle";
var lineOf = (pts) => pts.map(([x, y], i) => `${i ? "L" : "M"}${n(x)} ${n(y)}`).join("");
function quotaBody(c, a, q, label, w) {
  const { loc, pal } = c, now = loc.now, len = q.length, at = (s) => (s - now + len) / (2 * len), X = (s) => at(s) * w, Y = (v) => TOP + v / 100 * PLOT_H, from = now - len, open = q.state === "open", stale = a.stale, used = 100 - (q.left ?? 0), dotAt = stale ? a.read : now, fc = q.forecast, end = fc ? { s: fc.out ?? q.reset, used: 100 - fc.left, out: fc.out !== null } : null;
  const summary = [`${a.name}, ${label}: ${t(loc, "lv_left", { p: pct(q.left) })}`, verdict(loc, a, q), firstEstimate(loc, q)].filter(Boolean).join("; ");
  const last = q.runs.at(-1);
  const runs = q.runs.flatMap((run) => {
    const pts = run.readings.filter(([s], i) => s >= from || (run.readings[i + 1]?.[0] ?? 0) > from);
    if (run === last && open && !stale) pts.push([now, 100 - q.left]);
    if (!pts.length) return [];
    const line = lineOf(pts.map(([s, u]) => [X(Math.max(s, from)), Y(u)]));
    const area = el("path", { d: `${line}V${n(Y(100))}H${n(X(Math.max(pts[0][0], from)))}Z`, fill: stale ? pal.outline : pal.primary, opacity: ".12" });
    return [area + el("path", { d: line, fill: "none", stroke: stale ? pal.outline : pal.primary, "stroke-width": 2 })];
  });
  const parts = [el("path", { d: `M0 ${n(Y(0))}H${n(w)}M0 ${n(Y(50))}H${n(w)}M0 ${n(Y(100))}H${n(w)}`, fill: "none", stroke: pal.rule, "stroke-width": 1 }), ...runs];
  if (open && q.reset !== null) {
    parts.push(el("path", { d: `M${n(X(q.reset - len))} ${n(Y(0))}L${n(X(q.reset))} ${n(Y(100))}`, fill: "none", stroke: pal.outline, "stroke-width": 1 }));
    parts.push(el("path", { d: `M${n(X(q.reset))} ${n(Y(0))}V${n(Y(100))}`, fill: "none", stroke: pal.ink, "stroke-width": 2 }));
    if (end) parts.push(el("path", { d: `M${n(X(dotAt))} ${n(Y(used))}L${n(X(end.s))} ${n(Y(end.used))}`, fill: "none", stroke: stale ? pal.outline : pal.primary, "stroke-width": 2, "stroke-dasharray": "5 4" }));
  }
  parts.push(el("path", { d: `M${n(w / 2)} ${n(Y(0))}V${n(Y(100))}`, fill: "none", stroke: pal.outline, "stroke-width": 1 }));
  if (open) {
    if (end) parts.push(el("circle", { cx: n(X(end.s)), cy: n(Y(end.used)), r: 4.5, fill: end.out ? pal.error : pal.surface, stroke: end.out ? null : pal.primary, "stroke-width": 2 }));
    parts.push(el("circle", { cx: n(X(dotAt)), cy: n(Y(used)), r: 5, fill: stale ? pal.outline : pal.primary }));
    const lab = stale ? { s: dotAt, text: t(loc, "lv_c_old", { when: shortWhen(loc, a.read) }) } : !end ? { s: q.reset, text: t(loc, "fc_reset", { when: shortWhen(loc, q.reset) }) } : { s: end.s, text: end.out ? t(loc, "lv_c_out", { when: shortWhen(loc, end.s) }) : t(loc, "lv_c_end", { when: shortWhen(loc, end.s), p: pct(fc.left) }) };
    parts.push(text(X(lab.s), LABEL_Y, lab.text, { fill: pal.ink, "text-anchor": anchorOf(at(lab.s)) }));
  }
  if (q.state === "over") parts.push(text(w / 2, LABEL_Y, t(loc, "fc_reset", { when: shortWhen(loc, q.reset) }), { fill: pal.ink, "text-anchor": "middle" }));
  return { inner: parts.join(""), summary };
}
function root(c, w, h, label, inner, cls) {
  const bg = c.pal.background === null ? "" : el("rect", { x: 0, y: 0, width: w, height: h, fill: c.pal.background });
  return el("svg", { class: cls, xmlns: "http://www.w3.org/2000/svg", role: "img", "aria-label": label, width: w, height: h, viewBox: `0 0 ${w} ${h}`, "font-family": c.pal.font, fill: "none" }, el("title", {}, esc(label)) + bg + inner);
}
function fullSvg(c, m, w = FULL_DEFAULT_W, h) {
  if (w < FULL_MIN_W) throw new Error(`size ${w}x${h ?? "auto"} too small for full: width at least ${FULL_MIN_W}`);
  const { loc, pal } = c, cw = Math.floor((w - M - LEFT - GAP - M - GAP) / 2), colA = M + LEFT + GAP, colB = colA + cw + GAP, lengths = [...new Set(m.accounts.map((a) => a.week.length))], week = lengths.length === 1 ? lengths[0] : 7 * 86400, need = M + FULL_HEAD + m.accounts.length * BLOCK - (m.accounts.length ? 18 : 0) + M, out = [];
  if (h !== void 0 && h < need) throw new Error(`size ${w}x${h} too small for full: height at least ${need}`);
  const marks = (x, ms) => ms.map((mk, i) => text(i === 0 ? x : i === 1 ? x + cw / 2 : x + cw, M + 30, mk, { fill: pal.muted, "font-size": 11, "text-anchor": i === 0 ? "start" : i === 1 ? "middle" : "end" })).join("");
  const title = (x, s, ms) => text(x, M + 12, s, { fill: pal.ink, "font-weight": "bold" }) + marks(x, ms);
  const weekDays = longDays({ length: week });
  out.push(text(M, M + 12, t(loc, "lv_account"), { fill: pal.ink, "font-weight": "bold" }));
  out.push(title(colA, t(loc, "lv_h5"), [t(loc, "lv_h_ago", { h: 5 }), t(loc, "lv_now"), t(loc, "lv_h_in", { h: 5 })]));
  out.push(title(colB, weekDays === 7 ? t(loc, "lv_h7") : t(loc, "lv_h_d", { d: weekDays }), [day(loc, loc.now - week), t(loc, "lv_now"), day(loc, loc.now + week)]));
  let y = M + FULL_HEAD;
  for (const a of m.accounts) {
    const charts = a.week.state === "open" || a.state === "old" && a.week.runs.length > 0;
    out.push(text(M, y + 16, fit(a.name, 14, LEFT), { fill: pal.ink, "font-size": 14, "font-weight": "bold" }));
    out.push(text(M, y + 34, fit(a.plan ?? a.platform, 12, LEFT), { fill: pal.muted }));
    out.push(text(M, y + 52, fit(readAt(loc, a), 11, LEFT), { fill: pal.muted, "font-size": 11 }));
    if (a.five) out.push(text(M, y + 72, `${t(loc, "nm5")}: ${t(loc, "lv_left", { p: pct(a.five.left) })}`, { fill: pal.ink }));
    out.push(text(M, y + 90, `${longName(loc, a.week)}: ${t(loc, "lv_left", { p: pct(a.week.left) })}`, { fill: pal.ink }));
    if (!charts) out.push(text(colA, y + 16, verdict(loc, a, a.week), { fill: pal.muted }));
    else {
      if (a.five) {
        const b2 = quotaBody(c, a, a.five, t(loc, "nm5"), cw);
        out.push(el("g", { transform: `translate(${colA} ${y})` }, el("title", {}, esc(b2.summary)) + b2.inner));
      }
      const b = quotaBody(c, a, a.week, longName(loc, a.week), cw);
      out.push(el("g", { transform: `translate(${colB} ${y})` }, el("title", {}, esc(b.summary)) + b.inner));
    }
    y += BLOCK;
  }
  return root(c, w, h ?? need, t(loc, "lv_title"), out.join(""));
}
function courseOf(open) {
  const outAt = (a) => Math.min(...[a.five, a.week].flatMap((q) => q?.forecast?.out != null ? [q.forecast.out] : []));
  const outs = open.filter((a) => Number.isFinite(outAt(a)));
  if (outs.length) return outs.reduce((x, a) => outAt(a) < outAt(x) ? a : x);
  return open.reduce((x, a) => x === void 0 || (a.week.pace ?? Infinity) < (x.week.pace ?? Infinity) ? a : x, void 0);
}
var HEAD_H = 26;
var COURSE_H = 80;
var ROW_MIN = 26;
var ROW_MAX = 40;
var NOTE_H = 14;
var NAME_W = 132;
var LABEL_X = M + NAME_W + 6;
var BAR_X = LABEL_X + 44;
var VALUE_W = 40;
var BAR_H = 8;
function boardSvg(c, m, w = BOARD_DEFAULT.w, h = BOARD_DEFAULT.h, account) {
  const { loc, pal } = c, now = loc.now;
  if (w < BOARD_MIN.w || h < BOARD_MIN.h) throw new Error(`size ${w}x${h} too small for board: at least ${BOARD_MIN.w}x${BOARD_MIN.h}`);
  const named = account === void 0 ? void 0 : m.accounts.find((a) => a.name === account);
  if (account !== void 0 && !named) throw new Error(`no account named "${account}"`);
  if (named?.state === "stopped") throw new Error(`account "${account}" is stopped: board leaves stopped accounts out`);
  const shown = m.accounts.filter((a) => a.state !== "stopped"), leftOf = (a) => Math.min(101, ...[a.five, a.week].flatMap((q) => q?.state === "open" ? [q.left] : [])), sorted = [...shown].sort((x, y) => leftOf(x) - leftOf(y) || x.name.localeCompare(y.name)), course = named ?? courseOf(shown.filter((a) => a.week.state === "open")), courseTop = course ? h - COURSE_H : h, avail = courseTop - HEAD_H - 4, barW = w - 2 * M - VALUE_W - BAR_X;
  let rows = sorted.length, rh = 0;
  if (rows && rows * ROW_MIN > avail) rows = Math.floor((avail - NOTE_H) / ROW_MIN);
  if (sorted.length && rows < 1) throw new Error(`size ${w}x${h} too small for board: rows need more height`);
  if (rows) rh = Math.min(ROW_MAX, Math.floor((avail - (rows < sorted.length ? NOTE_H : 0)) / rows));
  const out = [];
  out.push(text(M, 16, t(loc, "svg_head"), { fill: pal.ink, "font-weight": "bold", "font-size": 13 }));
  out.push(el("line", { x1: n(BAR_X + 4), x2: n(BAR_X + 4), y1: 6, y2: 17, stroke: pal.ink, "stroke-width": 2 }));
  out.push(text(BAR_X + 14, 16, t(loc, "svg_mark"), { fill: pal.muted, "font-size": 10 }));
  if (!sorted.length) out.push(text(M, HEAD_H + 16, t(loc, "lv_a_nobody"), { fill: pal.muted }));
  sorted.slice(0, rows).forEach((a, i) => {
    const y0 = HEAD_H + i * rh;
    out.push(text(M, y0 + 12, fit(a.name, 13, NAME_W), { fill: a.stale ? pal.muted : pal.ink, "font-weight": "bold", "font-size": 13 }));
    out.push(text(M, y0 + rh - 4, fit(a.stale ? t(loc, "svg_read", { when: shortWhen(loc, a.read) }) : a.plan ?? a.platform, 11, NAME_W), { fill: pal.muted, "font-size": 11 }));
    const bars = a.five ? [
      { q: a.five, label: t(loc, "lv_dur_h", { h: 5 }), y: y0 + rh * 0.28 - BAR_H / 2 },
      { q: a.week, label: longName(loc, a.week), y: y0 + rh * 0.72 - BAR_H / 2 }
    ] : [{ q: a.week, label: longName(loc, a.week), y: y0 + rh / 2 - BAR_H / 2 }];
    for (const b of bars) {
      const left = b.q.state === "open" || b.q.state === "idle" ? b.q.left : null, timeLeft = b.q.state === "open" ? Math.min(1, Math.max(0, (b.q.reset - now) / b.q.length)) : null, fill2 = a.stale ? pal.outline : b.q.forecast?.out != null ? pal.error : pal.primary;
      out.push(text(LABEL_X, b.y + BAR_H, fit(b.label, 10, BAR_X - LABEL_X - 6), { fill: pal.muted, "font-size": 10 }));
      out.push(el("rect", { x: BAR_X, y: n(b.y), width: n(barW), height: BAR_H, fill: pal.rule }));
      if (left !== null) out.push(el("rect", { x: BAR_X, y: n(b.y), width: n(barW * Math.min(100, left) / 100), height: BAR_H, fill: fill2 }));
      if (timeLeft !== null) {
        const x = n(BAR_X + timeLeft * barW), line = { x1: x, x2: x, y1: n(b.y - 3), y2: n(b.y + BAR_H + 3), "stroke-width": 2 };
        out.push(el("line", { ...line, stroke: pal.surface, "stroke-width": 4 }), el("line", { ...line, stroke: pal.ink }));
      }
      out.push(text(w - M, b.y + BAR_H, left === null ? NONE : pct(left), { fill: left === 0 ? pal.error : pal.ink, "font-weight": "bold", "font-size": 12, "text-anchor": "end" }));
    }
  });
  if (rows < sorted.length) out.push(text(M, HEAD_H + rows * rh + 11, t(loc, "svg_more", { n: sorted.length - rows }), { fill: pal.muted, "font-size": 10 }));
  if (course) {
    const top = courseTop, PX0 = 10, PX1 = w - 10, PY0 = top + 22, PY1 = top + 52, q = course.week, len = q.length, start = (q.reset ?? now) - len, Xc = (s) => PX0 + (s - start) / len * (PX1 - PX0), Yc = (left) => PY0 + (100 - left) / 100 * (PY1 - PY0);
    out.push(text(M, top + 12, fit(`${course.name}, ${longName(loc, q)}`, 12, w - 2 * M), { fill: pal.ink, "font-size": 12, "font-weight": "bold" }));
    if (q.state === "open") {
      const ink = course.stale ? pal.outline : pal.primary, fc = q.forecast, end = fc && !course.stale ? { s: fc.out ?? q.reset, left: fc.left, out: fc.out !== null } : null, readings = (q.runs.at(-1)?.readings ?? []).filter(([s]) => s >= start).map(([s, u]) => [s, 100 - u]), pts = readings.length && readings[0][0] > start ? [[start, 100], ...readings] : readings;
      if (!course.stale) pts.push([now, q.left]);
      out.push(el("path", { d: `M${n(PX0)} ${n(PY0)}H${n(PX1)}M${n(PX0)} ${n(PY1)}H${n(PX1)}`, fill: "none", stroke: pal.rule, "stroke-width": 1 }));
      out.push(el("path", { d: `M${n(PX0)} ${n(PY0)}L${n(PX1)} ${n(PY1)}`, fill: "none", stroke: pal.outline, "stroke-width": 1, "stroke-dasharray": "4 3" }));
      if (pts.length) {
        const line = lineOf(pts.map(([s, l]) => [Xc(s), Yc(l)]));
        out.push(el("path", { d: `${line}V${n(PY1)}H${n(Xc(pts[0][0]))}Z`, fill: ink, opacity: ".2" }));
        out.push(el("path", { d: line, fill: "none", stroke: ink, "stroke-width": 2 }));
      }
      if (end) out.push(el("path", { d: `M${n(Xc(now))} ${n(Yc(q.left))}L${n(Xc(end.s))} ${n(Yc(end.left))}`, fill: "none", stroke: ink, "stroke-width": 2, "stroke-dasharray": "5 4" }));
      out.push(el("line", { x1: n(Xc(now)), x2: n(Xc(now)), y1: n(PY0), y2: n(PY1), stroke: pal.outline, "stroke-width": 1 }));
      if (!course.stale) out.push(el("circle", { cx: n(Xc(now)), cy: n(Yc(q.left)), r: 4, fill: ink }));
      const startLab = shortWhen(loc, start), resetLab = t(loc, "fc_reset", { when: shortWhen(loc, q.reset) });
      out.push(text(PX0, top + 76, startLab, { fill: pal.muted, "font-size": 10 }));
      out.push(text(PX1, top + 76, resetLab, { fill: pal.muted, "font-size": 10, "text-anchor": "end" }));
      if (end?.out) {
        const lab = t(loc, "lv_c_out", { when: shortWhen(loc, end.s) });
        out.push(el("circle", { cx: n(Xc(end.s)), cy: n(Yc(0)), r: 4, fill: pal.error }));
        out.push(text(Math.min(Math.max(Xc(end.s) - widthOf(lab, 10) / 2, PX0), PX1 - widthOf(lab, 10)), top + 64, lab, { fill: pal.error, "font-size": 10 }));
      }
    } else out.push(text(M, top + 40, verdict(loc, course, q), { fill: pal.muted }));
  }
  return root(c, w, h, t(loc, "lv_title"), out.join(""));
}

// plugins/agent-pm-kit/lib/quota/report/page/app/model.ts
var LATE_S = 180;
var FIRST_SHARE = 0.05;
var LEFT_OVER = 25;
var USABLE = { five: 10, week: 2 };
var PACE_FLOOR = 0.5;
function quotaView(q, gen, now, old, stopped) {
  const base = { reset: q.reset, length: q.length, runs: q.runs, even: null, pace: null, forecast: null };
  if (q.used === null) return { ...base, state: "unread", left: null };
  if (q.reset === null) return { ...base, state: "idle", left: 100 - q.used };
  if (q.reset <= now) return old || stopped ? { ...base, state: "over", left: null } : { ...base, state: "idle", left: 100 };
  const left = 100 - q.used, even = Math.min(100, (q.reset - now) / q.length * 100);
  return { ...base, state: "open", left, even, pace: left / Math.max(even, PACE_FLOOR), forecast: old || stopped ? null : forecast(q.rate, left, q.reset, gen) };
}
function forecast(rate, left, reset, gen) {
  if (!rate || left <= 0) return null;
  const hours = (reset - gen) / 3600, out = rate.per_h > 0 ? gen + left / rate.per_h * 3600 : null, runsOut = out !== null && out < reset;
  return { rate, out: runsOut ? out : null, left: runsOut ? 0 : left - rate.per_h * hours, first: rate.hours / hours < FIRST_SHARE };
}
function stateOf(a, five, week, old) {
  if (a.stopped) return "stopped";
  if (a.read === null || week.state === "unread") return "unread";
  if (old) return "old";
  if (week.state === "idle") return "idle";
  if (week.left <= 0 || five !== null && five.left !== null && five.left <= 0) return "full";
  const outs = [five, week].filter((q) => q !== null && q.forecast !== null && q.forecast.out !== null);
  if (outs.length) return outs.every((q) => q.forecast.first) ? "maybe" : "out";
  if (!week.forecast) return "new";
  return week.forecast.left > LEFT_OVER ? "left" : "ok";
}
function accountView(a, gen, now) {
  const age = a.read === null ? null : Math.max(0, now - a.read), old = age !== null && age > a.stale_after, five = a.five ? quotaView(a.five, gen, now, old, a.stopped) : null, week = quotaView(a.week, gen, now, old, a.stopped), { models, share_week } = a.today;
  const hours = Array.from({ length: 24 }, () => 0);
  for (const [t2, usd] of a.today.hours) hours[new Date(t2 * 1e3).getHours()] += usd;
  return {
    id: a.id,
    name: a.name,
    plan: a.plan,
    platform: a.platform,
    state: stateOf(a, five, week, old),
    stale: old || a.stopped,
    read: a.read,
    age,
    five,
    week,
    usd: models.reduce((s, m) => s + (m.usd ?? 0), 0),
    unpriced: models.reduce((s, m) => s + (m.usd === null ? m.mtok : 0), 0),
    share: share_week,
    models: [...models].sort((x, y) => (y.usd ?? -1) - (x.usd ?? -1) || y.mtok - x.mtok),
    hours,
    // a live.js written before the field, or a bank that has run out since it was written
    bank: a.bank && a.bank.expires > now ? a.bank : null
  };
}
function modelOf(live, now) {
  const accounts = live.accounts.map((a) => accountView(a, live.gen, now)), usable = accounts.filter((a) => !a.stale && a.week.state === "open" && a.week.left >= USABLE.week && (a.five === null || a.five.left !== null && a.five.left >= USABLE.five)), reads = accounts.flatMap((a) => a.read === null || a.state === "stopped" ? [] : [a.read]);
  return {
    accounts,
    best: usable.sort((x, y) => y.week.pace - x.week.pace)[0]?.id ?? null,
    usd: accounts.reduce((s, a) => s + a.usd, 0),
    read: reads.length ? Math.max(...reads) : null,
    late: now - live.gen > LATE_S ? now - live.gen : null,
    top_hour: Math.max(...accounts.flatMap((a) => a.hours), 1),
    now
  };
}

// plugins/agent-pm-kit/lib/quota/report/cli.ts
var LIVE_FRESH_S = 3 * 60;
var HISTORY_FRESH_S = 2 * 3600;
var LOCK_WAIT_POLL_MS = 200;
var HELP = `usage: quota_report [--refresh] [--open]
       quota_report --svg board|full [--size WxH] [--theme light|dark] [--lang TAG] [--account NAME]

Installs the quota report page into <state>/reports/quota/index.html (when its content differs), makes sure its data files are fresh, and prints the page path.
The page updates itself while it is open (the sample job refreshes live data every minute and history every hour).
When live data is older than 3 min, history is older than 2 h, or a file is missing, builds them now before printing the path.
Options:
  --refresh  rebuild history and live data now even when fresh
  --open     open the page in the default browser ($BROWSER when set)
  --svg L    print one chart as SVG on stdout and nothing else: board (one row per account, the course of one long window) or full (every account's 5 h and long window); reads data/live.js only, installs and refreshes nothing
  --size WxH board default 384x256 (at least 320x200); full default 960 wide, height from its content (at least 640 wide)
  --theme    light (default) or dark
  --lang     BCP-47 tag, en or zh-*; default the reply language
  --account  board: the account whose long window is the course; default the one that runs out first, else the lowest pace
Exit: 0 chart printed; 2 bad option; 1 no or unreadable data/live.js, unknown account, size too small. Stdout is empty unless 0.
Reads (--svg): <state>/reports/quota/data/live.js, <state>/options.json
Reads: <state>/{usage-log.jsonl,accounts.json,options.json,session-acct.jsonl,routing/log.jsonl,routing/fits.json}, <state>/quota-remote/<host>/, Claude transcripts, Codex rollouts, Antigravity conversations, project ledgers
Writes: <state>/reports/quota/{index.html,data/live.js,data/history.js,data/conv-recent.js,data/conv/YYYY-MM.js}
Default: mutating
`;
var OPTIONS = {
  open: { type: "boolean" },
  refresh: { type: "boolean" },
  svg: { type: "string" },
  size: { type: "string" },
  theme: { type: "string" },
  lang: { type: "string" },
  account: { type: "string" },
  help: { type: "boolean", short: "h" }
};
async function openFile(file) {
  const [exe, ...args] = process.env.BROWSER ? [process.env.BROWSER] : process.platform === "win32" ? ["rundll32.exe", "url.dll,FileProtocolHandler"] : [process.platform === "darwin" ? "open" : "xdg-open"];
  const argv = cmdArgv(exe, [...args, file]);
  if (!argv) throw new Error(`${exe}: cannot pass it ${file}`);
  const child = spawn(argv[0], argv.slice(1), { detached: true, stdio: "ignore", windowsHide: true, windowsVerbatimArguments: exe.toLowerCase().endsWith(".cmd") });
  await new Promise((done, failed) => {
    child.once("spawn", done);
    child.once("error", failed);
  });
  child.unref();
}
function historyIsFresh(dataDir, now) {
  const gen = readDataGen(path.join(dataDir, "history.js"));
  return gen !== null && fs.existsSync(path.join(dataDir, "conv-recent.js")) && now - gen <= HISTORY_FRESH_S;
}
function liveIsFresh(dataDir, now) {
  const gen = readDataGen(path.join(dataDir, "live.js"));
  return gen !== null && now - gen <= LIVE_FRESH_S;
}
async function ensureHistory(dataDir, sampleDir, refresh, now) {
  if (!refresh && historyIsFresh(dataDir, now)) return false;
  fs.mkdirSync(sampleDir, { recursive: true });
  const lock = path.join(sampleDir, "history.lock"), staleS = Math.max(LOCK_STALE_S, HISTORY_TIMEOUT_S + 60), deadline = Date.now() + HISTORY_TIMEOUT_S * 1e3;
  for (; ; ) {
    const { held } = takeLock(lock, Date.now() / 1e3, ["history"], staleS);
    if (held) {
      try {
        if (!refresh && historyIsFresh(dataDir, Date.now() / 1e3)) return false;
        await writeHistoryFiles(Date.now() / 1e3, { dataDir });
        return true;
      } finally {
        fs.rmSync(lock, { force: true });
      }
    }
    while (lockHeld(lock, Date.now() / 1e3, staleS)) {
      if (Date.now() >= deadline) throw new Error("timed out waiting for history.lock");
      await delay(LOCK_WAIT_POLL_MS);
    }
    if (!refresh && historyIsFresh(dataDir, Date.now() / 1e3)) return false;
  }
}
var fail = (message, rc) => {
  process.stderr.write(`quota_report: ${message}
`);
  return rc;
};
var LANG_RE = /^(en|zh)(-|$)/i;
function svgCommand(a) {
  if (a.layout !== "board" && a.layout !== "full") return fail(`unknown layout "${a.layout}": board or full`, 2);
  const theme = a.theme ?? "light";
  if (theme !== "light" && theme !== "dark") return fail(`unknown theme "${theme}": light or dark`, 2);
  if (a.lang !== void 0 && !LANG_RE.test(a.lang)) return fail(`unknown language "${a.lang}": en or zh-TW`, 2);
  if (a.account !== void 0 && a.layout === "full") return fail("--account is for board", 2);
  let size;
  if (a.size !== void 0) {
    const m = /^(\d+)x(\d+)$/.exec(a.size);
    if (!m) return fail(`size "${a.size}": WxH, for example 384x256`, 2);
    size = { w: Number(m[1]), h: Number(m[2]) };
  }
  const now = Date.now() / 1e3, lang = a.lang ?? replyLanguage(), ctx = { loc: { lang: resolveLang(lang), now, list: textsOf(lang).list }, pal: theme === "dark" ? DARK : LIGHT };
  try {
    const model = modelOf(readLiveFile(path.join(reportDataDir(), "live.js")), now);
    const svg = a.layout === "board" ? boardSvg(ctx, model, size?.w ?? BOARD_DEFAULT.w, size?.h ?? BOARD_DEFAULT.h, a.account) : fullSvg(ctx, model, size?.w, size?.h);
    process.stdout.write(`${svg}
`);
    return 0;
  } catch (e) {
    return fail(e.message, 1);
  }
}
async function main(argv) {
  let v;
  try {
    v = parseArgs({ args: [...argv], options: OPTIONS }).values;
  } catch (e) {
    return fail(e.message, 2);
  }
  if (v.help) {
    process.stdout.write(HELP);
    return 0;
  }
  if (v.svg !== void 0) {
    if (v.refresh || v.open) return fail("--svg only reads: --refresh and --open do not apply", 2);
    return svgCommand({ layout: v.svg, size: v.size, theme: v.theme, lang: v.lang, account: v.account });
  }
  if (v.size !== void 0 || v.theme !== void 0 || v.lang !== void 0 || v.account !== void 0) return fail("--size, --theme, --lang and --account need --svg", 2);
  let pageFile;
  try {
    pageFile = (await installReportPage({ reportDir: reportDir() })).file;
  } catch (e) {
    return fail(e.message, 1);
  }
  const now = Date.now() / 1e3, refresh = v.refresh ?? false, dataDir = reportDataDir(), sampleDir = path.join(stateRoot(), "cache", "quota-sample");
  try {
    const wroteHistory = await ensureHistory(dataDir, sampleDir, refresh, now);
    if (refresh || wroteHistory || !liveIsFresh(dataDir, Date.now() / 1e3)) {
      await writeLiveData(Date.now() / 1e3, { dataDir });
    }
  } catch (e) {
    return fail(e.message, 1);
  }
  process.stdout.write(`${pageFile}
`);
  if (v.open)
    try {
      await openFile(path.resolve(pageFile));
    } catch (e) {
      return fail(`--open: ${e.message}`, 1);
    }
  return 0;
}

// plugins/agent-pm-kit/skills/delegation-orchestrator/scripts/quota_report.mjs
process.exitCode = await main(process.argv.slice(2));
//# sourceMappingURL=quota_report.mjs.map
