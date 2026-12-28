// SPDX-License-Identifier: MIT
// The quota charts as SVG text, from the page's model (page/app/model.ts) and fixed px sizes. Pure: no DOM, no CSS, no class needed to draw.
// Every colour, stroke, dash and font size is an attribute of its element, so the page (colours as var()), the download and the command draw alike.
import { day, firstEstimate, longDays, longName, NONE, pct, readAt, shortWhen, t, verdict, type Loc } from "./format.ts";
import type { AccountView, Model, QuotaView } from "./page/app/model.ts";

export type Palette = { background: string | null; ink: string; muted: string; rule: string; outline: string; primary: string; surface: string; error: string; font: string | null };
export type Ctx = { loc: Loc; pal: Palette };

/** The page's own scheme as values: the page's sheet supplies them, so a theme switch needs no redraw. */
export const PAGE: Palette = { background: null, ink: "var(--on-surface)", muted: "var(--on-surface-variant)", rule: "var(--outline-variant)", outline: "var(--outline)", primary: "var(--primary)", surface: "var(--surface)", error: "var(--error)", font: null };
const FONT = '"Segoe UI", Roboto, Helvetica, Arial, "Microsoft JhengHei", "PingFang TC", "Noto Sans CJK TC", sans-serif';
/** BeerCSS theme of the page, light and dark; the download and the command pass these. */
export const LIGHT: Palette = { background: "#fdf8fd", ink: "#1c1b1e", muted: "#49454e", rule: "#cac4cf", outline: "#7a757f", primary: "#6750a4", surface: "#fdf8fd", error: "#ba1a1a", font: FONT };
export const DARK: Palette = { background: "#141316", ink: "#e6e1e6", muted: "#cac4cf", rule: "#49454e", outline: "#948f99", primary: "#cfbcff", surface: "#141316", error: "#ffb4ab", font: FONT };

/** px: the page's chart block (8.25 rem). */
export const CHART_HEIGHT = 132;
const TOP = 8; // px above the 100 % line: room for half a dot
const PLOT_H = 96; // px from 100 % to 0 %
const LABEL_Y = TOP + PLOT_H + 18;
const M = 8; // outer margin of full and board
const LEFT = 220; // full: account column
const GAP = 16;
const BLOCK = CHART_HEIGHT + 18; // full: one account's block
const FULL_HEAD = 44; // full: column titles
const FULL_MIN_W = 640;
const FULL_DEFAULT_W = 960;
export const BOARD_MIN = { w: 320, h: 200 };
export const BOARD_DEFAULT = { w: 384, h: 256 };
const TEXT_PX = 12;

type Attrs = Record<string, string | number | null | undefined>;
const esc = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
const attrs = (a: Attrs): string =>
  Object.entries(a)
    .filter(([, v]) => v !== undefined && v !== null)
    .map(([k, v]) => ` ${k}="${esc(String(v))}"`)
    .join("");
const el = (tag: string, a: Attrs, inner?: string): string => (inner === undefined ? `<${tag}${attrs(a)}/>` : `<${tag}${attrs(a)}>${inner}</${tag}>`);
/** A coordinate, 0.1 px. A value that is not a number draws at 0: NaN never reaches the output. */
const n = (v: number): string => (Number.isFinite(v) ? String(Math.round(v * 10) / 10) : "0");
/** Rough advance of a text: CJK one em, other characters 0.6 em. Only to place and fit text; nothing is measured. */
const widthOf = (s: string, size: number): number => [...s].reduce((sum, c) => sum + (/[\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef]/.test(c) ? size : size * 0.6), 0);
/** The text cut by estimate, with an ellipsis; the whole text stays in the element's title. */
function fit(s: string, size: number, px: number): string {
  if (widthOf(s, size) <= px) return s;
  let cut = s;
  while (cut.length > 1 && widthOf(`${cut}…`, size) > px) cut = cut.slice(0, -1);
  return `${cut}…`;
}
const text = (x: number, y: number, s: string, a: Attrs): string => el("text", { x: n(x), y: n(y), "font-size": TEXT_PX, ...a }, esc(s));
const anchorOf = (f: number): "start" | "middle" | "end" => (f < 0.36 ? "start" : f > 0.6 ? "end" : "middle");

/** Readings as one line of straight pieces: a meter moves in whole points, so use between two readings is taken as even. */
const lineOf = (pts: readonly (readonly [number, number])[]): string => pts.map(([x, y], i) => `${i ? "L" : "M"}${n(x)} ${n(y)}`).join("");

/** One quota in a w-px box: readings as a filled line, the even pace, the reset, the forecast. Same drawing on the page and off it. */
function quotaBody(c: Ctx, a: AccountView, q: QuotaView, label: string, w: number): { inner: string; summary: string } {
  const { loc, pal } = c,
    now = loc.now,
    len = q.length,
    at = (s: number): number => (s - now + len) / (2 * len),
    X = (s: number): number => at(s) * w,
    Y = (v: number): number => TOP + (v / 100) * PLOT_H,
    from = now - len,
    open = q.state === "open",
    stale = a.stale,
    used = 100 - (q.left ?? 0),
    dotAt = stale ? a.read! : now,
    fc = q.forecast,
    end = fc ? { s: fc.out ?? q.reset!, used: 100 - fc.left, out: fc.out !== null } : null;
  const summary = [`${a.name}, ${label}: ${t(loc, "lv_left", { p: pct(q.left) })}`, verdict(loc, a, q), firstEstimate(loc, q)].filter(Boolean).join("; ");
  const last = q.runs.at(-1);
  const runs = q.runs.flatMap((run) => {
    const pts: [number, number][] = run.readings.filter(([s], i) => s >= from || (run.readings[i + 1]?.[0] ?? 0) > from);
    if (run === last && open && !stale) pts.push([now, 100 - q.left!]);
    if (!pts.length) return [];
    const line = lineOf(pts.map(([s, u]) => [X(Math.max(s, from)), Y(u)]));
    const area = el("path", { d: `${line}V${n(Y(100))}H${n(X(Math.max(pts[0]![0], from)))}Z`, fill: stale ? pal.outline : pal.primary, opacity: ".12" });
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
    const lab = stale
      ? { s: dotAt, text: t(loc, "lv_c_old", { when: shortWhen(loc, a.read!) }) }
      : !end
        ? { s: q.reset!, text: t(loc, "fc_reset", { when: shortWhen(loc, q.reset!) }) }
        : { s: end.s, text: end.out ? t(loc, "lv_c_out", { when: shortWhen(loc, end.s) }) : t(loc, "lv_c_end", { when: shortWhen(loc, end.s), p: pct(fc!.left) }) };
    parts.push(text(X(lab.s), LABEL_Y, lab.text, { fill: pal.ink, "text-anchor": anchorOf(at(lab.s)) }));
  }
  if (q.state === "over") parts.push(text(w / 2, LABEL_Y, t(loc, "fc_reset", { when: shortWhen(loc, q.reset!) }), { fill: pal.ink, "text-anchor": "middle" }));
  return { inner: parts.join(""), summary };
}

/** Standalone root: xmlns, size, viewBox, font, background when the palette has one. The page's root has no background and inherits its font. */
function root(c: Ctx, w: number, h: number, label: string, inner: string, cls?: string): string {
  const bg = c.pal.background === null ? "" : el("rect", { x: 0, y: 0, width: w, height: h, fill: c.pal.background });
  return el("svg", { class: cls, xmlns: "http://www.w3.org/2000/svg", role: "img", "aria-label": label, width: w, height: h, viewBox: `0 0 ${w} ${h}`, "font-family": c.pal.font, fill: "none" }, el("title", {}, esc(label)) + bg + inner);
}

/** The page's chart of one quota, w px wide and CHART_HEIGHT high; class "chart" (+ "stale") is for the page's sizing only. */
export function quotaChart(c: Ctx, a: AccountView, q: QuotaView, label: string, w: number): string {
  const { inner, summary } = quotaBody(c, a, q, label, w);
  return root(c, w, CHART_HEIGHT, summary, inner, a.stale ? "chart stale" : "chart");
}

/** `full`: each account's 5 h and long window side by side with its % left and axis marks, as on the page's timeline. h = its content height when not given. */
export function fullSvg(c: Ctx, m: Model, w = FULL_DEFAULT_W, h?: number): string {
  if (w < FULL_MIN_W) throw new Error(`size ${w}x${h ?? "auto"} too small for full: width at least ${FULL_MIN_W}`);
  const { loc, pal } = c,
    cw = Math.floor((w - M - LEFT - GAP - M - GAP) / 2),
    colA = M + LEFT + GAP,
    colB = colA + cw + GAP,
    lengths = [...new Set(m.accounts.map((a) => a.week.length))],
    week = lengths.length === 1 ? lengths[0]! : 7 * 86_400,
    need = M + FULL_HEAD + m.accounts.length * BLOCK - (m.accounts.length ? 18 : 0) + M,
    out: string[] = [];
  if (h !== undefined && h < need) throw new Error(`size ${w}x${h} too small for full: height at least ${need}`);
  const marks = (x: number, ms: [string, string, string]): string => ms.map((mk, i) => text(i === 0 ? x : i === 1 ? x + cw / 2 : x + cw, M + 30, mk, { fill: pal.muted, "font-size": 11, "text-anchor": i === 0 ? "start" : i === 1 ? "middle" : "end" })).join("");
  const title = (x: number, s: string, ms: [string, string, string]): string => text(x, M + 12, s, { fill: pal.ink, "font-weight": "bold" }) + marks(x, ms);
  const weekDays = longDays({ length: week });
  out.push(text(M, M + 12, t(loc, "lv_account"), { fill: pal.ink, "font-weight": "bold" }));
  out.push(title(colA, t(loc, "lv_h5"), [t(loc, "lv_h_ago", { h: 5 }), t(loc, "lv_now"), t(loc, "lv_h_in", { h: 5 })]));
  out.push(title(colB, weekDays === 7 ? t(loc, "lv_h7") : t(loc, "lv_h_d", { d: weekDays }), [day(loc, loc.now - week), t(loc, "lv_now"), day(loc, loc.now + week)]));
  let y = M + FULL_HEAD;
  for (const a of m.accounts) {
    const charts = a.week.state === "open" || (a.state === "old" && a.week.runs.length > 0);
    out.push(text(M, y + 16, fit(a.name, 14, LEFT), { fill: pal.ink, "font-size": 14, "font-weight": "bold" }));
    out.push(text(M, y + 34, fit(a.plan ?? a.platform, 12, LEFT), { fill: pal.muted }));
    out.push(text(M, y + 52, fit(readAt(loc, a), 11, LEFT), { fill: pal.muted, "font-size": 11 }));
    if (a.five) out.push(text(M, y + 72, `${t(loc, "nm5")}: ${t(loc, "lv_left", { p: pct(a.five.left) })}`, { fill: pal.ink }));
    out.push(text(M, y + 90, `${longName(loc, a.week)}: ${t(loc, "lv_left", { p: pct(a.week.left) })}`, { fill: pal.ink }));
    if (!charts) out.push(text(colA, y + 16, verdict(loc, a, a.week), { fill: pal.muted }));
    else {
      if (a.five) {
        const b = quotaBody(c, a, a.five, t(loc, "nm5"), cw);
        out.push(el("g", { transform: `translate(${colA} ${y})` }, el("title", {}, esc(b.summary)) + b.inner));
      }
      const b = quotaBody(c, a, a.week, longName(loc, a.week), cw);
      out.push(el("g", { transform: `translate(${colB} ${y})` }, el("title", {}, esc(b.summary)) + b.inner));
    }
    y += BLOCK;
  }
  return root(c, w, h ?? need, t(loc, "lv_title"), out.join(""));
}

/** Course of `board`: the account named, else the one that runs out first, else the lowest pace. */
function courseOf(open: AccountView[]): AccountView | undefined {
  const outAt = (a: AccountView): number => Math.min(...[a.five, a.week].flatMap((q) => (q?.forecast?.out != null ? [q.forecast.out] : [])));
  const outs = open.filter((a) => Number.isFinite(outAt(a)));
  if (outs.length) return outs.reduce((x, a) => (outAt(a) < outAt(x) ? a : x));
  return open.reduce<AccountView | undefined>((x, a) => (x === undefined || (a.week.pace ?? Infinity) < (x.week.pace ?? Infinity) ? a : x), undefined);
}

const HEAD_H = 26;
const COURSE_H = 80;
const ROW_MIN = 26;
const ROW_MAX = 40;
const NOTE_H = 14;
const NAME_W = 132; // a 16-char name ("example-name-pro") in bold 13 px, estimated 125 px
const LABEL_X = M + NAME_W + 6;
const BAR_X = LABEL_X + 44; // window label column: "30-day" at 10 px, estimated 36 px
const VALUE_W = 40; // the % sits right of the bars
const BAR_H = 8;

/** `board`: one row per account (used % of the 5 h and long windows as bars, a mark at the share of the window passed, the numbers) and one account's long window against the even pace. */
export function boardSvg(c: Ctx, m: Model, w = BOARD_DEFAULT.w, h = BOARD_DEFAULT.h, account?: string): string {
  const { loc, pal } = c,
    now = loc.now;
  if (w < BOARD_MIN.w || h < BOARD_MIN.h) throw new Error(`size ${w}x${h} too small for board: at least ${BOARD_MIN.w}x${BOARD_MIN.h}`);
  const named = account === undefined ? undefined : m.accounts.find((a) => a.name === account);
  if (account !== undefined && !named) throw new Error(`no account named "${account}"`);
  if (named?.state === "stopped") throw new Error(`account "${account}" is stopped: board leaves stopped accounts out`);
  const shown = m.accounts.filter((a) => a.state !== "stopped"),
    leftOf = (a: AccountView): number => Math.min(101, ...[a.five, a.week].flatMap((q) => (q?.state === "open" ? [q.left!] : []))),
    sorted = [...shown].sort((x, y) => leftOf(x) - leftOf(y) || x.name.localeCompare(y.name)),
    course = named ?? courseOf(shown.filter((a) => a.week.state === "open")),
    courseTop = course ? h - COURSE_H : h,
    avail = courseTop - HEAD_H - 4,
    barW = w - 2 * M - VALUE_W - BAR_X;
  // fewest left first; when the rows do not fit, the ones with most left are left out and a line says how many
  let rows = sorted.length,
    rh = 0;
  if (rows && rows * ROW_MIN > avail) rows = Math.floor((avail - NOTE_H) / ROW_MIN);
  if (sorted.length && rows < 1) throw new Error(`size ${w}x${h} too small for board: rows need more height`);
  if (rows) rh = Math.min(ROW_MAX, Math.floor((avail - (rows < sorted.length ? NOTE_H : 0)) / rows));
  const out: string[] = [];
  // the legend sits over the bars: its tick and text start at fixed places, so no text width is needed
  out.push(text(M, 16, t(loc, "svg_head"), { fill: pal.ink, "font-weight": "bold", "font-size": 13 }));
  out.push(el("line", { x1: n(BAR_X + 4), x2: n(BAR_X + 4), y1: 6, y2: 17, stroke: pal.ink, "stroke-width": 2 }));
  out.push(text(BAR_X + 14, 16, t(loc, "svg_mark"), { fill: pal.muted, "font-size": 10 }));
  if (!sorted.length) out.push(text(M, HEAD_H + 16, t(loc, "lv_a_nobody"), { fill: pal.muted }));
  sorted.slice(0, rows).forEach((a, i) => {
    const y0 = HEAD_H + i * rh;
    out.push(text(M, y0 + 12, fit(a.name, 13, NAME_W), { fill: a.stale ? pal.muted : pal.ink, "font-weight": "bold", "font-size": 13 }));
    out.push(text(M, y0 + rh - 4, fit(a.stale ? t(loc, "svg_read", { when: shortWhen(loc, a.read!) }) : (a.plan ?? a.platform), 11, NAME_W), { fill: pal.muted, "font-size": 11 }));
    const bars = a.five
      ? [
          { q: a.five, label: t(loc, "lv_dur_h", { h: 5 }), y: y0 + rh * 0.28 - BAR_H / 2 },
          { q: a.week, label: longName(loc, a.week), y: y0 + rh * 0.72 - BAR_H / 2 },
        ]
      : [{ q: a.week, label: longName(loc, a.week), y: y0 + rh / 2 - BAR_H / 2 }];
    for (const b of bars) {
      const left = b.q.state === "open" || b.q.state === "idle" ? b.q.left! : null,
        // share of the window's time still left: where even use to the reset would stand
        timeLeft = b.q.state === "open" ? Math.min(1, Math.max(0, (b.q.reset! - now) / b.q.length)) : null,
        fill = a.stale ? pal.outline : b.q.forecast?.out != null ? pal.error : pal.primary;
      out.push(text(LABEL_X, b.y + BAR_H, fit(b.label, 10, BAR_X - LABEL_X - 6), { fill: pal.muted, "font-size": 10 }));
      out.push(el("rect", { x: BAR_X, y: n(b.y), width: n(barW), height: BAR_H, fill: pal.rule }));
      if (left !== null) out.push(el("rect", { x: BAR_X, y: n(b.y), width: n((barW * Math.min(100, left)) / 100), height: BAR_H, fill }));
      if (timeLeft !== null) {
        const x = n(BAR_X + timeLeft * barW),
          line = { x1: x, x2: x, y1: n(b.y - 3), y2: n(b.y + BAR_H + 3), "stroke-width": 2 };
        // a surface halo: the mark stays visible over the bar's fill and over the track
        out.push(el("line", { ...line, stroke: pal.surface, "stroke-width": 4 }), el("line", { ...line, stroke: pal.ink }));
      }
      out.push(text(w - M, b.y + BAR_H, left === null ? NONE : pct(left), { fill: left === 0 ? pal.error : pal.ink, "font-weight": "bold", "font-size": 12, "text-anchor": "end" }));
    }
  });
  if (rows < sorted.length) out.push(text(M, HEAD_H + rows * rh + 11, t(loc, "svg_more", { n: sorted.length - rows }), { fill: pal.muted, "font-size": 10 }));
  if (course) {
    const top = courseTop,
      PX0 = 10,
      PX1 = w - 10,
      PY0 = top + 22,
      PY1 = top + 52,
      q = course.week,
      len = q.length,
      start = (q.reset ?? now) - len,
      Xc = (s: number): number => PX0 + ((s - start) / len) * (PX1 - PX0),
      Yc = (left: number): number => PY0 + ((100 - left) / 100) * (PY1 - PY0); // % left: 100 on top
    out.push(text(M, top + 12, fit(`${course.name}, ${longName(loc, q)}`, 12, w - 2 * M), { fill: pal.ink, "font-size": 12, "font-weight": "bold" }));
    if (q.state === "open") {
      const ink = course.stale ? pal.outline : pal.primary,
        fc = q.forecast,
        end = fc && !course.stale ? { s: fc.out ?? q.reset!, left: fc.left, out: fc.out !== null } : null,
        readings = (q.runs.at(-1)?.readings ?? []).filter(([s]) => s >= start).map(([s, u]): [number, number] => [s, 100 - u]),
        // a window starts with all of its quota left
        pts: [number, number][] = readings.length && readings[0]![0] > start ? [[start, 100], ...readings] : readings;
      if (!course.stale) pts.push([now, q.left!]);
      out.push(el("path", { d: `M${n(PX0)} ${n(PY0)}H${n(PX1)}M${n(PX0)} ${n(PY1)}H${n(PX1)}`, fill: "none", stroke: pal.rule, "stroke-width": 1 }));
      out.push(el("path", { d: `M${n(PX0)} ${n(PY0)}L${n(PX1)} ${n(PY1)}`, fill: "none", stroke: pal.outline, "stroke-width": 1, "stroke-dasharray": "4 3" }));
      if (pts.length) {
        const line = lineOf(pts.map(([s, l]) => [Xc(s), Yc(l)]));
        out.push(el("path", { d: `${line}V${n(PY1)}H${n(Xc(pts[0]![0]))}Z`, fill: ink, opacity: ".2" }));
        out.push(el("path", { d: line, fill: "none", stroke: ink, "stroke-width": 2 }));
      }
      if (end) out.push(el("path", { d: `M${n(Xc(now))} ${n(Yc(q.left!))}L${n(Xc(end.s))} ${n(Yc(end.left))}`, fill: "none", stroke: ink, "stroke-width": 2, "stroke-dasharray": "5 4" }));
      out.push(el("line", { x1: n(Xc(now)), x2: n(Xc(now)), y1: n(PY0), y2: n(PY1), stroke: pal.outline, "stroke-width": 1 }));
      if (!course.stale) out.push(el("circle", { cx: n(Xc(now)), cy: n(Yc(q.left!)), r: 4, fill: ink }));
      const startLab = shortWhen(loc, start),
        resetLab = t(loc, "fc_reset", { when: shortWhen(loc, q.reset!) });
      out.push(text(PX0, top + 76, startLab, { fill: pal.muted, "font-size": 10 }));
      out.push(text(PX1, top + 76, resetLab, { fill: pal.muted, "font-size": 10, "text-anchor": "end" }));
      if (end?.out) {
        // under its dot, on the row above the start and reset labels; kept inside the plot's width
        const lab = t(loc, "lv_c_out", { when: shortWhen(loc, end.s) });
        out.push(el("circle", { cx: n(Xc(end.s)), cy: n(Yc(0)), r: 4, fill: pal.error }));
        out.push(text(Math.min(Math.max(Xc(end.s) - widthOf(lab, 10) / 2, PX0), PX1 - widthOf(lab, 10)), top + 64, lab, { fill: pal.error, "font-size": 10 }));
      }
    } else out.push(text(M, top + 40, verdict(loc, course, q), { fill: pal.muted }));
  }
  return root(c, w, h, t(loc, "lv_title"), out.join(""));
}
