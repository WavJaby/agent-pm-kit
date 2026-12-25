(function () {
  const D = JSON.parse(document.getElementById("qdata").textContent),
    G = D.geom,
    R = D.rules,
    T = D.T;
  const SRC = (b) => (b.dataset.pool === "*all" ? D.all : D.pools[b.dataset.pool]); // a slot's pool block (line, fc, ranges, hourly, icons, stacks); "*all" = the All tab's stacks
  const ics = (S, a) => ((S.icons || {})[a] || []).map((n) => `<svg class="ic" aria-hidden="true"><use href="#ic-${n}"></use></svg>`).join(""); // platform marks of one account or group (icon() of icons.ts)
  const ZONE = { local: undefined, utc: "UTC", pt: "America/Los_Angeles" },
    FC = {},
    st = {};
  const H = new URLSearchParams(location.hash.slice(1));
  let tz = R.TZ_DEFAULT;
  if (H.get("theme")) document.documentElement.dataset.theme = H.get("theme");
  if (ZONE.hasOwnProperty(H.get("tz"))) tz = H.get("tz");
  for (const g in D.all.ranges) {
    const v = H.get("r" + g[0]),
      m = v && v.match(/^(\d+)-(\d+)$/);
    st[g] = m ? { k: "custom", a: +m[1], b: +m[2] } : { k: D.presets.some((p) => p[0] === v) ? v : D.all.ranges[g].def };
  }
  const CD_PRESETS = ["today", "yesterday", "7d", "30d", "all"];
  const PMARK = { claude: "claude", codex: "openai", antigravity: "antigravity" },
    PNAME = { claude: "Claude", codex: "Codex", antigravity: "Antigravity" },
    PCLS = { claude: "s1", codex: "s2", antigravity: "s3" };
  const BRANDS = [
    ["claude", /claude|opus|fable|haiku|sonnet/i],
    ["openai", /gpt|codex|openai/i],
    ["gemini", /gemini/i],
  ];
  let cdSt = { k: "all" };
  {
    const v = H.get("cd"),
      m = v && v.match(/^(\d{4}-\d{2}-\d{2})\.\.(\d{4}-\d{2}-\d{2})$/);
    if (m && m[1] <= m[2]) cdSt = { k: "custom", a: m[1], b: m[2] };
    else if (CD_PRESETS.includes(v)) cdSt = { k: v };
  }
  function parts(t) {
    let f = FC[tz];
    if (!f) f = FC[tz] = new Intl.DateTimeFormat("en-GB", { timeZone: ZONE[tz], year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
    const o = {};
    for (const p of f.formatToParts(new Date(t * 1000))) o[p.type] = p.value;
    return o;
  }
  const md = (t) => {
      const p = parts(t);
      return p.month + "-" + p.day;
    },
    hm = (t) => {
      const p = parts(t);
      return p.hour + ":" + p.minute;
    },
    mdhm = (t) => md(t) + " " + hm(t),
    ymd = (t) => {
      const p = parts(t);
      return p.year + "-" + p.month + "-" + p.day;
    };
  const shiftYmd = (s, d) => {
    const [y, m, day] = s.split("-").map(Number);
    return new Date(Date.UTC(y, m - 1, day + d)).toISOString().slice(0, 10);
  };
  const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;"),
    fill = (s, o) => s.replace(/\{(\w+)\}/g, (m, k) => (k in o ? o[k] : m));
  const f1 = (v) => v.toFixed(1),
    f2 = (v) => v.toFixed(2),
    g6 = (v) => String(+v.toPrecision(6)),
    css = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
  const el = (tag, cls, txt) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (txt != null) e.textContent = txt;
    return e;
  };
  const tip = document.getElementById("tip"),
    SYNC = uPlot.sync("q");
  let lastEv = null,
    charts = [];
  addEventListener("error", (e) => {
    const p = el("pre", null, "ERR " + e.message + " @" + e.lineno);
    p.id = "jserror";
    document.body.append(p);
  }); // a script error stays visible in the DOM dump; quota_report_check fails on it
  addEventListener(
    "mousemove",
    (e) => {
      lastEv = e;
    },
    { passive: true, capture: true },
  ); // capture: runs before uPlot's own listener, so the hook sees this event
  function niceMax(v) {
    if (v <= 0) return 1;
    for (let e = -4; e < 6; e++)
      for (const m of [1, 2, 2.5, 5]) {
        const c = m * 10 ** e;
        if (c >= v) return c;
      }
    return v;
  }
  function stepAt(win, t) {
    for (const w of win) {
      if (t < w[0][0] || t > w[w.length - 1][0]) continue;
      let v = w[0][1];
      for (const p of w) {
        if (p[0] > t) break;
        v = p[1];
      }
      return v;
    }
    return null;
  }
  const fcOf = (S, a, q) => S.fc.find((f) => f.acct === a && f.quota === q);
  function rEnd(g, a, S) {
    const b = Math.max(
      D.now,
      ...S.fc
        .filter((f) => f.quota === g)
        .flatMap((f) => [f.et, f.reset])
        .filter((v) => v != null),
    );
    return b + R.RESET_PAD * Math.max(0, b - a);
  } // right edge: latest of now, projection ends and every account's reset (short / full rows too), + RESET_PAD of the span from a: a reset is never on the border
  function rng(g, S = D.all) {
    const s = st[g],
      first = S.ranges[g].first;
    if (s.k === "custom") {
      const a = Math.max(s.a, first);
      return [a, Math.min(Math.max(s.b, s.a + 3600), rEnd(g, a, S))];
    }
    const sec = D.presets.find((p) => p[0] === s.k)[1],
      a = sec ? Math.max(first, D.now - sec) : first;
    return [a, rEnd(g, a, S)];
  }
  // one y max per row (both accounts): the HOURLY_YMAX_Q quantile (nearest rank) of every in-range drawn value (points + trend); the max is not used: one near-zero trend spike set the old axis to $10000
  function hourlyVals(g, S) {
    const [a, b] = rng(g, S),
      v = [];
    for (const ac of S.accts) {
      const d = S.hourly[g][ac];
      for (const p of d.pts) if (p[3] != null && p[0] + d.window / 2 >= a && p[0] + d.window / 2 <= b) v.push(p[3]);
      for (const r of d.runs) if (r[2]) for (let j = 0; j < r[1].length; j++) if (r[1][j] >= a && r[1][j] <= b && r[2][j] != null) v.push(r[2][j]);
    }
    return v;
  }
  function hourlyMax(g, S) {
    const v = hourlyVals(g, S).sort((x, y) => x - y);
    if (!v.length) return 1;
    const i = Math.min(v.length - 1, Math.max(0, Math.ceil(R.HOURLY_YMAX_Q * v.length) - 1));
    return niceMax(v[i] * (1 + R.PCT_HEADROOM));
  }
  // flag marks on canvas (ink stroke, surface fill): other client = hollow diamond, outlier = hollow square; off scale = triangle on the top edge
  const FLAG_HIT = 7; // hover radius of a flag mark, CSS px (mark half-size 4.5 px x 1.3)
  function flagShape(c, x, y, kind, dpr) {
    const r = 4.5 * dpr;
    c.beginPath();
    if (kind === "other") {
      c.moveTo(x, y - r * 1.3);
      c.lineTo(x + r * 1.3, y);
      c.lineTo(x, y + r * 1.3);
      c.lineTo(x - r * 1.3, y);
      c.closePath();
    } else c.rect(x - r, y - r, 2 * r, 2 * r);
    c.fill();
    c.stroke();
  }
  function offMark(c, x, y, dpr) {
    c.beginPath();
    c.moveTo(x, y);
    c.lineTo(x + 4.5 * dpr, y + 8 * dpr);
    c.lineTo(x - 4.5 * dpr, y + 8 * dpr);
    c.closePath();
    c.fill();
  }
  const stamp = (box, o) => {
      box.dataset.stamp = JSON.stringify({ ...o, cw: box.clientWidth });
    },
    sw = (c, dash) => (dash ? `<i style="width:16px;height:0;background:none;border-top:2px dashed ${c}"></i>` : `<i style="background:${c}"></i>`);
  const leg = (items, marks) => (items ? `<div class="legend"${marks ? ` data-marks="${marks.join(" ")}"` : ""}>${items}</div>` : ""),
    none = (txt) => `<p class="muted nochart">${esc(txt)}</p>`;
  const fcEndText = (f, atReset = false) => (f.st === "out" && !atReset ? fill(T.fc_end_out, { when: mdhm(f.out) }) : fill(T.fc_end_at, { p: Math.round(f.eu) }));
  // tooltip: one div, rows built with textContent; the picked series leads
  function showTip(e, head, rows, extra) {
    tip.replaceChildren(el("div", "t", head));
    for (const r of rows) {
      const d = el("div", "r " + (r.pick ? "pick" : "other")),
        k = el("i", r.dash ? "d" : r.pt ? "p" : "");
      if (r.pt) k.style.background = r.col;
      else k.style.borderTopColor = r.col;
      d.append(k, el(r.pick ? "b" : "span", null, r.v), el("span", null, r.lab));
      tip.append(d);
    }
    if (extra) tip.append(el("div", "x", extra));
    tip.style.display = "block";
    tip.style.left = Math.min(e.clientX + 14, innerWidth - tip.offsetWidth - 8) + "px";
    tip.style.top = e.clientY + 16 + "px";
  }
  // uPlot options: x = time, crosshair synced by value, nearest-series focus by true pointer distance (SER.at = the series' value at the pointer's time)
  function axes(yfmt, yt) {
    const m = css("--mu"),
      g = css("--grid");
    return [
      { stroke: m, grid: { stroke: g, width: 1 }, ticks: { show: false }, space: 80, font: "11px system-ui", values: (u, sp, ax, space, incr) => sp.map((t) => (t == null ? "" : incr >= 86400 || hm(t) === "00:00" ? md(t) : hm(t))) },
      {
        stroke: m,
        grid: { stroke: g, width: 1 },
        ticks: { show: false },
        size: 46,
        font: "11px system-ui",
        values: (u, sp) => {
          yt.v = sp;
          return sp.map(yfmt);
        },
      },
    ];
  }
  function chartOpts(box, yfmt, series, yr, xr, SER, draw, customTip, hgt, yt, hit) {
    let pick = 1;
    const o = {
      width: Math.max(320, box.clientWidth),
      height: hgt,
      padding: [10, 10, 0, 0],
      legend: { show: false },
      series,
      axes: axes(yfmt, yt),
      scales: { x: { time: true, range: () => xr }, y: { range: () => yr } },
      cursor: {
        sync: { key: SYNC.key, setSeries: false },
        drag: { x: false, y: false },
        points: { size: 8, one: true },
        focus: {
          prox: SER ? 1e6 : -1,
          dist: SER
            ? (u, si, di, vp, cp) => {
                const S = SER[si - 1];
                if (!S) return Infinity;
                const v = S.at(u.posToVal(u.cursor.left, "x"));
                return v == null ? Infinity : Math.abs(u.valToPos(Math.min(v, yr[1]), "y") - cp);
              }
            : undefined,
        },
      },
      focus: { alpha: 0.25 },
      hooks: {
        draw: [draw],
        setSeries: [
          (u, i, op) => {
            if (op && op.focus && i != null) pick = i;
          },
        ],
        setCursor: [
          (u) => {
            const e = lastEv;
            if (!e || !box.contains(e.target) || u.cursor.left == null || u.cursor.left < 0) {
              tip.style.display = "none";
              return;
            }
            if (hit && hit(u, e)) return; // a flag mark shows its own tooltip (hit: true = handled)
            if (customTip) {
              if (!customTip(u, e)) tip.style.display = "none";
              return;
            }
            const t = u.posToVal(u.cursor.left, "x"),
              rows = [];
            let ex = "";
            SER.forEach((S, k) => {
              const v = S.at(t);
              if (v == null) return;
              rows.push({ pick: k + 1 === pick, col: S.col, dash: S.dash, pt: S.pt, v: S.fmt(v), lab: S.lab });
              if (k + 1 === pick && S.extra) ex = S.extra(t);
            });
            rows.sort((p, q) => q.pick - p.pick);
            if (!rows.length) {
              tip.style.display = "none";
              return;
            }
            showTip(e, mdhm(t), rows, ex);
          },
        ],
      },
    };
    if (tz !== "local") o.tzDate = (ts) => uPlot.tzDate(new Date(ts * 1e3), ZONE[tz]);
    return o;
  }
  // canvas marks: vertical line at t (dash = not measured / marker), horizontal cap line, labels at the plot top (rows) or beside a point (halo = surface colour)
  function vline(u, t, col, w, dash) {
    const x = Math.round(u.valToPos(t, "x", true)) + 0.5,
      c = u.ctx,
      b = u.bbox,
      dpr = devicePixelRatio;
    if (x < b.left || x > b.left + b.width) return null;
    c.save();
    c.strokeStyle = col;
    c.lineWidth = w * dpr;
    c.setLineDash(dash.map((v) => v * dpr));
    c.beginPath();
    c.moveTo(x, b.top);
    c.lineTo(x, b.top + b.height);
    c.stroke();
    c.restore();
    return x;
  }
  function hline(u, v, col, txt) {
    const y = Math.round(u.valToPos(v, "y", true)) + 0.5,
      c = u.ctx,
      b = u.bbox,
      dpr = devicePixelRatio;
    c.save();
    c.strokeStyle = col;
    c.lineWidth = dpr;
    c.setLineDash([4 * dpr, 3 * dpr]);
    c.beginPath();
    c.moveTo(b.left, y);
    c.lineTo(b.left + b.width, y);
    c.stroke();
    c.font = 11 * dpr + "px system-ui";
    c.textAlign = "left";
    c.textBaseline = "bottom";
    c.lineWidth = 3 * dpr;
    c.strokeStyle = css("--bg");
    c.strokeText(txt, b.left + 4 * dpr, y - 2 * dpr);
    c.fillStyle = col;
    c.fillText(txt, b.left + 4 * dpr, y - 2 * dpr);
    c.restore();
  }
  function topLabels(u, labs) {
    const c = u.ctx,
      dpr = devicePixelRatio,
      b = u.bbox;
    c.save();
    c.textBaseline = "top";
    const placed = [];
    for (const L of labs.sort((p, q) => p.x - q.x)) {
      c.font = (L.bold ? "600 " : "") + 11 * dpr + "px system-ui";
      const w = c.measureText(L.txt).width;
      let x = L.x + 4 * dpr,
        anc = "left";
      if ((L.left && x - 8 * dpr - w >= b.left) || x + w > b.left + b.width) {
        x = L.x - 4 * dpr;
        anc = "right";
      }
      const x0 = anc === "left" ? x : x - w;
      let row = 0;
      while (placed.some((p) => p.row === row && x0 < p.x1 + 6 * dpr && x0 + w > p.x0 - 6 * dpr)) row++;
      placed.push({ x0, x1: x0 + w, row });
      const y = b.top + 2 * dpr + row * 14 * dpr;
      c.textAlign = anc;
      c.lineWidth = 3 * dpr;
      c.strokeStyle = css("--bg");
      c.strokeText(L.txt, x, y);
      c.fillStyle = L.col;
      c.fillText(L.txt, x, y);
    }
    c.restore();
  }
  function pointLabel(u, t, v, txt, col, bold) {
    const c = u.ctx,
      dpr = devicePixelRatio,
      b = u.bbox,
      x = u.valToPos(t, "x", true),
      y = u.valToPos(v, "y", true);
    c.save();
    c.font = (bold ? "600 " : "") + 11 * dpr + "px system-ui";
    c.textBaseline = "bottom";
    c.lineWidth = 3 * dpr;
    c.strokeStyle = css("--bg");
    const w = c.measureText(txt).width;
    let X = x + 4 * dpr,
      al = "left";
    if (X + w > b.left + b.width) {
      X = x - 4 * dpr;
      al = "right";
    }
    c.textAlign = al;
    let Y = y - 4 * dpr;
    if (Y < b.top + 11 * dpr) Y = y + 13 * dpr; // above the point; below it when that would leave the plot top (the top row holds now / reset / run-out)
    c.strokeText(txt, X, Y);
    c.fillStyle = col;
    c.fillText(txt, X, Y);
    c.restore();
  }
  // quota % of one account (one column): used = solid step line (slot 5), Fable share = model hue 2 (step), forecast = slot 5 dashed; reset = muted dashed, run-out = slot 6 dashed, now = muted solid; 0-100 %
  function quotaChart(box, a, key) {
    const S0 = SRC(box),
      q = key === "used5" ? "5h" : "7d",
      L = S0.line[key],
      s = L.ser.find((z) => z.a === a),
      fab = L.fable.find((z) => z.a === a),
      f = fcOf(S0, a, q),
      [x0, x1] = rng(q, S0),
      p1 = (v) => +v.toFixed(1),
      inR = (t) => t != null && t >= x0 && t <= x1;
    const n = s.win.reduce((c, w) => c + w.filter((p) => inR(p[0])).length, 0);
    if (n < R.QUOTA_MIN_PTS) {
      box.innerHTML = none(T.no_samples);
      return [n, 0];
    }
    const fls = (L.flags || []).filter((z) => z[3] === a && inR(z[0])),
      cnt = { other: 0, outlier: 0 };
    for (const z of fls) cnt[z[2]]++; // flagged intervals ending in range: [t1, value, kind, acct, tip, t0]
    const hit = (u, e) => {
      const cx = u.cursor.left,
        cy = u.cursor.top;
      for (const z of fls)
        if (Math.hypot(u.valToPos(z[0], "x") - cx, u.valToPos(z[1], "y") - cy) <= FLAG_HIT) {
          showTip(e, mdhm(z[5]) + " – " + hm(z[0]), [{ pick: true, col: css("--t1"), pt: 0, dash: 0, v: "", lab: z[4] }]);
          return true;
        }
      return false;
    };
    const p = f && f.et != null ? [f.et, f.eu] : null,
      fcAt = (t) => f.u + ((p[1] - f.u) * (t - f.t)) / (p[0] - f.t),
      xs = new Set();
    for (const w of s.win) for (const pt of w) xs.add(pt[0]);
    if (fab) for (const w of fab.win) for (const pt of w) xs.add(pt[0]);
    if (p) {
      xs.add(f.t);
      xs.add(p[0]);
      for (let i = 1; i < 60; i++) xs.add(f.t + ((p[0] - f.t) * i) / 60);
    }
    const X = [...xs].sort((u, v) => u - v),
      used = X.map((t) => stepAt(s.win, t)),
      fv = fab ? X.map((t) => stepAt(fab.win, t)) : null,
      fcv = p ? X.map((t) => (t >= f.t && t <= p[0] ? fcAt(t) : null)) : null;
    const qu = css("--qu"),
      qr = css("--qr"),
      fo = css("--m2"),
      mu = css("--mu");
    const lastUsed = () => {
      let r = null;
      for (const w of s.win) for (const pt of w) if (pt[0] >= x0 && pt[0] <= D.now && (!r || pt[0] >= r[0])) r = pt;
      return r;
    };
    const ser = [{}, { stroke: qu, width: 2, paths: uPlot.paths.stepped({ align: 1 }), points: { show: false } }],
      data = [X, used],
      SER = [{ lab: T.key_used, col: qu, fmt: (v) => p1(v) + " %", at: (t) => stepAt(s.win, t) }];
    if (fv) {
      ser.push({ stroke: fo, width: 2, paths: uPlot.paths.stepped({ align: 1 }), points: { show: false } });
      data.push(fv);
      SER.push({ lab: T.leg_fable7, col: fo, fmt: (v) => f1(v) + " %", at: (t) => stepAt(fab.win, t) });
    }
    if (fcv) {
      ser.push({ stroke: qu, width: 2, dash: [6, 4], points: { show: false }, spanGaps: true });
      data.push(fcv);
      SER.push({ lab: fill(T.leg_fc, { rt: f.rt }), col: qu, dash: 1, fmt: (v) => f1(v) + " %", at: (t) => (t >= f.t && t <= p[0] ? fcAt(t) : null) });
    }
    const draw = (u) => {
      const labs = [],
        last = lastUsed();
      if (inR(D.now)) {
        vline(u, D.now, mu, 1, []);
        labs.push({ x: u.valToPos(D.now, "x", true), txt: fill(T.now, { hhmm: hm(D.now) }) + (last ? " · " + fill(T.lbl_used, { p: p1(last[1]) }) : ""), col: mu, left: 1 });
      } // left of the line: the reset / end labels sit at the right edge
      for (const [v, txt] of L.caps) if (fab) hline(u, v, mu, txt);
      if (f && inR(f.reset)) {
        const x = vline(u, f.reset, mu, 1, [4, 3]);
        if (x != null) labs.push({ x, txt: fill(T.fc_reset, { when: mdhm(f.reset) }), col: mu });
      }
      if (f && f.st === "out" && inR(f.out)) {
        const x = vline(u, f.out, qr, 1.5, [6, 4]);
        if (x != null) labs.push({ x, txt: fcEndText(f), col: qr, bold: 1 });
      }
      const c = u.ctx,
        dpr = devicePixelRatio;
      c.save();
      c.strokeStyle = css("--t1");
      c.fillStyle = css("--bg");
      c.lineWidth = 1.5 * dpr; // flags: hollow shape on the line at the interval's end
      for (const z of fls) flagShape(c, u.valToPos(z[0], "x", true), u.valToPos(z[1], "y", true), z[2], dpr);
      c.restore();
      topLabels(u, labs);
      if (p && inR(p[0]) && (f.st !== "out" || f.quota === "7d")) pointLabel(u, p[0], p[1], fcEndText(f, true), qu, false);
    };
    const it = [["used", `<span data-mark="used">${sw(qu)}${ics(S0, a)}${esc(T.key_used)}</span>`]]; // legend = the marks this chart draws (checker: legend data-marks = stamp marks)
    if (fv) it.push(["fable", `<span data-mark="fable">${sw(fo)}${ics(S0, a)}${esc(T.leg_fable7)}</span>`]);
    if (fcv) it.push(["fc", `<span data-mark="fc">${sw(qu, 1)}${esc(fill(T.leg_fc, { rt: f.rt }))}</span>`]);
    if (inR(D.now)) it.push(["now", `<span data-mark="now"><i style="background:${mu};width:2px;height:10px"></i>${esc(T.leg_now)}</span>`]);
    if (f && inR(f.reset)) it.push(["reset", `<span data-mark="reset"><i style="background:none;width:0;height:12px;border-left:1px dashed ${mu}"></i>${esc(T.key_rst)}</span>`]);
    if (f && f.st === "out" && inR(f.out)) it.push(["runout", `<span data-mark="runout"><i style="background:none;width:0;height:12px;border-left:2px dashed ${qr}"></i>${esc(T.key_run)}</span>`]);
    if (fab && L.caps.length) it.push(["cap", `<span data-mark="cap"><i style="background:none;width:16px;height:0;border-top:1px dashed ${mu}"></i>${esc(T.key_cap)}</span>`]);
    if (cnt.other) it.push(["other", `<span data-mark="other"><i class="sus"></i>${esc(T.leg_other)}</span>`]);
    if (cnt.outlier) it.push(["outlier", `<span data-mark="outlier"><i class="out"></i>${esc(T.leg_outlier)}</span>`]);
    const mk = it.map((x) => x[0]);
    const yt = {},
      u = new uPlot(
        chartOpts(box, (v) => v + "%", ser, [0, 100], [x0, x1], SER, draw, undefined, 180, yt, hit),
        data,
        box,
      );
    charts.push(u);
    box.uplot = u;
    const tk = yt.v || [100],
      seg = !!p && f.t < x1 && p[0] > x0;
    const fl = fab ? fab.win.flatMap((w) => w.filter((pt) => inR(pt[0]))).slice(-1)[0] : null;
    stamp(box, {
      ymax: 100,
      yt: tk[tk.length - 1],
      range: [x0, x1],
      n,
      now: inR(D.now) ? D.now : null,
      wins: s.win.filter((w) => w.some((pt) => inR(pt[0]))).length,
      caps: fab ? L.caps.map((c) => c[0]) : [],
      fable: fl ? [fl[0], fl[1]] : null,
      flags: cnt,
      marks: mk,
      fc: seg ? [Math.max(f.t, x0), fcAt(Math.max(f.t, x0)), Math.min(p[0], x1), fcAt(Math.min(p[0], x1))] : null,
      end: p && inR(p[0]) ? [p[0], p[1]] : null,
      end_label: p && inR(p[0]) ? fcEndText(f, true) : null,
      reset: f && inR(f.reset) ? f.reset : null,
      out: f && f.st === "out" && inR(f.out) ? f.out : null,
    });
    box.insertAdjacentHTML("beforeend", leg(it.map((x) => x[1]).join(""), mk));
    return [n, 0];
  }
  // hourly $/% of one account (one column): points = that hour's $/% (muted), trend = kernel ratio (ink; spend and Δ% sums over ±3 h) with its bootstrap 10-90 % band (clipped to the plot); hollow shapes = flagged hours; ▲ on the top edge = off scale (value above the row's axis; tooltip has the real value)
  function hourlyChart(box, a, g, ymax) {
    const S0 = SRC(box),
      d = S0.hourly[g][a],
      w = d.window,
      [x0, x1] = rng(g, S0),
      inR = (t) => t >= x0 && t <= x1,
      mu = css("--mu"),
      ink = css("--t1"),
      bg = css("--bg");
    const vis = d.pts.filter((p) => inR(p[0] + w / 2)),
      pl = vis.filter((p) => p[3] != null);
    if (!pl.length) {
      box.innerHTML = none(vis.length ? fill(T.nochart_nostep, { n: vis.length }) : S0.platform === "claude" ? T.nochart_none : T.nochart_few);
      return [0, 0];
    } // another platform leaves out hours with unpriced responses: "no hour above $" would be untrue there
    const runs = d.runs.filter((r) => r[2]);
    let ntr = 0;
    for (const r of d.runs) {
      const gr = r[1];
      if (r[2]) {
        if (gr.filter((x) => inR(x)).length >= 2) ntr = Math.max(ntr, r[0]);
      } else if (gr[1] >= x0 && gr[0] <= x1) ntr = Math.max(ntr, r[0]);
    }
    const xs = new Set(pl.map((p) => p[0] + w / 2));
    for (const r of runs) for (const x of r[1]) xs.add(x);
    const X = [...xs].sort((u, v) => u - v),
      byT = new Map(pl.map((p) => [p[0] + w / 2, p])),
      pvRaw = X.map((t) => {
        const p = byT.get(t);
        return p && !p[6] ? p[3] : null;
      });
    const trAt = (t) => {
      for (const r of runs) {
        const gr = r[1],
          fit = r[2];
        if (t < gr[0] || t > gr[gr.length - 1]) continue;
        for (let j = 1; j < gr.length; j++)
          if (t <= gr[j]) {
            const a0 = fit[j - 1],
              a1 = fit[j];
            if (a0 == null || a1 == null) return null;
            return a0 + ((a1 - a0) * (t - gr[j - 1])) / (gr[j] - gr[j - 1]);
          }
      }
      return null;
    };
    // values above the row axis are off scale: drawn clamped at the top edge (triangle), tooltips read the real values
    const trV = X.map(trAt),
      hasTr = ntr >= R.TREND_MIN_PTS && X.some((t, j) => inR(t) && trV[j] != null); // no trend line below TREND_MIN_PTS, or with no value in view (the legend says why)
    const cl = (v) => (v == null ? null : Math.min(v, ymax)),
      pv = pvRaw.map(cl),
      tv = hasTr ? trV.map(cl) : trV.map(() => null);
    const offPts = pl.filter((p) => p[3] > ymax),
      offTr = [];
    let prevOff = false; // off-scale points; first in-range grid point of each off-scale trend stretch
    X.forEach((t, j) => {
      const on = hasTr && inR(t) && trV[j] != null && trV[j] > ymax;
      if (on && !prevOff) offTr.push(t);
      prevOff = on;
    });
    const cnt = { other: 0, outlier: 0 };
    for (const p of vis) if (p[6]) cnt[p[6]]++;
    const near = (t) => {
      let b = null;
      for (const p of pl) {
        const c = p[0] + w / 2;
        if (Math.abs(c - t) <= w / 2 && (!b || Math.abs(c - t) < Math.abs(b[0] + w / 2 - t))) b = p;
      }
      return b;
    };
    const bands = hasTr ? runs.filter((r) => r[0] >= R.TREND_MIN_PTS && r[3] && r[1].filter((x, j) => inR(x) && r[3][j] != null && r[2][j] != null).length >= 2) : []; // trend runs whose band is drawn in range
    const ser = [{}, { stroke: mu, width: 0, paths: () => null, points: { show: true, size: 6, width: 0, fill: mu, stroke: mu } }, { stroke: ink, width: 2, points: { show: false } }],
      data = [X, pv, tv];
    const SER = [
      {
        lab: T.key_hour,
        col: mu,
        pt: 1,
        fmt: (v) => "$" + f2(v),
        at: (t) => {
          const p = near(t);
          return p && !p[6] ? p[3] : null;
        },
        extra: (t) => {
          const p = near(t);
          return p ? mdhm(p[0]) + " · " + fill(T.pt_tip, { s: f1(p[1]), du: p[2], r: f2(p[3]), lo: f2(p[4]), hi: p[5] == null ? "∞" : f2(p[5]) }) + (p[3] > ymax ? " · " + T.leg_off : "") + (p[6] ? " · " + T["flag_" + p[6]] : "") : "";
        },
      },
      { lab: T.key_trend, col: ink, fmt: (v) => "$" + f2(v), at: trAt },
    ];
    const draw = (u) => {
      const c = u.ctx,
        dpr = devicePixelRatio,
        bx = u.bbox;
      if (inR(D.now)) vline(u, D.now, mu, 1, []);
      c.save();
      c.beginPath();
      c.rect(bx.left, bx.top, bx.width, bx.height);
      c.clip(); // band and marks stay inside the plot (off-scale band ends reach the top edge only)
      c.fillStyle = ink;
      c.globalAlpha = 0.08;
      for (const r of bands) {
        const gr = r[1],
          lo = r[3],
          hi = r[4],
          segs = [];
        let cur = []; // band drawn per run of consecutive values: a null (no value) breaks it
        gr.forEach((x, j) => {
          if (lo[j] != null && r[2][j] != null) cur.push(j);
          else {
            if (cur.length) segs.push(cur);
            cur = [];
          }
        });
        if (cur.length) segs.push(cur);
        for (const ok of segs) {
          if (ok.length < 2) continue;
          c.beginPath();
          ok.forEach((j, k) => {
            const x = u.valToPos(gr[j], "x", true),
              y = u.valToPos(Math.min(hi[j] == null ? ymax : hi[j], ymax), "y", true);
            k ? c.lineTo(x, y) : c.moveTo(x, y);
          });
          for (let k = ok.length - 1; k >= 0; k--) {
            const j = ok[k];
            c.lineTo(u.valToPos(gr[j], "x", true), u.valToPos(Math.min(lo[j], ymax), "y", true));
          }
          c.closePath();
          c.fill();
        }
      }
      c.restore();
      c.save();
      c.strokeStyle = ink;
      c.fillStyle = bg;
      c.lineWidth = 1.5 * dpr;
      for (const p of pl) {
        if (!p[6]) continue;
        const t = p[0] + w / 2;
        if (!inR(t)) continue;
        flagShape(c, u.valToPos(t, "x", true), u.valToPos(Math.min(p[3], ymax), "y", true), p[6], dpr);
      }
      c.restore();
      c.save();
      c.fillStyle = ink;
      for (const p of offPts) offMark(c, u.valToPos(p[0] + w / 2, "x", true), bx.top + dpr, dpr);
      for (const t of offTr) offMark(c, u.valToPos(t, "x", true), bx.top + dpr, dpr);
      c.restore();
    };
    const yt = {},
      u = new uPlot(
        chartOpts(box, (v) => "$" + +v.toPrecision(3), ser, [0, ymax], [x0, x1], SER, draw, undefined, 180, yt),
        data,
        box,
      );
    charts.push(u);
    box.uplot = u;
    const tk = yt.v || [ymax];
    // legend = the marks drawn (checker: legend data-marks = stamp marks); the stamp holds what was drawn (clamped trend), not the real values
    const mk = [],
      html = [],
      mark = (m, h) => {
        mk.push(m);
        html.push(h);
      };
    if (pv.some((v) => v != null)) mark("point", `<span data-mark="point"><i style="background:${mu}"></i>${ics(S0, a)}${esc(T.key_hour)}</span>`);
    if (hasTr)
      mark("trend", `<span data-mark="trend"><i class="trend"></i>${T.leg_trend}</span>`); // T.leg_trend holds HTML entities (inserted raw)
    else html.push(`<span>${esc(ntr >= R.TREND_MIN_PTS ? T.notrend_nostep : fill(T.notrend_few, { k: ntr }))}</span>`);
    if (bands.length) mark("band", `<span data-mark="band"><i style="background:${ink};opacity:.25"></i>${esc(T.leg_band)}</span>`);
    if (offPts.length || offTr.length) mark("off", `<span data-mark="off"><i class="off"></i>${esc(T.leg_off)}</span>`);
    if (cnt.other) mark("other", `<span data-mark="other"><i class="sus"></i>${esc(T.leg_other)}</span>`);
    if (cnt.outlier) mark("outlier", `<span data-mark="outlier"><i class="out"></i>${esc(T.leg_outlier)}</span>`);
    if (inR(D.now)) mark("now", `<span data-mark="now"><i style="background:${mu};width:2px;height:10px"></i>${esc(T.leg_now)}</span>`);
    stamp(box, { ymax, yt: tk[tk.length - 1], range: [x0, x1], now: inR(D.now) ? D.now : null, n: pl.length, flags: cnt, marks: mk, off: { pts: offPts.length, trend: offTr.length }, trend: hasTr ? X.map((t, j) => (inR(t) && tv[j] != null ? [t, +tv[j].toFixed(4)] : null)).filter(Boolean) : null });
    box.insertAdjacentHTML("beforeend", leg(html.join(""), mk));
    return [pl.length, ntr];
  }
  // spend per hour, stacked by model (hue = model), full width; hours with an unknown share (null) are not drawn, their tooltip says so
  function spendChart(box, key) {
    const S = SRC(box),
      [a, b] = rng("5h", S),
      fams = S.fams,
      col = (i) => css(S.cols[i]),
      hs = S.spend[key].filter((h) => h[0] >= a && h[0] < b); // cols: a platform block's own hue per model
    if (!hs.length) {
      box.innerHTML = none(T.no_spend);
      return [0, 0];
    }
    const ok = hs.filter((h) => !h[1].includes(null)),
      X = hs.map((h) => h[0] + 1800),
      cum = fams.map((f, i) => hs.map((h) => h[1].slice(0, i + 1).reduce((s, v) => s + (v || 0), 0)));
    const ymax = niceMax(Math.max(1e-9, ...ok.map((h) => h[1].reduce((s, v) => s + (v || 0), 0)))),
      unit = key === "mtok" ? " MTok" : " %",
      fmt = key === "usd" ? (v) => "$" + g6(v) : key === "mtok" ? (v) => g6(v) : (v) => g6(v) + unit,
      tf = key === "usd" ? (v) => "$" + f2(v) : (v) => f2(v) + unit;
    const ser = [{}],
      data = [X];
    for (let i = fams.length - 1; i >= 0; i--) {
      const c = col(i);
      ser.push({ stroke: c, fill: c, width: 0, paths: uPlot.paths.bars({ size: [0.86, 60], align: 0, gap: 1 }), points: { show: false } });
      data.push(cum[i]);
    }
    const tipFn = (u, e) => {
      const t = u.posToVal(u.cursor.left, "x"),
        i = hs.findIndex((h) => t >= h[0] && t < h[0] + 3600);
      if (i < 0) return false;
      const h = hs[i],
        tot = h[1].reduce((s, v) => s + (v || 0), 0);
      showTip(e, md(h[0]) + " " + hm(h[0]) + "–" + hm(h[0] + 3600) + " · " + tf(tot), fams.map((f, k) => ({ pick: 0, col: col(k), pt: 1, v: h[1][k] == null ? "–" : tf(h[1][k]), lab: f })).reverse(), h[1].includes(null) ? fill(T.qm_hour_gap, { h: md(h[0]) + " " + hm(h[0]) }) : "");
      return true;
    };
    const yt = {},
      u = new uPlot(
        chartOpts(
          box,
          fmt,
          ser,
          [0, ymax],
          [a, b],
          null,
          (u) => {
            if (inR5(D.now, a, b)) vline(u, D.now, css("--mu"), 1, []);
          },
          tipFn,
          200,
          yt,
        ),
        data,
        box,
      );
    charts.push(u);
    box.uplot = u;
    const tk = yt.v || [ymax];
    stamp(box, { ymax, yt: tk[tk.length - 1], range: [a, b], now: inR5(D.now, a, b) ? D.now : null, bars: hs.length, gaps: hs.length - ok.length });
    return [hs.length, 0];
  }
  // per-model quota estimate: one bar per model with spend (table order, hue = model), value label on each bar, hover = estimate / $ / $ share; 5h and 7d are two charts, never a dual axis
  function modelBars(box, win) {
    const S = SRC(box),
      MCo = (f) => S.cols[S.fams.indexOf(f)] || "--mu",
      ms = S.models.filter((m) => m.usd > 0),
      k = win === "5h" ? "e5" : "e7",
      o = win === "5h" ? "e7" : "e5",
      n = ms.length,
      vals = ms.map((m) => m[k]),
      shown = vals.filter((v) => v != null);
    if (!shown.length) {
      box.innerHTML = none(T.mb_none);
      return [0, 0];
    }
    const X = ms.map((_, i) => i),
      ser = [{}],
      data = [X],
      ymax = niceMax(Math.max(...shown) * (1 + R.PCT_HEADROOM)),
      wn = (w) => T[w === "e5" ? "mb_win5" : "mb_win7"];
    ms.forEach((m, i) => {
      const c = css(MCo(m.fam));
      ser.push({ stroke: c, fill: c, width: 0, paths: uPlot.paths.bars({ size: [0.5, 60], align: 0, gap: 2 }), points: { show: false } });
      data.push(ms.map((_, j) => (j === i ? vals[i] : null)));
    });
    const tipFn = (u, e) => {
      const x = u.posToVal(u.cursor.left, "x"),
        i = Math.round(x);
      if (i < 0 || i >= n || Math.abs(x - i) > 0.5) return false;
      const m = ms[i],
        c = css(MCo(m.fam)),
        pc = (v, lab, dpick) => ({ pick: dpick, col: c, pt: 1, v, lab });
      showTip(e, m.fam, [pc(m[k] == null ? "–" : f2(m[k]) + " %", wn(k), 1), pc(m[o] == null ? "–" : f2(m[o]) + " %", wn(o), 0), pc("$" + f2(m.usd), T.mb_usd, 0), pc(f1(100 * m.share) + " %", T.mb_share, 0)], "");
      return true;
    };
    const draw = (u) => {
      ms.forEach((m, i) => {
        if (vals[i] != null) pointLabel(u, i, vals[i], f2(vals[i]) + " %", css("--t1"), false);
      });
    };
    const yt = {},
      op = chartOpts(box, (v) => +v.toPrecision(3) + " %", ser, [0, ymax], [-0.5, n - 0.5], null, draw, tipFn, 170, yt);
    op.scales.x.time = false;
    op.axes[0].splits = () => X;
    op.axes[0].values = (u, sp) => sp.map((i) => (ms[i] ? ms[i].fam : ""));
    op.cursor.sync = { key: "mbars", setSeries: false };
    const u = new uPlot(op, data, box);
    charts.push(u);
    box.uplot = u;
    const tk = yt.v || [ymax];
    stamp(box, { ymax, yt: tk[tk.length - 1], names: ms.map((m) => m.fam), vals: vals.map((v) => (v == null ? null : +v.toFixed(4))), bars: shown.length, gaps: n - shown.length });
    return [shown.length, 0];
  }
  const inR5 = (t, a, b) => t >= a && t <= b;
  // time of day (SVG, collapsed detail): every hour folded onto 0-24 h; colour = local date (d1-d7, older = dold)
  function frame(e) {
    const w = Math.max(G.MIN_W, Math.floor(e.clientWidth || 0));
    return { w, cw: e.clientWidth || 0, L: G.PAD_L, R: w - G.PAD_R, T: G.PAD_T, B: G.H - G.PAD_B };
  }
  function svg(f, body, label) {
    return `<svg viewBox="0 0 ${f.w} ${G.H}" data-w="${f.w}" data-cw="${f.cw}" role="img" aria-label="${esc(label)}">${body}</svg>`;
  }
  function axisY(f, ymax, n, fmt) {
    let s = "";
    for (let i = 0; i <= n; i++) {
      const y = f.B - ((f.B - f.T) * i) / n;
      s += `<line class="grid" x1="${f.L}" x2="${f.R}" y1="${f1(y)}" y2="${f1(y)}"/><text class="ax" x="${f.L - 6}" y="${f1(y + 4)}" text-anchor="end">${fmt((ymax * i) / n)}</text>`;
    }
    return s;
  }
  function nowMark(f, x, label) {
    const end = x > f.R - 60,
      dx = end ? -4 : 4;
    return `<g class="now" data-now="${f1(x)}"><line class="ref" x1="${f1(x)}" x2="${f1(x)}" y1="${f.T}" y2="${f.B}"/><text class="ax" x="${f1(x + dx)}" y="${f.T + 10}" text-anchor="${end ? "end" : "start"}">${esc(fill(T.now, { hhmm: label }))}</text></g>`;
  }
  function band(f, x, p, sy, cls) {
    return `<line class="band ${cls}" x1="${f1(x)}" x2="${f1(x)}" y1="${f1(sy(p[4]))}" y2="${f1(p[5] == null ? f.T : sy(p[5]))}"/>`;
  }
  function trendPaths(grid, fit, lo, hi, idx, sx, sy, ymax) {
    const c = (v) => Math.min(Math.max(v, 0), ymax),
      Y = (v) => (v == null ? null : sy(c(v === Infinity ? ymax : v)));
    const runs = (ok) => {
      const o = [];
      let cur = [];
      for (const j of idx) {
        if (ok(j)) cur.push(j);
        else if (cur.length) {
          o.push(cur);
          cur = [];
        }
      }
      if (cur.length) o.push(cur);
      return o.filter((r) => r.length >= 2);
    };
    const line = runs((j) => fit[j] != null)
      .map((r) => "M" + r.map((j) => `${f1(sx(grid[j]))},${f1(Y(fit[j]))}`).join("L"))
      .join("");
    const bd = runs((j) => lo[j] != null)
      .map(
        (r) =>
          "M" +
          r.map((j) => `${f1(sx(grid[j]))},${f1(hi[j] == null ? G.PAD_T : Y(hi[j]))}`).join("L") +
          "L" +
          r
            .slice()
            .reverse()
            .map((j) => `${f1(sx(grid[j]))},${f1(Y(lo[j]))}`)
            .join("L") +
          "Z",
      )
      .join("");
    return [bd ? `<path class="tband" d="${bd}"/>` : "", line ? `<path class="trend" d="${line}"/>` : ""];
  }
  function tipPt(p) {
    return fill(T.pt_tip, { s: f1(p[1]), du: p[2], r: f2(p[3]), lo: f2(p[4]), hi: p[5] == null ? "∞" : f2(p[5]) });
  }
  function todChart(e) {
    const S = SRC(e),
      d = S.tod[e.dataset.key][e.dataset.acct],
      f = frame(e),
      pl = d.pts.filter((p) => p[3] != null);
    if (!pl.length) return [0, 0, none(d.n_all ? fill(T.nochart_nostep, { n: d.n_all }) : S.platform === "claude" ? T.nochart_none : T.nochart_few)];
    const ymax = niceMax(Math.max(...pl.map((p) => p[3])) * (1 + R.PCT_HEADROOM)),
      sx = (h) => f.L + (h / 24) * (f.R - f.L),
      sy = (v) => f.B - (Math.min(Math.max(v, 0), ymax) / ymax) * (f.B - f.T);
    const out = [axisY(f, ymax, 4, (v) => "$" + g6(v))];
    for (let h = 0; h <= 24; h += 3) out.push(`<text class="ax" x="${f1(sx(h))}" y="${G.H - G.PAD_B + 16}" text-anchor="middle">${String(h).padStart(2, "0")}:00</text>`);
    const nd = Math.min(d.days.length, R.TOD_DAYS),
      shown = nd + (d.days.length > R.TOD_DAYS ? 1 : 0),
      step = 0.8 / Math.max(shown, 1),
      by = {};
    for (const p of pl) {
      const hr = +parts(p[0]).hour,
        slot = Math.min(p[6], R.TOD_DAYS),
        c = p[6] < R.TOD_DAYS ? "d" + (p[6] + 1) : "dold",
        x = sx(hr + 0.5 + (slot - (shown - 1) / 2) * step);
      by[hr] = by[hr] || { m: [], s: 0, du: 0, n: 0 };
      const B = by[hr];
      B.s += p[1];
      B.du += p[2];
      B.n++;
      B.m.push(band(f, x, p, sy, c) + `<circle class="pt ${c}" cx="${f1(x)}" cy="${f1(sy(p[3]))}" r="4"/><rect class="hit" x="${f1(x - 4)}" y="${f.T}" width="8" height="${f.B - f.T}" data-tip="${esc(mdhm(p[0]) + " · " + tipPt(p))}"/>`);
    }
    for (const hr of Object.keys(by)
      .map(Number)
      .sort((x, y) => x - y)) {
      const B = by[hr];
      let mean = "";
      if (B.n >= 2) {
        const m = B.s / B.du,
          x0 = sx(hr + 0.08),
          x1 = sx(hr + 0.92);
        mean = `<line class="mean" x1="${f1(x0)}" x2="${f1(x1)}" y1="${f1(sy(m))}" y2="${f1(sy(m))}"/><rect class="hit" x="${f1(x0)}" y="${f1(sy(m) - 3)}" width="${f1(x1 - x0)}" height="6" data-tip="${esc(fill(T.mean_tip, { hr: String(hr).padStart(2, "0"), n: B.n, m: f2(m) }))}"/>`;
      }
      out.push(`<g class="hr"><rect class="hrbg" x="${f1(sx(hr))}" y="${f.T}" width="${f1(sx(hr + 1) - sx(hr))}" height="${f.B - f.T}"/>${B.m.join("")}${mean}</g>`);
    }
    const tr = d.trend[tz];
    if (tr) {
      const [bd, ln] = trendPaths(
        tr[0],
        tr[1],
        tr[2],
        tr[3],
        tr[0].map((g, j) => j),
        sx,
        sy,
        ymax,
      );
      out.splice(1, 0, bd);
      out.push(ln);
    }
    const np = parts(D.now);
    out.push(nowMark(f, sx(+np.hour + np.minute / 60), np.hour + ":" + np.minute));
    const items =
      `<span>${esc(T.leg_days)}</span>` +
      d.days
        .slice(0, R.TOD_DAYS)
        .map((x, i) => `<span><i class="d${i + 1}"></i>${esc(x)}</span>`)
        .join("") +
      (d.days.length > R.TOD_DAYS ? `<span><i class="dold"></i>${esc(T.leg_older)}</span>` : "") +
      `<span><i class="mean"></i>${T.leg_mean}</span>` +
      (tr ? `<span><i class="trend"></i>${fill(T.leg_tod_trend, { n: d.ndays })}</span>` : `<span>${esc(fill(T.notrend_tod, { k: d.ntr }))}</span>`);
    return [pl.length, d.ntr, leg(items) + svg(f, out.join(""), e.dataset.slot)];
  }
  // All tab conversation date filter: recomputes bars, order, fold, totals and table rows from per-hour additive bins in the page time zone
  const icHtml = (ns) => ns.map((n) => `<svg class="ic" aria-hidden="true"><use href="#ic-${n}"></use></svg>`).join("");
  const mIcons = (p, m) => {
    const b = BRANDS.filter(([, rx]) => rx.test(m)).map(([k]) => k);
    return b.length ? b : [PMARK[p]];
  };
  const svgIcs = (ns, x, y, sz = 13) =>
    [...ns]
      .reverse()
      .map((n, k) => `<use href="#ic-${n}" x="${f1(x - sz * (k + 1))}" y="${f1(y)}" width="${sz}" height="${sz}"/>`)
      .join("");
  const pctTxtJs = (v) => (v == null ? T.qm_none : v < R.EST_FLOOR ? T.qm_small : f2(v) + " %");
  const textCols = (s) => [...s].reduce((n, c) => n + (c.codePointAt(0) >= 0x2e80 ? 2 : 1), 0);
  function cutCols(s, cols) {
    let n = 0,
      o = "";
    for (const c of s) {
      n += textCols(c);
      if (n > cols) break;
      o += c;
    }
    return o;
  }
  function convBarName(name, models, lim = 46) {
    const ms = models.join(", "),
      sep = " · ",
      rm = lim - textCols(sep) - textCols(ms);
    if (rm >= textCols(name)) return name + sep + ms;
    if (rm >= 8) return cutCols(name, rm - 1) + "…" + sep + ms;
    return cutCols(cutCols(name, 14) + "…" + sep + ms, lim);
  }
  function cdBounds() {
    const td = ymd(D.now);
    if (cdSt.k === "all") return [null, null];
    if (cdSt.k === "today") return [td, td];
    if (cdSt.k === "yesterday") {
      const y = shiftYmd(td, -1);
      return [y, y];
    }
    if (cdSt.k === "7d") return [shiftYmd(td, -6), td];
    if (cdSt.k === "30d") return [shiftYmd(td, -29), td];
    return [cdSt.a, cdSt.b];
  }
  function setCdHash() {
    const h = new URLSearchParams(location.hash.slice(1));
    if (cdSt.k === "all") h.delete("cd");
    else h.set("cd", cdSt.k === "custom" ? cdSt.a + ".." + cdSt.b : cdSt.k);
    try {
      history.replaceState(null, "", h.toString() ? "#" + h.toString() : location.pathname + location.search);
    } catch (e) {}
  }
  function convPctAgg(bins, wi, multi, seg) {
    const ord = [],
      by = new Map();
    for (const b of bins)
      for (const e of b[5]) {
        const ac = e[0];
        if (!by.has(ac)) {
          ord.push(ac);
          by.set(ac, { v: 0, why: "", few: new Map() });
        }
        const s = by.get(ac),
          [val, w, fs] = e[wi + 1];
        if (w === "unp") s.why = "unp";
        else if (w === "few") {
          if (s.why !== "unp") s.why = "few";
          for (const [m, n] of fs) if (!s.few.has(m)) s.few.set(m, n);
        } else if (w === "free") {
          if (!s.why) s.why = "free";
        } else if (val != null) s.v += val;
      }
    const segs = ord.map((ac) => {
      const s = by.get(ac),
        pre = multi ? fill(seg === "grp" ? T.grp_seg : T.acct_seg, { a: ac }) : "";
      let txt,
        dn = "",
        dv = "";
      if (!s.why) {
        txt = pctTxtJs(s.v);
        dv = s.v.toFixed(6);
      } else if (s.why === "unp") {
        txt = T.conv_unp;
      } else if (s.why === "free") {
        txt = T.conv_free;
      } else if (s.why === "few") {
        if (s.few.size) {
          txt = fill(T.conv_few, { items: [...s.few].map(([m, n]) => fill(T.conv_few_m, { m, n, k: R.MIN_ACCT_INTERVALS })).join(T.sep) });
          dn = String(Math.min(...s.few.values()));
        } else txt = T.conv_band;
      }
      return { plain: pre + txt, html: "<span class=" + `"cpct" data-acct="${esc(ac)}" data-why="${s.why}" data-n="${dn}" data-v="${dv}">${esc(pre + txt)}</span>` };
    });
    return { plain: segs.map((s) => s.plain).join(T.seg_sep), html: segs.map((s) => s.html).join(T.seg_sep) };
  }
  function renderConv(root) {
    const flt = root.querySelector(".cdpick"),
      barBox = root.querySelector('[data-block="conv-bars"]'),
      tblBox = root.querySelector('[data-block="conv"]'),
      tb0 = D.tabs[root.dataset.tab];
    if (!flt || !tb0) return;
    const tok = !!tb0.tok,
      src = [].concat(...tb0.pools.map((k) => D.pools[k].conv)),
      [a, b] = cdBounds(),
      rows = [];
    let dMin = null,
      dMax = null;
    for (const r of src) {
      if (r.bins) {
        for (const bn of r.bins) {
          const d = ymd(bn[0]);
          if (!dMin || d < dMin) dMin = d;
          if (!dMax || d > dMax) dMax = d;
        }
      }
      if (cdSt.k === "all" && !r.bins) {
        rows.push({
          p: r.p,
          proj: r.proj,
          name: r.name,
          models: r.models,
          usd: r.usd,
          priced: !!r.priced,
          mtok: r.mtok,
          p5: { plain: r.p5, html: "<span class=" + `"cpct" data-acct="" data-why="" data-n="" data-v="">${esc(r.p5)}</span>` },
          p7: { plain: r.p7, html: "<span class=" + `"cpct" data-acct="" data-why="" data-n="" data-v="">${esc(r.p7)}</span>` },
        });
        continue;
      }
      if (!r.bins) continue;
      const bs =
        a == null
          ? r.bins
          : r.bins.filter((bn) => {
              const d = ymd(bn[0]);
              return d >= a && d <= b;
            });
      if (!bs.length) continue;
      let usd = 0,
        priced = false,
        mtok = 0;
      const ms = [];
      for (const bn of bs) {
        usd += bn[1];
        if (bn[2]) priced = true;
        mtok += bn[3];
        for (const m of bn[4]) if (!ms.includes(m)) ms.push(m);
      }
      const nonadd = r.nonadd && cdSt.k !== "all",
        na = { plain: "–", html: "<span class=" + `"cpct" data-acct="" data-why="nonadd" data-n="" data-v="" title="${esc(T.conv_nonadd)}">–</span>` };
      rows.push({ p: r.p, proj: r.proj, name: r.name, models: ms, usd, priced, mtok, p5: nonadd ? na : convPctAgg(bs, 0, r.multi, r.seg), p7: nonadd ? na : convPctAgg(bs, 1, r.multi, r.seg) });
    }
    rows.sort((x, y) => (tok ? y.mtok - x.mtok || y.usd - x.usd : y.usd - x.usd || y.mtok - x.mtok));
    const totUsd = rows.reduce((s, r) => s + r.usd, 0),
      totMt = rows.reduce((s, r) => s + r.mtok, 0);
    flt.dataset.cd = cdSt.k;
    flt.dataset.tz = tz;
    flt.dataset.from = a || "";
    flt.dataset.to = b || "";
    for (const btn of flt.querySelectorAll("button[data-cd]")) btn.classList.toggle("on", btn.dataset.cd === cdSt.k);
    const fi = flt.querySelector(".cd-from"),
      ti = flt.querySelector(".cd-to");
    if (fi) {
      fi.value = a || dMin || "";
      fi.setAttribute("value", fi.value);
    }
    if (ti) {
      ti.value = b || dMax || "";
      ti.setAttribute("value", ti.value);
    }
    const rngTxt = a == null ? T.cd_all : a === b ? a : a + " → " + b,
      sh = flt.querySelector(".cd-shown");
    if (sh) {
      sh.dataset.n = String(rows.length);
      sh.dataset.usd = totUsd.toFixed(6);
      sh.dataset.mtok = totMt.toFixed(6);
      sh.textContent = fill(T.cd_shown, { rng: rngTxt, n: rows.length, tot: tok ? f2(totMt) + " MTok" : "$" + f2(totUsd) });
    }
    if (!barBox || !tblBox) return; // no conversation in this tab at all: its bars and table items hold their empty state
    if (!rows.length) {
      barBox.innerHTML = `<h3>${esc(tok ? T.h_conv_bars_tok : T.h_conv_bars)}</h3><p class="muted nochart">${esc(T.conv_empty)}</p>`;
    } else {
      const top = D.conv_top || 15,
        head = rows.slice(0, top),
        rest = rows.slice(top),
        items = [],
        W = 960,
        L = 320,
        RR = 300,
        rh = 24;
      for (const r of head) {
        const ut = tok ? f2(r.mtok) + " MTok" : r.priced ? "$" + f2(r.usd) : "–",
          lab = esc(`${ut} · 5h ${r.p5.plain} · 7d ${r.p7.plain}`),
          tip = fill(T.conv_bar_tip, { p: PNAME[r.p], lab: r.name, models: r.models.join(", "), usd: ut, p5: r.p5.plain, p7: r.p7.plain });
        items.push({
          name: convBarName(r.name, r.models),
          v: tok ? r.mtok : r.usd,
          cls: PCLS[r.p] || "mag",
          tip,
          lab,
          ics: [PMARK[r.p]],
          extra: `data-bar="conv" data-platform="${r.p}" data-usd="${r.usd.toFixed(6)}" data-mtok="${r.mtok.toFixed(6)}" data-priced="${r.priced ? 1 : 0}" data-models="${esc(r.models.join("|"))}" data-n="1"`,
        });
      }
      if (rest.length) {
        const rc = rest.reduce((s, r) => s + r.usd, 0),
          rm = rest.reduce((s, r) => s + r.mtok, 0),
          rtxt = tok ? f2(rm) + " MTok" : "$" + f2(rc);
        items.push({
          name: fill(T.conv_other, { n: rest.length }),
          v: tok ? rm : rc,
          cls: "s4",
          tip: fill(T.conv_other_tip, { n: rest.length, c: rtxt }),
          lab: esc(rtxt),
          ics: [],
          extra: `data-bar="other" data-platform="" data-usd="${rc.toFixed(6)}" data-mtok="${rm.toFixed(6)}" data-priced="1" data-models="" data-n="${rest.length}"`,
        });
      }
      const h = G.PAD_T + rh * items.length + G.PAD_B,
        xmax = niceMax(Math.max(...items.map((it) => it.v))),
        fmt = tok ? (xmax >= 4 ? (v) => v.toFixed(0) + " MTok" : (v) => f2(v) + " MTok") : xmax >= 4 ? (v) => "$" + v.toFixed(0) : (v) => "$" + f2(v),
        out = [];
      for (let i = 0; i < 5; i++) {
        const x = L + ((W - L - RR) * i) / 4;
        out.push(`<line class="grid" x1="${f1(x)}" x2="${f1(x)}" y1="${G.PAD_T}" y2="${h - G.PAD_B}"/><text class="ax" x="${f1(x)}" y="${h - G.PAD_B + 16}" text-anchor="middle">${fmt((xmax * i) / 4)}</text>`);
      }
      items.forEach((it, k) => {
        const y = G.PAD_T + rh * k,
          bw = (it.v / xmax) * (W - L - RR),
          short = it.name.length <= 46 ? it.name : it.name.slice(0, 45) + "…";
        out.push(
          svgIcs(it.ics, L - 8, y + rh / 2 - 7) +
            `<text class="lb" x="${L - 8 - 16 * it.ics.length}" y="${y + rh / 2 + 4}" text-anchor="end">${esc(short)}</text><rect class="${it.cls}" x="${L}" y="${y + 4}" width="${f1(Math.max(bw, 1))}" height="${rh - 8}" rx="2"/><text class="val" x="${f1(L + bw + 6)}" y="${y + rh / 2 + 4}">${it.lab}</text><rect class="hit" x="0" y="${y}" width="${W}" height="${rh}" data-tip="${esc(it.tip)}" ${it.extra}/>`,
        );
      });
      const plats = [...new Set(head.map((r) => r.p))],
        lg = '<div class="legend">' + plats.map((p) => `<span><i class="${PCLS[p] || "mag"}"></i>${icHtml([PMARK[p]])}${PNAME[p]}</span>`).join("") + (rest.length ? `<span><i class="s4"></i>${esc(T.leg_other_sess)}</span>` : "") + "</div>";
      barBox.innerHTML = `<h3>${esc(tok ? T.h_conv_bars_tok : T.h_conv_bars)}</h3><svg class="srv" viewBox="0 0 ${W} ${h}" role="img" aria-label="${esc(tok ? T.aria_conv_bars_tok : T.aria_conv_bars)}">${out.join("")}</svg>` + lg;
    }
    const sum = tblBox.querySelector("details>summary"),
      tb = tblBox.querySelector("tbody.conv-body");
    if (sum) sum.textContent = fill(T.conv_open, { n: rows.length });
    if (tb)
      tb.innerHTML = rows
        .map(
          (r) =>
            "<tr class=" +
            `"conv" data-platform="${r.p}" data-usd="${r.usd.toFixed(6)}" data-mtok="${r.mtok.toFixed(6)}" data-models="${esc(r.models.join("|"))}"><td>${r.models.map((m) => icHtml(mIcons(r.p, m)) + esc(m)).join(" ")}</td><td>${icHtml([PMARK[r.p]])}${PNAME[r.p]}</td><td>${esc(r.proj)}</td><td>${esc(r.name)}</td><td>${r.priced ? f2(r.usd) : "–"}</td><td>${f2(r.mtok)}</td><td>${r.p5.html}</td><td>${r.p7.html}</td></tr>`,
        )
        .join("");
  }
  // lazy per tab: a tab's slots render on its first show (a hidden chart has no width) and again after a range / zone / mode / size change; gen counts those changes, done[tab] = the gen it was drawn at
  const TABS = [...document.querySelectorAll(".tab-in")],
    K = "qtab",
    pane = (k) => [...document.querySelectorAll(".tabp")].find((e) => e.dataset.tab === k) || null,
    done = {};
  let gen = 0;
  const curTab = () => {
    const r = TABS.find((x) => x.checked);
    return r ? r.value : null;
  };
  function renderTab(k) {
    const P = pane(k) || document;
    charts = charts.filter((u) => {
      if (P.contains(u.root)) {
        u.destroy();
        return false;
      }
      return true;
    });
    for (const b of P.querySelectorAll("figure.slot")) {
      b.replaceChildren();
      delete b.dataset.stamp;
      const kd = b.dataset.kind;
      let r;
      if (kd === "line") r = quotaChart(b, b.dataset.acct, b.dataset.key);
      else if (kd === "hourly") r = hourlyChart(b, b.dataset.acct, b.dataset.key, hourlyMax(b.dataset.key, SRC(b)));
      else if (kd === "spend") r = spendChart(b, b.dataset.key);
      else {
        r = todChart(b);
        b.innerHTML = r[2];
      }
      b.dataset.n = r[0];
      b.dataset.trend = r[1];
      if (b.dataset.g) {
        const [x, y] = rng(b.dataset.g, SRC(b));
        b.dataset.a = x;
        b.dataset.b = y;
      }
    }
    for (const b of P.querySelectorAll(".mbox")) {
      b.replaceChildren();
      delete b.dataset.stamp;
      modelBars(b, b.dataset.win);
    }
    for (const c of P.querySelectorAll(".convroot")) renderConv(c);
    done[k] = gen;
    document.documentElement.dataset.tab = k || "";
    document.documentElement.dataset.rendered = Object.keys(done)
      .filter((x) => done[x] === gen)
      .join(",");
  }
  function renderAll() {
    gen++;
    document.documentElement.dataset.details = [...document.querySelectorAll("details")].filter((d) => d.open).length + "/" + document.querySelectorAll("details").length;
    for (const t of document.querySelectorAll("time[data-t]")) t.textContent = mdhm(+t.dataset.t);
    for (const r of document.querySelectorAll(".rng")) {
      const g = r.dataset.g,
        [a, b] = rng(g);
      for (const btn of r.querySelectorAll("button[data-r]")) btn.classList.toggle("on", btn.dataset.r === st[g].k);
      r.querySelector(".r-shown").textContent = fill(T.shown, { a: mdhm(a), b: mdhm(b) });
    }
    for (const btn of document.querySelectorAll(".tzpick button")) btn.classList.toggle("on", btn.dataset.tz === tz);
    renderTab(curTab());
  }
  {
    const rd = () => {
        try {
          return localStorage.getItem(K);
        } catch (e) {
          return null;
        }
      },
      v = H.has("tab") ? H.get("tab") : rd(),
      r = TABS.find((x) => x.value === v);
    if (r) r.checked = true;
  } // tab: #tab= wins, else the last choice, else the first
  for (const r of TABS)
    r.addEventListener("change", () => {
      try {
        localStorage.setItem(K, r.value);
      } catch (e) {}
      const h = new URLSearchParams(location.hash.slice(1));
      h.set("tab", r.value);
      try {
        history.replaceState(null, "", "#" + h.toString());
      } catch (e) {}
      if (done[r.value] !== gen) renderTab(r.value);
      else {
        document.documentElement.dataset.tab = r.value;
      }
    });
  const dl = (t) => {
    const x = new Date(t * 1000 - new Date(t * 1000).getTimezoneOffset() * 60000);
    return x.toISOString().slice(0, 16);
  };
  for (const r of document.querySelectorAll(".rng")) {
    const g = r.dataset.g,
      [a, b] = rng(g);
    r.querySelector(".r-from").value = dl(a);
    r.querySelector(".r-to").value = dl(b);
    r.addEventListener("click", (e) => {
      const k = e.target.dataset && e.target.dataset.r;
      if (!k) return;
      if (k === "custom") {
        const A = Date.parse(r.querySelector(".r-from").value) / 1000,
          B = Date.parse(r.querySelector(".r-to").value) / 1000;
        if (!(A < B)) return;
        st[g] = { k, a: A, b: B };
      } else st[g] = { k };
      renderAll();
    });
  }
  for (const cf of document.querySelectorAll(".cdpick"))
    cf.addEventListener("click", (e) => {
      const k = e.target.dataset && e.target.dataset.cd;
      if (!k) return;
      if (k === "custom") {
        const A = cf.querySelector(".cd-from").value,
          B = cf.querySelector(".cd-to").value;
        if (!A || !B || A > B) return;
        cdSt = { k, a: A, b: B };
      } else cdSt = { k };
      setCdHash();
      for (const c of document.querySelectorAll(".convroot")) if (c.contains(cf)) renderConv(c);
    }); // one date state for the page: switching tabs keeps it (the next tab renders with it)
  for (const btn of document.querySelectorAll(".tzpick button"))
    btn.addEventListener("click", () => {
      tz = btn.dataset.tz;
      renderAll();
    });
  let rt = 0;
  addEventListener("resize", () => {
    clearTimeout(rt);
    rt = setTimeout(renderAll, 150);
  });
  for (const r of document.querySelectorAll("#qm-est,#qm-usd")) r.addEventListener("change", renderAll); // a chart drawn while hidden has no width: redraw when its mode or section opens
  document.addEventListener(
    "toggle",
    (e) => {
      if (e.target.tagName === "DETAILS" && e.target.open) renderAll();
    },
    true,
  );
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", renderAll);
  document.addEventListener("mousemove", (e) => {
    if (e.target.closest && e.target.closest(".uplot")) return;
    const h = e.target.closest && e.target.closest("[data-tip]");
    if (!h) {
      tip.style.display = "none";
      return;
    }
    tip.textContent = h.dataset.tip;
    tip.style.display = "block";
    tip.style.left = Math.min(e.clientX + 12, innerWidth - tip.offsetWidth - 8) + "px";
    tip.style.top = e.clientY + 14 + "px";
  });
  document.addEventListener("mouseleave", () => {
    tip.style.display = "none";
  });
  renderAll();
  // #selftest: synthetic pointer 3 px off a chosen series at a chosen time -> the lead row of the tooltip must be that series (results in <pre id=selftest> for --dump-dom)
  if (H.has("selftest"))
    setTimeout(() => {
      const out = [],
        P = pane(curTab()) || document,
        box = P.querySelector('figure.slot[data-slot="quota-used7"]'),
        S = SRC(box),
        a = box.dataset.acct,
        L = S.line.used7,
        s = L.ser.find((z) => z.a === a),
        fab = L.fable.find((z) => z.a === a),
        [x0, x1] = rng("7d", S),
        cases = [];
      let tf = null;
      if (fab)
        for (let t = x0; t < D.now; t += 3600) {
          const v1 = stepAt(s.win, t),
            v2 = stepAt(fab.win, t);
          if (v1 != null && v2 != null && v1 - v2 > 20) {
            tf = t;
            break;
          }
        }
      if (tf != null) {
        cases.push([box, tf, stepAt(fab.win, tf), T.leg_fable7]);
        cases.push([box, tf, stepAt(s.win, tf), T.key_used]);
      }
      const f = fcOf(S, a, "7d");
      if (f && f.et != null) {
        const t = (f.t + f.et) / 2;
        cases.push([box, t, f.u + ((f.eu - f.u) * (t - f.t)) / (f.et - f.t), T.key_fc]);
      }
      const hb = [...P.querySelectorAll('figure.slot[data-slot="over-5h"]')].find((x) => x.dataset.acct === a && x.dataset.pool === box.dataset.pool),
        hu = hb && hb.uplot;
      if (hu) {
        const [X, pv, tv] = hu.data;
        let bi = -1,
          bg = -1;
        for (let i = 0; i < X.length; i++) {
          if (pv[i] == null) continue;
          const g = tv[i] == null ? 1e9 : Math.abs(pv[i] - tv[i]);
          if (g > bg) {
            bg = g;
            bi = i;
          }
        } // the point farthest from its trend: 3 px off it is nearest to the point
        if (bi >= 0) cases.push([hb, X[bi], pv[bi], T.key_hour]);
      }
      for (const [b, t, v, want] of cases) {
        const uu = b.uplot,
          r = uu.over.getBoundingClientRect();
        uu.over.dispatchEvent(new MouseEvent("mousemove", { clientX: r.left + uu.valToPos(t, "x"), clientY: r.top + uu.valToPos(v, "y") + 3, bubbles: true }));
        const lead = tip.querySelector(".r.pick"),
          txt = lead ? lead.textContent : "(none)";
        out.push((tip.style.display === "block" && txt.includes(want) ? "PASS" : "FAIL") + " want " + want + " at " + mdhm(t) + " v=" + f2(+v) + " -> lead row: " + txt);
      }
      const pre = el("pre", null, out.join("\n"));
      pre.id = "selftest";
      document.body.append(pre);
    }, 300);
})();
