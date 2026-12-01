# /// script
# requires-python = ">=3.11"
# dependencies = ["numpy"]
# ///
"""Checks a generated quota report: chart slots rendered by a headless browser, and server-side tables.

The page draws the charts from its embedded qdata.

Render: Chrome or Edge headless --dump-dom at RENDER_W px, once with the default ranges and once with #r5=all&r7=all. Quota, hourly and spend charts are uPlot (canvas): their checks read the data-stamp the page script writes after drawing; time of day stays SVG and reads its own width (data-w).
Default ranges (5h 24 h): 5h group (used5, hourly 5h $/%, hourly spend) spans max(first sample, now - 24 h)..now, 7d group (used7, hourly 7d $/%) max(first, now - 30 d)..now; the right edge = base + RESET_PAD x (base - left), base = latest of now, every forecast projection end and every account's reset in the group (check_ranges).
Forecast: every row of the forecast table re-derived from the log (base sample, rate, run-out, status, % at reset) by forecast_check, written apart from quota_report.forecast.
Forecast lines (check_fc_stamps): each used-% chart's stamped projection runs from the row's last sample to the row's end (run-out at 100 %, else % at reset), clipped to the range; end label (page tz), reset and run-out marks and y max (0-100) checked in the default, all and tz=utc views.
Checks: one step line per account and quota window in range (stamp wins); hourly points start at minute 00 (qdata); accounts, fit and machines tables.
Platforms: the chart, range, marks, axis and forecast checks run on each platform's own view (only()); tiles re-derived from the log (check_tiles); codex spend by model added up from the rollouts (check_pspend), fit samples recounted without intervals that hold an unpriced response (check_pfit); today, kinds, sessions, tasks and hourly stacks added up from the rollouts and the T3 turns (check_groups, check_hours; codex_truth, t3_truth); the unpriced-column verdict re-derived (check_unpriced), token-type samples recounted (check_ptok); a platform without a price says so and shows no $ (check_noprice); the availability table agrees with the sections (check_avail); marks beside text everywhere, nothing external (check_icons).
Layout: each block's data-scope / data-place (pooled = full width, no cols / mbars ancestor; acct = its account's column); every details open per its data-class (quota_report.DETAIL_OPEN); data tables in no details, history lists folded with their row count in the summary (table_check); visible charts measured > 0 px. Per-model bars: stamped names and values = the permodel table's cells (one bar per model with spend).
Controls: ctl-* rows, one group per row; each shows on the tabs where it changes something (All: the tab row alone; controls_check); no page-wide quota key. Marks: each quota-% and hourly chart's flag counts = the flagged intervals in its range (qdata), its legend lists exactly the marks it drew. Hourly axis: y max = nearest-rank HOURLY_YMAX_Q quantile of the drawn values x (1 + PCT_HEADROOM), nice-rounded (rule re-derived here); off-scale points and trend stretches counted; drawn dots readable (READ_IQR_SHARE). Hourly trend: each run's fit re-derived from qdata's points (check_trend_fit); drawn iff a trend value lies in view (trend_drawable).
Chart slots (quota_report.slot_div): expected set = quota charts + SLOT_IDS per account (+ spend charts in a report); drawn iff plotted(data-n); trend iff trended(data-trend) and the stamp carries a trend; an absent chart or trend carries its reason.
Real-log checks: no clock interval spans a reset or an account switch; machines table vs quota-remote/ host directories.
Estimates (quota-estimate mode): every cell re-derived from the fit-table weights and its data-spend (sum of spend x %/$, dash iff a term has no usable weight); sessions, accounts and models add up; mode toggle and header present.
Fable 7 d: the header multiplier and band re-derived from the displayed direct and Opus-remainder rows; the insufficiency marker vs data-n / data-min; data-n re-derived from the log's joined 7 d intervals; the used7 Fable paths end at each account's last fable7 (cap line at FABLE_CAP_PCT); the scoped_w cross-check counts re-derived from the log.
--selftest: synthetic interleaved two-account log in a temp dir: per-account series and intervals, one path per account, per-account "other client" flag, session -> account attribution, synthetic fit (+2 % on $0 flagged, +8 % outlier kept), remote import, low-data account page, batched fit/LOWESS solvers equal the per-problem loops, cache equal to cold (transcript fresh/append/shrink/rewrite/mtime/corrupt; fit and band memo; --no-cache rebuild); Fable 7 d (constructed weights exact, page checks pass, corrupted copies FAIL); worker task parse (line / legacy / none, context_usage child names) and the --by-task rollup (hand numbers).
Exit 1 on any FAIL, 2 on a usage error.

Language: the page's own html lang picks the string table (quota_report.set_lang); --selftest builds its pages in --lang (default <state>/options.json reply_language, else English).
Report file: one tab per Claude plan (an iframe srcdoc each); every tab's page gets every check below, the file around them its own (check_report_shell).
Reads: REPORT (default: newest <state>/reports/quota-*.html); <state>/usage-log.jsonl and <state>/quota-remote/ host directories (real-log checks); the browser (--browser PATH, default: first executable of BROWSERS, then BROWSER_NAMES on PATH). --selftest writes temp files only.
Default: read-only
"""
import argparse, base64, collections, contextlib, glob, html as htmllib, io, json, math, os, re, shutil, string, struct, subprocess, sys, tempfile, xml.etree.ElementTree as ET, zlib
from html.parser import HTMLParser
from datetime import datetime, timezone

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import _paths
import quota_lib as q
import quota_numeric as qn
import quota_report as qr
import quota_pool as qpool  # report data model (owner / pool / run)
import context_usage as cu  # its --state child names read quota_lib.task_of
import quota_fit as qf  # --by-task rollup (task_rows, mix_of)
import quota_parse_codex as qc  # codex platform selftest (check_codex)
import quota_parse as qp  # transcript title selftest (title_selftest)
import quota_codex_sample as qs
import quota_status as qst  # theoretical usage tick agreement (meter_tick_selftest)
import quota_series as qs_series  # flags per plan (plan_selftest)
from quota_pool import MIN_ACCT_INTERVALS, XCHK_TOL, usable, weight_ctx
from quota_report import EST_BAND_MAX, EST_FLOOR, FABLE_CAP_PCT, H, PAD_B, PAD_L, PAD_R, PAD_T, QUOTA_MIN_PTS, RATE_S, RESET_PAD, SLOT_IDS, TREND_MIN_PTS, WINDOW7_S, dual, flag_name, group_est, plotted, t, trended  # one source for the chart geometry, the chart rules and the estimate rule: a copy here would drift silently

BASE = H - PAD_B
QUOTA_USED = {k: v[0] for k, v in q.QUOTAS.items()}
BROWSERS = [r"C:\Program Files\Google\Chrome\Application\chrome.exe", r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe", r"C:\Program Files\Microsoft\Edge\Application\msedge.exe", "/usr/bin/chromium", "/usr/bin/google-chrome", "/opt/google/chrome/chrome", "/opt/microsoft/msedge/msedge", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"]
BROWSER_NAMES = ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "microsoft-edge", "msedge", "chrome"]  # PATH lookup, tried after BROWSERS
RENDER_W = 1280  # px window width for the DOM dump: the narrower of the two owner-named widths (1280 / 1920) -> the tighter layout
RENDER_BUDGET_MS = 8000  # virtual time for the page script; it renders synchronously on load, this only bounds a hang
OWNER_DEFAULT_S = {"5h": 24 * 3600, "7d": 30 * 86400}  # 5h charts + hourly spend show 24 h; 7d charts a month (written here from the request, not imported)
_BROWSER = {"path": None}
RENDER_ERRORS = []  # uncaught page-script errors and failed renders seen by render(); counted as failures by selftest() and main()


PROBE_PAGE = '<!doctype html><html><body><script>document.body.setAttribute("data-probe", "ran")</script></body></html>'


def _dump(exe, page, frag=""):
    """Page HTML (str) or file path -> (stdout DOM, CompletedProcess) of one headless --dump-dom at RENDER_W px with its own temp profile."""
    tmp = None
    if not os.path.isfile(page):
        fd, tmp = tempfile.mkstemp(suffix=".html")
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            fh.write(page)
        page = tmp
    try:
        url = "file:///" + os.path.abspath(page).replace("\\", "/") + (f"#{frag}" if frag else "")
        with tempfile.TemporaryDirectory() as prof:  # own profile: never touches the owner's browser state
            r = subprocess.run([exe, "--headless=new", "--disable-gpu", f"--user-data-dir={prof}", f"--window-size={RENDER_W},2000", f"--virtual-time-budget={RENDER_BUDGET_MS}", "--dump-dom", url],
                               capture_output=True, timeout=120)
        return r.stdout.decode("utf-8", errors="replace"), r
    finally:
        if tmp:
            os.remove(tmp)


def _why(r):
    """One line on a failed dump: exit code + last stderr line (Chrome names its reason there, e.g. 'No usable sandbox!')."""
    tail = [ln for ln in r.stderr.decode("utf-8", errors="replace").splitlines() if ln.strip()][-1:]
    return f"exit {r.returncode}{': ' + tail[0].strip() if tail else ''}"


def find_browser():
    """-> first candidate (BROWSERS, then BROWSER_NAMES on PATH) that runs PROBE_PAGE's script headless; '' + a line per failed candidate when none.
    Probe, not first-installed: an installed browser may not start (Ubuntu 24.04 AppArmor blocks the user-namespace sandbox of a Chromium without its own profile, e.g. the runner image's /usr/bin/chromium snapshot)."""
    found = [w for w in map(shutil.which, BROWSERS) if w]  # shutil.which: exists + executable
    if os.name != "nt":  # Windows: shutil.which searches the cwd first (a planted chrome.exe would run); BROWSERS covers its installs
        found += [w for w in map(shutil.which, BROWSER_NAMES) if w]
    tried = []
    for exe in dict.fromkeys(os.path.realpath(w) for w in found):  # chromium + chromium-browser symlinks -> one probe
        dom, r = _dump(exe, PROBE_PAGE)
        if 'data-probe="ran"' in dom:
            return exe
        tried.append(f"{exe}: {_why(r)}")
    _BROWSER["tried"] = tried
    return ""


def browser():
    """-> browser executable (--browser, else find_browser()); exits 2 when none: the slot checks cannot run without rendering."""
    if _BROWSER["path"] is None:
        _BROWSER["path"] = find_browser()
    if not _BROWSER["path"]:
        print("FAIL no working headless browser (--browser PATH, or Chrome/Edge in BROWSERS or on PATH): chart slots are drawn by the page script")
        for ln in _BROWSER.get("tried", []):
            print(f"  {ln}")
        sys.exit(2)
    return _BROWSER["path"]


def render(page, frag=""):
    """Page HTML (str) or file path -> DOM after the page script ran (headless --dump-dom at RENDER_W px). frag: URL hash, e.g. 'r5=all&r7=all'.
    No DOM (browser failed) -> FAIL line + RENDER_ERRORS entry: every slot check after it would only report absent charts."""
    dom, r = _dump(browser(), page, frag)
    if "</html>" not in dom:
        RENDER_ERRORS.append(f"no DOM from {_BROWSER['path']}: {_why(r)}")
        print(f"FAIL render: {RENDER_ERRORS[-1]}")
        return dom
    dom = re.sub(r"></(line|path|rect|circle)>", "/>", dom)  # the HTML serializer writes empty SVG elements as open+close: back to the page's own form
    err = re.search(r'id="jserror">([^<]*)', dom)  # the page script writes an uncaught error here; every slot after it is missing
    if err:
        RENDER_ERRORS.append(htmllib.unescape(err.group(1)))
        print(f"FAIL page script stopped: {htmllib.unescape(err.group(1))}")
    return dom


def svg_w(s):
    """Plot width of a rendered chart (the page script sizes each SVG to its card)."""
    m = re.search(r'data-w="(\d+)"', s)
    return int(m.group(1)) if m else 0


def check_spans(rows, tag="real log"):
    """Clock intervals of both quotas, per account (the log interleaves accounts): no sample of that account inside [t0 - tol, t1 + tol] belongs to another window (q.same_span). -> 1 on FAIL."""
    bad = 0
    for quota, (_, reset) in q.QUOTAS.items():
        by = q.intervals_by_acct(rows, {}, quota, clock=True)
        span = n = 0
        for ac, ivs in by.items():
            # some pair of boundary samples (each within tol of its HH:00) must enclose only samples of one span; a sample of the next window
            # at HH:00:30 is near t1 too, so the nearest-overall sample is not the one the library uses
            val = [r for r in rows if r.get(QUOTA_USED[quota]) is not None and r.get("acct") == ac]
            n += len(ivs)
            for t0, t1, *_ in ivs:
                A = [r for r in val if abs(r["t"] - t0) <= q.ALIGN_TOL_S]
                B = [r for r in val if abs(r["t"] - t1) <= q.ALIGN_TOL_S]
                span += not any(all(q.same_span(a, r, reset) for r in val if a["t"] <= r["t"] <= b["t"]) for a in A for b in B)
        bad += bool(span) or not n
        print(f"{'FAIL' if span or not n else 'PASS'} {tag} {quota}: {n} clock intervals over {len(by)} accounts, {span} span a reset")
    return int(bool(bad))


def check_now(svgs, tag):
    """Each time-axis chart: exactly one now marker, x inside the plot [PAD_L, W - PAD_R], pointer-events off via CSS class. -> 1 on FAIL."""
    bad = 0
    for i, s in enumerate(svgs):
        xs = [float(x) for x in re.findall(r'<g class="now" data-now="([\d.\-]+)"', s)]
        ok = len(xs) == 1 and PAD_L - 0.05 <= xs[0] <= svg_w(s) - PAD_R + 0.05
        bad += not ok
        print(f"{'PASS' if ok else 'FAIL'} {tag} chart {i}: now markers {xs}")
    return int(bool(bad))


TIME_TOL_S = 1.0  # stamped times are float seconds; the forecast row's own times are whole seconds
USED_TOL = 0.01  # % : a stamped value against the row's digits (rounded to 4 dp in the table)


def stamp_of(attrs):
    """data-stamp of a uPlot chart slot (JSON the page script writes after drawing); None for an SVG slot."""
    raw = attrs.get("data-stamp")
    return None if raw is None else json.loads(htmllib.unescape(raw))


def time_facts(s, now):
    """Facts every time chart shares: range ordered; y max = its top y tick; the now marker drawn iff now is inside the range. -> (ok, text)."""
    a, b = s["range"]
    inside = a <= now <= b
    now_ok = (s.get("now") is not None) == inside and (s.get("now") is None or abs(s["now"] - now) < TIME_TOL_S)
    yt_ok = abs(s["yt"] - s["ymax"]) <= 1e-9 * max(1.0, s["ymax"])
    return a < b and yt_ok and now_ok, f"y max {s['ymax']:g} vs top tick {s['yt']:g}, now {'inside' if inside else 'outside'} the range -> marker {now_ok}"


def check_hourly_stamps(items, now):
    """Hourly over-time charts [(tag, stamp, trend expected)]: expected -> a trend (>= 1 point), x-monotone, inside the range and 0..ymax; not expected -> no trend. Plus time_facts. -> 1 on FAIL."""
    bad = 0
    for tag, s, want in items:
        tr = s.get("trend")
        mono = tr is None or all(p[0] <= r[0] for p, r in zip(tr, tr[1:]))
        inside = tr is None or all(s["range"][0] <= p[0] <= s["range"][1] and 0 <= p[1] <= s["ymax"] for p in tr)
        ok_tr = (tr is not None and len(tr) >= 1 and mono and inside) if want else tr is None
        ok_t, txt = time_facts(s, now)
        ok = ok_tr and ok_t
        bad += not ok
        print(f"{'PASS' if ok else 'FAIL'} hourly chart {tag}: expected trend {want}, {0 if tr is None else len(tr)} trend points, x-monotone={mono}, inside={inside}; {txt}")
    return int(bool(bad))


def check_spend_stamps(items, now):
    """Spend charts [(slot, stamp)]: time_facts (y max = top tick, now marker). -> 1 on FAIL."""
    bad = 0
    for sid, s in items:
        ok, txt = time_facts(s, now)
        bad += not ok
        print(f"{'PASS' if ok else 'FAIL'} spend chart {sid}: {s['bars']} hours drawn, {s['gaps']} with an unknown share; {txt}")
    return int(bool(bad))


def check_tod_trend(items):
    """Time of day charts [(svg, trend expected)]: expected -> exactly one trend path + one band, inside the plot; wrap: if the curve reaches both x ends (00:00 and 24:00 = same instant)
    their y must match (closed across midnight); a curve with a gap must not touch only one end without the other being a gap start. Not expected -> no trend or band. -> 1 on FAIL."""
    bad = 0
    pts = lambda d: [tuple(map(float, p.split(","))) for p in re.findall(r"[\d.\-]+,[\d.\-]+", d)]
    for i, (s, want) in enumerate(items):
        lines = re.findall(r'<path class="trend" d="([^"]+)"', s)
        bands = re.findall(r'<path class="tband" d="([^"]+)"', s)
        allp = [p for d in lines + bands for p in pts(d)]
        W = svg_w(s)
        outside = sum(1 for x, y in allp if not (PAD_L - 0.05 <= x <= W - PAD_R + 0.05 and PAD_T - 0.05 <= y <= BASE + 0.05))
        wrap = "n/a"
        ok = (len(lines) == 1 and len(bands) == 1 and not outside) if want else not (lines or bands)
        if want and lines:
            lp = pts(lines[0])
            left = [p for p in lp if abs(p[0] - PAD_L) < 0.05]
            right = [p for p in lp if abs(p[0] - (W - PAD_R)) < 0.05]
            if left and right:
                wrap = f"closed (dy {abs(left[0][1] - right[-1][1]):.2f})"
                ok = ok and abs(left[0][1] - right[-1][1]) <= 0.15
            else:
                wrap = "open: no support at midnight (gap)"
        bad += not ok
        print(f"{'PASS' if ok else 'FAIL'} tod trend chart {i}: expected {want}, {len(lines)} trend, {len(bands)} band, outside-plot={outside}, wrap {wrap}")
    return int(bool(bad))


SLOT_RE = re.compile(r'<figure class="slot" ([^>]*)>(.*?)</figure>', re.S)


def slot_list(html):
    """-> [(attrs, inner HTML)] per chart slot (quota_report.slot_fig)."""
    return [(dict(re.findall(r'([\w-]+)="([^"]*)"', a)), body) for a, body in SLOT_RE.findall(html)]


PLAT_ROW = re.compile(r'<tr class="fc[^>]* data-platform="(\w+)"[^>]*>.*?</tr>', re.S)


def only(html, platform):
    """One platform's view of a page or DOM: chart slots and forecast rows of the others removed, so every chart and forecast check runs per platform unchanged."""
    html = SLOT_RE.sub(lambda m: m.group(0) if f'data-platform="{platform}"' in m.group(1) else "", html)
    return PLAT_ROW.sub(lambda m: m.group(0) if m.group(1) == platform else "", html)


def plain(page):
    """Page without its mark icons: cell text as the table checks read it (the marks have their own check, check_icons)."""
    return qr.ICON_RE.sub("", page)


def check_slots(slots, accts, now, qd, spend=("spend-usd", "spend-est"), slot_ids=SLOT_IDS):
    """Slots vs what the data says. Expected: quota slots per account + slot_ids per account in accts + the spend charts named in spend, each exactly once.
    Drawn iff plotted(data-n) (quota: data-n >= QUOTA_MIN_PTS); a drawn chart holds a uPlot root or an svg. Quota and spend slots need their stamp; a trend iff trended(data-trend) and a value in view (trend_drawable), else the legend names the shortfall.
    Absent chart: reason line. The quota forecast lines are checked by check_fc_stamps (needs the report's rows). -> 1 on FAIL."""
    want = {(f"quota-{v[0]}", ac) for v in q.QUOTAS.values() for ac in accts} | {(sid, ac) for ac in accts for sid in slot_ids}
    want |= {(sid, "") for sid in spend or ()}
    got = [(a.get("data-slot", ""), a.get("data-acct", "")) for a, _ in slots]
    missing, extra = sorted(want - set(got)), sorted(set(got) - want)
    bad = int(bool(missing or extra or len(got) != len(want)))
    print(f"{'FAIL' if bad else 'PASS'} chart slots: {len(got)} found, {len(want)} expected = {len(q.QUOTAS)} quota + {len(slot_ids)} per account x {len(accts)} accounts" + (f" + {len(spend)} spend" if spend else "")
          + (f"; missing {missing}, extra {extra}" if bad else ""))
    hourly, spends, tod, absent, notrend, wrong = [], [], [], 0, 0, 0
    for a, body in slots:
        sid, n, tr = a.get("data-slot", ""), int(a.get("data-n", 0)), int(a.get("data-trend", 0))
        quota, is_spend = sid.startswith("quota-"), sid.startswith("spend-")
        st = stamp_of(a)
        drawn = "<svg" in body or 'class="uplot' in body
        ok = ((n >= QUOTA_MIN_PTS) if quota else plotted(n)) == drawn
        if drawn:
            if quota or is_spend:
                ok = ok and st is not None  # uPlot charts: the stamp is what they drew
            if is_spend and st is not None:
                spends.append((sid, st))
            if sid.startswith("over-"):
                want_tr = trended(tr) and trend_drawable(qd.get("hourly", {}).get(a.get("data-g"), {}).get(a.get("data-acct")), st)
                ok = ok and want_tr == (st is not None and st.get("trend") is not None) and (want_tr or t("trend_none") in body)
                notrend += not want_tr
                hourly.append((f"{sid} {a.get('data-acct', '')}", st, want_tr))
            elif sid.startswith("tod-"):
                want_tr = trended(tr)
                ok = ok and want_tr == ('<path class="trend" d=' in body) and (want_tr or t("trend_none") in body)
                notrend += not want_tr
                tod.append((body, want_tr))
        else:
            absent += 1
            ok = ok and bool(re.search(r'<p class="muted nochart">[^<]+</p>', body))  # an absent chart says why
        if not ok:
            wrong += 1
            print(f"FAIL slot {sid} acct={a.get('data-acct', '')}: data-n {n}, drawn {drawn}, data-trend {tr}, stamp {st is not None}")
    print(f"{'FAIL' if wrong else 'PASS'} slot rules: {len(hourly) + len(tod) + len(spends)} time charts drawn, {absent} absent (reason shown), {notrend} drawn without trend (reason shown)")
    bad += wrong > 0
    bad += check_now([b for b, _ in tod], "time of day")
    bad += check_hourly_stamps(hourly, now)
    bad += check_spend_stamps(spends, now)
    bad += check_tod_trend(tod)
    return int(bool(bad))


def check_ranges(slots, rows, now, ends):
    """Default view: each grouped slot's drawn range (data-a / data-b, stamped by the page script) = left .. right: left = max(first sample of that quota, now - OWNER_DEFAULT_S[group]);
    right = base + RESET_PAD x (base - left), base = max(now, every projection end and every account's reset of the group, from fc_ends). -> 1 on FAIL."""
    bad, n = 0, 0
    for a, _ in slots:
        g = a.get("data-g")
        if not g:
            continue
        first = next(r["t"] for r in rows if r.get(QUOTA_USED[g]) is not None)
        left = max(first, now - OWNER_DEFAULT_S[g])
        grp = [e for (_, qq), e in ends.items() if qq == g]
        base = max([now] + [e["end"][0] for e in grp if e["end"]] + [e["reset"] for e in grp if e["reset"] is not None])  # every account's reset, short / full rows too
        want = (left, base + RESET_PAD * max(0, base - left))
        got = (float(a.get("data-a", "nan")), float(a.get("data-b", "nan")))
        n += 1
        if not all(abs(x - y) <= 1 for x, y in zip(got, want)):
            bad += 1
            print(f"FAIL range {a.get('data-slot')} {a.get('data-acct', '')}: {got} expected {want}")
    print(f"{'FAIL' if bad or not n else 'PASS'} default ranges: {n} grouped slots, 5h = {OWNER_DEFAULT_S['5h'] / 3600:g} h, 7d = {OWNER_DEFAULT_S['7d'] / 86400:g} d")
    return int(bool(bad) or not n)


def forecast_check(rows, acct, quota, rate_s):
    """Independent run-out forecast: the account's samples with this quota; the current window = the trailing run whose reset is within RESET_JITTER_S of the last one's;
    base = the newest window sample at or before last - rate_s, else the window's first; rate %/h = d used / d t; run-out = last t + (100 - used) / rate."""
    used, reset = q.QUOTAS[quota]
    s = [r for r in rows if r.get("acct") == acct and r.get(used) is not None]
    last = s[-1]
    k = len(s) - 1
    while k > 0 and (s[k - 1].get(reset) == last.get(reset) or (s[k - 1].get(reset) is not None and last.get(reset) is not None and abs(s[k - 1][reset] - last[reset]) <= q.RESET_JITTER_S)):
        k -= 1
    win = s[k:]
    older = [r for r in win if r["t"] <= last["t"] - rate_s]
    b = older[-1] if older else win[0]
    out = {"used": last[used], "t0": b["t"], "u0": b[used], "reset": last.get(reset), "rate": None, "out": None, "at_reset": None}
    if last[used] >= 100:
        return {**out, "status": "full"}
    if last["t"] - b["t"] < qpool.MIN_RATE_SPAN_S:
        return {**out, "status": "short"}
    rate_h = (last[used] - b[used]) / ((last["t"] - b["t"]) / 3600)
    out["rate"] = rate_h
    if rate_h <= 0:
        return {**out, "status": "idle", "at_reset": last[used]}
    out["out"] = last["t"] + (100 - last[used]) / rate_h * 3600
    if out["reset"] is not None and out["out"] >= out["reset"]:
        return {**out, "status": "lasts", "at_reset": min(100, last[used] + rate_h * (out["reset"] - last["t"]) / 3600)}
    return {**out, "status": "out"}


FC_ROW = re.compile(r'<tr class="fc[^"]*" data-status="(\w+)" ([^>]*)>')


def mini_page(rows, now, sers=None, frag="r5=all&r7=all", sus=None, sus_hr=None):
    """Selftest page + its qdata -> (rendered DOM, qdata). Quota slots of every account (+ every per-account slot when sers {(quota, acct): [(t0, $, du)]} is given), qdata built by the report's own builders. sus: flagged intervals per quota window (make_qdata sus_line); sus_hr: {(window, acct): {t0: kind}}."""
    accts = qr.accounts(rows)
    utc = timezone.utc
    hourly, tod = qr.chart_data(accts, sers or {}, sus_hr or {}, qr.page_tzs(utc), utc) if sers is not None else ({}, {})
    fcs = [f for ac in accts for qq in ("5h", "7d") for f in [qpool.forecast(rows, ac, qq, RATE_S[qq])] if f]
    data = qr.make_qdata(rows, now, rows[0]["t"], accts, [], hourly, tod, {}, {}, fcs, sus_line=sus)
    slots = [qr.slot_div(f"quota-{u}", ac, "line", g, u) for ac in accts for u, g in (("used5", "5h"), ("used7", "7d"))]
    if sers is not None:
        slots += [qr.slot_div(sid, ac, "hourly" if sid.startswith("over") else "tod", ("5h" if "5h" in sid else "7d") if sid.startswith("over") else "", "5h" if "5h" in sid else "7d") for ac in accts for sid in SLOT_IDS]
    body = "".join(f'<div class="card">{s}</div>' for s in slots)
    return render(qr.page_html(data, "selftest", "", "", body), frag), data


def mini_dom(rows, now, sers=None, frag="r5=all&r7=all"):
    """Selftest page: the quota slots of every account (+ every per-account slot when sers {(quota, acct): [(t0, $, du)]} is given), qdata built by the report's own builders, rendered like a real report."""
    return mini_page(rows, now, sers, frag)[0]


# --- default open state per class, controls, per-chart flags and legend marks, hourly y axis ---
READ_IQR_SHARE = 0.08  # rule of thumb: the middle half of the drawn hourly $/% dots spans >= 8 % of the axis (14 px of the 180 px plot); less reads as one flat line
MIN_READ_PTS = 10  # a quartile of fewer dots is noise: readability is judged only from this many drawn dots
MARK_KINDS = ("other", "outlier")  # flagged intervals drawn as shapes on the quota-% and hourly charts


def details_check(page, dom=None):
    """Default open state per <details> class (quota_report.DETAIL_OPEN): every element carries data-class and is open iff its class defaults open; rendered data-details "open/total" = static open count / total. -> (1 on FAIL, line)."""
    tags = re.findall(r"<details\b([^>]*)>", page)
    per, bad = {}, 0
    for attrs in tags:
        m = re.search(r'data-class="(\w+)"', attrs)
        cls, is_open = (m.group(1) if m else None), re.search(r"\bopen\b", attrs) is not None
        want = qr.DETAIL_OPEN.get(cls)
        bad += want is None or is_open != want
        o, n = per.get(cls, (0, 0))
        per[cls] = (o + is_open, n + 1)
    od = re.search(r'data-details="(\d+)/(\d+)"', dom or "")
    if dom is not None:
        bad += not (od is not None and od.group(1) == str(sum(o for o, _ in per.values())) and od.group(2) == str(len(tags)))
    txt = ", ".join(f"{c} {o} open of {n}" for c, (o, n) in sorted(per.items(), key=lambda kv: str(kv[0])))
    return int(bool(bad)), f"{'FAIL' if bad else 'PASS'} details by class: {txt or 'none'}; rendered {od.group(0) if od else 'none'}"


class _Tree(HTMLParser):
    """Nesting of a page: each <details> (id, data-class, open, summary text); each <table> (data-class, tbody rows, innermost details id, classes of every enclosing details)."""

    def __init__(self):
        super().__init__()
        self.stack, self.dets, self.tabs, self.cur, self.in_tbody, self.in_sum = [], [], [], [], False, False

    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        if tag == "details":
            d = {"id": len(self.dets), "cls": a.get("data-class"), "open": "open" in a, "summary": ""}
            self.dets.append(d)
            self.stack.append(d)
        elif tag == "summary":
            self.in_sum = bool(self.stack)
        elif tag == "table":
            tb = {"cls": a.get("data-class"), "rows": 0, "inside": self.stack[-1]["id"] if self.stack else None, "nest": [d["cls"] for d in self.stack]}
            self.tabs.append(tb)
            self.cur.append(tb)
        elif tag == "tbody":
            self.in_tbody = True
        elif tag == "tr" and self.in_tbody and self.cur:
            self.cur[-1]["rows"] += 1

    def handle_endtag(self, tag):
        if tag == "details" and self.stack:
            self.stack.pop()
        elif tag == "summary":
            self.in_sum = False
        elif tag == "table" and self.cur:
            self.cur.pop()
        elif tag == "tbody":
            self.in_tbody = False

    def handle_data(self, data):
        if self.in_sum:
            self.stack[-1]["summary"] += data


def table_check(page):
    """Table kinds (quota_report.table kind = data-class): every <table> is "data" or "history"; a data table sits in no <details>; a history table sits in a folded "history" list whose summary carries the table's row count. -> 1 on FAIL."""
    tr = _Tree()
    tr.feed(page)
    tr.close()
    bad = []
    for tb in tr.tabs:
        if tb["cls"] not in ("data", "history"):
            bad.append(f"table data-class {tb['cls']!r} unclassified")
        elif tb["cls"] == "data" and tb["nest"]:
            bad.append(f"data table inside details {tb['nest']}")
        elif tb["cls"] == "history" and "history" not in tb["nest"]:
            bad.append("history table outside a history list")
    for d in tr.dets:
        if d["cls"] != "history":
            continue
        rows = sum(tb["rows"] for tb in tr.tabs if tb["inside"] == d["id"] and tb["cls"] == "history")
        if str(rows) not in re.findall(r"\d+", d["summary"]):
            bad.append(f"history summary {d['summary']!r} lacks its row count {rows}")
    for b in bad[:5]:
        print("FAIL table kinds: " + b)
    n_data, n_hist = sum(tb["cls"] == "data" for tb in tr.tabs), sum(tb["cls"] == "history" for tb in tr.tabs)
    print(f"{'FAIL' if bad else 'PASS'} table kinds: {n_data} data tables (none inside details), {n_hist} history tables in {sum(d['cls'] == 'history' for d in tr.dets)} folded lists, row counts in their summaries")
    return int(bool(bad))


CTL_ROW = re.compile(r'<div class="ctl-row[^"]*" id="(ctl-\w+)"(?: data-pv="([^"]*)")?>')  # quota_report.build controls: ctl-pv, ctl-mode, ctl-range5, ctl-range7


def tab_body(page, tab):
    """Static HTML a tab shows: the sections naming it, minus each <div class="pv"> block that names another tab (a pv block runs to the next pv block or the section end, as in tab_expected)."""
    out = []
    for pv, body in re.findall(r'<section data-pv="([^"]*)">(.*?)</section>', page, re.S):
        if tab not in pv.split():
            continue
        for part in re.split(r'(?=<div class="pv" data-pv=")', body):
            m = re.match(r'<div class="pv" data-pv="([^"]*)">', part)
            if not m or tab in m.group(1).split():
                out.append(part)
    return "".join(out)


def controls_check(page):
    """Controls: ctl-pv = the platform tabs; ctl-mode (display + time zone), ctl-range5, ctl-range7 name the tabs where they change something: a chart (class slot) or a q-usd / q-est cell.
    All has no chart and no such cell, so it shows the tab row alone (its sections are checked here, not assumed). One group per row; no page-wide quota key. -> 1 on FAIL."""
    i = page.find('<div class="controls">')
    j = page.find("<section", i) if i >= 0 else -1
    rows = CTL_ROW.findall(page[i:j]) if i >= 0 and j > i else []
    body_all = tab_body(page, "all")
    charts, cells = 'class="slot"' in body_all, re.search(r'class="q-(?:usd|est)"', body_all) is not None
    scope = {q.DEFAULT_PLATFORM, *q.PLATFORMS, *q.WINDOW_PLATFORMS} - {"all"}
    want = [("ctl-pv", None), ("ctl-mode", scope | ({"all"} if charts or cells else set())), ("ctl-range5", scope | ({"all"} if charts else set())), ("ctl-range7", scope | ({"all"} if charts else set()))]
    got = [(cid, set(pv.split()) if pv else None) for cid, pv in rows]
    key = '<div class="key">' in page
    ok = got == want and not key
    shown = "; ".join(f"{cid} {'all tabs' if s is None else sorted(s)}" for cid, s in got)
    print(f"{'PASS' if ok else 'FAIL'} controls: {shown}; All has charts {charts}, display / time-zone cells {cells}; page-wide key present {key}")
    return int(not ok)


def legend_marks(body):
    """data-marks of a chart's own legend (None when the chart has none)."""
    m = re.search(r'<div class="legend" data-marks="([^"]*)"', body)
    return m.group(1).split() if m else None


def check_marks(dom, qd, tag=""):
    """Quota-% and hourly charts: drawn flag counts (stamp flags, by kind) = the flagged intervals of the chart's account in its stamped range, from qdata (quota: interval end t1; hourly: hour midpoint). The chart's legend lists exactly its stamped marks, and an outlier / other-client mark exactly when that kind is drawn. -> 1 on FAIL."""
    bad = 0
    for a, body in slot_list(dom):
        sid, acct, st = a.get("data-slot", ""), a.get("data-acct", ""), stamp_of(a)
        if st is None or not sid.startswith(("quota-", "over-")):
            continue
        x0, x1 = st["range"]
        want = {k: 0 for k in MARK_KINDS}
        if sid.startswith("quota-"):
            for z in qd.get("line", {}).get(sid[len("quota-"):], {}).get("flags", []):
                if z[3] == acct and x0 <= z[0] <= x1:
                    want[z[2]] += 1
        else:
            d = qd["hourly"][a["data-g"]][acct]
            for p in d["pts"]:
                if p[6] and x0 <= p[0] + d["window"] / 2 <= x1:
                    want[p[6]] += 1
        got = {k: st.get("flags", {}).get(k, 0) for k in MARK_KINDS}
        marks = legend_marks(body)
        ok_legend = marks is not None and sorted(set(marks)) == sorted(set(st.get("marks", []))) and all((k in marks) == (want[k] > 0) for k in MARK_KINDS)
        ok = got == want and ok_legend
        bad += not ok
        print(f"{'PASS' if ok else 'FAIL'} marks {sid} [{acct}]: drawn other {got['other']} / outlier {got['outlier']}, qdata in range {want['other']} / {want['outlier']}; legend {' '.join(marks) if marks is not None else 'none'}")
    return int(bool(bad))


def nice_up(v):
    """Independent rule: the smallest 1, 2, 2.5 or 5 times a power of ten >= v (v <= 0 -> 1)."""
    if v <= 0:
        return 1.0
    return min(c for c in (m * 10.0 ** e for e in range(-4, 7) for m in (1, 2, 2.5, 5)) if c >= v)


def axis_expected(vals, quantile, headroom):
    """Row axis: the nearest-rank quantile (the ceil(q n)-th smallest of n values) x (1 + headroom), nice-rounded."""
    v = sorted(vals)
    return nice_up(v[min(len(v), max(1, math.ceil(quantile * len(v)))) - 1] * (1 + headroom))


def off_points(pts, x0, x1, window, ymax):
    """Drawn hourly dots in range whose value sits above the axis."""
    return sum(1 for p in pts if p[3] is not None and x0 <= p[0] + window / 2 <= x1 and p[3] > ymax)


def trend_stretches(clamped, ymax):
    """Stamped trend values (clamped to the axis): stretches sitting on the top edge (selftest rule; check_hourly_axis re-derives from qdata)."""
    top = [abs(v - ymax) <= 1e-9 * max(1.0, ymax) for v in clamped]
    return sum(1 for i, on in enumerate(top) if on and (i == 0 or not top[i - 1]))


def trend_at(runs, t):
    """Re-derived fit value at t: linear interpolation on the first run whose grid covers t; None across a gap (a null fit value)."""
    for grid, fit in runs:
        if t < grid[0] or t > grid[-1]:
            continue
        for j in range(1, len(grid)):
            if t <= grid[j]:
                if fit[j - 1] is None or fit[j] is None:
                    return None
                return fit[j - 1] + (fit[j] - fit[j - 1]) * (t - grid[j - 1]) / (grid[j] - grid[j - 1])
    return None


def trend_stretch_count(d, x0, x1, ymax):
    """Off-scale trend stretches as the page draws them: raw fit values above the axis over the chart's x values (hour midpoints in range + every fit grid point, in time order). A gap (no fit value) ends a stretch; each stretch that starts in range counts once."""
    runs = [(r[1], r[2]) for r in d["runs"] if r[2]]
    w = d["window"]
    xs = {p[0] + w / 2 for p in d["pts"] if p[3] is not None and x0 <= p[0] + w / 2 <= x1}
    for grid, _ in runs:
        xs.update(g for g in grid if x0 <= g <= x1)
    n, prev = 0, False
    for t in sorted(xs):
        v = trend_at(runs, t)
        on = v is not None and v > ymax
        n += on and not prev
        prev = on
    return n


def iqr_share(vals, ymax):
    """Middle half of the drawn values (clamped to the axis) as a share of the axis: nearest-rank q75 - q25."""
    v = sorted(min(x, ymax) for x in vals)
    at = lambda p: v[min(len(v), max(1, math.ceil(p * len(v)))) - 1]
    return (at(0.75) - at(0.25)) / ymax


def check_hourly_axis(dom, qd, tag=""):
    """Hourly $/% charts: the row's y max (both accounts share it) re-derived from qdata = nice(nearest-rank HOURLY_YMAX_Q of the in-range drawn values, points + trend, x (1 + PCT_HEADROOM)); stamped off-scale dots and trend stretches re-derived; the drawn dots are readable (IQR share >= READ_IQR_SHARE where >= MIN_READ_PTS dots). -> 1 on FAIL."""
    rules = qd["rules"]
    bad = 0
    for a, body in slot_list(dom):
        sid, acct, st = a.get("data-slot", ""), a.get("data-acct", ""), stamp_of(a)
        if st is None or not sid.startswith("over-"):
            continue
        g = a["data-g"]
        x0, x1 = st["range"]
        vals = []
        for ac in qd["accts"]:
            d = qd["hourly"][g][ac]
            vals += [p[3] for p in d["pts"] if p[3] is not None and x0 <= p[0] + d["window"] / 2 <= x1]
            vals += [v for r in d["runs"] if r[2] for x, v in zip(r[1], r[2]) if v is not None and x0 <= x <= x1]
        want = axis_expected(vals, rules["HOURLY_YMAX_Q"], rules["PCT_HEADROOM"]) if vals else 1.0
        d = qd["hourly"][g][acct]
        off_p = off_points(d["pts"], x0, x1, d["window"], st["ymax"])
        off_t = trend_stretch_count(d, x0, x1, st["ymax"]) if st.get("trend") is not None else 0  # no trend drawn -> no off-scale stretch
        ok_y = abs(st["ymax"] - want) <= 1e-9 * max(1.0, want)
        ok_off = st["off"]["pts"] == off_p and st["off"]["trend"] == off_t
        dots = [p[3] for p in d["pts"] if p[3] is not None and not p[6] and x0 <= p[0] + d["window"] / 2 <= x1]
        if len(dots) >= MIN_READ_PTS:
            share = iqr_share(dots, st["ymax"])
            ok_r, rd = share >= READ_IQR_SHARE, f"dot IQR {share:.2f} of the axis (min {READ_IQR_SHARE})"
        else:
            ok_r, rd = True, f"readability not judged ({len(dots)} dots < {MIN_READ_PTS})"
        ok = ok_y and ok_off and ok_r
        bad += not ok
        print(f"{'PASS' if ok else 'FAIL'} hourly axis {sid} [{acct}]: y max {st['ymax']:g} vs {want:g} (q{rules['HOURLY_YMAX_Q']:g} of {len(vals)} drawn values); off-scale dots {st['off']['pts']} vs {off_p}, trend stretches {st['off']['trend']} vs {off_t}; {rd}")
    return int(bool(bad))


def trend_drawable(d, st):
    """Hourly trend drawn iff a trend value lies in the chart's range (page rule hasTr): trend_at over the x values of trend_stretch_count. d = qdata hourly entry, st = the chart's stamp."""
    if d is None or st is None:
        return False
    x0, x1 = st["range"]
    runs = [(r[1], r[2]) for r in d["runs"] if r[2]]
    w = d["window"]
    xs = {p[0] + w / 2 for p in d["pts"] if p[3] is not None and x0 <= p[0] + w / 2 <= x1}
    for grid, _ in runs:
        xs.update(g for g in grid if x0 <= g <= x1)
    return any(trend_at(runs, x) is not None for x in xs)


def rederive_trend(pts, grid, window):
    """Independent re-derivation of the hourly trend (no quota_numeric code): per grid node, sum k s / sum k du over the unflagged hours (pts = qdata
    [t0, $, du, ..., kind], centre t0 + window / 2), tricube k at |centre - g| / TREND_SPAN_S; None where sum k du < the floor."""
    h = window / 2
    out = []
    for g in grid:
        num = den = 0.0
        for p in pts:
            d = abs(p[0] + h - g) / qn.TREND_SPAN_S
            if d < 1 and not p[6]:
                k = (1 - d ** 3) ** 3
                num += k * p[1]
                den += k * p[2]
        out.append(num / den if den >= qn.RATIO_MIN_DPCT else None)
    return out


def check_trend_fit(qd, tag="real log"):
    """Every drawn hourly trend value vs rederive_trend: None where expected None; else within 1e-4 + 2e-4 x value (spend is stored at 4 dp). -> 1 on FAIL."""
    bad = n = 0
    for g, per in qd.get("hourly", {}).items():
        for ac, d in per.items():
            for r in d["runs"]:
                if not r[2]:
                    continue
                for got, exp in zip(r[2], rederive_trend(d["pts"], r[1], d["window"])):
                    n += 1
                    same = (got is None) == (exp is None) and (got is None or abs(got - exp) <= 1e-4 + 2e-4 * abs(exp))
                    bad += not same
    print(f"{'FAIL' if bad else 'PASS'} {tag} hourly trend re-derived from qdata: {n} grid values, {bad} differ (kernel sums, floor {qn.RATIO_MIN_DPCT:g} %)")
    return int(bool(bad))


def trend_ratio_selftest():
    """Hourly trend on a hand-derived case; expected values are derived here by hand, never from the code under test.
    Hours t = 0, 3600, 7200 s, spend 10 each, du = 1, 0, 0. Tricube k = (1 - d^3)^3, d = |dt| / 10800 s: k(0) = 1, k(1 h) = (26/27)^3 = 17576/19683, k(2 h) = (19/27)^3 = 6859/19683.
    Node 0: sum k s = 10 (19683 + 17576 + 6859) / 19683 = 441180/19683; sum k du = 1 = the floor (inclusive) -> fit 441180/19683 = 22.4143.
    Node 3600: sum k du = 17576/19683 = 0.893 < 1 -> no value. Without the floor: 548350/17576 = 31.2, the spike the floor removes. Node 7200: sum k du = 6859/19683 = 0.348 -> no value.
    Hours (10, 2) at 0, 1 h, 2 h: every resample gives sum k s / sum k du = 10/2 = 5 -> fit = lo = hi = 5 at nodes 0 and 3600.
    A flagged spike hour (500, du 1, at 3 h) changes no run. No step at all (du = 0): no value, trend not drawn; a moved fit value (+0.5) fails the re-derivation."""
    fit, _, _ = qn.ratio_band([0.0, 3600.0, 7200.0], [10.0] * 3, [1.0, 0.0, 0.0], [0.0, 3600.0, 7200.0])
    ok1 = abs(fit[0] - 441180 / 19683) < 1e-9 and fit[1] is None and fit[2] is None
    f2, l2, h2 = qn.ratio_band([0.0, 3600.0, 7200.0], [10.0] * 3, [2.0] * 3, [0.0, 3600.0])
    ok2 = all(abs(v - 5.0) < 1e-9 for v in (*f2, *l2, *h2))
    base = [(0, 10.0, 1), (3600, 10.0, 0), (7200, 10.0, 0)]
    d_a = qr.hourly_data(base, 3600)
    d_b = qr.hourly_data(base + [(10800, 500.0, 1)], 3600, {10800: "outlier"})
    ok3 = d_a["runs"] == d_b["runs"] and len(d_a["runs"]) == 1
    flat = qr.hourly_data([(0, 10.0, 0), (3600, 10.0, 0), (7200, 10.0, 0)], 3600)
    st = {"range": [-1e9, 1e9]}
    d_c = qr.hourly_data([(0, 10.0, 1), (3600, 10.0, 1), (7200, 10.0, 1)], 3600)  # every hour one step: values at all nodes
    ok4 = not trend_drawable(flat, st) and trend_drawable(d_c, st)
    clean = check_trend_fit({"hourly": {"5h": {"A": d_a}}}, "selftest") == 0
    moved = json.loads(json.dumps({"hourly": {"5h": {"A": d_a}}}))
    moved["hourly"]["5h"]["A"]["runs"][0][2][0] += 0.5
    caught = broken(check_trend_fit, moved, "selftest moved") == 1
    ok = ok1 and ok2 and ok3 and ok4 and clean and caught
    print(f"{'PASS' if ok else 'FAIL'} hourly trend selftest: node 0 = {fit[0]} (441180/19683), nodes 3600 and 7200 no value {fit[1] is None and fit[2] is None}, identical hours give 5 {ok2}, "
          f"flagged spike changes no run {ok3}, no step not drawn and a value drawn {ok4}, re-derivation clean {clean}, moved value caught {caught}")
    return int(not ok)


def corrupt_stamp(dom, slot, acct, fn):
    """Copy of a rendered DOM with one chart's data-stamp passed through fn (selftest corruption)."""
    m = re.search(r'<figure class="slot" data-slot="%s" data-acct="%s"[^>]*>' % (re.escape(slot), re.escape(acct)), dom)
    raw = m and re.search(r'data-stamp="([^"]*)"', m.group(0))
    if not raw:  # nothing to corrupt -> the caller's "corrupted copy caught" verdict FAILs on the unchanged DOM
        print(f"FAIL corrupt_stamp: no stamped {slot} chart of {acct} in the rendered DOM ({len(dom)} chars; an empty DOM = the render FAIL above)")
        return dom
    tag = m.group(0)
    new = tag.replace(raw.group(0), 'data-stamp="%s"' % htmllib.escape(json.dumps(fn(json.loads(htmllib.unescape(raw.group(1)))), separators=(",", ":")), quote=True))
    return dom.replace(tag, new, 1)


def axis_selftest():
    """Rule cases derived by hand, not from the code under test: 1..100 -> nearest-rank q95 = 95 -> 95 x 1.1 = 104.5 -> nice 200. A 5000 spike in the top 5 % leaves 200; the old max rule gives nice(5500) = 10000 (the regression). Off-scale dots, trend stretches and IQR share on the same numbers: 1 dot above 200 (300, not 150); [10, 200, 200, 10, 200] has 2 stretches; IQR (75 - 25) / 200 = 0.25."""
    vals = [float(i) for i in range(1, 101)]
    checks = {
        "q95 axis = 200": axis_expected(vals, 0.95, 0.1) == 200.0,
        "spike does not set the axis": axis_expected(vals[:-1] + [5000.0], 0.95, 0.1) == 200.0,
        "max rule would give 10000": nice_up(max(vals[:-1] + [5000.0]) * 1.1) == 10000.0,
        "wrong stamp (250) is a mismatch": axis_expected(vals, 0.95, 0.1) != 250.0,
        "off-scale dots": off_points([[0, 1.0, 1, 300.0, None, None, ""], [0, 1.0, 1, 150.0, None, None, ""]], 0, 1, 0, 200.0) == 1,
        "trend stretches": trend_stretches([10.0, 200.0, 200.0, 10.0, 200.0], 200.0) == 2,
        "gap ends a stretch (fit 300, 260, gap, 260, 300 at grid 0..4)": trend_stretch_count({"window": 0, "pts": [], "runs": [[5, [0.0, 1.0, 2.0, 3.0, 4.0], [300.0, 260.0, None, 260.0, 300.0], None, None]]}, 0.0, 4.0, 200.0) == 2,
        "iqr share 0.25": abs(iqr_share(vals, 200.0) - 0.25) < 1e-12,
    }
    bad = [k for k, v in checks.items() if not v]
    print(f"{'PASS' if not bad else 'FAIL'} hourly axis rule: {len(checks) - len(bad)}/{len(checks)} hand-derived cases{'' if not bad else ', failed ' + ', '.join(bad)}")
    return int(bool(bad))


def controls_selftest():
    """Control rows: one group per row; each names the tabs where it changes something (All: the tab row alone). Each FAILs when broken: 5 h and 7 d in one row, a page-wide key, no tab row, a range shown on All, an All chart-free section with a q-est cell but no display row on All."""
    sc = "claude codex antigravity"
    rows = (f'<div class="ctl-row pvpick" id="ctl-pv"><span>p</span></div><div class="ctl-row" id="ctl-mode" data-pv="{sc}"><div class="qmode">m</div><div class="tzpick">z</div></div>'
            f'<div class="ctl-row" id="ctl-range5" data-pv="{sc}"><div class="rng" data-g="5h">r</div></div><div class="ctl-row" id="ctl-range7" data-pv="{sc}"><div class="rng" data-g="7d">r</div></div>')
    all_sec = '<section data-pv="all"><h2 id="sec-today-all">x</h2></section>'
    fc_sec = '<section data-pv="all claude"><h2 id="sec-forecast">x</h2><div class="pv" data-pv="claude"><span class="q-est">x</span></div></section>'  # a claude-only cell inside an All section is not on All
    good = f'<div class="controls">{rows}</div>{fc_sec}{all_sec}<section data-pv="claude"><h2 id="sec-quota">x</h2></section>'
    same_row = good.replace(f'<div class="ctl-row" id="ctl-range5" data-pv="{sc}"><div class="rng" data-g="5h">r</div></div><div class="ctl-row" id="ctl-range7" data-pv="{sc}"><div class="rng" data-g="7d">r</div></div>',
                            f'<div class="ctl-row" id="ctl-range5" data-pv="{sc}"><div class="rng" data-g="5h">r</div><div class="rng" data-g="7d">r</div></div>')
    keyed = good.replace("<section", '<div class="key">k</div><section', 1)
    no_tabs = good.replace('<div class="ctl-row pvpick" id="ctl-pv"><span>p</span></div>', "")
    range_on_all = good.replace(f'id="ctl-range5" data-pv="{sc}"', f'id="ctl-range5" data-pv="{sc} all"')
    mode_hidden = good.replace(all_sec, '<section data-pv="all"><h2 id="sec-today-all">x</h2><span class="q-est">x</span></section>')
    ok = controls_check(good) == 0 and broken(controls_check, same_row) == 1 and broken(controls_check, keyed) == 1 and broken(controls_check, no_tabs) == 1 and broken(controls_check, range_on_all) == 1 and broken(controls_check, mode_hidden) == 1
    print(f"{'PASS' if ok else 'FAIL'} controls selftest: correct rows pass; 5 h and 7 d in one row, a page-wide key, no tab row, a range shown on All, and a display cell on All with its row hidden each FAIL")
    return int(not ok)


def marks_selftest(rows):
    """Flags on a synthetic page: quota-used5 A one outlier, used5 B one other client, used7 A one other client; hourly 5 h A one outlier hour. check_marks and check_hourly_axis PASS on the report's own stamps; one flag too few, a dropped legend mark and a wrong axis each FAIL. Expected counts come from the construction."""
    base, now = 1794682800, 1794682800 + 13 * 3600
    A = [(base + 3600 * k, 2.0, 1 + k % 3) for k in range(12)]
    B5, B7 = [(base + 3600 * 5, 3.7, 3)], [(base + 3600 * k, 3.5, 0) for k in range(3)]
    sers = {("5h", SYN_A): A, ("7d", SYN_A): A, ("5h", SYN_B): B5, ("7d", SYN_B): B7}
    info_r = {"rule": "resid", "du": 6, "pred": 2.0, "sigma": 1.0}
    info_b = {"rule": "bound", "du": 8, "pred": 0.8, "hi": 1.0, "upper": 3.0}
    sus = {"used5": [(base + 3600 * 2, base + 3600 * 3, "outlier", info_r, SYN_A), (base + 3600 * 4, base + 3600 * 5, "other", info_b, SYN_B)],
           "used7": [(base + 3600 * 1, base + 3600 * 2, "other", info_b, SYN_A)]}
    dom, qd = mini_page(rows, now, sers, "r5=all&r7=all", sus=sus, sus_hr={("5h", SYN_A): {base + 3600 * 5: "outlier"}})
    ok0 = check_marks(dom, qd) == 0 and check_hourly_axis(dom, qd) == 0
    c_few = broken(check_marks, corrupt_stamp(dom, "quota-used5", SYN_A, lambda st: {**st, "flags": {"other": 0, "outlier": 0}}), qd)
    c_leg = broken(check_marks, corrupt_stamp(dom, "quota-used7", SYN_A, lambda st: {**st, "marks": [m for m in st["marks"] if m != "other"]}), qd)
    c_axis = broken(check_hourly_axis, corrupt_stamp(dom, "over-5h", SYN_A, lambda st: {**st, "ymax": st["ymax"] * 10, "yt": st["yt"] * 10}), qd)
    ok = ok0 and c_few == 1 and c_leg == 1 and c_axis == 1
    print(f"{'PASS' if ok else 'FAIL'} marks selftest: real stamps pass {ok0}; one flag too few caught {c_few == 1}, dropped legend mark caught {c_leg == 1}, wrong axis caught {c_axis == 1}")
    return int(not ok)


def check_forecast(page, rows, rates=RATE_S):
    """Forecast rows vs forecast_check on the log: status, base, rate (data-* carry 4 dp), run-out and % at reset (1 s / 0.01 % for rounding). Every account x quota with samples has a row. -> 1 on FAIL."""
    got = {}
    for st, attrs in FC_ROW.findall(page):
        d = dict(re.findall(r'data-([\w_]+)="([^"]*)"', attrs))
        got[d["acct"], d["quota"]] = (st, d)
    bad = 0
    want_keys = {(ac, qq) for ac in dict.fromkeys(r.get("acct") for r in rows) for qq in q.QUOTAS if any(r.get("acct") == ac and r.get(q.QUOTAS[qq][0]) is not None for r in rows)}
    if set(got) != want_keys:
        bad += 1
        print(f"FAIL forecast rows: {sorted(got)} expected {sorted(want_keys)}")
    for (ac, qq), (st, d) in got.items():
        w = forecast_check(rows, ac, qq, rates[qq])
        num = lambda k: None if d.get(k, "") == "" else float(d[k])
        close = lambda x, y, tol: (x is None) == (y is None) and (x is None or abs(x - y) <= tol)
        ok = (st == w["status"] and close(num("used"), w["used"], 1e-9) and close(num("t0"), w["t0"], 1e-6) and close(num("rate"), w["rate"], 1e-3)
              and close(num("out"), w["out"], 1.0) and close(num("at_reset"), w["at_reset"], 0.01))
        bad += not ok
        print(f"{'PASS' if ok else 'FAIL'} forecast {ac} {qq}: {st} (expect {w['status']}), rate {d.get('rate')} %/h (expect {None if w['rate'] is None else round(w['rate'], 4)}), "
              f"run-out {d.get('out') or '-'} (expect {'-' if w['out'] is None else round(w['out'])}), at reset {d.get('at_reset') or '-'}")
    return int(bool(bad))




def fc_ends(page):
    """Forecast rows -> {(acct, quota): {t, u, reset, status, end}}; end = the dashed projection's end from the row's own data-*: out -> (run-out, 100 %), lasts / idle -> (reset, % at reset), else None."""
    out = {}
    for st, attrs in FC_ROW.findall(page):
        d = dict(re.findall(r'data-([\w_]+)="([^"]*)"', attrs))
        num = lambda k: None if d.get(k, "") == "" else float(d[k])
        end = (num("out"), 100.0) if st == "out" else (num("reset"), num("at_reset")) if st in ("lasts", "idle") and num("reset") is not None else None
        out[htmllib.unescape(d["acct"]), d["quota"]] = {"t": num("t"), "u": num("used"), "reset": num("reset"), "status": st, "end": end}
    return out


def check_fc_stamps(dom, ends, now, tz=None, tag=""):
    """Quota charts (stamped) vs their forecast rows (ends = fc_ends): the segment (last sample, used) -> row end clipped to the range (data-a / data-b); end marker + label (run-out time in the page tz,
    or % at reset) iff the end is inside the range; run-out mark iff the row runs out in range; reset mark iff the reset is inside; no segment for a row without a projection in range; y max 0-100 with top tick 100;
    the account has one step-line window in range. -> (bad count, {(acct, quota): (t, %) of the stamped end}). now: time_facts."""
    bad, got, rst_in_n, rst_bad = 0, {}, 0, 0
    for a, _ in slot_list(dom):
        if a.get("data-kind") != "line":
            continue
        g = {"used5": "5h", "used7": "7d"}[a["data-key"]]
        s = stamp_of(a)
        ac = htmllib.unescape(a.get("data-acct", ""))
        e = ends.get((ac, g))
        A, B = float(a["data-a"]), float(a["data-b"])  # the slot's range, stamped on absent charts too
        vis = e is not None and e["end"] is not None and e["end"][0] > e["t"] and e["t"] < B and e["end"][0] > A
        if s is None:  # fewer than QUOTA_MIN_PTS samples in range: the page prints the reason and draws no projection
            ok = not vis
            bad += not ok
            print(f"{'PASS' if ok else 'FAIL'} {tag} forecast line {ac} {g}: chart absent (no samples in range), projection in range {vis}")
            continue
        A, B = s["range"]
        vis = e is not None and e["end"] is not None and e["end"][0] > e["t"] and e["t"] < B and e["end"][0] > A
        if not vis:
            ok_seg = s["fc"] is None and s["end"] is None and s["end_label"] is None and s["out"] is None
            lab = "none expected"
        else:
            et, eu = e["end"]
            u_at = lambda t: e["u"] + (eu - e["u"]) * (t - e["t"]) / (et - e["t"])
            t0, t1 = max(e["t"], A), min(et, B)
            want_seg = [t0, u_at(t0), t1, u_at(t1)]
            ok_seg = s["fc"] is not None and all(abs(x - y) <= (TIME_TOL_S if i % 2 == 0 else USED_TOL) for i, (x, y) in enumerate(zip(s["fc"], want_seg)))
            inside = A <= et <= B
            lab = (t("fc_end_out", when=f"{datetime.fromtimestamp(et, tz):%m-%d %H:%M}") if e["status"] == "out" else t("fc_end_at", p=int(eu + 0.5))) if inside else None
            ok_end = (s["end"] is not None and abs(s["end"][0] - et) <= TIME_TOL_S and abs(s["end"][1] - eu) <= USED_TOL and s["end_label"] == lab) if inside else s["end"] is None and s["end_label"] is None
            want_out = et if inside and e["status"] == "out" else None
            ok_out = (s["out"] is None) if want_out is None else (s["out"] is not None and abs(s["out"] - want_out) <= TIME_TOL_S)
            ok_seg = ok_seg and ok_end and ok_out
            if inside:
                got[ac, g] = (s["end"][0], s["end"][1])
        # reset mark, both ways, for every drawn line (also short / full rows): next reset inside the range -> stamped and equal; outside -> no stamp
        rst_in = e is not None and e["reset"] is not None and A <= e["reset"] <= B
        ok_rst = (s["reset"] is not None and abs(s["reset"] - e["reset"]) <= TIME_TOL_S) if rst_in else s["reset"] is None
        rst_in_n += rst_in
        rst_bad += not ok_rst
        ok_y = s["ymax"] == 100 and abs(s["yt"] - 100) < 1e-9
        ok_w = s["wins"] >= 1
        ok_t, txt = time_facts(s, now)
        ok = ok_seg and ok_rst and ok_y and ok_w and ok_t
        bad += not ok
        print(f"{'PASS' if ok else 'FAIL'} {tag} forecast line {ac} {g}: {e['status'] if e else 'no row'} end {lab}, segment+end+run-out={ok_seg} reset-mark={ok_rst} ymax 100={ok_y} windows {s['wins']}; {txt}")
    print(f"{'FAIL' if rst_bad else 'PASS'} {tag} reset marks: {rst_in_n} lines with the next reset inside the range, {rst_bad} with a missing, off or extra reset stamp")
    return bad, got


def drop_reset_stamp(dom, acct, key):
    """Copy of a rendered page with one line chart's stamped reset set to null: the checker must FAIL it when the reset is inside the chart's range."""
    def fix(m):
        tag = m.group(0)
        if f'data-acct="{acct}"' in tag and f'data-key="{key}"' in tag and 'data-kind="line"' in tag:
            return re.sub(r"&quot;reset&quot;:[\d.]+", "&quot;reset&quot;:null", tag, count=1)
        return tag
    return re.sub(r'<figure class="slot" [^>]*>', fix, dom)


def fc_line_selftest():
    """Stamped projection on the forecast_selftest log. Hand ends: A 5h lasts -> (base + 5 h, 60 %); A 7d out -> (last + 44.5 h, 100 %); B 7d idle (used7 flat 9) -> (base + 4 d, 9 %); B 5h short -> no segment.
    Views: all (local tz), all + tz=utc (run-out label in UTC), custom ranges ending before the last sample (no segment) and at base + 4 h (5h segment clipped at 50 %, no end marker); a moved stamped end must FAIL."""
    rows, base, last = forecast_rows()
    fcs = [qpool.forecast(rows, ac, qq, RATE_S[qq]) for ac in ("A", "B") for qq in ("5h", "7d")]
    ends = fc_ends(qr.forecast_html(fcs, True, RATE_S))
    hand = {("A", "5h"): (base + 5 * 3600, 60), ("A", "7d"): (last + 44.5 * 3600, 100), ("B", "7d"): (base + 4 * 86400, 9)}
    bad = 0
    for frag, tz in (("r5=all&r7=all", None), ("r5=all&r7=all&tz=utc", timezone.utc), (f"r5={base}-{base + 3600}&r7={base}-{base + 3600}", None), (f"r5={base}-{base + 4 * 3600}&r7=all", None)):
        dom = mini_dom(rows, last + 60, frag=frag)
        b, got = check_fc_stamps(dom, ends, last + 60, tz, f"selftest #{frag}")
        bad += b
        if frag == "r5=all&r7=all":
            ok_hand = set(got) == set(hand) and all(abs(got[k][0] - v[0]) <= TIME_TOL_S and abs(got[k][1] - v[1]) <= 0.2 for k, v in hand.items())
            corrupted = re.sub(r"(&quot;end&quot;:\[)([\d.]+)", lambda mm: mm.group(1) + f"{float(mm.group(2)) + 2 * TIME_TOL_S:.3f}", dom, count=1)
            caught = broken(check_fc_stamps, corrupted, ends, last + 60, None, "selftest corrupted")[0] >= 1
            bad += not (ok_hand and caught)
            print(f"{'PASS' if ok_hand and caught else 'FAIL'} forecast line selftest: stamped ends {({k: (round(v[0] - base), round(v[1], 1)) for k, v in got.items()})} (s after base, %) vs hand "
                  f"{({k: (round(v[0] - base), v[1]) for k, v in hand.items()})}; moved end caught {caught}")
            dropped = drop_reset_stamp(dom, "A", "used5")  # A 5h lasts: its reset (base + 5 h) is inside the default range, so its stamp must be there
            ok_drop = dropped != dom and broken(check_fc_stamps, dropped, ends, last + 60, None, "selftest reset dropped")[0] >= 1
            bad += not ok_drop
            print(f"{'PASS' if ok_drop else 'FAIL'} reset stamp selftest: A 5h reset inside the range, stamp removed -> checker FAILs it: {ok_drop}")
    return bad


def forecast_rows():
    """forecast_selftest's constructed log -> (rows, base, last t)."""
    base = 1794682800
    rows = [{"t": base + 60 * m, "acct": "A", "used5": 10 + m // 6, "reset5": base + 5 * 3600, "used7": 5 + m // 30, "reset": base + 3 * 86400} for m in range(181)]
    rows += [{"t": base + 60 * m, "acct": "B", "used5": 50 if m < 175 else 1, "reset5": base + 3600 if m < 175 else base + 6 * 3600, "used7": 9, "reset": base + 4 * 86400} for m in range(181)]
    rows.sort(key=lambda r: r["t"])
    return rows, base, base + 180 * 60


def forecast_selftest():
    """Constructed log (temp-free: rows built in memory). Account A, 60 s samples for 3 h from base; used5 = 10 + 1 per 6 min, reset5 = base + 5 h; used7 = 5 + 1 per 30 min, reset = base + 3 d.
    Hand: last t = base + 180 min. 5h: used 40, base sample = t - 1 h (used 30) -> 10 %/h; run-out = +6 h > reset (+2 h) -> lasts, at reset 40 + 2 x 10 = 60 %.
    7d: rate window 24 h > 3 h of data -> base = first sample (used 5); used 11 -> 6 % / 3 h = 2 %/h; run-out = last + 89 / 2 h = +44.5 h < reset (+69 h) -> out.
    B: one window that reset 5 min before its last sample -> short (no forecast)."""
    rows, base, last = forecast_rows()
    a5, a7, b5 = qpool.forecast(rows, "A", "5h", RATE_S["5h"]), qpool.forecast(rows, "A", "7d", RATE_S["7d"]), qpool.forecast(rows, "B", "5h", RATE_S["5h"])
    ok_hand = (a5["status"] == "lasts" and abs(a5["rate"] - 10) < 1e-9 and abs(a5["at_reset"] - 60) < 1e-9 and a7["status"] == "out" and abs(a7["rate"] - 2) < 1e-9
               and abs(a7["out"] - (last + 44.5 * 3600)) < 1e-6 and b5["status"] == "short")
    fcs = [qpool.forecast(rows, ac, qq, RATE_S[qq]) for ac in ("A", "B") for qq in ("5h", "7d")]
    page = qr.forecast_html(fcs, True, RATE_S)
    good = check_forecast(page, rows) == 0
    caught = broken(check_forecast, page.replace('data-status="out"', 'data-status="lasts"', 1), rows) >= 1 and broken(check_forecast, re.sub(r'data-rate="2\.0"', 'data-rate="2.5"', page, count=1), rows) >= 1
    ok = ok_hand and good and caught
    print(f"{'PASS' if ok else 'FAIL'} forecast selftest: A 5h {a5['status']} {a5['rate']:.2f} %/h at reset {a5['at_reset']:.1f} (hand lasts 10 / 60), A 7d {a7['status']} {a7['rate']:.2f} %/h "
          f"(hand out 2, +44.5 h), B 5h {b5['status']} (hand short); checker agrees {good}, corrupted copies caught {caught}")
    return int(not ok)


FIT_ROW = re.compile(r"<tr><td>([^<]+)</td><td>([a-z]+)</td>(?:<td>[^<]*</td>){4}<td>([\d.]+)</td><td>(-?[\d.]+)\.\.(-?[\d.]+)</td>")
EST_RE = re.compile(r'<span class="q-est" data-spend="([^"]*)" data-basis="([^"]*)" data-tip="([^"]*)">([^<]*)</span>')
EST_TXT = re.compile(r"(?:.* )?5h (—|<0\.01 %|[\d.]+ %) · 7d (—|<0\.01 %|[\d.]+ %)$")  # matched on the unescaped text
LANG_RE = {}  # page-language regexes, rebuilt by set_lang: built from the string table's text, never a copy of it


def tmpl_re(key, **groups):
    """Regex of t(key)'s text: literal parts escaped; a field named in groups -> that pattern, any other field -> lazy .*?."""
    out = []
    for lit, field, _, _ in string.Formatter().parse(qr.T[key]):
        out.append(re.escape(lit))
        if field is not None:
            out.append(groups.get(field, ".*?"))
    return "".join(out)


def set_lang(code):
    """Page language for the checks: quota_report.set_lang + the regexes built from its strings."""
    qr.set_lang(code)
    pre = [qr.T[k].split("{a}") for k in ("acct_seg", "grp_seg")]
    assert pre[0][1] == pre[1][1], "acct_seg and grp_seg must share their suffix"
    LANG_RE.update(
        seg_acct=re.compile(r"^(?:.* )?(?:" + "|".join(re.escape(a) for a, _ in pre) + r")(.+?)" + re.escape(pre[0][1])),  # t("acct_seg") / t("grp_seg") prefix (the label, if any, precedes the first one)
        acct_row=re.compile(r"(5h|7d)(?:" + re.escape(qr.T["acct_row"].split("{k}")[1].split("{a}")[0]) + r"(.+))?"),  # t("acct_row") fit-table label
        band3=re.compile(r"(-?[\d.]+)" + re.escape(t("lp")) + r"(-?[\d.]+)\.\.(-?[\d.]+)" + re.escape(t("rp"))))  # quota_report.band3


def seg_acct():
    return LANG_RE["seg_acct"]


def pf_few_mid():
    """t("pf_few") text between its {n} and {k} fields (the availability-count corruption keys on it)."""
    return qr.T["pf_few"].split("{n}")[1].split("{k}")[0]


def few_txt(*pairs, k=20):
    """conv_few cell text for (model, samples) pairs (selftest fixtures; k = MIN_ACCT_INTERVALS written out)."""
    return t("conv_few", items=t("sep").join(t("conv_few_m", m=m, n=n, k=k) for m, n in pairs))


def est_segments(txt):
    """Shown estimate text -> [(account or None, 5h text, 7d text)], or None when a segment does not parse. One account per segment: a % is never summed across accounts."""
    out = []
    for seg in txt.split(t("seg_sep")):
        ma, mt = seg_acct().match(seg), EST_TXT.search(seg)
        if not mt:
            return None
        out.append((ma.group(1) if ma else None, *mt.groups()))
    return out


def seg_sum(segs, k):
    """Sum of one window over the segments (the labelled cross-account bars); None if any is a dash."""
    vs = [shown_pct(s[k]) for s in segs]
    return None if None in vs else sum(vs)


TOTAL_TABLES = (("sessions", r'<table class="wide"[^>]*>(.*?)</table>'), ("accounts", r'<table class="accts"[^>]*>(.*?)</table>'), ("models", r'<table class="permodel"[^>]*>(.*?)</table>'))  # [^>]*: quota_report.table's data-class attribute follows class


def fit_rows(sec_fit):
    """Fit-table rows -> {(window, acct or None, fam): (w, lo, hi)}: the pooled and per-account rows the page displays."""
    out = {}
    for label, fam, w, lo, hi in FIT_ROW.findall(sec_fit):
        m = LANG_RE["acct_row"].fullmatch(label)
        if m:
            out[m.group(1), m.group(2), fam] = (float(w), float(lo), float(hi))
    return out


def shown_pct(text):
    """Displayed estimate -> %; '<0.01' reads as its bound, a dash as None."""
    if text == "—":
        return None
    return EST_FLOOR if text.startswith("<") else float(text.split()[0])


def ref_check(page):
    """Ratio model of a Claude page (quota_pool.ref_model's rule): the per-model table's model with the most $, ties by name; None without one."""
    rows = [(re.sub(r"<[^>]*>", "", qr.ICON_RE.sub("", n)), usd) for n, usd, *_ in table_models(page)[:-1] if usd]
    return min(rows, key=lambda r: (-r[1], r[0]))[0] if rows else None


def ratio_check(fit, ref):
    """ref's 5h/7d ratio from its pooled rows the page shows (the rule of quota_pool.ratio_of) -> (R, R_lo, R_hi) or None."""
    a, b = fit.get(("5h", None, ref)), fit.get(("7d", None, ref))
    if not a or not b or usable(a) or usable(b):
        return None
    return a[0] / b[0], a[1] / b[2], a[2] / b[1]


def resolve_check(fit, ratio, win, ac, fam):
    """The order of quota_report.resolve, re-derived from the displayed rows: own usable row; else pooled (fallback if the own row is unusable); else (7d) pooled 5h over the ratio. -> (row or None, basis)."""
    own = fit.get((win, ac, fam))
    if own and not usable(own):
        return own, "own"
    pooled = fit.get((win, None, fam))
    if pooled and not usable(pooled):
        return pooled, ("fallback" if own else "pooled")
    if win == "7d" and ratio:
        five = fit.get(("5h", None, fam))
        if five and not usable(five):
            row = (five[0] / ratio[0], five[1] / ratio[2], five[2] / ratio[1])
            if not usable(row):
                return row, "derived"
    return None, "none"


def expected_terms(fit, ratio, win, spend):
    """Sum of spend x the weight each term resolves to; None if any term has none. Also the sorted bases used (the data-basis marker)."""
    total, bases = 0.0, set()
    for ac, fam, usd in spend:
        row, basis = resolve_check(fit, ratio, win, ac, fam)
        bases.add(basis)
        if row is None:
            total = None
        elif total is not None:
            total += usd * row[0]
    return total, sorted(bases)


def check_est(sec_fit, page, ref):
    """Estimate cells re-derived from the fit table and data-spend: each term's weight by resolve_check's rule (own usable row, pooled fallback, 7d derived), a sum per window, a dash iff a term has none;
    the data-basis marker must name the bases used; session, account and model tables add up to the same totals when no dash remains. -> 1 on FAIL."""
    fit = fit_rows(sec_fit)
    ratio = ratio_check(fit, ref)
    bad = dashes = cells = 0
    for m in EST_RE.finditer(page):
        cells += 1
        spend = json.loads(htmllib.unescape(m.group(1)))
        basis = {w: sorted(b.split(",")) for w, b in (p.split("=", 1) for p in htmllib.unescape(m.group(2)).split(";") if "=" in p)}
        tip, txt = htmllib.unescape(m.group(3)), htmllib.unescape(m.group(4))
        segs = est_segments(txt)
        owners = list(dict.fromkeys(ac for ac, _, _ in spend))
        seg_ok = segs is not None and ([s[0] for s in segs] == owners if len(owners) > 1 else len(segs) == 1 and segs[0][0] is None)  # no-%-sum rule: one segment per account
        if not seg_ok or not tip.strip():
            bad += 1
            print(f"FAIL est cell {txt!r}: text or tooltip missing, or not one segment per account {owners}")
            continue
        tol = 0.005 + 1e-9  # the estimate is shown at 2 decimals; the weights are the shown digits, so nothing else rounds
        for win in ("5h", "7d"):
            got_b = set()
            for ac, *texts in segs:
                shown_txt = texts[0 if win == "5h" else 1]
                want, want_bases = expected_terms(fit, ratio, win, [x for x in spend if ac is None or x[0] == ac])
                got_b |= set(want_bases)
                got = shown_pct(shown_txt)
                dashes += got is None
                ok = got is None if want is None else got is not None and (want < EST_FLOOR + tol if shown_txt.startswith("<") else abs(got - want) <= tol)
                if not ok:
                    bad += 1
                    print(f"FAIL est {win} {ac or ''}: shown {shown_txt!r}, expected {'dash' if want is None else round(want, 4)}, spend {spend}")
            if basis.get(win) != sorted(got_b):
                bad += 1
                print(f"FAIL est {win}: data-basis {basis.get(win)} expected {sorted(got_b)}")
    totals = {}  # table -> rows -> {account: (5h, 7d)}
    for name, pat in TOTAL_TABLES:
        mt = re.search(pat, page, re.S)
        if mt:
            rows = []
            for sp, _, _, tx in EST_RE.findall(mt.group(1)):
                segs = est_segments(htmllib.unescape(tx))
                if segs:
                    one = json.loads(htmllib.unescape(sp))[0][0]
                    rows.append({(ac or one): (shown_pct(a), shown_pct(b)) for ac, a, b in segs})
            totals[name] = rows
    notes = []
    accts_all = sorted({ac for rows in totals.values() for r in rows for ac in r})
    for k, win in enumerate(("5h", "7d")):
        for ac in accts_all:  # additivity per account: a total is never a sum across accounts
            col = {n: [r[ac][k] for r in rows if ac in r] for n, rows in totals.items()}
            sess, acc, mod = col.get("sessions", []), col.get("accounts", []), col.get("models", [])
            if not acc or acc[-1] is None or None in sess or None in mod or not mod:
                notes.append(f"{win} {ac} skipped (a dash in a total)")
                continue
            acc_tot, mod_parts = acc[-1], mod[:-1]
            tol_sum = 0.005 * (len(sess) + len(acc) + len(mod)) + 0.01
            additive = abs(sum(sess) - acc_tot) <= tol_sum and abs(sum(mod_parts) - acc_tot) <= tol_sum
            bad += not additive
            notes.append(f"{win} {ac} sessions = account = models {additive}")
    print(f"{'FAIL' if bad else 'PASS'} estimates: {cells} cells, {dashes} window dashes, one segment per account, additivity: {'; '.join(notes)}")
    return int(bool(bad))


def check_mode(page, fit, ref):
    """Mode toggle: quota-estimate mode is the default radio; localStorage read and written inside try/catch; the header names every pooled weight the estimates use. -> 1 on FAIL."""
    radio = '<input type="radio" name="qmode" id="qm-est" class="qm-in" checked><input type="radio" name="qmode" id="qm-usd" class="qm-in">' in page
    store = "try{return localStorage.getItem" in page and "try{localStorage.setItem" in page
    mh = re.search(r'<p class="muted qhead">(.*?)</p>', page, re.S)
    head = htmllib.unescape(mh.group(1)) if mh else ""
    pooled = [w for (_, ac, _), (w, _, _) in fit.items() if ac is None]
    ratio = ratio_check(fit, ref)
    names = bool(pooled) and all(f"{w:.3f}" in head for w in pooled) and (ratio is None or f"{ratio[0]:.2f}" in head)
    ok = radio and store and names
    print(f"{'PASS' if ok else 'FAIL'} mode toggle: est default {radio}, localStorage in try/catch {store}, header names {len(pooled)} pooled weights {names}")
    return int(not ok)


def est_selftest():
    """Two-model case on one account; expected numbers worked out here by hand, not taken from quota_report.
    Pooled 5h: opus 0.500 (0.480..0.520), fable 0.200 (0.190..0.210). Pooled 7d: opus 0.050 (0.048..0.052), fable 0.040 (-0.010..0.090): its band reaches 0, so unusable.
    Opus 5h/7d ratio from the pooled Opus rows: 0.500 / 0.050 = 10.0; band 0.480 / 0.052 .. 0.520 / 0.048 = 9.23 .. 10.83.
    A's own 5h row for opus: 0.600 (-0.300..0.900): its band reaches 0, so opus 5h falls back to the pooled 0.500 (basis fallback).
    A has no own fable row: fable 5h = pooled 0.200 (basis pooled). Fable 7d has no usable pooled row: derived = 0.200 / 10.0 = 0.020, band 0.190 / 10.83 .. 0.210 / 9.23 = 0.0175 .. 0.0228, usable (hi <= 2 lo) (basis derived). Opus 7d = pooled 0.050 (basis pooled).
    Spend on A: opus $2.00, fable $5.00.
    Hand: 5h = 2.00 x 0.500 + 5.00 x 0.200 = 1.00 + 1.00 = 2.00 %. 7d = 2.00 x 0.050 + 5.00 x 0.020 = 0.10 + 0.10 = 0.20 %.
    The second cell adds sonnet $1.00, which has no weight in any window (no pooled row, nothing to derive from): both windows dash."""
    ctx = weight_ctx({"opus": (0.50, 0.48, 0.52), "fable": (0.20, 0.19, 0.21)},
                     {"opus": (0.05, 0.048, 0.052), "fable": (0.04, -0.01, 0.09)},
                     {"A": {"opus": (0.60, -0.30, 0.90)}}, {}, "opus")
    spend = [("A", "opus", 2.00), ("A", "fable", 5.00)]
    v5, _, b5 = group_est(ctx, "5h", spend)
    v7, _, b7 = group_est(ctx, "7d", spend)
    spend2 = spend + [("A", "sonnet", 1.00)]
    d5, _, _ = group_est(ctx, "5h", spend2)
    d7, _, _ = group_est(ctx, "7d", spend2)
    ok_report = (v5 is not None and abs(v5 - 2.00) < 1e-9 and v7 is not None and abs(v7 - 0.20) < 1e-9
                 and b5 == ["fallback", "pooled"] and b7 == ["derived", "pooled"] and d5 is None and d7 is None)
    fit_txt = ("<tr><td>5h</td><td>opus</td><td>2.00</td><td>1.67</td><td>2.50</td><td>200</td><td>0.500</td><td>0.480..0.520</td><td>40</td><td>1.00</td></tr>"
               "<tr><td>5h</td><td>fable</td><td>5.00</td><td>4.55</td><td>5.56</td><td>500</td><td>0.200</td><td>0.190..0.210</td><td>40</td><td>1.00</td></tr>"
               "<tr><td>7d</td><td>opus</td><td>20.00</td><td>16.67</td><td>25.00</td><td>2000</td><td>0.050</td><td>0.048..0.052</td><td>40</td><td>1.00</td></tr>"
               "<tr><td>7d</td><td>fable</td><td>25.00</td><td>-10.00</td><td>90.00</td><td>2500</td><td>0.040</td><td>-0.010..0.090</td><td>40</td><td>1.00</td></tr>"
               f"<tr><td>{t('acct_row', k='5h', a='A')}</td><td>opus</td><td>1.67</td><td>-3.33</td><td>3.33</td><td>167</td><td>0.600</td><td>-0.300..0.900</td><td>40</td><td>1.00</td></tr>")
    cells = dual(ctx, spend, "$7.00") + dual(ctx, spend2, "$8.00")
    bad_ok = check_est(fit_txt, cells, "opus")
    bad_value = broken(check_est, fit_txt, cells.replace("5h 2.00 %", "5h 2.50 %"), "opus")
    bad_basis = broken(check_est, fit_txt, cells.replace('data-basis="5h=fallback,pooled;7d=derived,pooled"', 'data-basis="5h=own,pooled;7d=derived,pooled"'), "opus")
    # two accounts (B: no own rows -> pooled opus 0.500 / 0.050; hand: B $1.00 -> 5h 0.50 %, 7d 0.05 %): one segment per account, never "5h 2.50 %" summed
    two = dual(ctx, spend + [("B", "opus", 1.00)], "$8.00")
    two_txt = re.search(r'<span class="q-est"[^>]*>([^<]*)</span>', two).group(1)
    ok_two = two_txt == t("acct_seg", a="A") + "5h 2.00 % · 7d 0.20 %" + t("seg_sep") + t("acct_seg", a="B") + "5h 0.50 % · 7d 0.05 %" and check_est(fit_txt, two, "opus") == 0
    bad_sum = broken(check_est, fit_txt, two.replace(two_txt, "5h 2.50 % · 7d 0.25 %"), "opus")  # the cross-account sum the page must never show
    ok = ok_report and bad_ok == 0 and bad_value >= 1 and bad_basis >= 1 and ok_two and bad_sum >= 1
    print(f"{'PASS' if ok else 'FAIL'} estimate selftest: 5h {v5} (hand 2.00), 7d {v7} (hand 0.20), bases {b5} / {b7}, sonnet cell dashes {d5 is None and d7 is None}, checker agrees {bad_ok == 0}, corrupted value and basis caught {bad_value >= 1 and bad_basis >= 1}; "
          f"two accounts per segment {ok_two} ({two_txt!r}), summed % caught {bad_sum >= 1}")
    return int(not ok)


def kind_selftest():
    """Delegated-child classification on synthetic transcripts. Expected values are written out by hand here, not taken from quota_lib.
    c1 recorded child: session-acct thread 'thread:delegated-task:...'; its prompt matches neither the brief nor DELEGATED_RE -> delegated (the record decides).
    m1 recorded main: thread = a plain UUID; its prompt 'Act as the test sub-agent ...' matches DELEGATED_RE -> not delegated (the record beats the regex).
    L1 legacy, no row: its first prompt is the task text exactly (no preamble, no regex match) that parent P delegated, and P's result returned a delegated thread -> delegated by brief evidence.
    L2 legacy, no row, no brief: 'Act as a reviewer sub-agent ...' -> delegated by the DELEGATED_RE fallback.
    P: no row, an owner prompt; its delegate_task call created L1 -> not delegated."""
    import tempfile
    brief = "Demo-app implementation child: slice X9 of the snapshot build dirs. Read first: CLAUDE.md. No repo edits outside the slice."
    thread_c = "thread:delegated-task:command%3Amcp%3Aaaaaaaa%3Adelegate-task%3Abbbbbbbb"
    thread_l1 = "thread:delegated-task:command%3Amcp%3Acccccccc%3Adelegate-task%3Adddddddd"
    thread_m = "0e69b4ff-1111-4222-8333-444455556666"  # a plain UUID: the owner's own T3 thread
    ts = "2026-11-16T01:00:00Z"

    def prompt(text):
        return {"type": "user", "timestamp": ts, "message": {"role": "user", "content": text}}

    def usage(mid, content=None):
        msg = {"id": mid, "model": "claude-opus-5-5", "usage": {"input_tokens": 1000, "output_tokens": 1000}}
        if content is not None:
            msg["content"] = content
        return {"type": "assistant", "timestamp": ts, "requestId": "req-" + mid, "message": msg}

    files = {
        "c1": [prompt("Demo-app implementation child: slice X8 (no brief here)"), usage("c1-1")],
        "m1": [prompt("Act as the test sub-agent for this task.\n\nCheck the quota report."), usage("m1-1")],
        "L1": [prompt(brief), usage("l1-1")],
        "L2": [prompt("Act as a reviewer sub-agent for this task."), usage("l2-1")],
        "P": [prompt("Owner: plan the next demo round."),
              usage("p-1", [{"type": "tool_use", "id": "tu1", "name": "mcp__t3-code__delegate_task", "input": {"task": brief, "role": "implementation"}}]),
              {"type": "user", "timestamp": ts, "message": {"role": "user", "content": [{"type": "tool_result", "tool_use_id": "tu1", "content": json.dumps({"childThreadId": thread_l1})}]}}],
    }
    rows = [{"t": 1794700000, "session_id": "c1", "acct": "A", "cfg": ".claude", "source": "startup", "thread": thread_c},
            {"t": 1794700100, "session_id": "m1", "acct": "A", "cfg": ".claude", "source": "startup", "thread": thread_m}]
    with tempfile.TemporaryDirectory() as d:
        proj = os.path.join(d, "projects", "proj")
        os.makedirs(proj)
        for sid, recs_ in files.items():
            with open(os.path.join(proj, sid + ".jsonl"), "w", encoding="utf-8") as fh:
                fh.write("\n".join(json.dumps(r, separators=(",", ":"), ensure_ascii=False) for r in recs_) + "\n")
        log = os.path.join(d, "session-acct.jsonl")
        with open(log, "w", encoding="utf-8") as fh:
            fh.write("\n".join(json.dumps(r) for r in rows) + "\n")
        _, sess = q.load_usage(0, roots=[(q.LOCAL, os.path.join(d, "projects"))], resolve=lambda sid, t: "A", acct_log=log)
    got = {m["id"]: m["delegated"] for m in sess.values()}
    want = {"c1": True, "m1": False, "L1": True, "L2": True, "P": False}
    regex_alone = bool(q.DELEGATED_RE.match(brief))  # False by construction: L1 is delegated only through the brief evidence
    ok = got == want and not regex_alone
    print(f"{'PASS' if ok else 'FAIL'} delegated classification: {got} (expect {want}); the regex alone would call L1 {regex_alone}")
    return int(not ok)


FABLE_ROW = re.compile(r"<tr>((?:<td>[^<]*</td>){10})</tr>")  # fit-table row: quota_report.frow, 10 cells


def band_ok(w, lo, hi):
    """quota_report.usable on displayed digits: w > 0, lo > 0, hi <= EST_BAND_MAX x lo."""
    return w > 0 and lo > 0 and hi <= EST_BAND_MAX * lo


def used7_list(html):
    """[(acct, stamp)] of the used7 chart slots in a DOM or HTML fragment (stamp None: chart absent)."""
    return [(a.get("data-acct", ""), stamp_of(a)) for a, _ in slot_list(html) if a.get("data-slot") == "quota-used7"]


def check_fable_series(slots, last):
    """used7 charts [(acct, stamp)]: an account with fable7 samples has a Fable share line whose last point is its last fable7 (last: {acct: value}, from the log or the
    fable_selftest construction); the cap line at FABLE_CAP_PCT is drawn with that line and with no other. -> 1 on FAIL."""
    bad = 0
    for ac, s in slots:
        want = last.get(ac)
        got = s["fable"][1] if s is not None and s.get("fable") else None
        cap = s is not None and FABLE_CAP_PCT in s["caps"]
        ok = ((got is None) == (want is None)) and (want is None or abs(got - want) <= 0.05) and cap == (want is not None)  # 0.05: fable7 steps of 0.5 at 1-dp digits
        bad += not ok
        print(f"{'PASS' if ok else 'FAIL'} fable series {ac}: last point {got} vs log {want}; cap line {FABLE_CAP_PCT:g} % {'drawn' if cap else 'absent'}")
    return int(bool(bad))


def check_fable(page, sec_fit, sec_quota, sec_methods, rows):
    """Fable 7 d, re-derived from the page's own digits (fit-table rows, header, caption, methods) and from rows: the multiplier and band from the displayed direct and Opus-remainder rows (quota_report.fable_mult rule);
    the insufficiency marker vs data-n / data-min; data-n = joined 7 d intervals of rows (window WINDOW7_S, the report default); the scoped_w cross-check counts; the used7 series (check_fable_series). -> 1 on FAIL."""
    cells = {}
    for tr in FABLE_ROW.findall(sec_fit):
        c = [htmllib.unescape(x) for x in re.findall(r"<td>([^<]*)</td>", tr)]
        cells[c[0], c[1]] = c
    mh = re.search(r'<p class="muted fable-head">(.*?)</p>', page, re.S)
    head = htmllib.unescape(mh.group(1)) if mh else ""
    cap = re.search(r'<p class="muted fable-cap" data-n="(\d+)" data-min="(\d+)">(.*?)</p>', sec_fit, re.S)
    if cap is None:
        print("FAIL fable block: no caption (fable-cap)")
        return 1
    n_shown, min_shown, cap_mark = int(cap.group(1)), int(cap.group(2)), re.search(tmpl_re("fable_insuf"), htmllib.unescape(cap.group(3))) is not None
    d, o = cells.get((t("fable_lab"), q.FABLE)), cells.get((t("fable_rem_lab"), "opus"))
    row = lambda c: (float(c[6]), *(float(x) for x in c[7].split("..")))
    want = None
    if d and o and band_ok(*row(d)) and band_ok(*row(o)):
        (wf, lof, hif), (wo, loo, hio) = row(d), row(o)
        want = (wf / wo, lof / hio, hif / loo)
    mh2 = re.search(tmpl_re("fable_head", m=r"([\d.]+)", lo=r"([\d.]+)", hi=r"([\d.]+)"), head)
    got = tuple(float(x) for x in mh2.groups()) if mh2 else None
    ok_m = (got is not None and all(abs(g - w) <= 0.005 + 1e-9 for g, w in zip(got, want))) if want else (got is None and re.search(tmpl_re("fable_head_none"), head) is not None)  # 0.005: shown at 2 dp
    ok_mark = cap_mark == (0 < n_shown < min_shown) and ((re.search(tmpl_re("fable_insuf"), head) is not None) == (n_shown < min_shown) if want else True)
    at = {(r.get("acct"), r["t"]): r for r in rows}  # the join rule, re-derived: both end samples of a used7 interval carry fable7
    joined = sum(1 for ac, ivs in q.intervals_by_acct(rows, {}, "7d", WINDOW7_S).items() for t0, t1, *_ in ivs
                 if (ac, t0) in at and (ac, t1) in at and at[ac, t0].get("fable7") is not None and at[ac, t1].get("fable7") is not None)
    ok_n = joined == n_shown and min_shown == MIN_ACCT_INTERVALS
    pairs = [r for r in rows if r.get("fable7") is not None and len(r.get("scoped") or {}) == 1 and len(r.get("scoped_w") or []) == 1 and r["scoped_w"][0] is not None]
    xr = (len(pairs), sum(abs(r["fable7"] - r["scoped_w"][0]) > XCHK_TOL for r in pairs))
    mx = re.search(tmpl_re("xchk", n=r"(\d+)", bad=r"(\d+)"), sec_methods)
    ok_x = bool(mx) and (int(mx.group(1)), int(mx.group(2))) == xr
    last = {}
    for r in rows:  # rows sorted by t: the last fable7 per account
        if r.get("fable7") is not None:
            last[r["acct"]] = r["fable7"]
    bad_series = check_fable_series(used7_list(sec_quota), last)
    ok1 = ok_m and ok_mark
    print(f"{'PASS' if ok1 else 'FAIL'} fable multiplier: header {got}, re-derived {tuple(round(v, 3) for v in want) if want else 'none'}, insufficiency marker {ok_mark} (n {n_shown}, min {min_shown})")
    print(f"{'PASS' if ok_n else 'FAIL'} fable joined intervals: data-n {n_shown}, min {min_shown} vs {joined} joined from rows")
    print(f"{'PASS' if ok_x else 'FAIL'} fable scoped_w cross-check: methods {mx.groups() if mx else None} vs re-derived {xr}")
    return int(not (ok1 and ok_n and ok_x)) + bad_series


def fable_selftest():
    """Fable 7 d on a constructed log (temp files): fable7 = util x 0.5, None before the field (first 120 min); the Fable walk joins the used7 walk on (acct, t0, t1): 11 per account, 22 pooled.
    Constructed weights W_F 0.8, W_O 0.5, W_H 0.1 %/$ (7 d; util stays under 100): the direct and remainder fits recover them exactly, so M = 1.6 with band 1.6..1.6. Expected numbers are the construction's, not quota_report's.
    The generated header, block, series and cross-check go through check_fable; corrupted copies must FAIL. Exact weights need no rounding: used7 and util are written as floats."""
    import json, tempfile
    import quota_report as qr
    W_O, W_F, W_H = 0.5, 0.8, 0.1  # constructed %/$ on seven_day
    base, n_min, field_from = 1794682800, 14 * 60, 120  # whole UTC hour; 14 h of 60 s samples; the Fable field appears at minute 120
    lines, spend, last_f = [], {}, {}
    for ac, off in ((SYN_A, 10), (SYN_B, 20)):
        spend[ac] = {}
        used, fab = 10.0, 0.0  # used7 and Fable share so far: a sample shows the sum over earlier minutes
        for m in range(n_min):
            # periods 7/11/13: a period dividing 60 makes every 1 h sum equal, so the three columns collinear and the remainder unidentified
            op, fa, ha = 0.02 + 0.01 * ((m + off) % 7), 0.015 + 0.01 * ((m + 3 + off) % 11), 0.005 + 0.002 * ((m + off) % 13)
            spend[ac][(base // 60 + m, "opus")], spend[ac][(base // 60 + m, "fable")], spend[ac][(base // 60 + m, "haiku")] = op, fa, ha
            row = {"t": base + 60 * m + off, "used7": used, "reset": base + 7 * 86400, "used5": 0.0, "reset5": base + 5 * 3600, "acct": ac}
            if m >= field_from:
                row["scoped"], row["scoped_w"] = {"Fable": 2 * fab}, [round(fab)]  # util = fable7 / 0.5
            lines.append(row)
            if m == n_min - 1:
                last_f[ac] = fab
            used += W_O * op + W_F * fa + W_H * ha
            fab += W_F * fa
    with tempfile.TemporaryDirectory() as d:
        p = os.path.join(d, "usage-log.jsonl")
        with open(p, "w", encoding="utf-8") as fh:
            fh.write("\n".join(json.dumps(r) for r in lines) + "\n")
        rows = q.load_samples(0, log=p)
    by7 = q.intervals_by_acct(rows, spend, "7d", WINDOW7_S)
    direct, rem = qpool.fable_fits(by7, rows)
    fd, fr = q.fit(direct, with_flags=True), q.fit(rem, with_flags=True)
    res_d, res_r = fd[0], fr[0]
    wf, wo, wh = res_d[q.FABLE][0], res_r["opus"][0], res_r["haiku"][0]
    ok_fit = len(direct) == 22 and all(abs(a - b) < 1e-6 for a, b in ((wf, W_F), (wo, W_O), (wh, W_H)))
    ok_field = sum(r.get("fable7") is None for r in rows) == 2 * field_from and all(abs(r["fable7"] - r["scoped"]["Fable"] * 0.5) < 1e-12 for r in rows if r.get("fable7") is not None)

    def trow(label, fam, fit, n, rms):
        w, lo, hi = fit
        return (f"<tr><td>{label}</td><td>{fam}</td><td>{1 / w:.2f}</td><td>{1 / hi:.2f}</td><td>{1 / lo:.2f}</td><td>{100 / w:.0f}</td>"
                f"<td>{w:.3f}</td><td>{lo:.3f}..{hi:.3f}</td><td>{n}</td><td>{rms:.2f}</td></tr>")
    page = f'<p class="muted fable-head">{htmllib.escape(qr.fable_head(res_d, res_r, len(direct), 26))}</p>'
    sec_fit = (qr.fable_block(res_d, res_r, direct, 26) + "<table>" + trow(t("fable_lab"), q.FABLE, res_d[q.FABLE], fd[2], fd[1])
               + trow(t("fable_rem_lab"), "opus", res_r["opus"], fr[2], fr[1]) + trow(t("fable_rem_lab"), "haiku", res_r["haiku"], fr[2], fr[1]) + "</table>")
    dom = mini_dom(rows, rows[-1]["t"] + 600)
    chart = "".join(m.group(0) for m in SLOT_RE.finditer(dom) if 'data-slot="quota-used7"' in m.group(0))  # whole figures: the stamp is an attribute
    nx, bx = qpool.xcheck(rows)
    methods = f'<li>{t("xchk", n=nx, bad=bx)}</li>'
    expect = dict(last_f)
    good = check_fable(page, sec_fit, chart, methods, rows) == 0 and check_fable_series(used7_list(chart), expect) == 0
    page_none = f'<p class="muted fable-head">{htmllib.escape(qr.fable_head({}, res_r, len(direct), 26))}</p>'  # no Fable fit: header says unavailable
    sec_none = (qr.fable_block({}, res_r, direct, 26) + "<table>" + trow(t("fable_rem_lab"), "opus", res_r["opus"], fr[2], fr[1])
                + trow(t("fable_rem_lab"), "haiku", res_r["haiku"], fr[2], fr[1]) + "</table>")
    none_ok = check_fable(page_none, sec_none, chart, methods, rows) == 0
    caught = (broken(check_fable, re.sub(r"= [\d.]+" + re.escape(t("lp") + "10-90"), "= 9.99" + t("lp") + "10-90", page, count=1), sec_fit, chart, methods, rows) >= 1
              and broken(check_fable, page, sec_fit.replace('data-n="22"', 'data-n="21"'), chart, methods, rows) >= 1
              and broken(check_fable_series, used7_list(chart), {ac: v + 0.5 for ac, v in expect.items()}) >= 1)
    xc = (nx, bx) == (1440, 0) and qpool.xcheck([dict(r, scoped_w=[r["fable7"] + 3]) for r in rows if r.get("fable7") is not None]) == (1440, 1440)
    insuf = tmpl_re("fable_insuf")
    small = re.search(insuf, qr.fable_block(res_d, res_r, direct[:6], 26)) is not None and re.search(insuf, qr.fable_head(res_d, res_r, 6, 26)) is not None
    ok = ok_fit and ok_field and good and none_ok and caught and xc and small
    print(f"{'PASS' if ok else 'FAIL'} fable 7 d: direct {wf:.4f} (expect {W_F}), opus {wo:.4f} (expect {W_O}), haiku {wh:.4f} (expect {W_H}), joined {len(direct)} (expect 22), M {wf / wo:.2f} (expect {W_F / W_O:.2f}); "
          f"page checks pass {good}, corrupted copies caught {caught}, cross-check {(nx, bx)} (expect 1440 / 0) {xc}, insufficiency marker {small}")
    return int(not ok)


SYN_A, SYN_B = "aaaa00000001", "bbbb00000002"
SYN_C, SYN_D, SYN_E = "cccc00000003", "dddd00000004", "eeee00000005"  # plan_selftest: plan pro, detected-tier plan, unknown plan


def task_selftest():
    """Worker task parse and the --by-task rollup on temp transcripts. Expected values are written out here by hand, not taken from quota_lib or quota_fit.
    Parse: line, placeholder, legacy (task `x`, state path), none; context_usage.child_name agrees (one parser). Rollup, task qtc-fixture: three worker sessions with the T3 role preamble:
    s1 Phase: plan on opus (1000 in, 500 out: (1000 x 4 + 500 x 20) / 1e6 = 0.014 $), s2 haiku (2000 in, 1000 out: (2000 x 0.10 + 1000 x 0.50) / 1e6 = 0.0007 $),
    s3 haiku (3000 in, 1000 out: (3000 x 0.10 + 1000 x 0.50) / 1e6 = 0.0008 $). Total 0.0155 $, plan share 0.014 / 0.0155, mix plan+haiku, src line x3, first 10:00Z, last 10:20Z.
    Weights set by the test: 5h opus 2.0, haiku 0.5 %/$; 7d opus 0.5, haiku 0.1 %/$ -> est 5h 0.014 x 2.0 + 0.0015 x 0.5 = 0.02875 %, est 7d 0.014 x 0.5 + 0.0015 x 0.1 = 0.00715 %.
    Decoy: a manager session pasting 'Task: qtc-fixture' on a line -> untagged (not a worker), opus 1000 in / 1000 out = (4000 + 20000) / 1e6 = 0.024 $, outside the task.
    w-none: a reviewer worker (T3 preamble) with no task name -> untagged and counted as a worker with no name, opus 1000 / 1000 = 0.024 $."""
    ts0 = datetime(2026, 11, 20, 10, 0, tzinfo=timezone.utc).timestamp()  # 10:00Z, derived here
    cases = [  # (first prompt, expected (task, phase, task_src))
        ("Act as the implementer sub-agent for this task.\n\nRole: implementer\nTask: qtc-fixture\nPhase: plan\n\nGoal: x", ("qtc-fixture", "plan", "line")),
        ("Act as the test sub-agent for this task.\n\nRole: tester\nTask: <name>\n", (None, None, "none")),
        ("Act as the test sub-agent for this task.\n\nWrite the report for task `old-one` now.", ("old-one", None, "legacy")),
        ("Act as the test sub-agent for this task.\n\nNotes: docs\\plan\\demo-app\\state\\old-two.md", ("old-two", None, "legacy")),
        ("Owner: write up task `not-a-brief` for me", (None, None, "none")),
        ("Owner note.\r\nTask: crlf-name\r\nPhase: plan\r\n", ("crlf-name", "plan", "line")),  # task_of reads any prompt; load_usage gates to workers
    ]
    ok_parse = all(tuple(q.task_of(p)[k] for k in ("task", "phase", "task_src")) == want for p, want in cases)
    child = [cu.child_name(cases[i][0]) for i in (0, 1, 2, 4)]
    ok_child = child == ["qtc-fixture", "?", "old-one", None]
    print(f"{'PASS' if ok_parse and ok_child else 'FAIL'} task parse: {len(cases)} prompt cases; child_name {child} (expect ['qtc-fixture', '?', 'old-one', None])")
    pre = "Act as the implementer sub-agent for this task.\n\n"
    head = lambda text, ts: {"type": "user", "timestamp": ts, "message": {"role": "user", "content": text}}
    use = lambda mid, model, i, o, ts: {"type": "assistant", "timestamp": ts, "requestId": "req-" + mid,
                                        "message": {"id": mid, "model": model, "usage": {"input_tokens": i, "output_tokens": o}}}
    files = {
        "s1": [head(pre + "Role: implementer\nTask: qtc-fixture\nPhase: plan\n\nGoal: plan the change.", "2026-11-20T10:00:00Z"), use("s1-1", "claude-opus-5-5", 1000, 500, "2026-11-20T10:00:00Z")],
        "s2": [head(pre + "Role: implementer\nTask: qtc-fixture\n\nGoal: implement.", "2026-11-20T10:10:00Z"), use("s2-1", "claude-haiku-5-5", 2000, 1000, "2026-11-20T10:10:00Z")],
        "s3": [head(pre + "Role: implementer\nTask: qtc-fixture\n\nGoal: continue after review.", "2026-11-20T10:20:00Z"), use("s3-1", "claude-haiku-5-5", 3000, 1000, "2026-11-20T10:20:00Z")],
        "pm": [head("Owner: this brief is for you to dispatch.\n\nTask: qtc-fixture\nPhase: plan", "2026-11-20T10:05:00Z"), use("pm-1", "claude-opus-5-5", 1000, 1000, "2026-11-20T10:05:00Z")],
        "w": [head("Act as the reviewer sub-agent for this task.\n\nReview the diff of the last merge.", "2026-11-20T10:30:00Z"), use("w-1", "claude-opus-5-5", 1000, 1000, "2026-11-20T10:30:00Z")],
    }
    with tempfile.TemporaryDirectory() as d:
        proj = os.path.join(d, "projects", "proj")
        os.makedirs(proj)
        for sid, recs_ in files.items():
            with open(os.path.join(proj, sid + ".jsonl"), "w", encoding="utf-8") as fh:
                fh.write("\n".join(json.dumps(r, separators=(",", ":"), ensure_ascii=False) for r in recs_) + "\n")
        recs, sess = q.load_usage(0, roots=[(q.LOCAL, os.path.join(d, "projects"))], resolve=lambda sid, t: "A", acct_log=os.path.join(d, "absent.jsonl"))
    tasks, un = qf.task_rows(recs, sess, {"opus": 2.0, "haiku": 0.5}, {"opus": 0.5, "haiku": 0.1})
    t = tasks[0] if len(tasks) == 1 else {"task": None, "n": 0, "total": 0.0, "by_fam": {}, "est5": None, "est7": None, "missing": None, "plan": None, "first": 0, "last": 0, "src": {}, "mix": None}
    ok_t = (t["task"] == "qtc-fixture" and t["n"] == 3 and abs(t["by_fam"]["opus"][0] - 0.014) < 1e-12 and abs(t["by_fam"]["haiku"][0] - 0.0015) < 1e-12
            and abs(t["total"] - 0.0155) < 1e-12 and abs(t["est5"] - 0.02875) < 1e-12 and abs(t["est7"] - 0.00715) < 1e-12 and abs(t["plan"] - 0.014 / 0.0155) < 1e-12
            and t["first"] == ts0 and t["last"] == ts0 + 1200 and dict(t["src"]) == {"line": 3} and t["mix"] == "plan+haiku" and t["missing"] == [])
    ok_un = (un["sessions"] == 2 and abs(un["usd"] - 0.048) < 1e-12 and un["worker"] == 1 and abs(un["worker_usd"] - 0.024) < 1e-12 and un["remote_usd"] == 0)
    summ = {lab: (n, s5, s7) for lab, n, s5, s7 in qf.mix_summary(tasks)}
    near = lambda x, y: abs(x - y) < 1e-12
    (n_ph, (m5, a5), (m7, a7)) = summ["plan+haiku"]
    ok_sum = n_ph == 1 and all(near(v, 0.02875) for v in (m5, a5)) and all(near(v, 0.00715) for v in (m7, a7)) and summ["opus-only"][0] == 0
    mix_cases = [([(1, "opus", False)], "opus-only"), ([(1, "haiku", False), (2, "haiku", False)], "haiku-only"), ([(1, "opus", True), (2, "haiku", False)], "plan+haiku"),
                 ([(1, "haiku", False), (2, "opus", False)], "haiku->opus escalation"), ([(1, "opus", False), (2, "haiku", False)], "mixed"), ([(1, "fable", False)], "fable-only")]
    ok_mix = all(qf.mix_of(items) == want for items, want in mix_cases)
    print(f"{'PASS' if ok_t and ok_un and ok_sum and ok_mix else 'FAIL'} by-task rollup: qtc-fixture {t['n']} sessions, ${t['total']:.4f} (opus {t['by_fam'].get('opus', (0,))[0]:.4f}, haiku {t['by_fam'].get('haiku', (0,))[0]:.4f}), "
          f"est 5h {t['est5']} / 7d {t['est7']} %, plan {t['plan']:.4f}, mix {t['mix']}, src {dict(t['src'])}; untagged {un['sessions']} sessions ${un['usd']:.3f}, of them {un['worker']} worker ${un['worker_usd']:.3f}; mix cases {sum(qf.mix_of(i) == w for i, w in mix_cases)}/{len(mix_cases)}")
    return int(not (ok_parse and ok_child and ok_t and ok_un and ok_sum and ok_mix))


def check_codex():
    """Codex platform on synthetic rollouts (temp files only). Expected values are hand arithmetic from the construction, never from the code under test.
    Prices per MTok (quota_parse_codex.CODEX_PRICE): gpt-6.1-sol 2 in / 10 out / 0.1 cached; gpt-6-luna 0.1 / 0.5 / 0.01, above 272K input 0.2 / 0.75 / 0.02.
    resp-1 gpt-6.1-sol 1000 in (400 cached) 200 out: 600 x 2 + 200 x 10 + 400 x 0.1 = 3240 per MTok -> $0.00324.
    resp-2 gpt-6-luna 300000 in (above 272K) 1000 out: 300000 x 0.2 + 1000 x 0.75 = 60750 per MTok -> $0.06075.
    resp-5 gpt-6.1-sol 2000 in 0 out: $0.004; resp-1 again in the second file: a duplicate, not counted.
    resp-3 has no turn_context (no model); resp-4 is codex-auto-review (no price): both unpriced.
    Readings in file A: codex 5 h 12.5 % at +30 s; premium at +90 s (ignored); codex 10080-min window in the primary slot 20.0 % at +150 s; null at +200 s.
    Second file (mtime +400 s, after file A's +300 s): no reading; its turn_context joins a response in the same file.
    Third file (path order between A and B, mtime +350 s): a reading equal to file A's +30 s one; the time-ordered backfill drops it, a file-order collapse would keep it (3 rows)."""
    import tempfile
    B = int(datetime(2026, 11, 24, tzinfo=timezone.utc).timestamp())  # independent calendar calculation
    iso = lambda t: datetime.fromtimestamp(t, timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000Z")
    tc = lambda t, turn, model: {"type": "turn_context", "timestamp": iso(t), "payload": {"turn_id": turn, "model": model}}
    tu = lambda t, rid, turn, inp, cached, out: {"type": "token_usage_record", "timestamp": iso(t),
                                                  "payload": {"response_id": rid, "turn_id": turn, "usage": {"input_tokens": inp, "cached_input_tokens": cached, "output_tokens": out}}}
    win = lambda used, minutes, reset: {"used_percent": used, "window_minutes": minutes, "resets_at": reset}
    rl = lambda t, limit, **slots: {"type": "event_msg", "timestamp": iso(t), "payload": {"type": "token_count", "rate_limits": None if limit is None else {"limit_id": limit, **slots}}}
    file_a = [{"type": "session_meta", "timestamp": iso(B), "payload": {"id": "synth-a"}}, tc(B, "turn-A", "gpt-6.1-sol"), tc(B, "turn-B", "gpt-6-luna"), tc(B, "turn-C", "codex-auto-review"),
              rl(B + 30, "codex", primary=win(12.5, 300, B + 18000), secondary=win(40.0, 10080, B + 604800)),
              tu(B + 60, "resp-1", "turn-A", 1000, 400, 200), rl(B + 90, "premium", primary=win(99.0, 300, B + 18000)),
              tu(B + 120, "resp-2", "turn-B", 300000, 0, 1000), tu(B + 130, "resp-3", "turn-X", 100, 0, 10), tu(B + 135, "resp-4", "turn-C", 500, 100, 50),
              rl(B + 150, "codex", primary=win(20.0, 10080, B + 604800), secondary=None), rl(B + 200, None)]
    file_b = [tc(B + 200, "turn-A", "gpt-6.1-sol"), tu(B + 60, "resp-1", "turn-A", 1000, 400, 200), tu(B + 240, "resp-5", "turn-A", 2000, 0, 0)]
    file_c = [rl(B + 40, "codex", primary=win(12.5, 300, B + 18000), secondary=win(40.0, 10080, B + 604800))]  # equal to file A's +30 s reading, between A's readings
    with tempfile.TemporaryDirectory() as d:
        day = os.path.join(d, "sessions", "2026", "11", "24")
        os.makedirs(day)
        pa = os.path.join(day, "rollout-2026-11-24T00-00-00-synth-a.jsonl")
        pb = os.path.join(day, "rollout-2026-11-24T06-00-00-synth-b.jsonl")
        pc = os.path.join(day, "rollout-2026-11-24T03-00-00-synth-c.jsonl")  # path order A, C, B
        for p, lines, mt in ((pa, file_a, B + 300), (pb, file_b, B + 400), (pc, file_c, B + 350)):
            open(p, "w", encoding="utf-8").write("".join(json.dumps(x) + "\n" for x in lines))
            os.utime(p, (mt, mt))
        root = d
        spend_a, readings_a, _ = qc.parse_rollout(pa)
        by_id = {s[0]: s for s in spend_a}
        r1, r2 = by_id["resp-1"], by_id["resp-2"]
        p1 = r1[3] == (600, 200, 400, 0, 0) and r1[2] == "gpt-6.1-sol" and abs(r1[4] - 0.00324) < 1e-12
        p2 = r2[3] == (300000, 1000, 0, 0, 0) and abs(r2[4] - 0.06075) < 1e-12
        p3 = by_id["resp-3"][2] is None and by_id["resp-3"][4] is None and by_id["resp-4"][2] == "codex-auto-review" and by_id["resp-4"][4] is None
        p4 = readings_a == [(B + 30, {"5h": (12.5, B + 18000), "7d": (40.0, B + 604800)}), (B + 150, {"7d": (20.0, B + 604800)})]
        print(f"{'PASS' if p1 and p2 and p3 and p4 else 'FAIL'} codex parse: resp-1 {r1[3]} ${r1[4]:.5f} (hand 0.00324), resp-2 above-tier ${r2[4]:.5f} (hand 0.06075), "
              f"unjoined and unpriced kept as None ({p3}), readings by window_minutes with premium and null dropped ({p4})")
        unp = {}
        recs = q.load_codex(0, root=root, unpriced=unp, auth="chatgpt")  # hand: codex-auto-review is free under a ChatGPT sign-in (CODEX_FREE)
        total = sum(r[4] for r in recs)
        s1 = len(recs) == 4 and abs(total - 0.06799) < 1e-12 and sum(1 for r in recs if r[1] == "gpt-6.1-sol") == 2 and unp == {q.NO_TURN: 1} and [r[4] for r in recs if r[1] == "codex-auto-review"] == [0.0]
        recs_s = q.load_codex(B + 100, root=root, auth="chatgpt")
        s2 = len(recs_s) == 3 and abs(sum(r[4] for r in recs_s) - 0.06475) < 1e-12  # since drops resp-1 (+60 s); its duplicate in file B drops too; resp-4 (free, $0) stays
        lr = qc.latest_reading(root)
        s3 = lr == (B + 150, {"7d": (20.0, B + 604800)})
        bf = [(r["t"], r["used5"], r["used7"]) for r in qs.backfill_rows(root)]
        s4 = bf == [(B + 30, 12.5, 40.0), (B + 150, None, 20.0)]
        print(f"{'PASS' if s1 and s2 and s3 and s4 else 'FAIL'} codex spend: 3 priced + 1 free responses ${total:.5f} (hand 0.06799 = 0.00324 + 0.06075 + 0.004 + 0), dedup by response_id "
              f"(gpt-6.1-sol 2 responses), unpriced {unp} (hand NO_TURN 1), since +100 s -> {len(recs_s)} responses (hand 3), newest reading {lr is not None and lr[0] - B} s (hand +150), backfill rows {bf}")
        claude_log, mixed = os.path.join(d, "usage-log.jsonl"), os.path.join(d, "mixed.jsonl")
        open(claude_log, "w", encoding="utf-8").write(json.dumps({"t": B, "used5": 5, "reset5": B + 18000, "used7": 3, "reset": B + 604800, "acct": "A"}) + "\n"
                                                      + json.dumps({"t": B + 60, "platform": "codex", "acct": "codex", "used5": None, "reset5": None, "used7": 20.0, "reset": B + 604800}) + "\n")
        c1 = [r["acct"] for r in q.load_samples(0, log=claude_log)] == ["A"]
        c2 = [r["acct"] for r in q.load_samples(0, log=claude_log, platform="codex")] == ["codex"]
        row = qs.codex_row(B + 200, B + 150, {"7d": (20.0, B + 604800)}, B + 200)
        c3 = row == {"t": B + 200, "platform": "codex", "acct": "codex", "read_t": B + 150, "used5": None, "reset5": None, "used7": 20.0, "reset": B + 604800}
        c4 = qs.codex_row(B + 200, B + 150, {"7d": (20.0, B + 604800)}, B + 604800)["used7"] is None  # reset == now: the window has reset
        open(mixed, "w", encoding="utf-8").write(json.dumps({"t": B, "acct": "A"}))  # no trailing newline
        q.append_rows(mixed, [row])
        lines = open(mixed, encoding="utf-8").read().splitlines()
        c5 = len(lines) == 2 and json.loads(lines[1])["platform"] == "codex"
        print(f"{'PASS' if c1 and c2 and c3 and c4 and c5 else 'FAIL'} codex rows: claude filter {c1}, codex filter {c2}, sampler row {c3}, window reset at now -> None {c4}, "
              f"append after a log without trailing newline keeps lines apart {c5}")
    return int(not (p1 and p2 and p3 and p4 and s1 and s2 and s3 and s4 and c1 and c2 and c3 and c4 and c5))


def codex_archived_selftest():
    """Archived Codex rollouts ($CODEX_HOME/archived_sessions/rollout-*.jsonl, flat): a delegated session lying only in archived_sessions appears with its Task name, spend and reading;
    the same rollout present in both sessions/ and archived_sessions/ counts once (dedup by response_id); a brief behind T3's sender prefix is delegated with its Task name, prefix stripped.
    Breaks: archived_dir_dropped (ROLLOUT_DIRS without archived_sessions) turns all three red; sender_kept (T3_SENDER_RE never matches) turns t3_sent red only. -> 1 on FAIL."""
    B = int(datetime(2026, 11, 24, tzinfo=timezone.utc).timestamp())
    iso = lambda ts: datetime.fromtimestamp(ts, timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000Z")
    meta = lambda sid: {"type": "session_meta", "timestamp": iso(B), "payload": {"id": sid, "source": "vscode", "cwd": "C:\\w\\proj"}}
    user = lambda text: {"type": "response_item", "timestamp": iso(B), "payload": {"type": "message", "role": "user", "content": [{"type": "input_text", "text": text}]}}
    tc = lambda t, turn, model: {"type": "turn_context", "timestamp": iso(t), "payload": {"turn_id": turn, "model": model}}
    tu = lambda t, rid, turn, inp, out: {"type": "token_usage_record", "timestamp": iso(t),
                                         "payload": {"response_id": rid, "turn_id": turn, "usage": {"input_tokens": inp, "cached_input_tokens": 0, "output_tokens": out}}}
    rl = lambda t, u5: {"type": "event_msg", "timestamp": iso(t), "payload": {"type": "token_count", "rate_limits": {"limit_id": "codex", "primary": {"used_percent": u5, "window_minutes": 300, "resets_at": B + 18000}}}}
    # arch-only: gpt-6.1-sol 1000 in (2/MTok) + 500 out (10/MTok) = $0.007; newest reading at +500 s
    arch_lines = [meta("arch-1"), user("Act as the implementer sub-agent for this task.\n\nRole: implementer\nTask: arch-task\n\nGoal: x"),
                  tc(B, "turn-a", "gpt-6.1-sol"), tu(B + 100, "arch-r1", "turn-a", 1000, 500), rl(B + 500, 33.0)]
    # dup: gpt-6.1-sol 2000 in + 0 out = $0.004; identical file in sessions/2026/11/24 and archived_sessions
    dup_lines = [meta("dup-1"), user("Act as the implementer sub-agent for this task.\n\nRole: implementer\nTask: dup-task\n\nGoal: y"),
                 tc(B, "turn-d", "gpt-6.1-sol"), tu(B + 200, "dup-r1", "turn-d", 2000, 0), rl(B + 200, 11.0)]
    # t3-sent: T3's sender prefix before the brief (delegate_task); gpt-6.1-sol 500 in + 0 out = $0.001; reading older than arch's
    sent_lines = [meta("sent-1"), user('[T3 Code: the agent in T3 thread "pm-thread-1" sent this message, not the user.]\n\nAct as the review sub-agent for this task.\n\nRole: reviewer\nTask: sent-task\n'),
                  tc(B, "turn-s", "gpt-6.1-sol"), tu(B + 300, "sent-r1", "turn-s", 500, 0), rl(B + 300, 22.0)]
    with tempfile.TemporaryDirectory() as d:
        sdir = os.path.join(d, "sessions", "2026", "11", "24")
        adir = os.path.join(d, "archived_sessions")
        os.makedirs(sdir)
        os.makedirs(adir)
        p_arch = os.path.join(adir, "rollout-2026-11-24T01-00-00-arch.jsonl")
        p_dup_s = os.path.join(sdir, "rollout-2026-11-24T02-00-00-dup.jsonl")
        p_dup_a = os.path.join(adir, "rollout-2026-11-24T02-00-00-dup.jsonl")
        p_sent = os.path.join(adir, "rollout-2026-11-24T03-00-00-sent.jsonl")
        for p, ls, mt in ((p_arch, arch_lines, B + 500), (p_dup_s, dup_lines, B + 200), (p_dup_a, dup_lines, B + 200), (p_sent, sent_lines, B + 300)):
            open(p, "w", encoding="utf-8").write("".join(json.dumps(x, separators=(",", ":")) + "\n" for x in ls))
            os.utime(p, (mt, mt))

        def cases():
            paths = qc.rollout_paths(d)
            recs, sess, _ = q.codex_usage(0, d, auth="chatgpt")
            by_task = qpool.spend_groups(recs, lambda r: sess[r[2]]["task"])
            tr_r, tr_g = codex_truth(B + 1000, d, auth="chatgpt")
            lr = qc.latest_reading(d)
            c = {
                "archived_only": ("arch-task" in by_task and by_task["arch-task"]["n"] == 1 and abs(by_task["arch-task"]["usd"] - 0.007) < 1e-12
                                  and any(g[1] == "delegated" and g[2] == "arch-task" for g in tr_g) and lr == (B + 500, {"5h": (33.0, B + 18000)})),
                "both_places_once": (len(paths) == 4 and len(recs) == 3 and len(tr_r) == 3
                                     and "dup-task" in by_task and by_task["dup-task"]["n"] == 1 and abs(by_task["dup-task"]["usd"] - 0.004) < 1e-12
                                     and abs(sum(r[4] for r in recs) - 0.012) < 1e-12),
                "t3_sent": (sess.get(p_sent, {}).get("delegated") is True and "sent-task" in by_task and abs(by_task["sent-task"]["usd"] - 0.001) < 1e-12
                            and not sess[p_sent]["first"].startswith("[T3") and any(g[0] == p_sent and g[1] == "delegated" and g[2] == "sent-task" for g in tr_g)),
            }
            for k, ok in c.items():
                print(f"{'PASS' if ok else 'FAIL'} codex archived {k}: paths {len(paths)}, recs {len(recs)}, tasks {sorted(by_task)}, latest {lr and lr[0] - B}")
            return {k for k, ok in c.items() if not ok}

        ok_hand = not cases()
        saved, saved_re, saved_store = qc.ROLLOUT_DIRS, qc.T3_SENDER_RE, q._store
        try:
            qc.ROLLOUT_DIRS = ("sessions",)  # break: archived_dir_dropped
            dropped = broken(cases)
            qc.ROLLOUT_DIRS = saved
            qc.T3_SENDER_RE, q._store = re.compile(r"(?!)"), lambda: None  # break: sender_kept (prefix not recognised); no store, else the cached parse of these files hides the break
            unsent = broken(cases)
        finally:
            qc.ROLLOUT_DIRS, qc.T3_SENDER_RE, q._store = saved, saved_re, saved_store
    caught = dropped == {"archived_only", "both_places_once", "t3_sent"} and unsent == {"t3_sent"}
    ok = ok_hand and caught
    print(f"{'PASS' if ok else 'FAIL'} codex archived selftest: hand cases {ok_hand}, break archived_dir_dropped caught {sorted(dropped)}, break sender_kept caught {sorted(unsent)}")
    return int(not ok)


def free_selftest():
    """Free-model rule (quota_parse_codex.CODEX_FREE, quota_lib.fit_left_out) on synthetic rollouts; hand values from the construction, never the code under test.
    c0 is_free: free under a ChatGPT sign-in from 2026-10-06 (local midnight) only: not under an API key, not before that date, not for gpt-6.1-sol.
    c1 free model only: one response, 1000 in 500 out -> $0.0, not unpriced; its 5 h interval left out under "exclude", kept under "keep".
    c2 free + priced: + gpt-6.1-sol 1000 in 2000 out = (1000 x 2 + 2000 x 10) / 1e6 = $0.022 in the same interval: left out under "exclude", kept under "keep".
    c3 API key, same responses: codex-auto-review unpriced (usd None), left out under both rules; sol $0.022.
    Each case also runs once broken (its condition or rule replaced): the case must fail. -> 1 on FAIL."""
    import tempfile
    B = int(datetime(2026, 11, 24, tzinfo=timezone.utc).timestamp())  # independent calendar calculation
    iso = lambda t: datetime.fromtimestamp(t, timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000Z")
    tc = lambda t, turn, model: {"type": "turn_context", "timestamp": iso(t), "payload": {"turn_id": turn, "model": model}}
    tu = lambda t, rid, turn, inp, cached, out: {"type": "token_usage_record", "timestamp": iso(t), "payload": {"response_id": rid, "turn_id": turn, "usage": {"input_tokens": inp, "cached_input_tokens": cached, "output_tokens": out}}}
    free_lines = [tc(B, "turn-C", "codex-auto-review"), tu(B + 100, "f-1", "turn-C", 1000, 0, 500)]
    mixed_lines = free_lines + [tc(B, "turn-S", "gpt-6.1-sol"), tu(B + 200, "p-1", "turn-S", 1000, 0, 2000)]
    iv_free = [(B, B + 1800, {}, 1.0)]  # one 5 h interval holding f-1 only
    iv_mixed = [(B, B + 1800, {"gpt-6.1-sol": 0.022}, 1.0)]  # holds f-1 (+100 s) and p-1 (+200 s)
    on, before = datetime(2026, 10, 6, 12).timestamp(), datetime(2026, 10, 5, 12).timestamp()  # noon: the date itself is local midnight
    text = {"c0": "is_free: ChatGPT sign-in from 2026-10-06 only", "c1": "free only: $0.0, not unpriced, left out under exclude, kept under keep",
            "c2": "free + priced: sol $0.022, interval left out under exclude, kept under keep", "c3": "API key: codex-auto-review unpriced, left out under both rules, sol $0.022"}
    with tempfile.TemporaryDirectory() as d:
        roots = {}
        for name, ls in (("free", free_lines), ("mixed", mixed_lines)):
            day = os.path.join(d, name, "sessions", "2026", "11", "24")
            os.makedirs(day)
            open(os.path.join(day, f"rollout-{name}.jsonl"), "w", encoding="utf-8").write("".join(json.dumps(x) + "\n" for x in ls))
            roots[name] = os.path.join(d, name)

        def cases():
            """Runs the four cases, one PASS/FAIL line each -> the failing labels."""
            recs_f = q.codex_usage(0, roots["free"], "chatgpt")[0]
            recs_m = q.codex_usage(0, roots["mixed"], "chatgpt")[0]
            recs_k = q.codex_usage(0, roots["mixed"], "apikey")[0]
            usd = lambda recs, m: [r[4] for r in recs if r[1] == m]
            left = lambda ivs, recs, rule: len(q.split_priced(ivs, recs, rule)[1])
            kept = lambda ivs, recs, rule: len(q.split_priced(ivs, recs, rule)[0])
            c = {
                "c0": qc.is_free("codex-auto-review", B, "chatgpt") and not qc.is_free("codex-auto-review", B, "apikey") and qc.is_free("codex-auto-review", on, "chatgpt")
                      and not qc.is_free("codex-auto-review", before, "chatgpt") and not qc.is_free("gpt-6.1-sol", B, "chatgpt"),
                "c1": len(recs_f) == 1 and usd(recs_f, "codex-auto-review") == [0.0] and left(iv_free, recs_f, "exclude") == 1 and kept(iv_free, recs_f, "keep") == 1,
                "c2": len(recs_m) == 2 and abs(usd(recs_m, "gpt-6.1-sol")[0] - 0.022) < 1e-12 and usd(recs_m, "codex-auto-review") == [0.0]
                      and left(iv_mixed, recs_m, "exclude") == 1 and kept(iv_mixed, recs_m, "keep") == 1,
                "c3": usd(recs_k, "codex-auto-review") == [None] and abs(usd(recs_k, "gpt-6.1-sol")[0] - 0.022) < 1e-12
                      and left(iv_mixed, recs_k, "exclude") == 1 and left(iv_mixed, recs_k, "keep") == 1,
            }
            for k, ok in c.items():
                print(f"{'PASS' if ok else 'FAIL'} free rule {k}: {text[k]}")
            return {k for k, ok in c.items() if not ok}

        ok_hand = not cases()
        caught, saved = {}, (qc.is_free, q.fit_left_out)
        try:
            qc.is_free = lambda model, t, auth: False  # the free condition never holds
            caught["c1"] = "c1" in broken(cases)
        finally:
            qc.is_free = saved[0]
        try:
            q.fit_left_out = lambda r, rule="exclude": r[4] is None  # a free response is never left out
            caught["c2"] = "c2" in broken(cases)
        finally:
            q.fit_left_out = saved[1]
        try:
            qc.is_free = lambda model, t, auth: model in qc.CODEX_FREE  # the sign-in is ignored
            caught["c3"] = "c3" in broken(cases)
        finally:
            qc.is_free = saved[0]
    missed = sorted(k for k, v in caught.items() if not v)
    ok = ok_hand and not missed
    print(f"{'PASS' if ok else 'FAIL'} free rule: hand cases {'all hold' if ok_hand else 'with a failure'}, broken copies caught {len(caught) - len(missed)}/{len(caught)} (missed {missed})")
    return int(not ok)


class _VerdictTap(io.TextIOBase):
    """selftest stdout: forwards every line, counts verdicts at line start: 'PASS ' and 'FAIL '. '  expected FAIL ' lines (broken()) are counted apart, never as failures."""

    def __init__(self, out):
        self.out, self.buf, self.passes, self.fails, self.expected = out, "", 0, 0, 0

    def write(self, s):
        self.out.write(s)
        self.buf += s
        while "\n" in self.buf:
            line, self.buf = self.buf.split("\n", 1)
            self.passes += line.startswith("PASS ")
            self.fails += line.startswith("FAIL ")
            self.expected += line.startswith("  expected FAIL ")
        return len(s)

    def flush(self):
        self.out.flush()


def broken(fn, *args, **kwargs):
    """Run a check on a deliberately broken input: its output prints as '  expected ...' lines (detections, not verdicts); returns its value."""
    buf = io.StringIO()
    with contextlib.redirect_stdout(buf):
        r = fn(*args, **kwargs)
    for line in buf.getvalue().splitlines():
        print("  expected " + line)
    return r


def selftest():
    """Every block's verdict counts: the block returns (_selftest_blocks, summed) and every PASS/FAIL line printed (a printed FAIL fails the run even when its return is 0).
    broken() runs are expected detections: they print '  expected ...' and fail nothing. -> 1 on any unexpected FAIL or block return."""
    tap = _VerdictTap(sys.stdout)
    with contextlib.redirect_stdout(tap):
        blocks = _selftest_blocks()
    print(f"selftest verdicts: {tap.passes} PASS, {tap.fails} FAIL, {tap.expected} expected detections (broken inputs); block returns sum {blocks}")
    return int(bool(blocks) or tap.fails > 0)


def plan_selftest():
    """Plan resolver through the real CLIs, loaders replaced by a synthetic log: pooling stays within a plan. -> 1 on FAIL.
    Construction: A accounts.json max5x (its CLI tier "pro" loses), B accounts.json "Max 5x" (= max5x), C accounts.json pro, D unlisted with CLI tier "max 20x" (= max20x), E neither (unknown plan, never pooled).
    Every account spends $1/min of opus for 6 h; used rises 1 point every n minutes, so true %/$ = 1/n: A, B n = 20 (0.05), C n = 4 (0.25), D n = 10 (0.10), E n = 5 (0.20).
    A 3600 s interval then rises exactly 60/n points: each plan's pooled fit is exact, any cross-plan mix is not."""
    import tempfile, types
    base = 1794682800
    step = {SYN_A: 20, SYN_B: 20, SYN_C: 4, SYN_D: 10, SYN_E: 5}
    truth = {"max5x": 0.05, "pro": 0.25, "max20x": 0.10, f"unknown-{SYN_E}": 0.20}
    members = {"max5x": [SYN_A, SYN_B], "pro": [SYN_C], "max20x": [SYN_D], f"unknown-{SYN_E}": [SYN_E]}
    pol = {SYN_A: {"plan": "max5x"}, SYN_B: {"plan": "Max 5x"}, SYN_C: {"plan": "pro"}}
    rows = [{"t": base + k + i * 60, "used5": i // n, "used7": i // n, "reset5": base + 86400, "reset": base + 86400 * 3, "acct": ac, "fable7": None}
            for k, (ac, n) in enumerate(step.items()) for i in range(361)]
    rows.sort(key=lambda r: r["t"])
    recs = [(base + i * 60 + 30, "opus", f"s-{ac}", (1000, 0, 0, 0, 0), 1.0, ac) for i in range(360) for ac in step]
    sess = {f"s-{ac}": {"project": "p", "machine": q.LOCAL, "child": False, "parent": None, "title": "", "prompt": f"prompt {ac}", "first": "", "delegated": True, "id": f"s-{ac}", "acct": ac,
                        "task": "shared", "phase": None, "task_src": "line"} for ac in step}
    saved = {n: getattr(q, n) for n in ("load_samples", "load_usage", "load_meters", "policies", "configure", "usage_roots", "PLATFORM_USAGE")}
    saved_entries = _paths.account_entries
    argv = sys.argv
    bad = 0

    def check(name, ok, detail=""):
        nonlocal bad
        bad += not ok
        print(f"{'PASS' if ok else 'FAIL'} plans: {name} {detail}")

    def cli(mod, *args):
        sys.argv = ["x", *args]
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            mod.main()
        return buf.getvalue()
    try:
        q.load_samples = lambda since=0, log=None, platform=q.DEFAULT_PLATFORM: [dict(r) for r in rows if r["t"] >= since] if platform == q.DEFAULT_PLATFORM else []
        loads = []  # every source read: ("claude", since) per transcript pass, platform per other-platform load
        q.load_usage = lambda since=0, **kw: (loads.append(("claude", since)), ([r for r in recs if r[0] >= since], sess))[1]
        q.load_meters = lambda platform=q.DEFAULT_PLATFORM, since=0, log=None: []
        q.PLATFORM_USAGE = {p: (lambda since=0, p=p: (loads.append(p), ([], {}, {}))[1]) for p in saved["PLATFORM_USAGE"]}
        q.policies = lambda: pol
        q.configure = lambda **kw: None  # the caller has the cache off; the CLIs must not turn it on
        q.usage_roots = lambda: [(q.LOCAL, "")]
        _paths.account_entries = lambda home=_paths.HOME: [{"acct": SYN_A, "tier": "pro"}, {"acct": SYN_D, "tier": "max 20x"}]  # lib/account.mjs candidates: A's CLI tier loses to its plan, D's names one
        q.detected_plans.cache_clear()
        got = {k: sorted({r["acct"] for r in v}) for k, v in q.by_plan(rows, pol).items()}
        check("grouping", got == members, str(got))
        got_plan = {ac: q.plan_of(pol, ac) for ac in step}
        check("plan resolver: accounts.json first, canon, detected tier, neither", got_plan == {SYN_A: "max5x", SYN_B: "max5x", SYN_C: "pro", SYN_D: "max20x", SYN_E: None}, str(got_plan))
        out = cli(qf, "--window", "3600", "--min-acct", "1")
        pooled = {m.group(1): float(m.group(2)) for m in re.finditer(r"^== pooled plan (\S+) .*\n(?:(?!==).*\n)*?  opus: ([\d.]+) %/\$", out, re.M)}
        alone = {m.group(1): float(m.group(2)) for m in re.finditer(r"^== unknown plan, not pooled: acct (\S+):.*\n(?:(?!==).*\n)*?  opus: ([\d.]+) %/\$", out, re.M)}
        check("quota_fit pooled lines", pooled == {"max5x": 0.05, "pro": 0.25, "max20x": 0.10} and alone == {SYN_E: 0.20} and "== pooled:" not in out, f"{pooled} unknown {alone}")
        out = cli(qf, "--by-task", "--window", "3600")
        w5 = {m.group(1): float(m.group(2)) for m in re.finditer(r"^== plan (\S+)\nweights %/\$ \(pooled[^)]*\): 5h opus ([\d.]+)", out, re.M)}
        est = [float(v) for v in re.findall(r"^shared .*?est 5h ([\d.]+)", out, re.M)]  # $360 per account x the plan's weight; max5x holds two accounts
        check("quota_fit --by-task per plan", w5 == truth and sorted(est) == [36.0, 36.0, 72.0, 90.0], f"weights {w5} est {est}")
        loads.clear()
        pages = qr.build_pages(types.SimpleNamespace(since=str(base), out=None, window5=3600, window7=3600, top=15, rate5=RATE_S["5h"], rate7=RATE_S["7d"]))
        check("report pages", list(pages) == list(truth), str(list(pages)))
        check("each source read once per run (not per plan page)", sorted(map(str, loads)) == sorted(map(str, [("claude", float(base)), *saved["PLATFORM_USAGE"]])), str(loads))
        for key, page in pages.items():
            fit = {k: v[0] for k, v in fit_rows(plain(page).split('<h2 id="sec-fit"', 1)[1].split("<h2", 1)[0]).items() if k[1] is None}
            tbl = re.search(r'<table class="accts"[^>]*>(.*?)</table>', page, re.S).group(1)
            shown = {ac for ac in step if f"<td>{ac}</td>" in tbl}
            tiles = {ac for ac in step if f'data-platform="claude" data-acct="{ac}" data-quota' in page}
            others = [ac for ac in step if ac not in members[key] and f"s-{ac}" in page]
            check(f"page {key}", shown == set(members[key]) == tiles and fit.get(("5h", None, "opus")) == truth[key] == fit.get(("7d", None, "opus")) and f'data-plan="{key}"' in page and not others,
                  f"accounts {sorted(shown)} tiles {sorted(tiles)} pooled {fit} foreign sessions {others}")
            badges = set(re.findall(r'<div class="mk"><span class="icw" data-tier="([^"]*)">', page))
            want_tier = {"max5x": "max 5x", "pro": "pro", "max20x": "max 20x"}.get(key)
            check(f"tier badge {key}", badges == ({want_tier} if want_tier else set()), f"tile badges {badges}")  # plan_of: accounts.json first (A's CLI tier loses), else the detected tier; unknown = no badge
        # one file: a tab per plan, each page whole in its pane; labels name no account id; marks fall back to letters without an icons dir
        with tempfile.TemporaryDirectory() as d:
            rep = qr.report_html(pages, pol, icon_dir=d)
            shell = re.sub(r'srcdoc="[^"]*"', "", rep)
            labels = re.findall(r'<label for="pl-\d+" data-plan="[^"]*">(.*?)</label>', shell, re.S)
            tiers = [(re.search(r'data-tier="([^"]*)"', lb) or [None, None])[1] for lb in labels]
            check("report file tabs", report_pages(rep) == pages and len(labels) == 4 and tiers == ["max 5x", "pro", "max 20x", None] and qr.t("tab_unknown", n=1) in plain(labels[3])
                  and not any(ac in htmllib.unescape(re.sub(r"<[^>]*>", "", lb)) for ac in step for lb in labels) and check_report_shell(rep, pages) == 0, f"tabs {[plain(x) for x in labels]} tiers {tiers}")
            sym = re.search(r'<symbol id="ic-claude".*?</symbol>', shell, re.S).group(0)
            check("icon fallback: letter mark", "<text" in sym and ">C</text>" in sym, sym[:120])
            f = os.path.join(d, "report.html")
            with open(f, "w", encoding="utf-8") as fh:
                fh.write(rep)
            dom = render(f, "tabcheck")
        inner = [htmllib.unescape(x) for x in re.findall(r'<div class="pane" data-plan="[^"]*" data-inner="([^"]*)"', dom)]
        want_lang = qr.LANG
        ok = len(inner) == 4 and all(x.split("|")[0] == want_lang and int(x.split("|")[1]) > 0 and x.split("|")[2] == "" for x in inner)
        check("report file renders every tab", ok, f"panes lang|stamped slots|error: {inner} (want lang {want_lang})")
        flagged = lambda: sorted({o[4] for o in qs_series.series(base, 3600) if o[5]})
        kept_apart = flagged()
        q.policies = lambda: {ac: {"plan": "one"} for ac in (SYN_A, SYN_B, SYN_C, SYN_D)}  # control: A-D one plan -> the odd rates are flagged against the mixed fit (E stays unknown: its own group)
        mixed = flagged()
        q.policies = lambda: pol
        check("quota_series flags per plan", kept_apart == [] and mixed != [], f"per plan {kept_apart}, mixed control {mixed}")
        # memo: both plans through one cache file = the uncached fits (its keys are the exact intervals, so plans cannot share an entry)
        ivs = {k: q.intervals(v, q.spend_buckets(recs), "5h", 3600) for k, v in q.by_plan(rows, pol).items()}
        ref = {k: q.fit(v) for k, v in ivs.items()}
        with tempfile.TemporaryDirectory() as d:
            saved["configure"](path=os.path.join(d, "cache.bin"))
            try:
                warm = [{k: q.fit(v) for k, v in ivs.items()} for _ in range(2)]
            finally:
                saved["configure"](enabled=False)
        check("cache keeps plans apart", warm == [ref, ref] and ref["max5x"] != ref["pro"])
    finally:
        sys.argv = argv
        _paths.account_entries = saved_entries
        q.detected_plans.cache_clear()
        for n, v in saved.items():
            setattr(q, n, v)
    return int(bool(bad))


GOOD_SVG = '<svg role="img" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg"><title>X</title><path d="M12 0L24 24H0z"/></svg>'


def png_bytes(n=1):
    """Valid n x n black RGB PNG built in memory (no image file in the repo)."""
    def chunk(kind, data):
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))
    rows = b"".join(b"\x00" + bytes(3 * n) for _ in range(n))  # filter byte 0 + black pixels per row
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", n, n, 8, 2, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(rows)) + chunk(b"IEND", b"")


def data_url(kind, raw):
    return f"data:image/{kind};base64,{base64.b64encode(raw).decode('ascii')}"


def raster_svg(href, attrs=""):
    """A user mark whose only drawable is one <image> (attrs: leading-space attribute text)."""
    return f'<svg viewBox="0 0 128 128" xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"><image{attrs} href="{href}"/></svg>'


def icons_selftest():
    """Marks: sanitiser keeps shapes and geometry only; a user SVG in the icons dir replaces the letter; --fetch-icons through a fake downloader (no network): saved, 404, unusable. -> 1 on FAIL."""
    import urllib.error
    bad = 0

    def check(name, ok, detail=""):
        nonlocal bad
        bad += not ok
        print(f"{'PASS' if ok else 'FAIL'} icons: {name} {detail}")
    evil = ('<svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" onload="alert(1)"><script>alert(2)</script>'
            '<style>path{fill:red}</style><path d="M0 0h24v24H0z" onclick="alert(3)" fill="url(https://x.test/a)" style="fill:red" transform="translate(1 1)"/>'
            '<g><circle cx="12" cy="12" r="5" xlink:href="https://x.test/b"/><foreignObject><div>x</div></foreignObject></g><image href="https://x.test/c.png"/><use href="#ic-openai"/>'
            '<a href="javascript:alert(4)"><rect width="1" height="1"/></a><rect width="2" height="2" fill="#f00" x="expression(alert(5))"/></svg>')
    sym = qr.mark_symbol("claude", evil) or ""
    leak = [w for w in ("script", "alert", "style", "onload", "onclick", "href", "url", "foreignObject", "image", "<use", "<a", "#f00", "expression", "x.test") if w.lower() in sym.lower()]
    check("sanitise", sym.startswith('<symbol id="ic-claude" viewBox="0 0 24 24"><g fill="currentColor">') and '<path d="M0 0h24v24H0z" transform="translate(1 1)"/>' in sym
          and '<circle cx="12" cy="12" r="5"/>' in sym and '<rect width="2" height="2"/>' in sym and not leak, f"leaked {leak}: {sym[:200]}")
    rejected = {k: qr.mark_symbol("claude", v) for k, v in {"doctype": '<!DOCTYPE svg [<!ENTITY x "y">]><svg viewBox="0 0 1 1"><path d="M0 0"/></svg>', "not svg": "<html><path d='M0 0'/></html>",
                                                           "no viewBox": '<svg><path d="M0 0"/></svg>', "no shape": '<svg viewBox="0 0 1 1"><script>1</script></svg>', "broken": "<svg viewBox=",
                                                           "huge": '<svg viewBox="0 0 1 1">' + " " * (qr.MARK_MAX + 1) + "</svg>"}.items()}
    check("reject", all(v is None for v in rejected.values()), str({k: v is None for k, v in rejected.items()}))
    with tempfile.TemporaryDirectory() as d:
        calls = []

        def get(url):
            calls.append(url)
            if "/googlegemini.svg" in url:
                raise urllib.error.HTTPError(url, 404, "Not Found", {}, None)
            return GOOD_SVG.encode()

        def fetch(g, dest):
            buf = io.StringIO()
            with contextlib.redirect_stdout(buf):
                n = qr.fetch_icons(dest, g)
            return n, buf.getvalue()
        n, out = fetch(get, d)
        want_urls = [qr.SIMPLE_ICONS_URL.format(ver=qr.SIMPLE_ICONS_VER, slug=sl) for sl in ("claude", "googlegemini")]  # the slugs checked against that release
        check("fetch", n == 1 and sorted(os.listdir(d)) == ["claude.svg"] and calls == want_urls and out.count("saved ") == 1 and out.count("missing ") == 3
              and "missing openai: no Simple Icons slug" in out and "missing gemini" in out and "404" in out and "missing antigravity" in out, f"saved {n}, files {sorted(os.listdir(d))}, calls {calls}, out {out!r}")
        with tempfile.TemporaryDirectory() as d2:
            n2, out2 = fetch(lambda url: b'<svg viewBox="0 0 24 24"><script>alert(1)</script></svg>', d2)
            check("fetch: unusable SVG not saved", n2 == 0 and os.listdir(d2) == [] and out2.count("not a usable SVG") == 2, out2)
        defs = qr.icon_defs(d)
        cl = re.search(r'<symbol id="ic-claude".*?</symbol>', defs).group(0)
        oa = re.search(r'<symbol id="ic-openai".*?</symbol>', defs).group(0)
        check("dropped SVG replaces the letter", "<path" in cl and "<text" not in cl and "<text" in oa, f"claude {cl[:80]} openai {oa[:60]}")
    # raster <image>: kept only as a base64 png/jpeg/webp data URL with matching magic, rebuilt from the parsed values
    PNG, JPEG, WEBP = png_bytes(), b"\xff\xd8\xff\xe0" + bytes(32) + b"\xff\xd9", b"RIFF" + struct.pack("<I", 12) + b"WEBPVP8L" + bytes(4)  # JPEG/WEBP: magic only, the sanitiser never decodes
    png_href = data_url("png", PNG)
    want = f'<image x="1" y="2" width="126" height="124" preserveAspectRatio="xMidYMid meet" href="{png_href}"/>'
    got = qr.mark_symbol("antigravity", raster_svg(png_href, ' x=" 1 " y="2" width="126" height="124" preserveAspectRatio="xMidYMid   meet"')) or ""
    check("image: png kept, rebuilt from parsed values", want in got, got[:160])
    check("image: jpeg and webp magic kept", all(f'href="{data_url(k, r)}"' in (qr.mark_symbol("antigravity", raster_svg(data_url(k, r))) or "") for k, r in (("jpeg", JPEG), ("webp", WEBP))))
    b64 = base64.b64encode(PNG).decode("ascii")
    check("image: wrapped base64 accepted, re-encoded", f'<image href="{png_href}"/>' in (qr.mark_symbol("antigravity", raster_svg("data:image/png;base64," + "\n  ".join(b64[i:i + 40] for i in range(0, len(b64), 40)))) or ""))
    xl = '<svg viewBox="0 0 128 128" xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"><image xlink:href="' + png_href + '"/></svg>'
    check("image: xlink:href accepted, emitted as href", f'<image href="{png_href}"/>' in (qr.mark_symbol("antigravity", xl) or ""))
    big = b"\x89PNG\r\n\x1a\n" + bytes(qr.MARK_IMG_MAX)  # magic ok, decoded size over the cap
    rejected = {"svg+xml": raster_svg(data_url("svg+xml", b"<svg/>")), "gif": raster_svg(data_url("gif", b"GIF89a" + bytes(10))),
                "https": raster_svg("https://x.test/c.png"), "relative": raster_svg("c.png"), "parent relative": raster_svg("../c.png"),
                "javascript": raster_svg("javascript:alert(1)"), "png holding jpeg": raster_svg(data_url("png", JPEG)),
                "jpeg holding png": raster_svg(data_url("jpeg", PNG)), "webp holding png": raster_svg(data_url("webp", PNG)),
                "truncated base64": raster_svg("data:image/png;base64,QUJ"), "href twice": raster_svg(png_href).replace("<image ", f'<image xlink:href="{png_href}" ', 1),
                "onload": raster_svg(png_href, ' onload="alert(1)"'), "style": raster_svg(png_href, ' style="fill:red"'), "id": raster_svg(png_href, ' id="x"'),
                "transform": raster_svg(png_href, ' transform="rotate(1)"'), "width with unit": raster_svg(png_href, ' width="10px"'),
                "bad aspect": raster_svg(png_href, ' preserveAspectRatio="xMidYMid bogus"'), "oversize in file": raster_svg(data_url("png", big))}
    got_rej = {k: qr.mark_symbol("antigravity", v) for k, v in rejected.items()}
    check("image: rejected forms dropped", all(v is None for v in got_rej.values()), str([k for k, v in got_rej.items() if v is not None]))
    check("image: decoded over MARK_IMG_MAX rejected by mark_image", qr.mark_image(ET.fromstring(f'<image href="{data_url("png", big)}"/>')) is None)
    check("--help names --fetch-icons", "--fetch-icons" in qr_help())
    return bad


def qr_help():
    buf = io.StringIO()
    argv = sys.argv
    sys.argv = ["quota_report.py", "--help"]
    try:
        with contextlib.redirect_stdout(buf):
            qr.main()
    except SystemExit:
        pass
    finally:
        sys.argv = argv
    return buf.getvalue()


def samples_selftest():
    """load_samples on a damaged log: malformed rows skipped and counted on one stderr line per log, valid rows kept, nothing raised. -> 1 on FAIL."""
    good = [{"t": 1000 + i, "used7": i, "used5": None, "acct": SYN_A} for i in range(3)]
    damaged = ['{"t": "x", "used7": 1}', '{"t": 5, "used5": 1}', '{"t": 6, "used7": "9"}', '{"t": true, "used7": 1}', '{"t": 7, "used7": 1, "used5": "a"}', '[1, 2]',
               '{"t": 8, "used7": 1, "scoped": 3}', 'not json']  # 8 malformed
    with tempfile.TemporaryDirectory() as d:
        p = os.path.join(d, "usage-log.jsonl")
        with open(p, "w", encoding="utf-8") as f:
            f.write("\n".join([json.dumps(good[0]), *damaged, json.dumps(good[1]), json.dumps(good[2])]) + '\n{"t": 9, "us')  # unterminated last line: a write in progress, not counted
        err = io.StringIO()
        with contextlib.redirect_stderr(err):
            rows = q.load_samples(0, log=p)
            again = q.load_samples(0, log=p, platform="codex")
        lines = err.getvalue().splitlines()
    ok = [r["t"] for r in rows] == [1000, 1001, 1002] and again == [] and len(lines) == 1 and "skipped 8 malformed" in lines[0]
    print(f"{'PASS' if ok else 'FAIL'} usage log: damaged rows skipped and counted: kept {[r['t'] for r in rows]}, stderr {lines}")
    return int(not ok)


def _selftest_blocks():
    """Synthetic interleaved log (usage_refresh.py --all-accounts shape): A and B both sampled every 60 s for 6 h (A 10 s, B 20 s past each minute: < 30 s, so the sample nearest HH:00 is never a tie), separate reset times and used %;
    temp files only, never the real log. Expected (derived from the construction, not from the code under test): 361 samples from HH:00:10 to +6 h -> 6 clock hours per account; A +1 % per 30 samples = 2 %/h, B +1 % per 20 = 3 %/h."""
    import tempfile, json
    q.configure(enabled=False)  # synthetic checks never touch the real cache (cache_selftest tests it on its own file)
    base = 1794682800  # a whole UTC hour (divisible by 3600) -> whole local hour in any whole-hour zone
    lines = []
    for i in range(0, 6 * 60 + 1):
        lines.append(json.dumps({"t": base + 10 + i * 60, "used7": 10 + i // 30, "reset": base + 86400 * 3, "used5": 10 + i // 30, "reset5": base + 5 * 3600 + 7200, "acct": SYN_A}))
        lines.append(json.dumps({"t": base + 20 + i * 60, "used7": 2 + i // 20, "reset": base + 86400 * 4, "used5": 2 + i // 20, "reset5": base + 4 * 3600 + 7200, "acct": SYN_B}))
    with tempfile.TemporaryDirectory() as d:
        p = os.path.join(d, "usage-log.jsonl")
        open(p, "w").write("\n".join(lines))
        rows = q.load_samples(0, log=p)
    bad = check_spans(rows, "synthetic")
    by = q.intervals_by_acct(rows, {}, "5h", clock=True)
    du = {ac: [iv[3] for iv in ivs] for ac, ivs in by.items()}
    ok = {ac: len(v) for ac, v in by.items()} == {SYN_A: 6, SYN_B: 6} and set(du[SYN_A]) == {2} and set(du[SYN_B]) == {3}
    print(f"{'PASS' if ok else 'FAIL'} synthetic interleaved: clock intervals per account {[(a, len(v)) for a, v in by.items()]}, du A {sorted(set(du[SYN_A]))} (expect 2/h), B {sorted(set(du[SYN_B]))} (expect 3/h)")
    nsamp = q.intervals_by_acct(rows, {}, "5h", 1800)
    ok2 = all(len(v) == 12 for v in nsamp.values())  # 360 min / 30 min per account
    print(f"{'PASS' if ok2 else 'FAIL'} synthetic sample-anchored: {[(a, len(v)) for a, v in nsamp.items()]} (expect 12 each)")
    wins = {a.get("data-acct"): stamp_of(a)["wins"] for a, _ in slot_list(mini_dom(rows, rows[-1]["t"] + 600)) if a.get("data-slot") == "quota-used5"}
    ok3 = wins == {SYN_A: 1, SYN_B: 1}
    print(f"{'PASS' if ok3 else 'FAIL'} synthetic chart: step-line windows per account {wins} (expect 1 each: interleaving is no window boundary)")
    return bad + (not ok) + (not ok2) + (not ok3) + plan_selftest() + icons_selftest() + samples_selftest() + other_client_selftest(rows) + attribution_selftest() + robust_selftest() + page_selftest(rows) + est_selftest() + kind_selftest() + batch_selftest() + cache_selftest() + key_scope_selftest() + fable_selftest() + forecast_selftest() + fc_line_selftest() + layout_selftest() + bars_selftest() + controls_selftest() + table_selftest() + conv_few_selftest() + conv_bars_selftest() + conv_filter_selftest() + meter_tick_selftest() + status_keys_selftest() + title_selftest() + marks_selftest(rows) + axis_selftest() + trend_ratio_selftest() + task_selftest() + check_codex() + codex_archived_selftest() + free_selftest() + platforms_selftest({}) + platforms_selftest(SYNTH_PRICE) + unpriced_selftest() + t3_absent_selftest() + rollout_cache_selftest() + browser_probe_selftest() + len(RENDER_ERRORS)


def has_trend(attrs, body):
    """A drawn time chart carries a trend: the stamp's trend (uPlot) or the trend path (time of day, svg)."""
    st = stamp_of(attrs)
    return st["trend"] is not None if st is not None else '<path class="trend" d=' in body


def page_selftest(rows):
    """Low-data account: A has 12 hours with steps (trend runs); B has one 5h hour above MIN_DOLLARS with a step (+3 %, 1 point) and 3 spend hours with no 7d step.
    Expected from that construction, not from the code under test: B over-7d and both B 7d time-of-day charts absent with a reason; B 5h charts drawn without a trend; A and quota complete."""
    utc, base = timezone.utc, 1794682800  # a whole UTC hour
    now = base + 13 * 3600
    A = [(base + 3600 * k, 2.0, 1 + k % 3) for k in range(12)]  # (t0, $, du)
    B5, B7 = [(base + 3600 * 5, 3.7, 3)], [(base + 3600 * k, 3.5, 0) for k in range(3)]
    sers = {("5h", SYN_A): A, ("7d", SYN_A): A, ("5h", SYN_B): B5, ("7d", SYN_B): B7}
    dom_p, qd = mini_page(rows, now, sers)
    slots = slot_list(dom_p)
    bad = check_slots(slots, [SYN_A, SYN_B], now, qd, spend=False)  # no spend slots in this page
    key = lambda a: (a["data-slot"], a["data-acct"])
    drawn = lambda b: "<svg" in b or 'class="uplot' in b
    no_trend = {key(a) for a, b in slots if key(a)[0].startswith(("over-", "tod-")) and drawn(b) and not has_trend(a, b)}
    absent = {key(a) for a, b in slots if not drawn(b)}
    want_absent = {("over-7d", SYN_B), ("tod-7d", SYN_B)}
    want_no_trend = {("over-5h", SYN_B), ("tod-5h", SYN_B)}
    reasons = all(re.search(tmpl_re("nochart_nostep", n="3"), b) for a, b in slots if key(a) in want_absent) and all(t("trend_none") in b for a, b in slots if key(a) in want_no_trend)
    ok = not bad and absent == want_absent and no_trend == want_no_trend and reasons
    print(f"{'PASS' if ok else 'FAIL'} low-data account: absent {sorted(absent)}, drawn without trend {sorted(no_trend)}, reasons shown {reasons}")
    return int(not ok)


def other_client_selftest(rows):
    """Per-account flagging: A spends $10/h (2 %/h at 0.2 %/$), B spends $0 but rises 3 %/h (> 0 + ROUND_BOUND). With spend attributed per account, B's hours are flagged "other" and A's are not;
    pooling the spend (old timestamp attribution) would hide B's rise behind A's dollars."""
    spend = {SYN_A: {(m, "opus"): 10 / 60 for m in range(rows[0]["t"] // 60, rows[-1]["t"] // 60 + 1)}}
    by = q.intervals_by_acct(rows, spend, "5h", clock=True)
    res = {"opus": (0.2, 0.18, 0.22)}  # given weights: 2 % per $10
    fa, fb = q.flag(by[SYN_A], res, 0.4), q.flag(by[SYN_B], res, 0.4)
    ok = not fa and len(fb) == len(by[SYN_B]) and all(k == "other" for k, *_ in fb.values())
    print(f"{'PASS' if ok else 'FAIL'} per-account other client: A flags {len(fa)} (expect 0), B flags {len(fb)}/{len(by[SYN_B])} 'other'")
    return int(not ok)


def attribution_selftest():
    """account_map on temp files: a session-acct row wins; no row -> before ACCT_CUTOFF default, after it the history.jsonl of B's config dir, else default."""
    import tempfile, json
    with tempfile.TemporaryDirectory() as d:
        sa, ul = os.path.join(d, "session-acct.jsonl"), os.path.join(d, "usage-log.jsonl")
        open(sa, "w").write("\n".join(json.dumps(r) for r in ({"t": 1, "session_id": "s-a", "acct": SYN_A, "cfg": ".claude"}, {"t": 1, "session_id": "s-b", "acct": SYN_B, "cfg": ".claude-x"})))
        open(ul, "w").write("")
        os.makedirs(os.path.join(d, ".claude-x"))
        open(os.path.join(d, ".claude-x", ".claude.json"), "w").write("{}")  # what makes a ~/.claude-* sibling a config dir (lib/account.mjs candidates)
        open(os.path.join(d, ".claude-x", "history.jsonl"), "w").write(json.dumps({"sessionId": "s-h"}))
        res, default = q.account_map(log=sa, home=d, samples=ul)
        after, before = q.ACCT_CUTOFF + 60, q.ACCT_CUTOFF - 60
        got = [res("s-a", after), res("s-b", before), res("s-h", after), res("s-h", before), res("s-x", after)]
    ok = default == SYN_A and got == [SYN_A, SYN_B, SYN_B, SYN_A, SYN_A]
    print(f"{'PASS' if ok else 'FAIL'} attribution: row A, row B, history after cutoff -> B, history before cutoff -> default, unknown -> default: {got}")
    return int(not ok)


def robust_selftest():
    """Synthetic fit intervals, true weight W0 = 0.5 %/$, observed delta = round(cumulative) differences (real integer rounding).
    (a) one interval +3 % on $0 (other machine) -> flagged and excluded; (b) one +8 % rise beyond the prediction band on substantial spend -> outlier kept; weight stays inside the clean fit's band."""
    import random
    W0 = 0.5
    rng = random.Random(7)
    spends = [rng.uniform(2, 10) for _ in range(40)]
    cum, ivs = rng.uniform(0, 1), []
    for i, s in enumerate(spends):
        a = round(cum)
        cum += W0 * s
        ivs.append((i * 1800, (i + 1) * 1800, {"opus": s}, round(cum) - a))
    clean, _, _ = q.fit(ivs)
    zero = ivs[:20] + [(20 * 1800, 21 * 1800, {}, 3)] + ivs[20:]
    res, _, n, fl, _ = q.fit(zero, with_flags=True)
    ok_a = fl.get(20, ("",))[0] == "other" and n == len(ivs)
    print(f"{'PASS' if ok_a else 'FAIL'} robust: +3 % on $0 flagged {fl.get(20)}, intervals used {n}/{len(zero)}")
    out = list(ivs)
    peak = max(range(len(spends)), key=spends.__getitem__)
    t0, t1, x, du = out[peak]
    out[peak] = (t0, t1, x, du + 8)
    rob, _, n_out, flo, _ = q.fit(out, with_flags=True)
    lsq, _, _ = q.fit(out, robust=False)
    w, lo, hi = clean["opus"]
    ok_b = lo <= rob["opus"][0] <= hi and flo.get(peak, ("",))[0] == "outlier" and n_out == len(ivs)
    print(f"{'PASS' if ok_b else 'FAIL'} robust: +8 % on substantial spend -> outlier, fit {rob['opus'][0]:.4f} in clean band {lo:.4f}..{hi:.4f} (clean {w:.4f}, least squares {lsq['opus'][0]:.4f})")
    no_spend = q.fit([(0, 3600, {}, 2)], with_flags=True)[3]
    residual = q.flag([(0, 3600, {"opus": 1.0}, 3)], {"opus": (1.0, 0.5, 3.0)}, q.ROUND_SD)
    low = [(0, 3600, {"opus": 0.2}, 3)]
    fit = {"opus": (1.0, 0.5, 1.5)}
    low_tight = q.flag(low, fit, q.ROUND_SD)
    low_wide = q.flag(low, fit, 1.0)
    ok_c = no_spend.get(0, ("",))[0] == "other" and residual.get(0, ("",))[0] == "outlier" and low_tight.get(0, ("",))[0] == "other" and 0 not in low_wide
    print(f"{'PASS' if ok_c else 'FAIL'} flagging: zero spend, low spend with tight vs wide residual allowance, and substantial spend")
    return (not ok_a) + (not ok_b) + (not ok_c) + remote_selftest()


def remote_selftest():
    """Synthetic local root + remote import root (export_usage.sh shape): remote spend is loaded with machine/project labels,
    a message present in both roots counts once (dedup key unchanged), subagents layer marks a child."""
    import tempfile, json
    u = {"input_tokens": 1000, "output_tokens": 1000}
    line = lambda mid, rid, ts: json.dumps({"type": "assistant", "timestamp": ts, "requestId": rid, "message": {"id": mid, "model": "claude-opus-5-5", "usage": u}})
    with tempfile.TemporaryDirectory() as d:
        loc, rem = os.path.join(d, "projects", "projA"), os.path.join(d, "remote", "mac", "abcd1234")
        os.makedirs(loc)
        os.makedirs(os.path.join(rem, "s1", "subagents"))
        open(os.path.join(loc, "s0.jsonl"), "w").write(line("m1", "r1", "2026-11-15T01:00:00Z") + "\n")
        open(os.path.join(rem, "s1.jsonl"), "w").write(line("m2", "r2", "2026-11-15T01:05:00Z") + "\n" + line("m1", "r1", "2026-11-15T01:00:00Z") + "\n")
        open(os.path.join(rem, "s1", "subagents", "c1.jsonl"), "w").write(line("m3", "r3", "2026-11-15T01:06:00Z") + "\n")
        roots = [(q.LOCAL, os.path.join(d, "projects"))] + [(h, os.path.join(d, "remote", h)) for h in os.listdir(os.path.join(d, "remote"))]
        recs, sess = q.load_usage(0, roots=roots)
    machines = sorted(sess[f]["machine"] for _, _, f, _, _, _ in recs)
    projs = {sess[f]["project"] for _, _, f, _, _, _ in recs if sess[f]["machine"] == "mac"}
    child = [sess[f]["child"] for _, _, f, _, _, _ in recs if sess[f]["machine"] == "mac"]
    ok = len(recs) == 3 and machines == ["local", "mac", "mac"] and projs == {"remote:mac/abcd1234"} and sorted(child) == [False, True]
    print(f"{'PASS' if ok else 'FAIL'} remote root: {len(recs)} records (3 expected: 1 dup dropped), machines {machines}, projects {sorted(projs)}, child {child}")
    return int(not ok)


def _huber_ref(X, Y, iters=50, tol=1e-9):
    """Reference: the per-problem IRLS loop on np.linalg.lstsq (the estimator quota_lib.huber_b stacks), kept independent of quota_lib's solvers."""
    import numpy as np
    sc = lambda r: max(1.4826 * float(np.median(np.abs(r - np.median(r)))), q.ROUND_SD)
    w = np.linalg.lstsq(X, Y, rcond=None)[0]
    for _ in range(iters):
        r = Y - X @ w
        a = np.abs(r) / (q.HUBER_C * sc(r))
        sw = np.sqrt(np.where(a <= 1, 1.0, 1.0 / np.maximum(a, 1e-12)))
        w2 = np.linalg.lstsq(X * sw[:, None], Y * sw, rcond=None)[0]
        done = np.max(np.abs(w2 - w)) <= tol * (1 + np.max(np.abs(w)))
        w = w2
        if done:
            break
    return w


def batch_selftest():
    """Stacked solvers = the per-problem loops they replaced: lowess_b vs lowess per resample, _lstsq_b vs np.linalg.lstsq, huber_b vs _huber_ref.
    Data carries duplicated points (exact local fits) and a zero column (rank-deficient member -> lstsq fallback). Tolerance 1e-9 relative: float order only."""
    import random
    import numpy as np
    import quota_report as qr
    rng = random.Random(7)
    n = 12
    t = [3600.0 * i for i in range(n)]
    y = [rng.uniform(0.5, 2) for _ in t]
    s = [rng.uniform(1, 30) for _ in t]
    idx = np.array([[rng.randrange(n) for _ in range(n)] for _ in range(40)])
    T, Y, S = (np.asarray(v, float)[idx] for v in (t, y, s))
    grid = [t[0] + (t[-1] - t[0]) * j / 20 for j in range(21)]
    stack = qn.lowess_b(T, Y, S, grid)
    one = np.array([[np.nan if v is None else v for v in qn.lowess(list(T[b]), list(Y[b]), list(S[b]), grid)] for b in range(len(T))])
    ok_l = bool(np.array_equal(np.isnan(stack), np.isnan(one)) and np.nanmax(np.abs(stack - one) / np.maximum(1, np.abs(one))) <= 1e-9)
    X = np.array([[rng.uniform(0, 20), rng.uniform(0, 3), 0.0 if i % 2 else rng.uniform(0, 1)] for i in range(30)])
    Yf = X @ np.array([0.3, 1.1, 2.0]) + np.array([rng.gauss(0, 0.5) for _ in range(30)])
    Xs = np.stack([X, X * [1, 1, 0], X[::-1].copy()])  # middle member: zero column
    Ys = np.stack([Yf, Yf, Yf[::-1].copy()])
    ls, hb = q._lstsq_b(Xs, Ys), q.huber_b(Xs, Ys)[0]
    ok_q = all(np.allclose(ls[b], np.linalg.lstsq(Xs[b], Ys[b], rcond=None)[0], rtol=1e-9, atol=1e-12) for b in range(3))
    ok_h = all(np.allclose(hb[b], _huber_ref(Xs[b], Ys[b]), rtol=1e-9, atol=1e-12) for b in range(3))
    ok = ok_l and ok_q and ok_h
    print(f"{'PASS' if ok else 'FAIL'} batched solvers = per-problem loops: lowess {ok_l}, least squares (incl. zero column) {ok_q}, huber {ok_h}")
    return int(not ok)


def cache_selftest():
    """Cache = cold: records, sessions and fit/band results equal a cache-free run after a fresh file, a warm hit, an appended line, a shrunk file, a same-size rewrite, an older mtime and a corrupt cache file (temp files only).
    The reference is the cache-free run itself, so the check is equality, not a hand-derived number."""
    import tempfile, json
    import quota_report as qr
    usage = {"input_tokens": 1000, "output_tokens": 500, "cache_read_input_tokens": 300}
    row = lambda mid, rid: json.dumps({"type": "assistant", "timestamp": "2026-11-15T01:00:00Z", "requestId": rid, "message": {"id": mid, "model": "claude-opus-5-5", "usage": usage}})
    prompt = json.dumps({"type": "user", "message": {"role": "user", "content": "Act as the worker sub-agent for this task.\n\nsummarize"}})
    bad = 0
    with tempfile.TemporaryDirectory() as d:
        proj = os.path.join(d, "projects", "projA")
        os.makedirs(os.path.join(proj, "s1", "subagents"))
        log = os.path.join(d, "session-acct.jsonl")
        open(log, "w").write("")
        s1, c1, cache = os.path.join(proj, "s1.jsonl"), os.path.join(proj, "s1", "subagents", "c1.jsonl"), os.path.join(d, "cache.bin")
        roots = [(q.LOCAL, os.path.join(d, "projects"))]
        open(s1, "w").write(prompt + "\n" + row("m1", "r1") + "\n")
        open(c1, "w").write(row("m2", "r2") + "\n")

        def load(enabled):
            q.configure(enabled=enabled, path=cache)
            return q.load_usage(0, roots=roots, resolve=lambda sid, t: "A", acct_log=log)

        def step(label):
            nonlocal bad
            ref, got = load(False), load(True)
            ok = got == ref and len(ref[0]) > 0
            bad += not ok
            print(f"{'PASS' if ok else 'FAIL'} cache {label}: {len(ref[0])} records, {len(ref[1])} sessions")

        step("fresh (cache file created)")
        step("warm (entries reused)")
        open(c1, "a").write(row("m3", "r3") + "\n")
        step("appended line")
        open(s1, "w").write(prompt + "\n")
        step("shrunk file")
        open(s1, "w").write(prompt + "\n" + row("m1", "r1") + "\n")
        step("regrown file")
        open(s1, "w").write(prompt + "\n" + row("m1", "r9") + "\n")  # same size, different request id
        t = os.stat(s1).st_mtime_ns + 10 ** 9
        os.utime(s1, ns=(t, t))
        step("same-size rewrite")
        t = os.stat(s1).st_mtime_ns - 3600 * 10 ** 9
        os.utime(s1, ns=(t, t))
        step("mtime moved back")
        q.configure(enabled=False)  # flush the open store first: saving it later would overwrite the corruption below
        open(cache, "wb").write(b"not a cache")
        step("corrupt cache file")
        ivs = [(i * 1800.0, i * 1800.0 + 1800.0, {"opus": 1.0 + (i % 5) * 0.3, "sonnet": 0.5 + (i % 3) * 0.2}, int(2 + i % 7)) for i in range(40)]
        tt, yy, ss, grid = [0.5 * i for i in range(30)], [1.0 + 0.1 * ((i * 7) % 5) for i in range(30)], [1.0 + (i % 4) for i in range(30)], [0.25 * i for i in range(20)]
        q.configure(enabled=False)
        ref_fit, ref_band, ref_ratio = q.fit(ivs, with_flags=True), qr.boot_band(tt, yy, ss, grid, span=3.0, period=24), qn.ratio_band(tt, ss, yy, grid, span=3.0)
        q.configure(enabled=True, path=cache)
        fits = [q.fit(ivs, with_flags=True), q.fit(ivs, with_flags=True)]  # second call is served from the memo
        bands = [qr.boot_band(tt, yy, ss, grid, span=3.0, period=24), qr.boot_band(tt, yy, ss, grid, span=3.0, period=24)]
        ratios = [qr.kernel_ratio_band(tt, ss, yy, grid, span=3.0), qr.kernel_ratio_band(tt, ss, yy, grid, span=3.0)]
        ok = all(f == ref_fit for f in fits) and all(b == ref_band for b in bands) and all(r == ref_ratio for r in ratios)
        bad += not ok
        print(f"{'PASS' if ok else 'FAIL'} cache memo: fit, boot_band and ratio_band equal cache-free results, second call from the memo")
        q.configure(enabled=False)
        before = os.stat(cache).st_mtime_ns
        q.configure(rebuild=True, path=cache)  # CLI --no-cache: reads nothing, replaces the file
        got = q.load_usage(0, roots=roots, resolve=lambda sid, t: "A", acct_log=log)
        q.configure(enabled=False)
        ok = got == load(False) and os.stat(cache).st_mtime_ns != before and set(q._load(cache)["files"]) == {s1, c1} and not q._load(cache)["memo"]
        bad += not ok
        print(f"{'PASS' if ok else 'FAIL'} cache rebuild (--no-cache): equal to cache-free, file replaced with only this run's entries")
        q.configure(enabled=False)  # saves the temp store while its directory still exists; the real cache stays untouched by later selftests
    return bad


def key_scope_selftest():
    """Cache keys: quota_parse.py and quota_numeric.py import only the standard library and numpy. Their sha256 is the whole key of what they compute,
    so a project import would let code outside the hashed file change a result (the cache would then be stale without a key change)."""
    import ast
    here = os.path.dirname(os.path.abspath(q.__file__))
    bad = []
    for f in ("quota_parse.py", "quota_numeric.py"):
        for node in ast.walk(ast.parse(open(os.path.join(here, f), encoding="utf-8").read())):
            mods = [a.name for a in node.names] if isinstance(node, ast.Import) else [node.module or "."] if isinstance(node, ast.ImportFrom) else []
            bad += [f"{f}: {m}" for m in mods if m.split(".")[0] not in sys.stdlib_module_names and m.split(".")[0] != "numpy"]
    print(f"{'FAIL' if bad else 'PASS'} cache key scope: quota_parse.py and quota_numeric.py import stdlib and numpy only" + (f" ({', '.join(bad)})" if bad else ""))
    return len(bad)


VOID_TAGS = {"area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"}
MULTI_COL = ("cols", "mbars")  # multi-column grids: no pooled block inside one (it would not be full width); account blocks sit in cols


class Blocks(HTMLParser):
    """Static page -> self.blocks: one record per element with data-scope: its attrs, whether a multi-column grid is an ancestor, its parent's classes, and its index among the parent's acct children (cols)."""

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.stack, self.blocks = [], []

    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        cls = (a.get("class") or "").split()
        par = self.stack[-1] if self.stack else None
        if "data-scope" in a:
            order = None
            if par is not None and par["multi"] and a["data-scope"] == "acct":
                order, par["k"] = par["k"], par["k"] + 1
            self.blocks.append({"a": a, "in_multi": any(f["multi"] for f in self.stack), "par_cls": par["cls"] if par else [], "order": order})
        if tag not in VOID_TAGS:
            self.stack.append({"tag": tag, "cls": cls, "multi": any(c in MULTI_COL for c in cls), "k": 0})

    def handle_endtag(self, tag):
        for i in range(len(self.stack) - 1, -1, -1):
            if self.stack[i]["tag"] == tag:
                del self.stack[i:]
                return


HIDDEN_BY_DEFAULT = ("spend-usd",)  # inside .q-usd: hidden in the default quota-estimate mode (width 0 by design); renderAll draws it when $ mode is chosen


def chart_widths(dom):
    """-> [(chart, measured px)] of the rendered client charts: uPlot stamps (cw), .mbox stamps (cw), time-of-day svg (data-cw). A chart drawn while its details is closed measures 0."""
    out = []
    for a, _ in slot_list(dom):
        st = stamp_of(a)
        if st and "cw" in st:
            out.append((a.get("data-slot"), st["cw"]))
    for attrs in re.findall(r'<div class="mbox" ([^>]*)>', dom):
        d = dict(re.findall(r'([\w-]+)="([^"]*)"', attrs))
        st = stamp_of(d)
        if st and "cw" in st:
            out.append((f"model-bars {d.get('data-win')}", st["cw"]))
    return out + [("tod svg", int(x)) for x in re.findall(r'data-cw="(\d+)"', dom)]


def check_layout(page, accts, dom=None, plat_accts=None):
    """Layout rule: a block with data-scope is pooled (combines both accounts: data-place full, no multi-column ancestor) or acct (data-place col, a direct child of cols, account = accts[its index]).
    Every <details> open (static; rendered: data-details "open/total"); with dom, every drawn client chart measured >= MIN_CHART_W. One line per block, then the layout verdict. -> 1 on FAIL."""
    w = Blocks()
    w.feed(page)
    w.close()
    bad = n_p = n_a = 0
    for b in w.blocks:
        a = b["a"]
        name = a.get("data-block") or a.get("data-slot") or "?"
        acct = htmllib.unescape(a.get("data-acct", ""))
        if a["data-scope"] == "pooled":
            n_p += 1
            ok, want = a.get("data-place") == "full" and not b["in_multi"], "full width, no multi-column ancestor"
        else:
            n_a += 1
            own = (plat_accts or {}).get(a.get("data-platform"), accts)  # a platform's grid has a column per account or group of that platform
            want_ac = own[b["order"] % len(own)] if own and b["order"] is not None else None
            ok, want = a.get("data-place") == "col" and "cols" in b["par_cls"] and want_ac is not None and acct == want_ac, f"column of {want_ac}"
        bad += not ok
        print(f"{'PASS' if ok else 'FAIL'} layout block {name} [{acct or 'pooled'}]: scope {a['data-scope']}, place {a.get('data-place')}, want {want}")
    det_bad, det_line = details_check(page, dom)
    ws = [c for n, c in chart_widths(dom) if n not in HIDDEN_BY_DEFAULT] if dom is not None else []  # uPlot falls back to 320 px when its box measures 0 (closed details): a 0 is the failure to catch; panel widths differ by layout
    ok_w = all(x > 0 for x in ws)
    bad += det_bad + (not ok_w) + table_check(page)
    print(det_line)
    print(f"{'PASS' if ok_w else 'FAIL'} layout charts: {len(ws)} visible client charts measured > 0 px, min {min(ws) if ws else '-'} px ({', '.join(HIDDEN_BY_DEFAULT)} hidden in the default mode, not counted)")
    print(f"{'FAIL' if bad else 'PASS'} layout: {n_p} pooled blocks full width, {n_a} per-account blocks in their column, details by class as above, charts measured (min {min(ws) if ws else '-'} px)")
    return int(bool(bad))


def table_models(page):
    """Permodel table -> [(model, $ text, 5h text, 7d text, share %)] in table order, the total row last; texts and values read from the table's own cells (EST_RE / EST_TXT)."""
    m = re.search(r'<table class="permodel"[^>]*>(.*?)</table>', page, re.S)
    out = []
    for r in re.findall(r"<tr>(.*?)</tr>", m.group(1), re.S) if m else []:
        cells = re.findall(r"<td>(.*?)</td>", r, re.S)
        if len(cells) != 3:
            continue
        est = list(EST_RE.finditer(cells[1]))
        segs = est_segments(htmllib.unescape(est[0].group(4))) if est else None
        usd = re.search(r'<span class="q-usd">([^<]*)</span>', cells[1])
        if not segs or not usd:
            out.append((htmllib.unescape(cells[0]), None, None, None, None))
            continue
        sums = [seg_sum(segs, k) for k in (1, 2)]  # the bars add the accounts' % (labelled on the page: sum_note / mb_cap)
        txt = lambda v: "—" if v is None else "<0.01 %" if v < EST_FLOOR else f"{v:.2f} %"
        out.append((htmllib.unescape(cells[0]), float(usd.group(1)), *(txt(v) for v in sums), float(cells[2].rstrip("%"))))
    return out


def bars_expected(page):
    """Bars the page must draw: the table's models with spend (> 0), table order, each with its shown 5h / 7d text (the total row is dropped)."""
    return [(n, a, b) for n, usd, a, b, _ in table_models(page)[:-1] if usd is not None and usd > 0]


def check_bars(dom, expected, tag=""):
    """Per-model bars (one .mbox per window, stamped by the page script): stamped names = expected models in table order; bars drawn = models with a shown estimate, gaps = dashes;
    each stamped value = the shown 2-dp estimate ('<0.01 %': below EST_FLOOR). expected: [(model, 5h text, 7d text)] from the table's cells. -> 1 on FAIL."""
    bad, names = 0, [e[0] for e in expected]
    for win, col in (("5h", 1), ("7d", 2)):
        m = re.search(rf'<div class="mbox" data-win="{win}"([^>]*)>', dom)
        st = stamp_of(dict(re.findall(r'([\w-]+)="([^"]*)"', m.group(1)))) if m else None
        txts = [e[col] for e in expected]
        shown = [shown_pct(x) for x in txts]
        ok = st is not None and st["names"] == names and len(st["vals"]) == len(txts) and st["bars"] == sum(v is not None for v in shown) and st["gaps"] == sum(v is None for v in shown)
        if ok:
            for v, x, sv in zip(st["vals"], txts, shown):
                if sv is None:
                    good = v is None
                elif x.startswith("<"):
                    good = v is not None and v < EST_FLOOR
                else:
                    good = v is not None and abs(round(v, 2) - sv) <= 0.005 * 2 + 1e-9  # the table text is a sum of per-account 2-dp segments (2 accounts)
                ok = ok and good
        bad += not ok
        print(f"{'PASS' if ok else 'FAIL'} {tag} bars {win}: {len(names)} models with spend, {st['bars'] if st else '-'} bars drawn, {st['gaps'] if st else '-'} without an estimate, table values {txts}")
    print(f"{'FAIL' if bad else 'PASS'} bars: {len(names)} models with spend ({', '.join(names)}), one bar per model per window; bar values = the table's shown estimates")
    return int(bool(bad))


def layout_selftest():
    """Layout rule on synthetic pages (static HTML): a correct page PASSes; a pooled block inside cols, a pooled block inside mbars, an account block in the wrong column and a closed details each FAIL. -> 1 when the checker disagrees."""
    cols2 = '<div class="cols"><div data-scope="acct" data-acct="A" data-place="col"></div><div data-scope="acct" data-acct="B" data-place="col"></div></div>'
    good = cols2 + '<div class="full" data-block="p" data-scope="pooled" data-place="full"><details data-class="chart" open><summary>s</summary>' + cols2 + '</details></div>'
    pages = {"pool": '<div class="cols"><div data-scope="pooled" data-place="full"></div><div data-scope="acct" data-acct="A" data-place="col"></div></div>',
             "mbars": '<div class="mbars"><div data-scope="pooled" data-place="full"></div></div>',
             "col": '<div class="cols"><div data-scope="acct" data-acct="B" data-place="col"></div><div data-scope="acct" data-acct="A" data-place="col"></div></div>',
             "history_open": '<details data-class="history" open><summary>s</summary></details>',
             "chart_closed": '<details data-class="chart"><summary>s</summary></details>',
             "no_class": '<details open><summary>s</summary></details>'}
    ok_good = check_layout(good, ["A", "B"]) == 0
    caught = {k: broken(check_layout, v, ["A", "B"]) >= 1 for k, v in pages.items()}
    ok = ok_good and all(caught.values())
    print(f"{'PASS' if ok else 'FAIL'} layout selftest: correct page passes {ok_good}; wrong pages caught {caught}")
    return int(not ok)


def table_selftest():
    """Table kinds on synthetic pages: a correct page PASSes; a data table inside a history list, a history summary without its row count, an unclassified table and a history table outside a history list each FAIL. -> 1 when the checker disagrees."""
    dat = '<table class="y" data-class="data"><thead><tr><th>a</th></tr></thead><tbody><tr><td>3</td></tr></tbody></table>'
    hist = ('<details data-class="history"><summary>' + t("tbl", n=2) + '</summary><table class="x" data-class="history"><thead><tr><th>a</th></tr></thead>'
            '<tbody><tr><td>1</td></tr><tr><td>2</td></tr></tbody></table></details>')
    pages = {"data_in_list": '<details data-class="history"><summary>' + t("tbl", n=1) + '</summary>' + dat + "</details>",
             "count": hist.replace(t("tbl", n=2), t("tbl", n=3)),
             "unclassified": dat.replace(' data-class="data"', ""),
             "history_outside": '<table class="x" data-class="history"><tbody><tr><td>1</td></tr></tbody></table>'}
    ok_good = table_check(hist + dat) == 0
    caught = {k: broken(table_check, v) == 1 for k, v in pages.items()}
    ok = ok_good and all(caught.values())
    print(f"{'PASS' if ok else 'FAIL'} table kinds selftest: correct page passes {ok_good}; wrong pages caught {caught}")
    return int(not ok)


def conv_few_selftest():
    """Mixed list (check_conv): a few-samples cell names every lacking model with its own count, in the row's model order; the old "– (0 / 20)" wording (no name) FAILs. Expected text literal: MIN_ACCT_INTERVALS = 20. -> 1 when the checker disagrees."""
    pf = "".join(f"<tr><td>{w}</td><td>{m}</td><td>{t('pf_few', n=n, k=20)}</td><td>–</td><td>–</td><td>{n}</td><td>–</td></tr>" for w in ("5h", "7d") for m, n in (("gpt-6.1-sol", 10), ("gpt-6-luna", 0)))
    head = "<tr><th>window</th><th>model</th><th>state</th><th>x</th><th>y</th><th>samples</th><th>z</th></tr>"
    sec = f'<h2 id="sec-codex">x</h2><table class="pfit" data-class="data"><thead>{head}</thead><tbody>{pf}</tbody></table>'

    def conv(text):
        span = f'<span class="cpct" data-acct="" data-why="few" data-n="0" data-v="">{text}</span>'
        cells = "".join(f"<td>{x}</td>" for x in ("a", "b", "c", "d", "1.00", "1.00")) + f"<td>{span}</td><td>{span}</td>"
        return ('<table class="conv wide" data-class="history"><tbody><tr class="conv" data-platform="codex" data-usd="1.000000" data-mtok="1.000000" data-models="gpt-6.1-sol|gpt-6-luna">'
                + cells + "</tr></tbody></table>")

    ok_good = check_conv(conv(few_txt(("gpt-6.1-sol", 10), ("gpt-6-luna", 0))) + sec) == 0
    caught = broken(check_conv, conv(t("conv_few", items="0 / 20")) + sec) == 1
    pf_band = "".join(f"<tr><td>{w}</td><td>{m}</td><td>ok</td><td>–</td><td>–</td><td>25</td><td>–</td></tr>" for w in ("5h", "7d") for m in ("gpt-6.1-sol", "gpt-6-luna"))
    band_sec = f'<h2 id="sec-codex">x</h2><table class="pfit" data-class="data"><thead>{head}</thead><tbody>{pf_band}</tbody></table>'
    band = check_conv(conv(t("conv_band")) + band_sec) == 0  # 25 samples each, no usable weight: no model listed -> conv_band
    ok = ok_good and caught and band
    print(f"{'PASS' if ok else 'FAIL'} conversation few-samples selftest: per-model counts pass {ok_good}; the unnamed 0 / 20 cell caught {caught}; enough samples without a usable weight reads conv_band {band}")
    return int(not ok)


def bars_selftest():
    """Per-model bars on a synthetic page: opus (both windows shown), fable (7 d dash), haiku without spend (no bar). Expected texts from quota_report.pct_txt (the table's display); a corrupted 5h value must FAIL. -> 1 when the checker disagrees."""
    rows, base, last = forecast_rows()
    fcs = [f for ac in ("A", "B") for qq in ("5h", "7d") for f in [qpool.forecast(rows, ac, qq, RATE_S[qq])] if f]
    models = [{"fam": "opus", "usd": 2.0, "share": 0.4, "e5": 0.5, "e7": 0.05}, {"fam": "fable", "usd": 3.0, "share": 0.6, "e5": 2.25, "e7": None},
              {"fam": "haiku", "usd": 0.0, "share": 0.0, "e5": None, "e7": None}]
    page = qr.page_html(qr.make_qdata(rows, last + 60, rows[0]["t"], ["A", "B"], [], {}, {}, {}, {}, fcs, models), "selftest", "", "", '<div class="card">' + qr.bars_block() + "</div>")
    dom = render(page, "")
    exp = [("opus", qr.pct_txt(0.5), qr.pct_txt(0.05)), ("fable", qr.pct_txt(2.25), qr.pct_txt(None))]
    ok_good = check_bars(dom, exp, "selftest") == 0
    ok_bad = broken(check_bars, dom, [("opus", qr.pct_txt(0.6), exp[0][2]), exp[1]], "selftest corrupted") >= 1
    ws = [c for _, c in chart_widths(dom)]
    ok_layout = check_layout(page, ["A", "B"], dom) == 0
    ok = ok_good and ok_bad and bool(ws) and min(ws) > 0 and ok_layout
    print(f"{'PASS' if ok else 'FAIL'} bars selftest: expected bars equal (opus 0.50 / 0.05 %, fable 2.25 / dash), corrupted 5 h value caught {ok_bad}, widths {min(ws) if ws else '-'} px, layout {ok_layout}")
    return int(not ok)


# --- every platform: tiles, spend, fits, no-data statement, marks ---
GROUP_MARKS = {"Gemini Models": ["gemini"], "Claude and GPT models": ["claude", "openai"]}  # from the request, not from quota_report's name rule
OWNER_MARK = {"claude": ["claude"], "codex": ["openai"], "antigravity": ["antigravity"]}
HEAD_MARK = {"claude": "claude", "codex": "openai", "antigravity": "antigravity"}
TILE_RE = re.compile(r'<div class="meter" ([^>]*)>(.*?)</div></div>', re.S)
ATTR_RE = re.compile(r'data-([\w-]+)="([^"]*)"')
MARKS_RE = re.compile(r'#ic-(\w+)')


def owner_marks(platform, owner):
    """Expected marks of one tile, column or legend entry."""
    return GROUP_MARKS.get(owner, OWNER_MARK[platform]) if platform in q.WINDOW_PLATFORMS else OWNER_MARK[platform]


WIN_LEN_S = {"5h": 5 * 3600, "7d": 168 * 3600}  # independent window lengths (s) for tile_expected


def tile_expected(rows, acct, quota, now, rate_s):
    """One tile from the log rows: the newest reading; left = 100 - used; reset shown only while ahead of now; state unstarted (0 % and no reset) / expired (reset passed) / the forecast status; linear = theoretical elapsed %."""
    used, reset = q.QUOTAS[quota]
    own = [r for r in rows if r.get("acct") == acct and r.get(used) is not None]
    if not own:
        return {"state": "none", "linear": None}
    r = max(own, key=lambda x: x["t"])
    st = "unstarted" if r.get(reset) is None and r[used] == 0 else "expired" if r.get(reset) is not None and r[reset] <= now else forecast_check(rows, acct, quota, rate_s)["status"]
    rst = r[reset] if r.get(reset) is not None and r[reset] > now else None
    w = WIN_LEN_S[quota]
    lin = None if st in ("unstarted", "expired") or rst is None else max(0.0, min(100.0, 100.0 * (now - (rst - w)) / w))
    return {"state": st, "used": r[used], "left": 100 - r[used], "reset": rst, "read": r.get("read_t", r["t"]), "linear": lin}


TICK_RE = re.compile(r'<span class="mtick"([^>]*)></span>')


def check_tiles(page, platform, rows, now, rates=RATE_S):
    """Tiles of one platform: exactly one per account or group x quota window; used, left, reset, reading time, state and theoretical tick as tile_expected; a tile of an expired window shows no %. -> 1 on FAIL."""
    got = {}
    for attrs, body in TILE_RE.findall(page):
        d = dict(ATTR_RE.findall(attrs))
        if d.get("platform") == platform:
            got.setdefault((htmllib.unescape(d["acct"]), d["quota"]), []).append((d, body))
    want = {(ac, qq) for ac in qr.accounts(rows) for qq in q.QUOTAS}
    bad = int(set(got) != want or any(len(v) != 1 for v in got.values()) or not want)
    if bad:
        print(f"FAIL tiles {platform}: {sorted(got)} ({sum(map(len, got.values()))} tiles), expected {sorted(want)}")
    for (ac, qq), v in sorted(got.items()):
        d, body = v[0]
        w = tile_expected(rows, ac, qq, now, rates[qq])
        num = lambda k: None if d.get(k, "") == "" else float(d[k])
        ok = d["state"] == w["state"]
        big = re.search(r'<div class="mv">([^<]*)', body)
        ticks = TICK_RE.findall(body)
        if w["linear"] is None:
            ok_tick = len(ticks) == 0
        else:
            ok_tick = len(ticks) == 1
            if ok_tick:
                ta = dict(FULL_ATTR.findall(ticks[0]))
                ml = re.search(r"left:([\d.]+)%", ta.get("style", ""))
                dl = float(ta["data-linear"]) if "data-linear" in ta else float("nan")
                ttl = htmllib.unescape(ta.get("title", ""))
                diff = w["used"] - w["linear"]
                ok_tick = bool(ml) and abs(float(ml.group(1)) - w["linear"]) <= 0.005 + 1e-9 and abs(dl - w["linear"]) <= 1e-4 and f"{w['linear']:.1f}%" in ttl and f"{diff:+.1f}" in ttl
        if w["state"] == "none":
            ok = ok and big.group(1) == "–" and ok_tick
        else:
            near = lambda x, y, tol: (x is None) == (y is None) and (x is None or abs(x - y) <= tol)
            ok = ok and near(num("used"), w["used"], 1e-4) and near(num("left"), w["left"], 1e-4) and near(num("reset"), w["reset"], 1e-6) and near(num("read"), w["read"], 1e-6)
            ok = ok and (big.group(1) == "–" if w["state"] == "expired" else abs(float(big.group(1).rstrip("%")) - w["used"]) <= 0.005 + 1e-9) and ok_tick
        bad += not ok
        print(f"{'PASS' if ok else 'FAIL'} tile {platform} {ac} {qq}: {d['state']} used {d.get('used')} left {d.get('left')} reset {d.get('reset') or '-'} tick {ok_tick} (expect {w})")
    return int(bool(bad))


def cells_of(page, cls):
    """Rows of the first table of class cls -> [[cell html]]."""
    m = re.search(rf'<table class="{cls}"[^>]*>(.*?)</table>', page, re.S)
    return [re.findall(r"<td>(.*?)</td>", r, re.S) for r in re.findall(r"<tr>(.*?)</tr>", m.group(1), re.S)][1:] if m else []


def check_pspend(page, responses, now):
    """Spend by model vs responses [(t, model, tokens, usd or None)] added up here: a row per model; an unpriced model has its responses and no $ cell; $, total and 24 h / 7 d columns are priced $ only; the warning counts the unpriced responses. -> 1 on FAIL."""
    by = {}
    for ts, m, tok, usd in responses:
        e = by.setdefault(m, [0, 0.0, 0, 0.0, 0.0])
        e[0] += 1
        e[2] += usd is None
        if usd is not None and m not in qc.CODEX_FREE:  # free: $0 by its sign-in, no $ cell, outside the total
            e[1] += usd
            e[3] += usd * (ts >= now - 86400)
            e[4] += usd * (ts >= now - 7 * 86400)
    free = {m for m in by if m in qc.CODEX_FREE and by[m][2] == 0}
    rows = cells_of(plain(page), "pspend")
    body, total = {htmllib.unescape(r[0]): r for r in rows[:-1]}, rows[-1] if rows else None
    bad = int(set(body) != set(by) or len(rows) != len(by) + 1)
    for m, e in by.items():
        r = body.get(m)
        mt = [sum(tok[i] for _, mm, tok, _ in responses if mm == m) / 1e6 for i in (0, 2, 1)]  # input, cache read, output
        ok = r is not None and int(r[1]) == e[0] and all(abs(float(c) - v) <= 0.005 + 1e-9 for c, v in zip(r[2:5], mt))
        if ok and e[2] == e[0]:  # unpriced
            ok = not any(re.search(r"\d", c) for c in r[5:])
        elif ok and m in free:  # free: the label in the $ cell, no $ figure
            ok = r[5] == t("ps_free") and not any(re.search(r"\d", c) for c in r[6:])
        elif ok:
            ok = abs(float(r[5]) - e[1]) <= 0.005 + 1e-9 and abs(float(r[7]) - e[3]) <= 0.005 + 1e-9 and abs(float(r[8]) - e[4]) <= 0.005 + 1e-9
        bad += not ok
    tot = sum(e[1] for e in by.values())
    n_priced = sum(e[0] - e[2] for m, e in by.items() if m not in free)
    ok_t = total is not None and int(total[1]) == n_priced and (abs(float(total[5]) - tot) <= 0.005 + 1e-9 if n_priced else set(total[2:]) == {"–"})  # nothing priced: no $ total, not even 0.00
    m = re.search(r'class="unpriced" data-n="(\d+)"', page)
    n_unp = sum(e[2] for e in by.values())
    ok_u = (int(m.group(1)) if m else 0) == n_unp
    bad += (not ok_t) + (not ok_u)
    print(f"{'FAIL' if bad else 'PASS'} spend by model: {len(body)} rows, priced total {total[5] if total else '-'} (expect {tot:.2f}), unpriced responses {m.group(1) if m else 0} (expect {n_unp})")
    return int(bool(bad))


def unpriced_free(ivs, responses, rule="exclude"):
    """Intervals with no response the fit rule leaves out in their minutes (brute force over the responses): unpriced, or free while rule is "exclude"."""
    mins = {int(ts // 60) for ts, m, _, usd in responses if usd is None or (rule == "exclude" and m in qc.CODEX_FREE)}
    return [iv for iv in ivs if not any(m in mins for m in range(int(iv[0] // 60), int(iv[1] // 60)))]


FREE_CHECK_COL = "(free MTok)"  # the checker's own name for the free MTok column


def free_band_truth(rows, responses, who, qq, win):
    """Free band re-derived here (quota_report.free_check's design on the checker's own spend): priced $ columns (free and unpriced left out) + the free MTok column over every interval.
    -> (weight, p10, p90), or None without a free response or without a weight (column dropped below min_dollars)."""
    if not any(m in qc.CODEX_FREE and u is not None for _, m, _, u in responses):
        return None
    spend = {}
    for (ts, m, tok, usd), ac in zip(responses, who):
        if usd is None:
            continue
        free = m in qc.CODEX_FREE
        key, val = (int(ts // 60), FREE_CHECK_COL if free else m), sum(tok) / 1e6 if free else usd
        spend.setdefault(ac, {})[key] = spend.get(ac, {}).get(key, 0.0) + val
    return q.fit(q.intervals(rows, spend, qq, win), with_cond=True)[0].get(FREE_CHECK_COL)


def free_rule_truth(rows, responses, who, qq, win):
    """Fit rule of the free responses: "keep" only when the free band includes 0; else "exclude" (quota_report.free_check)."""
    w = free_band_truth(rows, responses, who, qq, win)
    return "keep" if w and w[1] <= 0 <= w[2] else "exclude"


def pairs_truth(rows, responses, qq, maxgap=3600):
    """Pair rates re-derived here from exact response times (own code: prefix sums and bisect over the responses), as quota_report.pair_rates: {"A": [pairs, rise, MTok], "O": [...]}."""
    import bisect as bs
    import itertools
    used, reset = q.QUOTAS[qq]
    rs = [r for r in rows if r.get(used) is not None]
    split = {"A": sorted((ts, sum(tok) / 1e6) for ts, m, tok, _ in responses if m in qc.CODEX_FREE), "O": sorted((ts, sum(tok) / 1e6) for ts, m, tok, _ in responses if m not in qc.CODEX_FREE)}
    ts_of = {c: [x[0] for x in v] for c, v in split.items()}
    mt_of = {c: [0.0, *itertools.accumulate(x[1] for x in v)] for c, v in split.items()}

    def take(c, t0, t1):
        i, j = bs.bisect_left(ts_of[c], t0), bs.bisect_left(ts_of[c], t1)
        return j - i, mt_of[c][j] - mt_of[c][i]

    out = {"A": [0, 0.0, 0.0], "O": [0, 0.0, 0.0]}
    for a, b in zip(rs, rs[1:]):
        if not (a["acct"] == b["acct"] and q.same_window(a.get(reset), b.get(reset)) and 0 < b["t"] - a["t"] <= maxgap) or b[used] < a[used]:  # a drop is a reset, not a cost
            continue
        na, ma = take("A", a["t"], b["t"])
        no, mo = take("O", a["t"], b["t"])
        c = "A" if na and not no else "O" if no and not na else None
        if c:
            out[c][0] += 1
            out[c][1] += b[used] - a[used]
            out[c][2] += ma if c == "A" else mo
    return out


def check_free(sec, rows, responses, windows, tags=None):
    """Free-model block (free_table) vs its band re-derived here: one row per window with the intervals (the log's), the weight band at the shown digits, and the verdict (fr_keep when the band includes 0, fr_excl when it excludes 0, fr_none without a weight). No free response: no block. -> 1 on FAIL."""
    table = cells_of(plain(sec), "pfree")
    who = [g[3] for g in tags] if tags is not None else [q.CODEX_ACCT] * len(responses)
    if not any(m in qc.CODEX_FREE and u is not None for _, m, _, u in responses):
        ok = not table
        print(f"{'PASS' if ok else 'FAIL'} free model: not applicable, no block {not table}")
        return int(not ok)
    bad = 0
    for qq, win in windows.items():
        w = free_band_truth(rows, responses, who, qq, win)
        want = t("fr_none") if w is None else t("fr_keep") if w[1] <= 0 <= w[2] else t("fr_excl")
        rs = [r for r in table if r[0] == qq]
        ok = len(rs) == 1 and int(rs[0][2]) == len(q.intervals(rows, {}, qq, win)) and rs[0][5] == want
        if ok and w is None:
            ok = rs[0][4] == "–"
        elif ok:
            m = LANG_RE["band3"].fullmatch(rs[0][4])
            ok = m is not None and all(abs(float(c) - v) <= 0.0005 + 1e-9 for c, v in zip(m.groups(), w))
        bad += not ok
        if not ok:
            print(f"FAIL free row {qq}: {rs}, expected weight {w}, verdict {want}")
    ptab = cells_of(plain(sec), "pfreepair")
    for qq in windows:
        pt = pairs_truth(rows, responses, qq)
        for c, lab in (("A", t("pair_free")), ("O", t("pair_other"))):
            n, du, mt = pt[c]
            rr = [r for r in ptab if r[0] == qq and r[1] == lab]
            ok = len(rr) == 1 and int(rr[0][2]) == n and abs(float(rr[0][3]) - du) < 0.5 and abs(float(rr[0][4]) - mt) <= 0.005 + 1e-9 and (rr[0][5] == "–" if not mt else abs(float(rr[0][5]) - du / mt) <= 0.0005 + 1e-9)
            bad += not ok
            if not ok:
                print(f"FAIL free pair row {qq} {lab}: {rr}, expected pairs {n}, rise {du}, MTok {mt:.2f}")
    print(f"{'FAIL' if bad else 'PASS'} free model: {len(table)} rows, band and verdict re-derived; pair rates re-derived from exact response times")
    return int(bool(bad))


def check_pfit(page, rows, responses, windows, tags=None):
    """Fit table vs the intervals without unpriced responses, counted here per account (a model's spend and unpriced responses stay in their own account): a row per quota x priced model with its samples (per-owner rows aside);
    a row without a weight says why: "n samples, needs k" below MIN_ACCT_INTERVALS, else not fitted; a row with one shows $/% = 1 / weight (both at the shown digits) at any sample count (the estimate rule judges the band, quota_pool.usable).
    tags: one per response, the account it belongs to (None = one account, codex). -> 1 on FAIL."""
    accts = qr.accounts(rows)
    who = [g[3] for g in tags] if tags is not None else [q.CODEX_ACCT] * len(responses)
    spend = {ac: {} for ac in accts}
    for (ts, m, _, usd), ac in zip(responses, who):
        if usd is not None and m not in qc.CODEX_FREE and ac in spend:
            k = (int(ts // 60), m)
            spend[ac][k] = spend[ac].get(k, 0.0) + usd
    got = {(r[0], htmllib.unescape(r[1])): r for r in cells_of(plain(page), "pfit") if r[0] in windows}
    models = {m for _, m, _, usd in responses if usd is not None and m not in qc.CODEX_FREE}
    rules = {qq: free_rule_truth(rows, responses, who, qq, windows[qq]) for qq in windows}
    bad = int(set(got) != {(qq, m) for qq in windows for m in models})
    few = full = 0
    for (qq, m), r in got.items():
        n = sum(iv[2].get(m, 0) > 0 for ac in accts for iv in unpriced_free(q.intervals_by_acct(rows, spend, qq, windows[qq]).get(ac, []), [x for x, a in zip(responses, who) if a == ac], rules[qq]))
        ok = int(r[5]) == n
        if r[4] == "–":
            few += 1
            ok = ok and r[2] == (t("pf_few", n=n, k=MIN_ACCT_INTERVALS) if n < MIN_ACCT_INTERVALS else t("pf_nofit")) and r[3] == "–"
        else:
            full += 1
            w = LANG_RE["band3"].fullmatch(r[4])
            ok = ok and w is not None and (float(w.group(1)) <= 0 or abs(float(r[2]) - 1 / float(w.group(1))) <= 0.005 + 0.0005 / float(w.group(1)) ** 2 + 1e-9)
        bad += not ok
        if not ok:
            print(f"FAIL fit row {qq} {m}: {r}, expected {n} samples")
    print(f"{'FAIL' if bad else 'PASS'} platform fits: {len(got)} rows, {few} without a weight (reason shown), {full} with a weight")
    return int(bool(bad))


def platform_sec(page, p):
    m = re.search(rf'<h2 id="sec-{p}"([^>]*)>', page)
    return (dict(ATTR_RE.findall(m.group(1))), re.split("<h2|</section>", page[m.end():], maxsplit=1)[0]) if m else ({}, "")


def check_noprice(page, p, left):
    """A platform without a price: its section says so and holds no $ figure, no fit table and no $/% slot; the turns left out (no complete tokens) are counted as `left`. -> 1 on FAIL."""
    _, s = platform_sec(page, p)
    m = re.search(r'class="muted src" data-left="(\d+)"', s)
    said = t("src_noprice") if p in q.WINDOW_PLATFORMS else 'class="unpriced"'  # the fit block is left out of the tab (availability "no"): the section's own price sentence says it
    ok = said in s and not re.search(r"\$\s?\d", s) and 'class="pfit"' not in s and 'data-kind="hourly"' not in s and 'data-kind="tod"' not in s
    ok_l = m is not None and int(m.group(1)) == left
    print(f"{'PASS' if ok and ok_l else 'FAIL'} no price {p}: stated {said in s}, no $ figure, fit or $/% chart {ok}; turns left out {m.group(1) if m else '-'} (expect {left})")
    return int(not (ok and ok_l))


def check_pnote(sec, p, priced):
    """Price note of a window platform's section (quota_report platform_section): the list-price sentence when priced, the no-price sentence when not, never both. -> 1 on FAIL."""
    price, none = t("src_price") in sec, t("src_noprice") in sec
    ok = price != none and price == priced
    print(f"{'PASS' if ok else 'FAIL'} price note {p}: list-price sentence {price}, no-price sentence {none} (priced {priced})")
    return int(not ok)


def check_groups(sec, responses, tags, now):
    """Today's tile, kind, session and task tables of one platform section vs responses [(t, model, tokens, usd or None)] and tags [(session, kind, task or None)] (same order), added up here. -> 1 on FAIL."""
    def add(sel):
        e = [len(sel), sum(u or 0 for _, _, _, u in sel), sum(sum(k) for _, _, k, u in sel if u is None) / 1e6, sum(sum(k) for _, _, k, _ in sel) / 1e6]
        return e

    total = sum(sum(k) for _, _, k, _ in responses) / 1e6
    near = lambda c, v, tol=0.005: abs(float(c) - v) <= tol + 1e-9

    def cells_ok(c, sel):
        n, usd, unp, mt = add(sel)
        priced = any(u is not None for _, _, _, u in sel)
        free = bool(sel) and all(m in qc.CODEX_FREE and u is not None for _, m, _, u in sel)  # free responses only: the label, not $0.00
        return int(c[0]) == n and (c[1] == t("ps_free") if free else near(c[1], usd) if priced else c[1] == "–") and near(c[2], unp) and near(c[3], mt) and near(c[4].rstrip("%"), 100 * mt / total if total else 0, 0.05)
    by = lambda i: {k: [r for r, g in zip(responses, tags) if g[i] == k] for k in {g[i] for g in tags} - {None}}
    sess_of = lambda sel: len({g[0] for r, g in zip(responses, tags) if any(r is x for x in sel)})
    page, bad = plain(sec), []
    names = {v: k for k, v in qr.T["kind"].items()}
    kinds, rows = by(1), {names.get(r[0]): r for r in cells_of(page, "pkind")}
    if set(rows) != set(kinds) or any(int(rows[k][1]) != sess_of(v) or not cells_ok(rows[k][2:], v) for k, v in kinds.items() if k in rows):
        bad.append("kinds")
    tasks, rows = by(2), {htmllib.unescape(r[0]): r for r in cells_of(page, "ptask")}
    if set(rows) != set(tasks) or any(int(rows[k][1]) != sess_of(v) or not cells_ok(rows[k][2:], v) for k, v in tasks.items() if k in rows):
        bad.append("tasks")
    rows = cells_of(page, "psess")
    ses = sorted(((add(v)[1], add(v)[3], k, v) for k, v in by(0).items()), key=lambda e: (-e[0], -e[1]))
    if len(rows) != min(len(ses), 15) + (len(ses) > 15) or any(not cells_ok(r[4:], e[3]) for r, e in zip(rows, ses[:15])) or (len(ses) > 15 and not cells_ok(rows[-1][4:], [x for e in ses[15:] for x in e[3]])):
        bad.append("sessions")
    n0 = datetime.fromtimestamp(now)
    day = add([r for r in responses if r[0] >= datetime(n0.year, n0.month, n0.day).timestamp()])
    m = re.search(r'class="tile ptoday" data-n="(\d+)" data-usd="([\d.]+)" data-mtok="([\d.]+)".*?<div class="v">(.*?)</div>', page, re.S)
    if not m or int(m.group(1)) != day[0] or not near(m.group(2), day[1], 5e-5) or not near(m.group(3), day[3], 5e-5) or f"{day[3]:.2f} MTok" not in m.group(4):
        bad.append("today")
    print(f"{'FAIL' if bad else 'PASS'} groups: {len(kinds)} kinds, {len(ses)} sessions, {len(tasks)} tasks, today {day[0]} responses {day[3]:.2f} MTok; wrong {bad}")
    return int(bool(bad))


def check_hours(qp, responses, tag):
    """Hourly stacks of a platform's qdata vs responses added up here per hour and model: MTok of all, $ of the priced; every model has its own entry (no response missing); hues distinct. -> 1 on FAIL."""
    bad, n = 0, 0
    models = [m for m in qp["fams"]]
    for key, val in (("mtok", lambda k, u: sum(k) / 1e6), ("usd", lambda k, u: u or 0.0)):
        want = collections.defaultdict(float)
        for ts, m, k, u in responses:
            if key == "mtok" or u is not None:
                want[int(ts) // 3600 * 3600, m if m in models else t("sp_other")] += val(k, u)
        got = {(h, f): v for h, vs in qp["spend"][key] for f, v in zip(models, vs)}
        bad += any(abs(got.get(k, 0.0) - v) > 5e-5 + 1e-9 for k, v in want.items()) or any(v and k not in want for k, v in got.items())
        n += len(want)
    bad += len(set(qp["cols"])) != len(qp["cols"]) or len(qp["cols"]) != len(models)
    print(f"{'FAIL' if bad else 'PASS'} hourly stacks {tag}: {n} hour x model values re-added, {len(models)} models, hues distinct")
    return int(bool(bad))


def check_unpriced(sec, rows, responses, windows):
    """Unpriced-column check, its verdict re-derived from the page's own cells: conditioning < COND_MAX, unpriced band excludes 0 and is not wider than x EST_BAND_MAX, no priced weight at or below 0 at its p10,
    clean bands (>= MIN_ACCT_INTERVALS samples) overlap the column fit's bands, at least one compared. A window whose conditions fail names a reason; "used" iff some window has none; interval counts = the log's. Nothing unpriced or nothing priced: no table. -> 1 on FAIL."""
    page = plain(sec)
    table = cells_of(page, "punp")
    expect = any(u is None for *_, u in responses) and any(u is not None for *_, u in responses)
    if not expect:
        ok = not table and 'class="puv"' not in page
        print(f"{'PASS' if ok else 'FAIL'} unpriced column: not applicable, no table {not table}")
        return int(not ok)
    band = lambda c: tuple(map(float, LANG_RE["band3"].fullmatch(c).groups()))
    bad, clean_wins = 0, 0
    for qq in windows:
        tr = [r for r in table if r[0] == qq]
        if not tr:
            bad += 1
            continue
        u = [r for r in tr if r[1] == t("pu_col")]
        n_iv = len(q.intervals(rows, {}, qq, windows[qq]))
        fails = []
        if not u:
            bad += 1
            continue
        if u[0][4] == "–":  # the column was dropped (too few unpriced tokens)
            fails.append(1)
        else:
            _, lo, hi = band(u[0][4])
            fails += [1] * (float(u[0][3]) >= qr.COND_MAX) + [1] * (lo <= 0 or hi > EST_BAND_MAX * lo)
        compared = 0
        for r in tr:
            if r[1] == t("pu_col"):
                continue
            _, a, b = band(r[4])
            fails += [1] * (a <= 0)
            k = re.search(tmpl_re("pu_n", n=r"(\d+)"), r[5])
            if k and int(k.group(1)) >= MIN_ACCT_INTERVALS:
                compared += 1
                _, c, d = band(r[5])
                fails += [1] * (c > b or a > d)
        fails += [1] * (not compared)
        ok = int(u[0][2]) == n_iv and (u[0][6] == t("pu_ok")) == (not fails)
        bad += not ok
        clean_wins += not fails
    m = re.search(r'puv" data-used="(\d)"', page)
    bad += m is None or int(m.group(1)) != int(clean_wins > 0)
    print(f"{'FAIL' if bad else 'PASS'} unpriced column: {len(table)} rows, {clean_wins} of {len(windows)} windows meet every condition, verdict shown {m.group(1) if m else '-'}")
    return int(bool(bad))


def check_ptok(sec, rows, responses, tags):
    """Token-type fit blocks: one per model (priced ones where prices exist); data-n recounted (intervals of the model's account or group holding its tokens, without unpriced responses where prices exist);
    below MIN_ACCT_INTERVALS the block says "n samples, needs k" and fits nothing. tags[i][3] = account or group. -> 1 on FAIL."""
    priced = any(u is not None for *_, u in responses)
    got = {}
    for m, n, f, tail in re.findall(r'class="ptok" data-model="([^"]*)" data-n="(\d+)" data-fit="(\d)">(?=(.{0,200}))', plain(sec), re.S):
        got[htmllib.unescape(m)] = (int(n), int(f), tail)
    models = {m for _, m, _, u in responses if (u is not None and m not in qc.CODEX_FREE) or not priced}
    rule = free_rule_truth(rows, responses, [g[3] for g in tags], "5h", 1800)
    bad = int(set(got) != models)
    for m in models & set(got):
        n = 0
        for ac in qr.accounts(rows):
            mins = {int(ts // 60) for (ts, mm, _, _), g in zip(responses, tags) if mm == m and g[3] == ac}
            ivs = q.intervals([r for r in rows if r["acct"] == ac], {}, "5h", 1800)
            if priced:
                ivs = unpriced_free(ivs, [r for r, g in zip(responses, tags) if g[3] == ac], rule)
            n += sum(any(x in mins for x in range(int(iv[0] // 60), int(iv[1] // 60))) for iv in ivs)
        few = t("pf_few", n=n, k=MIN_ACCT_INTERVALS)
        ok = got[m][0] == n and got[m][1] == int(n >= MIN_ACCT_INTERVALS) and (few in got[m][2]) == (n < MIN_ACCT_INTERVALS)
        bad += not ok
        if not ok:
            print(f"FAIL token-type block {m}: {got[m][:2]}, expected {n} samples")
    print(f"{'FAIL' if bad else 'PASS'} token-type fits: {len(got)} models, {sum(not f for _, f, _ in got.values())} below {MIN_ACCT_INTERVALS} samples")
    return int(bool(bad))


def check_avail(page, facts):
    """Availability table: a row per statistic, a column per platform, each cell with a state; every claude cell "yes"; another platform's cell agrees with its own section (facts {platform: priced}; a platform without one is skipped):
    $/% rows are "no" iff the platform has no price; a "no" for tasks iff its section has no task table; "n samples, needs k" of the token-type row = the largest data-n of its blocks; the statistics' blocks exist. Priced platform: estimate cell = "no" with per window av_est (fit samples >= k) or "n samples, needs k" from the section's own fit rows; $/% cells = "partly" with per window av_hours or "n samples, needs TREND_MIN_PTS" from its own hourly captions; unpriced: av_noprice. -> 1 on FAIL."""
    m = re.search(r'<table class="avail"[^>]*>(.*?)</table>', page, re.S)
    rows = [re.findall(r"<td>(.*?)</td>", r, re.S) for r in re.findall(r"<tr>(.*?)</tr>", m.group(1), re.S)][1:] if m else []
    by = {htmllib.unescape(re.sub("<[^>]*>", "", r[0])): r[1:] for r in rows}
    state = lambda c: (re.match(r'<span class="av-(\w+)">', c) or [None, None])[1]
    plats = [p for p in q.PLATFORMS + q.WINDOW_PLATFORMS if p != q.DEFAULT_PLATFORM]
    bad = int(len(rows) != len(qr.AVAIL_ROWS) or any(len(v) != 1 + len(plats) or any(state(c) not in ("yes", "partly", "no") for c in v) for v in by.values()))
    get = lambda k, i: by.get(t("avr_" + k), ["", "", ""])[i] if len(by.get(t("avr_" + k), [])) > i else ""
    bad += any(state(get(k, 0)) != "yes" for k in qr.AVAIL_ROWS)
    for i, p in enumerate(plats, 1):
        if p not in facts:  # skipped by the caller (no truth to compare with): its cells are not checked
            continue
        s = plain(platform_sec(page, p)[1])
        bad += any((state(get(k, i)) == "no") == facts[p] for k in ("hourly", "tod", "fit"))
        bad += (state(get("task", i)) == "no") == ('class="ptask"' in s)
        ns = [int(n) for n in re.findall(r'class="ptok" data-model="[^"]*" data-n="(\d+)"', s)]
        bad += bool(ns) and max(ns) < MIN_ACCT_INTERVALS and t("pf_few", n=max(ns), k=MIN_ACCT_INTERVALS) not in get("tok", i)
        bad += any(x not in s for x in ('data-slot="quota-used5"', 'data-slot="spend-mtok"', 'class="pkind"', 'class="psess"', "ptoday", 'class="fc"')) or (('data-kind="tod"' in s and 'data-kind="hourly"' in s) != facts[p])
    for i, p in enumerate(plats, 1):  # estimate and $/% cells vs the section's own counts: fit rows (estimate), hourly captions ($/%)
        if p not in facts:
            continue
        s, cell = plain(platform_sec(page, p)[1]), lambda k: htmllib.unescape(re.sub("<[^>]*>", "", get(k, i)))
        if facts[p]:
            fit_n = {qq: max([int(r[5]) for r in cells_of(s, "pfit") if r[0] == qq], default=0) for qq in q.QUOTAS}
            caps = re.findall(tmpl_re("ph_cap", n=r"(\d+)", left=r"(\d+)"), s)
            want_e = t("sep").join(f"{qq} " + (t("av_est") if fit_n[qq] >= MIN_ACCT_INTERVALS else t("pf_few", n=fit_n[qq], k=MIN_ACCT_INTERVALS)) for qq in q.QUOTAS)
            want_h = t("sep").join(f"{qq} " + (t("av_hours", n=int(n), left=int(left)) if int(n) >= TREND_MIN_PTS else t("pf_few", n=int(n), k=TREND_MIN_PTS)) for qq, (n, left) in zip(q.QUOTAS, caps))
            miss = len(caps) != len(q.QUOTAS) or cell("est") != t("av_no") + t("colon") + want_e or any(cell(k) != t("av_partly") + t("colon") + want_h for k in ("hourly", "tod"))
        else:
            miss = any(cell(k) != t("av_no") + t("colon") + t("av_noprice") for k in ("est", "hourly", "tod"))
        if miss:
            print(f"FAIL availability cells {p}: est {cell('est')!r}, hourly {cell('hourly')!r}, tod {cell('tod')!r}")
        bad += bool(miss)
        unp = 'class="unpriced"' in s  # the section's own warning (check_pspend counts it): some model has no $
        if any(state(get(k, i)) == "partly" and (t("av_unpriced") in cell(k)) != unp for k in ("today", "byhour", "sess", "kind", "task")):
            print(f"FAIL availability unpriced note {p}: section has unpriced models {unp}")
            bad += 1
    print(f"{'FAIL' if bad else 'PASS'} availability table: {len(rows)} statistics x {1 + len(plats)} platforms, cells agree with the sections {not bad}")
    return int(bool(bad))


def check_icons(page, dom, icons=None):
    """Marks: every platform heading and section heading, tile, column heading, 'used' legend entry and model / session row starts with its expected mark(s) and has text beside them;
    every referenced symbol is defined once; nothing is loaded from outside the page; a user mark that sanitises (icons dir `icons`, default the state's) is shown instead of the letter; every raster href is a png/jpeg/webp data URL. -> 1 on FAIL."""
    bad, n = [], collections.Counter()

    def want(where, frag, marks):
        n[where] += 1
        txt = htmllib.unescape(re.sub(r"<[^>]*>", "", re.sub(r"<i\b[^>]*></i>", "", frag))).strip()
        if MARKS_RE.findall(frag) != marks or not txt:
            bad.append(f"{where}: marks {MARKS_RE.findall(frag)} text {txt[:40]!r}, expected {marks}")
    for p in OWNER_MARK:
        heads = [h for h in re.findall(r'<h3 class="plath"><a [^>]*>(.*?)</a>', page, re.S) if plain(h) == qr.PLATFORM_NAME[p]]
        want("platform heading", heads[0] if len(heads) == 1 else "", [HEAD_MARK[p]])
        m = re.search(rf'<h2 id="sec-{"quota" if p == "claude" else p}"[^>]*>(.*?)</h2>', page, re.S)
        want("section heading", m.group(1) if m else "", [HEAD_MARK[p]])
    for attrs, body in TILE_RE.findall(page):
        d = dict(ATTR_RE.findall(attrs))
        want("tile", re.search(r'<div class="mk">(.*?)</div>', body, re.S).group(1), owner_marks(d["platform"], htmllib.unescape(d["acct"])))
    for attrs, body in re.findall(r'<div class="colh" ([^>]*)>(.*?)</div>', page, re.S):
        d = dict(ATTR_RE.findall(attrs))
        want("column", body, owner_marks(d["platform"], htmllib.unescape(d["acct"])))
    for a, body in slot_list(dom):
        for e in re.findall(r'<span data-mark="(?:used|fable|point)">(.*?)</span>', body, re.S):
            want("legend", e, owner_marks(a["data-platform"], htmllib.unescape(a["data-acct"])))
    for cls, col, mark, skip in (("permodel", 0, "claude", 1), ("pspend", 0, "openai", 1), ("pfit", 1, "openai", 0), ("wide", 0, "claude", 0)):
        rows = cells_of(page, cls)
        for r in rows[:len(rows) - skip]:
            if cls != "wide" or r[4]:  # the session table's "other" row names no session
                want(f"{cls} row", r[col], [mark])
    m = re.search(r'<svg class="icdefs".*?</svg>', page, re.S)
    defs_svg = m.group(0) if m else ""
    for name in qr.ICON_NAMES:
        if qr.user_mark(name, icons) is not None:
            sym = re.search(rf'<symbol id="ic-{name}".*?</symbol>', defs_svg, re.S)
            if sym is None or "<text" in sym.group(0):
                bad.append(f"symbol ic-{name}: a user mark sanitises, the page shows none or the letter")
    for href in re.findall(r'<image\b[^>]*?\bhref="([^"]*)"', defs_svg):
        if not re.fullmatch(r"data:image/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}", href):
            bad.append(f"raster href {href[:40]!r} is not a png/jpeg/webp data URL")
    refs, defs = set(re.findall(r'href="#ic-(\w+)"', page)), re.findall(r'<symbol id="ic-(\w+)"', page)
    ok_sym = refs <= set(defs) and len(defs) == len(set(defs))
    external = re.findall(r'(?:src|href)="(?!#|data:)[^"]{0,60}', page)
    ok = not bad and ok_sym and not external and n["tile"] > 0 and n["legend"] > 0
    for b in bad[:8]:
        print("FAIL mark " + b)
    print(f"{'PASS' if ok else 'FAIL'} marks: {dict(n)}, {len(bad)} wrong; symbols defined {ok_sym}; external references {len(external)}")
    return int(not ok)


def task_line(first):
    """Task name of a worker's first prompt: a line that is exactly `Task: <name>` (written from the rule, not imported); older brief patterns as q.task_of reads them."""
    m = re.search(r"^Task: ([^\s<]\S*)[ \t]*$", first, re.M)
    if m:
        return m.group(1)
    got = q.task_of(first)
    return got["task"] if got["task_src"] == "legacy" else None


def rollout_tag(path):
    """(kind, task) of one rollout from its first session_meta and first user item (its own read)."""
    src, kind_src, first = None, "", ""
    for raw in open(path, encoding="utf-8", errors="replace"):
        if src is None and '"session_meta"' in raw:
            d = json.loads(raw)
            if d.get("type") == "session_meta":
                src, kind_src = d["payload"].get("source") or "", d["payload"].get("thread_source") or ""
        if not first and '"role":"user"' in raw:
            d = json.loads(raw)
            if d.get("type") == "response_item" and d["payload"].get("role") == "user":
                first = next((x["text"] for x in d["payload"]["content"] if x.get("text") and not x["text"].startswith(("<", "# AGENTS.md instructions"))), "")
        if first and src is not None:
            break
    if isinstance(src, dict) and "subagent" in src:
        return "subagent", None if kind_src == "guardian_review" else task_line(first)
    sent = first.startswith('[T3 Code: the agent in T3 thread "')  # T3's sender prefix (own literal, not the parser's regex); the brief starts after its "]"
    first = first.split("]", 1)[1].lstrip() if sent else first
    return ("delegated", task_line(first)) if sent or q.DELEGATED_RE.match(first) else ("main", None)


def codex_truth(until, root=None, auth=None):
    """-> (responses [(t, model, tokens, usd or None)], tags [(session, kind, task, acct)]) read straight from the rollouts (dedup by response_id in path order), up to `until`.
    usd: the parser's, $0.0 where qc.is_free under the sign-in (auth; default q.codex_auth_mode())."""
    auth = q.codex_auth_mode() if auth is None else auth
    out, tags, seen = [], [], set()
    for path in qc.rollout_paths(root or q.CODEX_HOME):
        tag = None
        for rid, ts, model, tok, usd in qc.parse_rollout(path)[0]:
            if rid is not None and rid in seen:
                continue
            seen.add(rid)
            if ts <= until:
                tag = tag or rollout_tag(path)
                usd = 0.0 if qc.is_free(model, ts, auth) else usd
                out.append((ts, model or q.NO_TURN, tok, usd))
                tags.append((path, *tag, q.CODEX_ACCT))
    return out, tags


def t3_truth(until, db=None, prices=None):
    """-> (responses, tags, turns left out) of the antigravity turns, straight from the database by SQL (its own query, mode=ro): complete turns only, one per provider_turn_id, input = inputTokens - cached - created.
    usd: prices {model: $/MTok} (None = the shipped q.T3_PRICE; the selftest injects its own), None for an unpriced model.
    Absent database -> None: real-page mode skips that platform (sqlite would raise, and there is no truth to compare with)."""
    import sqlite3
    path = db or q.T3_DB
    if not os.path.isfile(path):
        return None
    c = sqlite3.connect(f"file:{path}?mode=ro".replace("\\", "/"), uri=True, timeout=5)
    out, tags, left, seen = [], [], 0, set()
    u = lambda k: f"json_extract(t.payload_json, '$.turnTokenUsage.{k}')"
    rows = c.execute(f"""select t.provider_turn_id, coalesce(t.completed_at, t.started_at), t.thread_id, {u('usageStatus')}, {u('inputTokens')}, {u('cachedInputTokens')}, {u('cacheCreationTokens')}, {u('outputTokens')},
        (select json_extract(r.payload_json, '$.modelSelection.model') from orchestration_v2_projection_runs r where r.run_id = a.run_id),
        (select json_extract(m.payload_json, '$.text') from orchestration_v2_projection_messages m where m.thread_id = t.thread_id and m.role = 'user' order by m.created_at limit 1)
        from orchestration_v2_projection_provider_turns t, orchestration_v2_projection_run_attempts a where a.attempt_id = t.run_attempt_id and a.provider_instance_id = 'antigravity'""").fetchall()
    c.close()
    price_of = q.T3_PRICE if prices is None else prices
    for tid, at, thread, st, inp, cached, made, outp, model, first in rows:
        ts = datetime.fromisoformat(at.replace("Z", "+00:00")).timestamp()
        if tid in seen or ts > until:
            continue
        seen.add(tid)
        if st != "complete":
            left += 1
            continue
        tok = (inp - cached - made, outp, cached, made, 0)
        price = price_of.get(model)
        out.append((ts, model, tok, sum(n * p for n, p in zip(tok, price)) / 1e6 if price else None))
        worker = thread.startswith("thread:delegated-task:")
        tags.append((thread, "delegated" if worker else "main", task_line(first or "") if worker else None, next((g for g, w in (("Gemini Models", "gemini"), ("Claude and GPT models", "claude"), ("Claude and GPT models", "gpt")) if w in model), "(no group)")))
    return out, tags, left


def check_platform(page, doms, qd, p, rows, truth):
    """One non-claude platform of a report: the shared chart, range, marks, axis and forecast checks on its own view, then its tiles, spend, groups, hourly stacks and fits against truth = (responses, tags, turns left out). doms: [(view tag, DOM)], default view first. -> bad count."""
    responses, tags, left = truth
    priced = any(r[3] is not None for r in responses)
    windows, sec = {"5h": 1800, "7d": WINDOW7_S}, platform_sec(page, p)[1]
    now, qp = qd["now"], {**qd["plat"][p], "rules": qd["rules"]}
    view = only(page, p)
    ends, accts = fc_ends(view), qr.accounts(rows)
    bad = check_trend_fit(qp, p) + check_forecast(view, rows) + check_tiles(page, p, rows, now)
    for k, (tag, dom) in enumerate(doms):
        d = only(dom, p)
        bad += check_slots(slot_list(d), accts, now, qp, spend=("spend-mtok", "spend-usd") if priced else ("spend-mtok",), slot_ids=SLOT_IDS if priced else ())
        bad += check_marks(d, qp, tag) + check_hourly_axis(d, qp, tag) + check_fc_stamps(d, ends, now, None, f"{p} {tag}")[0]
        if not k:
            bad += check_ranges(slot_list(d), rows, now, ends)
    bad += check_pspend(sec, responses, now) + check_groups(sec, responses, tags, now) + check_hours(qp, responses, p) + check_unpriced(sec, rows, responses, windows) + check_free(sec, rows, responses, windows, tags) + check_ptok(sec, rows, responses, tags)
    bad += check_pnote(sec, p, priced) if p in q.WINDOW_PLATFORMS else 0
    return bad + (check_pfit(sec, rows, responses, windows, tags) if priced else check_noprice(page, p, left))


def t3_fake(path, end):
    """Fake T3 database (no primary keys, so one turn can be there twice). Antigravity turns, completed before `end`: flash 1000 in (400 cached) 50 out, delegated thread with Task: probe-x, at end - 3000 (in a 5 h interval of the 15 min samples);
    the same turn a second time; neon 5000 in (3000 cached, 500 created) 100 out of which 40 reasoning, the manager's own thread; opus 10 in 5 out, delegated thread whose prompt has no task; one partial turn, one without usage.
    A codex turn of another instance, which no antigravity figure may count. Hand: uncached input 600, 5000 - 3000 - 500 = 1500, 10."""
    import sqlite3
    c = sqlite3.connect(path)
    pre = "orchestration_v2_projection_"
    c.execute(f"create table {pre}provider_turns (provider_turn_id text, thread_id text, run_attempt_id text, started_at text, completed_at text, payload_json text)")
    c.execute(f"create table {pre}run_attempts (attempt_id text, run_id text, provider_instance_id text)")
    c.execute(f"create table {pre}runs (run_id text, payload_json text)")
    c.execute(f"create table {pre}threads (thread_id text, title text)")
    c.execute(f"create table {pre}messages (thread_id text, role text, created_at text, payload_json text)")
    iso = lambda ts: datetime.fromtimestamp(ts, timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000Z")
    use = lambda i, cached, made, out, reason, st="complete": {"inputTokens": i, "cachedInputTokens": cached, "cacheCreationTokens": made, "outputTokens": out, "reasoningTokens": reason, "usageScope": "main_agent", "usageStatus": st, "hasSubagents": False}
    work, own, bare = q.T3_DELEGATED_PREFIX + "a", "11111111-own", q.T3_DELEGATED_PREFIX + "b"
    for n, (inst, thread, model, at, u) in enumerate((("antigravity", work, "gemini-3.8-flash", 3000, use(1000, 400, 0, 50, 0)), ("antigravity", own, "gemini-4-neon", 1200, use(5000, 3000, 500, 100, 40)),
                                                       ("antigravity", bare, "claude-opus-5-5", 900, use(10, 0, 0, 5, 0)), ("antigravity", own, "gemini-4-neon", 600, use(7, 0, 0, 1, 0, "partial")),
                                                       ("antigravity", own, "gemini-4-neon", 500, None), ("codex", own, "gpt-6.1-sol", 400, use(999, 0, 0, 9, 0)))):
        for _ in range(2 if n == 0 else 1):
            c.execute(f"insert into {pre}provider_turns values (?,?,?,?,?,?)", (f"turn-{n}", thread, f"att-{n}", iso(end - at - 30), iso(end - at), json.dumps({"turnTokenUsage": u} if u else {})))
        c.execute(f"insert into {pre}run_attempts values (?,?,?)", (f"att-{n}", f"run-{n}", inst))
        c.execute(f"insert into {pre}runs values (?,?)", (f"run-{n}", json.dumps({"modelSelection": {"model": model}})))
    for thread, text in ((work, "Act as the test sub-agent for this task.\n\nRole: tester\nTask: probe-x\n"), (own, "hello\nTask: pasted\n"), (bare, "Act as the test sub-agent for this task.\n\nsay hi")):
        c.execute(f"insert into {pre}threads values (?,?)", (thread, "title " + thread[-1]))
        c.execute(f"insert into {pre}messages values (?,?,?,?)", (thread, "user", iso(end - 4000), json.dumps({"text": text})))
        c.execute(f"insert into {pre}messages values (?,?,?,?)", (thread, "user", iso(end - 100), json.dumps({"text": "Task: later"})))
    c.commit()
    c.close()


def t3_absent_selftest():
    """Real-page mode without a T3 database: t3_truth -> None (the caller skips the platform with a note; no sqlite error). The t3_fake database reads 3 complete turns, 2 left out (partial, no usage; codex turn excluded). -> 1 on FAIL."""
    with tempfile.TemporaryDirectory() as d:
        missing = t3_truth(0, os.path.join(d, "absent", "statev2.sqlite"))
        end = 1794682800
        db = os.path.join(d, "statev2.sqlite")
        t3_fake(db, end)
        got = t3_truth(end, db)
    ok = missing is None and got is not None and len(got[0]) == 3 and got[2] == 2
    print(f"{'PASS' if ok else 'FAIL'} t3 absent selftest: missing database -> {missing} (want None), fixture database -> {len(got[0]) if got else None} complete turns, {got[2] if got else None} left out (want 3 / 2)")
    return int(not ok)


def browser_probe_selftest():
    """A browser that is installed but cannot start (fake: 'No usable sandbox!' on stderr, exit 1, as Chromium under Ubuntu 24.04 AppArmor): find_browser skips it for the working one, names it when it is the only one;
    render with it -> FAIL line + RENDER_ERRORS entry, not an empty DOM checked as absent charts; corrupt_stamp on that DOM -> FAIL line, no exception. -> 1 on FAIL."""
    global BROWSERS, BROWSER_NAMES
    real = browser()
    saved, n_err = (BROWSERS, BROWSER_NAMES, dict(_BROWSER)), len(RENDER_ERRORS)
    with tempfile.TemporaryDirectory() as d:
        fake = os.path.join(d, "fakechrome.cmd" if os.name == "nt" else "fakechrome")
        with open(fake, "w", newline="") as f:
            f.write("@echo No usable sandbox! 1>&2\r\n@exit /b 1\r\n" if os.name == "nt" else "#!/bin/sh\necho 'No usable sandbox!' >&2\nexit 1\n")
        os.chmod(fake, 0o755)
        try:
            BROWSER_NAMES = []
            BROWSERS = [fake, real]
            skipped = os.path.realpath(find_browser()) == os.path.realpath(real)
            BROWSERS = [fake]
            none = find_browser() == "" and any("No usable sandbox!" in ln for ln in _BROWSER.get("tried", []))
            _BROWSER["path"] = fake
            with contextlib.redirect_stdout(io.StringIO()) as out:
                dom = render(PROBE_PAGE)
                same = corrupt_stamp(dom, "quota-used5", SYN_A, lambda st: st) == dom
            said = out.getvalue()
            flagged = len(RENDER_ERRORS) == n_err + 1 and "No usable sandbox!" in RENDER_ERRORS[-1] and "FAIL render" in said and "FAIL corrupt_stamp" in said and same
        finally:
            BROWSERS, BROWSER_NAMES = saved[0], saved[1]
            _BROWSER.clear()
            _BROWSER.update(saved[2])
            del RENDER_ERRORS[n_err:]  # the fake's failure is this test's expected detection, not a run failure
    ok = skipped and none and flagged
    print(f"{'PASS' if ok else 'FAIL'} browser probe selftest: broken first candidate skipped {skipped}, only broken -> none + its stderr named {none}, failed render flagged and corrupt_stamp FAILs without an exception {flagged}")
    return int(not ok)


def unpriced_selftest():
    """unpriced_check on synthetic samples, one 5 h window, a row every 1800 s for 80 intervals; sol $4 in each; an unpriced response of 1, 2 or 3 MTok in the odd intervals. -> 1 on FAIL.
    Consistent: used += 0.5 %/$ x 4 + 0.8 %/MTok x MTok -> every condition holds, weights 0.5 and 0.8. Inconsistent: sol costs 1.0 %/$ in the intervals without an unpriced response and 0.3 with one -> 'pu_differs'.
    Too few: 20 intervals, 10 of them clean -> needs 20. Collinear: every interval holds 2 MTok, none is clean -> not used."""
    B = 1794682800

    def run(n, w_clean, w_mixed, mtok):
        rows, recs, used = [], [], 0.0
        for k in range(n + 1):
            rows.append({"t": B + 1800 * k, "acct": "c", "used5": used, "reset5": B + 10 ** 7, "used7": 0.0, "reset": B + 10 ** 7})
            m = mtok(k)
            recs.append((B + 1800 * k + 900, "sol", "f", (0, 0, 0, 0, 0), 4.0 + (k % 5) * 0.5, "c"))
            if m:
                recs.append((B + 1800 * k + 900, "rev", "f", (int(m * 1e6), 0, 0, 0, 0), None, "c"))
            used += recs[-1 - bool(m)][4] * (w_mixed if m else w_clean) + 0.8 * m
        c = qpool.unpriced_check(rows, recs, "5h", 1800)
        return {**c, "why": [qr.pu_why(w) for w in c["why"]]}
    odd = lambda k: (k // 2) % 3 + 1 if k % 2 else 0
    good, differs, few, colin = run(80, 0.5, 0.5, odd), run(80, 1.0, 0.3, odd), run(20, 0.5, 0.5, odd), run(80, 0.5, 0.5, lambda k: 2)
    w = {k: v[0] for k, v in good["fit"].items()}
    ok = {"consistent": good["why"] == [] and good["n"] == 80 and abs(w["sol"] - 0.5) < 1e-6 and abs(w[qpool.UNPRICED] - 0.8) < 1e-6 and good["clean"]["sol"][1] == 40,
          "inconsistent": any("sol" in x and re.fullmatch(tmpl_re("pu_differs"), x) for x in differs["why"]), "few": any(t("pu_few", n=10, k=MIN_ACCT_INTERVALS) == x for x in few["why"]), "collinear": bool(colin["why"])}
    print(f"{'PASS' if all(ok.values()) else 'FAIL'} unpriced column: {ok}; inconsistent case {differs['why']}")
    return int(not all(ok.values()))


SYNTH_PRICE = {"gemini-3.8-flash": (1000, 2000, 100, 0, 0)}  # injected, never the shipped table; gemini-4-neon and claude-opus-5-5 stay unpriced


def platforms_selftest(prices):
    """Synthetic codex and antigravity data (temp files, hand arithmetic), the report's own builders, rendered; then one broken copy per check.
    prices: the antigravity table t3_usage and t3_truth read: {} = no price (every antigravity model unpriced; the no-price breaks), SYNTH_PRICE = one model priced by hand, one unpriced (the priced breaks).
    Codex: samples every 60 s for 12 h from B (a whole UTC hour), one 5 h window; every 30 min used5 +2, gpt-6.1-sol 400000 output tokens = $4 (10 / MTok), so 0.5 %/$ = $2.00/%; gpt-6-luna 1000000 output = $0.50 (0.5 / MTok)
    and +1 more used5 in half hours 0, 1, 2. codex-auto-review (free under the ChatGPT sign-in written in the try block) in half hours 3, 7 and 10. used7 = half hours done // 2.
    Hand: 24 intervals 5 h, 3 left out -> sol 21 samples (weight 0.500), luna 3 (weight 2.000, exact data -> a zero-width band, used: the estimate judges the band, not the count); 7 d hours 1, 3 and 5 left out -> sol 9, luna 1 (of hours 0 and 1; $0.50, under $1: not fitted, "needs 20"). Spend sol 24 x 4 = 96, luna 1.50, total 97.50, unpriced 3 responses.
    The last codex row's reading is 1 h old (read_t). used5 at the end 48 + 3 = 51, left 49.
    Antigravity, 15 min for 2 h, last reading at now: Gemini 5 h 10 -> 22 (+1.5 a row): 6 %/h over the last hour, reset +1 h -> lasts at 28 %; weekly 1 -> 5: 2 %/h, reset +100 h -> out 47.5 h after now.
    Claude and GPT: 0 and no reset -> unstarted. Old Models: 40 %, reset before now -> expired, no % shown; its weekly has no reading -> no tile value."""
    B = 1794682800
    end = B + 12 * 3600
    iso = lambda ts: datetime.fromtimestamp(ts, timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000Z")
    half = lambda ts: int((ts - B) // 1800)
    u5 = lambda k: 2 * k + min(k, 3)
    log = [{"t": B + 60 * i, "acct": "A", "used7": 5, "reset": B + 5 * 86400, "used5": 1 + i // 60, "reset5": end + 3600} for i in range(0, 721)]
    log += [{"t": B + 60 * i, "platform": "codex", "acct": "codex", "read_t": B + 60 * i - (3600 if i == 720 else 0), "used5": float(u5(half(B + 60 * i))), "reset5": end + 7200, "used7": float(half(B + 60 * i) // 2), "reset": B + 6 * 86400} for i in range(0, 721)]
    for k in range(9):
        ts = end - 7200 + 900 * k
        log += [{"t": ts, "platform": "antigravity", "group": g, "window": w, "used_pct": u, "reset_t": r} for g, w, u, r in (
            ("Gemini Models", "weekly", 1 + 0.5 * k, end + 360000), ("Gemini Models", "5h", 10 + 1.5 * k, end + 3600), ("Claude and GPT models", "weekly", 0.0, None), ("Claude and GPT models", "5h", 0.0, None))]
    log += [{"t": end - 7200, "platform": "antigravity", "group": "Old Models", "window": "5h", "used_pct": 40.0, "reset_t": end - 600}]
    # two rollouts: the priced models in a delegated session with a Task: line, the reviews in a guardian_review sub-agent whose reviewed conversation quotes a Task: line (not its own)
    meta = lambda sid, source, ts=None: {"type": "session_meta", "timestamp": iso(B), "payload": {"id": sid, "source": source, "thread_source": ts, "cwd": "C:\\w\\proj"}}
    user = lambda text: {"type": "response_item", "timestamp": iso(B), "payload": {"type": "message", "role": "user", "content": [{"type": "input_text", "text": text}]}}
    lines, lines_r = [meta("s-main", "vscode"), user("# AGENTS.md instructions for x"), user("Act as the test sub-agent for this task.\n\nRole: tester\nTask: syn-task\nPhase: x\n")], [meta("s-rev", {"subagent": {"other": "guardian"}}, "guardian_review"), user("Act as\nTask: quoted")]
    for n, (model, hs, out) in enumerate((("gpt-6.1-sol", range(24), 400000), ("gpt-6-luna", range(3), 1000000), ("codex-auto-review", (3, 7, 10), 500))):
        dst = lines_r if n == 2 else lines
        dst.append({"type": "turn_context", "timestamp": iso(B), "payload": {"turn_id": f"turn-{n}", "model": model}})
        dst += [{"type": "token_usage_record", "timestamp": iso(B + 1800 * h + 900), "payload": {"response_id": f"r-{n}-{h}", "turn_id": f"turn-{n}", "usage": {"input_tokens": 0, "cached_input_tokens": 0, "output_tokens": out}}} for h in hs]
    load, usage_of = q.load_meters, dict(q.PLATFORM_USAGE)
    with tempfile.TemporaryDirectory() as d:
        p_log, root = os.path.join(d, "usage-log.jsonl"), os.path.join(d, "sessions")
        os.makedirs(root)
        open(p_log, "w", encoding="utf-8").write("\n".join(map(json.dumps, log)))
        for name, ls in (("rollout-synth.jsonl", lines), ("rollout-synth-review.jsonl", lines_r)):
            open(os.path.join(root, name), "w", encoding="utf-8").write("\n".join(json.dumps(x, separators=(",", ":")) for x in ls))
        db = os.path.join(d, "state.sqlite")
        t3_fake(db, end)
        open(os.path.join(d, "auth.json"), "w", encoding="utf-8").write('{"auth_mode": "chatgpt"}')  # the sign-in the synthetic codex data assumes (its one field)
        home, q.CODEX_HOME = q.CODEX_HOME, d
        try:
            q.load_meters = lambda platform=q.DEFAULT_PLATFORM, since=0: load(platform, since, log=p_log)
            q.PLATFORM_USAGE.update(codex=lambda since=0: q.codex_usage(since, d), antigravity=lambda since=0: q.t3_usage("antigravity", since, db, prices))
            args = argparse.Namespace(since=None, window5=1800, window7=WINDOW7_S, rate5=RATE_S["5h"], rate7=RATE_S["7d"])
            rows_c = q.load_meters()
            others = {p: qr.platform_view(qpool.platform_pool(p, args, end), args, end) for p in ("codex", "antigravity")}
            (truth, tags), ag_truth = codex_truth(end, d), t3_truth(end, db, prices)
            usd_shipped = {r[1]: r[3] for r in t3_truth(end, db)[0]}  # the shipped table, for one broken copy only (the temp database is gone after this block)
        finally:
            q.load_meters = load
            q.PLATFORM_USAGE.update(usage_of)
            q.CODEX_HOME = home
    cx, ag = others["codex"], others["antigravity"]
    f5 = cx["fits"]
    sol, want_f = f5["fit5"]["gpt-6.1-sol"][0], {f["acct"] + f["quota"]: f for f in ag["fcs"]}
    g5, g7 = want_f["Gemini Models5h"], want_f["Gemini Models7d"]
    ms = {m["model"]: m for m in qpool.model_spend(cx["recs"], end)}
    usd_hand = {"claude-opus-5-5": None, "gemini-3.8-flash": 0.74 if "gemini-3.8-flash" in prices else None, "gemini-4-neon": None}  # flash with SYNTH_PRICE: (600 x 1000 + 50 x 2000 + 400 x 100) / 1e6 = 0.74; no price: None
    hand = {"fit sol 0.5": abs(sol - 0.5) < 1e-6, "kept 21 of 24": (f5["n_kept"]["5h"], f5["n_all"]["5h"]) == (21, 24), "samples 5h": f5["samples"]["5h"] == {"gpt-6.1-sol": 21, "gpt-6-luna": 3},
            "samples 7d": f5["samples"]["7d"] == {"gpt-6.1-sol": 9, "gpt-6-luna": 1}, "hours 9 + 3": cx["hours"]["5h"] == (9, 3),
            "spend": abs(ms["gpt-6.1-sol"]["usd"] - 96) < 1e-9 and abs(ms["gpt-6-luna"]["usd"] - 1.5) < 1e-9 and ms["codex-auto-review"]["usd"] == 0.0 and ms["codex-auto-review"]["n"] == 3,
            "gemini 5h": g5["status"] == "lasts" and abs(g5["rate"] - 6) < 1e-9 and abs(g5["at_reset"] - 28) < 1e-9, "gemini 7d": g7["status"] == "out" and abs(g7["rate"] - 2) < 1e-9 and abs(g7["out"] - (end + 47.5 * 3600)) < 1e-6,
            "t3 tokens": sorted((r[1], r[3], r[5]) for r in ag["recs"]) == [("claude-opus-5-5", (10, 5, 0, 0, 0), "Claude and GPT models"), ("gemini-3.8-flash", (600, 50, 400, 0, 0), "Gemini Models"), ("gemini-4-neon", (1500, 100, 3000, 500, 0), "Gemini Models")],
            "t3 usd": {r[1]: r[4] for r in ag["recs"]} == usd_hand and {r[1]: r[3] for r in ag_truth[0]} == usd_hand,
            "t3 left out": ag["left"] == {"partial": 1, "none": 1}, "t3 truth": sorted(r[2] for r in ag_truth[0]) == [(10, 5, 0, 0, 0), (600, 50, 400, 0, 0), (1500, 100, 3000, 500, 0)] and ag_truth[2] == 2,
            "t3 tasks": sorted(((s["delegated"], s["task"]) for s in ag["sess"].values()), key=str) == sorted([(True, "probe-x"), (False, None), (True, None)], key=str),
            "codex kinds": {k: (g["n"], round(g["usd"], 6), g["utok"]) for k, g in qpool.spend_groups(cx["recs"], lambda r: qpool.kind(cx["sess"][r[2]])).items()} == {"delegated": (27, 97.5, 0), "subagent": (3, 0.0, 0)},
            "codex task": [(k, g["n"]) for k, g in qpool.spend_groups(cx["recs"], lambda r: cx["sess"][r[2]]["task"]).items()] == [("syn-task", 27)], "prose is no task": q._session("x", "Task: observe the file", child=True)["task"] is None,
            "tok samples": cx["toks"]["gpt-6.1-sol"]["n"] == 21 and ag["toks"]["gemini-3.8-flash"]["n"] == 1,
            "states": [qr.meter_state(want_f[k], end) for k in ("Claude and GPT models5h", "Old Models5h")] == ["unstarted", "expired"]}
    accts = qr.accounts(rows_c)
    fcs = qpool.forecasts(rows_c, accts, RATE_S)
    qd = qr.make_qdata(rows_c, end, B, accts, [], {}, {}, {}, {}, fcs, plat={p: d["qdata"] for p, d in others.items()})
    body = qr.meter_cards("claude", accts, fcs, {}, end) + "".join(qr.meter_cards(p, d["accts"], d["fcs"], {}, end) for p, d in others.items())
    body += f'<h2 id="sec-quota">{qr.icon("claude")}Claude</h2><div class="cols">{"".join(qr.col_heads("claude", accts, {}))}{qr.slot_div("quota-used5", "A", "line", "5h", "used5")}</div>'
    body += "".join(f"<section>{qr.platform_section(d, {}, RATE_S, end)}</section>" for d in others.values())
    body += f'<section><h2 id="sec-avail">x</h2>{qr.avail_table(others)}</section>'
    page = qr.page_html(qd, "selftest", "", "", body)
    doms = [("default", render(page, "")), ("all", render(page, "r5=all&r7=all"))]
    facts, win = {"codex": any(r[3] is not None for r in truth), "antigravity": any(r[3] is not None for r in ag_truth[0])}, {"5h": 1800, "7d": WINDOW7_S}
    icons_tmp = tempfile.TemporaryDirectory()  # icon checks: a dir whose antigravity mark is a raster <image>; the letter page reads a dir without it
    with open(os.path.join(icons_tmp.name, "antigravity.svg"), "w", encoding="utf-8") as f:
        f.write(raster_svg(data_url("png", png_bytes())))
    icdefs_re = r'<svg class="icdefs".*?</svg>'
    page_raster = re.sub(icdefs_re, lambda m: qr.icon_defs(icons_tmp.name), page, count=1, flags=re.S)
    page_letter = re.sub(icdefs_re, lambda m: qr.icon_defs(os.path.join(icons_tmp.name, "none")), page, count=1, flags=re.S)
    good = (check_platform(page, doms, qd, "codex", cx["rows"], (truth, tags, 0)) + check_platform(page, doms, qd, "antigravity", ag["rows"], ag_truth) + check_tiles(page, "claude", rows_c, end) + check_icons(page, doms[0][1]) + check_icons(page_raster, doms[0][1], icons=icons_tmp.name) + check_avail(page, facts)) == 0
    csec, asec = platform_sec(page, "codex")[1], platform_sec(page, "antigravity")[1]
    qcx, qag = qd["plat"]["codex"], qd["plat"]["antigravity"]
    spend_off = {**qag, "spend": {**qag["spend"], "mtok": [[h, [v * 2 for v in vs]] for h, vs in qag["spend"]["mtok"]]}}
    s = lambda old, new, text=page: text.replace(old, new, 1) if old in text else None  # None: the break did not apply -> fails below
    tile = re.search(r'<div class="meter" [^>]*data-platform="antigravity"[^>]*data-acct="Gemini Models"[^>]*>', page).group(0)
    cut = re.search(r'<div class="meter" [^>]*data-platform="codex"[^>]*data-quota="7d".*?</div></div>', page, re.S).group(0)
    old_body = re.search(r'data-state="expired"[^>]*>.*?<div class="mv">', page, re.S).group(0)
    icon_g, icon_c = qr.icon("gemini"), qr.icon("claude", "openai")
    breaks = {"tile used": lambda: check_tiles(s(tile, re.sub(r'data-used="[\d.]+"', 'data-used="3.0000"', tile)), "antigravity", ag["rows"], end),
              "tile left": lambda: check_tiles(s(tile, re.sub(r'data-left="[\d.]+"', 'data-left="3.0000"', tile)), "antigravity", ag["rows"], end),
              "tile missing": lambda: check_tiles(s(cut, ""), "codex", cx["rows"], end),
              "expired shown as current": lambda: check_tiles(s(old_body + "–", old_body + "40%"), "antigravity", ag["rows"], end),
              "stale reading time": lambda: check_tiles(s(f'data-read="{end - 3600}"', f'data-read="{end}"'), "codex", cx["rows"], end),
              "forecast rate": lambda: check_forecast(only(re.sub(r'data-rate="6\.0"', 'data-rate="7.0"', page), "antigravity"), ag["rows"]),
              "unpriced counted in $": lambda: check_pspend(s("<td>97.50</td>", "<td>98.50</td>"), truth, end),
              "free row given a $": lambda: check_pspend(s(f"<td>{t('ps_free')}</td>", "<td>1.00</td>", csec), truth, end),
              "unpriced note on free": lambda: check_pspend(csec + '<p class="unpriced" data-n="3"></p>', truth, end),
              "model dropped": lambda: check_pspend(re.sub(r"<tr><td>[^\n]{0,200}?codex-auto-review</td>.*?</tr>", "", csec, count=1), truth, end),
              "fit sample count": lambda: check_pfit(s("<td>21</td>", "<td>23</td>"), cx["rows"], truth, {"5h": 1800, "7d": WINDOW7_S}),
              "unfitted row's reason wrong": lambda: check_pfit(s(t("pf_few", n=1, k=MIN_ACCT_INTERVALS), t("pf_nofit")), cx["rows"], truth, {"5h": 1800, "7d": WINDOW7_S}),
              "fit weight": lambda: check_pfit(s("<td>2.00</td>", "<td>2.40</td>"), cx["rows"], truth, {"5h": 1800, "7d": WINDOW7_S}),
              "no-price text gone": lambda: check_noprice(s(t("src_noprice"), ""), "antigravity", 2),
              "no-price section with a $": lambda: check_noprice(s(t("src_noprice"), t("src_noprice") + " $12"), "antigravity", 2),
              "turns left out miscounted": lambda: check_noprice(s('data-left="2"', 'data-left="0"'), "antigravity", 2),
              "cached tokens counted twice": lambda: check_pspend(s("<td>0.00</td>", "<td>0.90</td>", asec), ag_truth[0], end),
              "a $ total with nothing priced": lambda: check_pspend(re.sub(rf"(<td>{t('ps_total')}</td><td>0</td>(?:<td>–</td>){{3}})<td>–</td>", r"\1<td>0.00</td>", asec), ag_truth[0], end),
              "duplicate turn counted": lambda: check_groups(asec, ag_truth[0] + ag_truth[0][:1], ag_truth[1] + ag_truth[1][:1], end),
              "kind swapped": lambda: check_groups(s(f"<td>{t('kind')['subagent']}</td>", f"<td>{t('kind')['main']}</td>", csec), truth, tags, end),
              "task renamed": lambda: check_groups(s("<td>syn-task</td>", "<td>other</td>", csec), truth, tags, end),
              "session row lost": lambda: check_groups(re.sub(r'(<table class="psess"[^>]*>.*?<tbody>)<tr>.*?</tr>', r"\1", csec, count=1, flags=re.S), truth, tags, end),
              "today wrong": lambda: check_groups(re.sub(r'(class="tile ptoday" data-n=")\d+', r"\g<1>999", csec), truth, tags, end),
              "hourly stack doubled": lambda: check_hours(spend_off, ag_truth[0], "x"), "hourly hues repeat": lambda: check_hours({**qcx, "cols": qcx["cols"][:1] * len(qcx["cols"])}, truth, "x"),
              "free verdict claimed other": lambda: check_free(s(t("fr_none"), t("fr_keep"), csec), cx["rows"], truth, win, tags),
              "free table gone": lambda: check_free(re.sub(r'<table class="pfree"[^>]*>.*?</table>', "", csec, flags=re.S), cx["rows"], truth, win, tags),
              "free pair table gone": lambda: check_free(re.sub(r'<table class="pfreepair"[^>]*>.*?</table>', "", csec, flags=re.S), cx["rows"], truth, win, tags),
              "token-type samples": lambda: check_ptok(re.sub(r'(data-model="gemini-3.8-flash" data-n=")\d+', r"\g<1>7", asec), ag["rows"], ag_truth[0], ag_truth[1]),
              "availability says yes without a price": lambda: check_avail(re.sub(r'(<td>' + re.escape(t("avr_fit")) + r'</td><td>.*?</td><td>.*?</td><td><span class="av-)no', r"\1yes", page, flags=re.S), facts),
              "availability row lost": lambda: check_avail(re.sub(r"<tr><td>" + t("avr_tok") + r"</td>.*?</tr>", "", page, flags=re.S), facts),
              "availability sample count": lambda: check_avail(re.sub(r"(<td>" + t("avr_tok") + r"</td>.*?)" + t("pf_few", n=1, k=MIN_ACCT_INTERVALS), r"\g<1>" + t("pf_few", n=9, k=MIN_ACCT_INTERVALS), page, flags=re.S), facts),
              "icon swapped": lambda: check_icons(s(icon_g, qr.icon("claude")), doms[0][1]), "shared group loses one": lambda: check_icons(s(icon_c, qr.icon("claude")), doms[0][1]),
              "icon without text": lambda: check_icons(s(f'{qr.icon("openai")}Codex</a>', f'{qr.icon("openai")}</a>'), doms[0][1]),
              "symbol undefined": lambda: check_icons(s('<symbol id="ic-gemini"', '<symbol id="ic-gone"'), doms[0][1]), "external reference": lambda: check_icons(page + '<img src="https://x.test/a.png">', doms[0][1]),
              "legend without mark": lambda: check_icons(page, re.sub(r'(<span data-mark="used">.*?)<svg class="ic".*?</svg>', r"\1", doms[0][1], count=1, flags=re.S)),
              "slot of a platform missing": lambda: check_slots(slot_list(re.sub(r'<figure class="slot" data-slot="quota-used5" data-acct="Gemini Models".*?</figure>', "", only(doms[0][1], "antigravity"), count=1, flags=re.S)), ag["accts"], end, qd["plat"]["antigravity"], spend=("spend-mtok",), slot_ids=())}
    breaks.update({"price note": lambda: check_pnote(s(t("src_price") if prices else t("src_noprice"), t("src_noprice") if prices else t("src_price"), asec), "antigravity", bool(prices)),
                   "t3 usd from the shipped table": lambda: int(usd_shipped != usd_hand),
                   "availability note on unpriced models": lambda: check_avail(re.sub(re.escape(t("sep") + t("av_unpriced")), "", page, count=1), facts)})
    if prices:  # the no-price text, counts and cells are absent from the priced page: their breaks do not apply
        for k in ("no-price text gone", "no-price section with a $", "turns left out miscounted", "availability says yes without a price", "a $ total with nothing priced"):
            breaks.pop(k)
        breaks.update({"availability says no with a price": lambda: check_avail(re.sub(r'(<td>' + re.escape(t("avr_fit")) + r'</td><td>.*?</td><td>.*?</td><td><span class="av-)partly', r"\1no", page, flags=re.S), facts),
                       "availability estimate count": lambda: check_avail(re.sub(r"(<td>" + re.escape(t("avr_est")) + r"</td>(?:(?!</tr>).)*?)(\d+)(" + re.escape(pf_few_mid()) + ")", lambda m: m.group(1) + str(int(m.group(2)) + 1) + m.group(3), page, count=1, flags=re.S), facts),
                       "availability hourly count": lambda: check_avail(re.sub(r"(<td>" + re.escape(t("avr_hourly")) + r"</td>(?:(?!</tr>).)*?)(\d+)(" + re.escape(pf_few_mid()) + ")", lambda m: m.group(1) + str(int(m.group(2)) + 1) + m.group(3), page, count=1, flags=re.S), facts)})
    else:
        breaks["availability estimate says a weight"] = lambda: check_avail(re.sub(r"(<td>" + re.escape(t("avr_est")) + r"</td>(?:(?!</tr>).)*?)" + re.escape(t("av_noprice")), lambda m: m.group(1) + t("av_est"), page, count=1, flags=re.S), facts)
    # platform tabs + All's conversation list: a tabbed page from the report's own builders (sec_tabs, conv_rows, conv_table), each tab rendered
    tabs = ("all", "claude", *others)
    secs = [f'<h2 id="sec-forecast">f</h2>' + f'<div class="pv" data-pv="all claude">{qr.meter_cards("claude", accts, fcs, {}, end)}</div>' + "".join(f'<div class="pv" data-pv="all {p}">{qr.meter_cards(p, d["accts"], d["fcs"], {}, end)}</div>' for p, d in others.items()),
            '<h2 id="sec-today-all">d</h2>' + qr.today_all((0.0, 0.0), others, end), '<h2 id="sec-conv">c</h2>' + qr.conv_table([r for d in others.values() for r in qr.conv_rows(d)]), f'<h2 id="sec-avail">a</h2>{qr.avail_table(others)}', '<h2 id="sec-quota">q</h2>',
            *(qr.platform_section(d, {}, RATE_S, end) for d in others.values())]
    tpage = qr.page_html(qd, "selftest", "", '<div class="controls"></div>', "".join(f'<section data-pv="{qr.sec_tabs(x, others)}">{x}</section>' for x in secs), tabs)
    tdoms = {k: render(tpage, f"p={k}") for k in tabs}
    few = re.search(r'(<span class="cpct" [^>]*data-why="few"[^>]*>)([^<]*)</span>', tpage)
    seg = re.search(r'<span class="cpct" [^>]*>[^<]*</span>', tpage).group(0)
    t_tabs = lambda pg: check_tabs(pg, tdoms)
    t_conv = lambda pg: check_conv(pg) + check_conv_bars(pg) + check_nosum(pg)
    tab_good = t_tabs(tpage) + t_conv(tpage) == 0 and (few is not None or not prices)  # a few-samples cell: the priced antigravity model below $1 (no fit, no 5h weight to derive from); without prices every codex weight is usable
    good = good and tab_good
    breaks.update({"tab shows a block of another tab": lambda: t_tabs(s('<section data-pv="codex">', '<section data-pv="codex antigravity">', tpage)),
                   "All lacks the conversation list": lambda: t_tabs(s('<section data-pv="all"><h2 id="sec-conv">', '<section data-pv="claude"><h2 id="sec-conv">', tpage)),
                   "hash does not select the tab": lambda: check_tabs(tpage, {**tdoms, "codex": tdoms["antigravity"]}),
                   "conversation row missing": lambda: t_conv(re.sub(r'<tr class="conv" [^>]*data-platform="codex".*?</tr>', "", tpage, count=1, flags=re.S)),
                   "conversation $ off": lambda: t_conv(re.sub(r'(<tr class="conv" [^>]*data-usd=")[\d.]+', r"\g<1>999", tpage, count=1)),
                   "% cell repeats an account": lambda: t_conv(s(seg, seg + t("seg_sep") + seg, tpage))})
    if few:
        breaks.update({"few samples shows a value": lambda: t_conv(s(few.group(0), few.group(1) + "0.50 %</span>", tpage)),
                       "few samples count off": lambda: t_conv(s(few.group(0), few.group(1) + few.group(2).replace("/", "1 /", 1) + "</span>", tpage))})
    print(f"{'PASS' if tab_good else 'FAIL'} tabs selftest: every tab's visible headings, All's blocks, conversation rows per platform, no-%-sum and few-samples cells on the synthetic page")
    breaks.update({"letter with a raster mark": lambda: check_icons(page_letter, doms[0][1], icons=icons_tmp.name),
                   "raster href not a data URL": lambda: check_icons(s(data_url("png", png_bytes()), "https://x.test/a.png", page_raster), doms[0][1], icons=icons_tmp.name)})
    caught = {}
    for k, fn in breaks.items():
        try:
            caught[k] = broken(fn) >= 1
        except TypeError:  # s() returned None: the text to break is not on the page
            caught[k] = None
    icons_tmp.cleanup()
    ok = good and all(hand.values()) and all(caught.values())
    print(f"{'PASS' if ok else 'FAIL'} platforms selftest ({'priced' if prices else 'no price'}): hand values {sum(hand.values())}/{len(hand)} ({[k for k, v in hand.items() if not v]} wrong), page checks pass {good}, broken copies caught {sum(bool(v) for v in caught.values())}/{len(caught)} "
          f"(missed {[k for k, v in caught.items() if not v]})")
    return int(not ok)


def rollout_cache_selftest():
    """Codex rollout cache on a temp store: warm = cold; a grown file is re-parsed; another parser version drops the section; a window name outside WINDOW_QUOTAS raises. -> 1 on FAIL."""
    rec = lambda rid: json.dumps({"type": "token_usage_record", "timestamp": "2026-11-24T00:00:00.000Z", "payload": {"response_id": rid, "turn_id": "x", "usage": {"input_tokens": 10, "output_tokens": 1}}}) + "\n"
    with tempfile.TemporaryDirectory() as d:
        os.makedirs(os.path.join(d, "sessions"))
        path, store = os.path.join(d, "sessions", "rollout-a.jsonl"), os.path.join(d, "cache.bin")
        open(path, "w", encoding="utf-8").write(rec("r1"))
        try:
            q.configure(path=store)
            cold = q.codex_responses(0, d)
            q.configure(path=store)
            real, calls = qc.parse_rollout, []
            qc.parse_rollout = lambda p: calls.append(p) or real(p)
            warm = q.codex_responses(0, d)
            n_warm = len(calls)
            open(path, "a", encoding="utf-8").write(rec("r2"))
            grown = q.codex_responses(0, d)
            n_grown = len(calls)
            q.configure(path=store)
            ver, q.ROLLOUT_VER = q.ROLLOUT_VER, "other"
            q.codex_responses(0, d)
            n_ver, q.ROLLOUT_VER = len(calls), ver
        finally:
            qc.parse_rollout = real
            q.configure(enabled=False)
        bad_log = os.path.join(d, "log.jsonl")
        open(bad_log, "w").write(json.dumps({"t": 1, "platform": "antigravity", "group": "G", "window": "monthly", "used_pct": 1, "reset_t": None}))
        try:
            q.load_meters("antigravity", log=bad_log)
            raised = False
        except ValueError:
            raised = True
    ok = cold == warm and len(cold) == 1 and n_warm == 0 and len(grown) == 2 and n_grown == 1 and n_ver == 2 and raised
    print(f"{'PASS' if ok else 'FAIL'} rollout cache: warm equals cold {cold == warm} with {n_warm} parses, grown file {len(grown)} responses after {n_grown} parse, other parser version -> {n_ver - n_grown} parse, unknown window raises {raised}")
    return int(not ok)


FULL_ATTR = re.compile(r'([\w-]+)="([^"]*)"')  # attribute name kept whole (ATTR_RE strips data-)
TAB_NO_BLOCK = {"fit": "fit", "task": "task"}  # availability row -> a platform section's block (data-block "<platform>-<name>") that a "no" cell leaves out of the tab


def tab_expected(page, tab):
    """What a tab shows, from the static page, in page order: control rows (ctl-*) that name the tab or no tab; h2 ids of sections whose data-pv names it; platform headings (h3.plath text) of its cards."""
    out = [cid for cid, pv in CTL_ROW.findall(page) if not pv or tab in pv.split()]
    for pv, body in re.findall(r'<section data-pv="([^"]*)">(.*?)</section>', page, re.S):
        if tab not in pv.split():
            continue
        out += re.findall(r'<h2 id="([^"]+)"', body)[:1]
        for ppv, inner in re.findall(r'<div class="pv" data-pv="([^"]*)">(.*?)(?=<div class="pv" |$)', body, re.S):
            if tab in ppv.split():
                out += [htmllib.unescape(re.sub(r"<[^>]*>", "", h)).strip() for h in re.findall(r'<h3 class="plath">(.*?)</h3>', inner, re.S)]
    return out


def check_tabs(page, tab_doms):
    """Platform tabs: each tab (#p=<tab>) shows exactly the headings tab_expected names (the page stamps the visible ones in data-vis), the hash selects the tab (data-pv);
    All holds the four All blocks only; a platform's "no" availability cell leaves its block out of the platform section. -> 1 on FAIL."""
    bad = 0
    for tab, dom in tab_doms.items():
        m = re.search(r'<html[^>]*\sdata-vis="([^"]*)"', dom)
        got = htmllib.unescape(m.group(1)).split(",") if m else []
        cur = re.search(r'<html[^>]*\sdata-pv="([^"]*)"', dom)
        want = tab_expected(page, tab)
        ok = got == want and cur is not None and cur.group(1) == tab
        bad += not ok
        print(f"{'PASS' if ok else 'FAIL'} tab {tab}: visible {got}" + ("" if ok else f", expected {want}, data-pv {cur.group(1) if cur else None}"))
    all_ids = [x for x in tab_expected(page, "all") if x.startswith("sec-")]
    ok = all_ids == ["sec-forecast", "sec-today-all", "sec-conv", "sec-avail"]
    bad += not ok
    print(f"{'PASS' if ok else 'FAIL'} tab all: sections {all_ids}")
    m = re.search(r'<table class="avail"[^>]*>(.*?)</table>', page, re.S)
    heads = [plain(h) for h in re.findall(r"<th>(.*?)</th>", m.group(1), re.S)][1:] if m else []
    for r in re.findall(r"<tr><td>(.*?)</tr>", m.group(1), re.S) if m else []:
        cells = re.findall(r"<td>(.*?)</td>", "<td>" + r, re.S)
        key = next((k for k in qr.AVAIL_ROWS if plain(cells[0]) == qr.t("avr_" + k)), None)
        if key not in TAB_NO_BLOCK:
            continue
        for name, c in zip(heads[1:], cells[2:]):
            p = next(k for k, v in qr.PLATFORM_NAME.items() if v == name)
            has = f'data-block="{p}-{TAB_NO_BLOCK[key]}"' in page
            ok = not ("av-no" in c and has)
            bad += not ok
            print(f"{'PASS' if ok else 'FAIL'} tab {p}: availability {key} {'no' if 'av-no' in c else 'yes/partly'}, block {'present' if has else 'absent'}")
    return int(bool(bad))


def fit_facts(page, p):
    """Weights, samples and ratio model of one platform as its page shows them -> (fit {(window, owner or None, model): (w, lo, hi)}, samples {(window, model): n}, ref model or None).
    claude: sec-fit table (weight cols 6-7, samples last) + ref_check; others: the pfit table (band3, samples) + the pspend table's model with the most $."""
    fit, smp = {}, {}
    if p == "claude":
        sec = plain(page).split('<h2 id="sec-fit"', 1)[1].split("<h2", 1)[0] if '<h2 id="sec-fit"' in page else ""
        rows = [[htmllib.unescape(re.sub(r"<[^>]*>", "", c)) for c in re.findall(r"<td>(.*?)</td>", r, re.S)] for r in re.findall(r"<tr>(.*?)</tr>", sec, re.S)]
        for r in rows:
            m = LANG_RE["acct_row"].fullmatch(r[0]) if len(r) == 11 else None
            if m and ".." in r[7]:
                lo, hi = r[7].split("..")
                fit[m.group(1), m.group(2), r[1]] = (float(r[6]), float(lo), float(hi))
                if m.group(2) is None:
                    smp[m.group(1), r[1]] = int(r[10])
        return fit, smp, ref_check(page)
    sec = plain(platform_sec(page, p)[1])
    for r in cells_of(sec, "pfit"):
        r = [htmllib.unescape(re.sub(r"<[^>]*>", "", c)) for c in r]
        m = LANG_RE["acct_row"].fullmatch(r[0])
        w = LANG_RE["band3"].fullmatch(r[4])
        if m and w:
            fit[m.group(1), m.group(2), r[1]] = tuple(map(float, w.groups()))
        if m and m.group(2) is None:
            smp[m.group(1), r[1]] = int(r[5])
    usd = [(htmllib.unescape(re.sub(r"<[^>]*>", "", r[0])), float(r[5])) for r in cells_of(sec, "pspend") if re.fullmatch(r"[\d.]+", r[5] or "") and r[0] != t("ps_total")]
    return fit, smp, (min(usd, key=lambda x: (-x[1], x[0]))[0] if usd else None)


def check_conv(page):
    """All tab's conversation list: per platform, rows = that platform's own session list (sessn marker: count, $, MTok); sorted by $ then MTok;
    a "few samples" cell lists, in the row's model order, every priced model of the cell's owner that resolves to no weight (resolve_check on the fit table the page shows) and has fewer than MIN_ACCT_INTERVALS samples, each with its own count; none = conv_band.
    Owner's models: antigravity = the row's models of the owner's quota group; else every model of the row. A lacking model without a fit-table row has no count to compare: that cell is skipped. -> 1 on FAIL."""
    bad = 0
    rows = [(dict(FULL_ATTR.findall(a)), body) for a, body in re.findall(r'<tr class="conv" ([^>]*)>(.*?)</tr>', page, re.S)]
    key = [(-float(a["data-usd"]), -float(a["data-mtok"])) for a, _ in rows]
    ok = key == sorted(key) and bool(rows)
    bad += not ok
    print(f"{'PASS' if ok else 'FAIL'} conversations: {len(rows)} rows, sorted by $ then MTok {key == sorted(key)}")
    for a in re.findall(r'<i class="sessn" ([^>]*)>', page):
        d = dict(FULL_ATTR.findall(a))
        p = d["data-platform"]
        mine = [r for r, _ in rows if r["data-platform"] == p]
        usd, mt = sum(float(r["data-usd"]) for r in mine), sum(float(r["data-mtok"]) for r in mine)
        ok = len(mine) == int(d["data-n"]) and abs(usd - float(d["data-usd"])) <= 1e-6 * len(mine) + 0.01 and abs(mt - float(d["data-mtok"])) <= 1e-6 * len(mine) + 0.01
        bad += not ok
        print(f"{'PASS' if ok else 'FAIL'} conversations {p}: {len(mine)} rows / {d['data-n']} sessions, ${usd:.2f} / {float(d['data-usd']):.2f}, MTok {mt:.2f} / {float(d['data-mtok']):.2f}")
    facts = {p: fit_facts(page, p) for p in qr.PLATFORM_NAME}
    n_few = skipped = 0
    for a, body in rows:
        p = a["data-platform"]
        fit, smp, ref = facts[p]
        tds = re.findall(r"<td>(.*?)</td>", body, re.S)
        for qq, td in zip(q.QUOTAS, tds[6:8]):
            for sa, txt in re.findall(r'<span class="cpct" ([^>]*)>(.*?)</span>', td, re.S):
                s = dict(FULL_ATTR.findall(sa))
                if s["data-why"] != "few":
                    continue
                n_few += 1
                owner = htmllib.unescape(s["data-acct"]) or None
                models = [m for m in htmllib.unescape(a["data-models"]).split("|") if p not in q.WINDOW_PLATFORMS or q.quota_group(m) == owner]
                priced = [m for m in models if m not in qc.CODEX_FREE and (qq, m) in smp or (qq, None, m) in fit]
                lack = [m for m in priced if resolve_check(fit, ratio_check(fit, ref), qq, owner, m)[0] is None]
                if any((qq, m) not in smp for m in lack):
                    skipped += 1
                    continue
                lack = [(m, smp[qq, m]) for m in lack if smp[qq, m] < qr.MIN_ACCT_INTERVALS]
                want = qr.t("conv_few", items=t("sep").join(qr.t("conv_few_m", m=m, n=n, k=qr.MIN_ACCT_INTERVALS) for m, n in lack)) if lack else qr.t("conv_band")
                ok = htmllib.unescape(seg_acct().sub("", txt)) == want and s["data-v"] == ""
                bad += not ok
                if not ok:
                    print(f"FAIL conversation few-samples cell {htmllib.unescape(txt)!r}, expected {want!r}")
    print(f"{'PASS' if not bad else 'FAIL'} conversations: {n_few} few-samples cells list each weightless model with its own count (of {qr.MIN_ACCT_INTERVALS}), {skipped} without a count to compare")
    return int(bool(bad))


def check_conv_bars(page, top=15):
    """All tab's conversation bar chart (data-block="conv-bars") + filter total: exists in All tab and nowhere else; bars sorted by $ desc; top N + folded other (with count and $); sum of bars = sum of table rows = printed total; empty range shows clear message and no svg; each bar has platform icon, model, $ (or – when unpriced) and the table's exact 5h / 7d quota-share text. -> 1 on FAIL."""
    bad = []
    if '<section data-pv="' in page:
        in_all = 'data-block="conv-bars"' in tab_body(page, "all")
        leaked = [p for p in qr.PLATFORM_NAME if 'data-block="conv-bars"' in tab_body(page, p) or 'data-block="conv-filter"' in tab_body(page, p)]
        if not in_all:
            bad.append("missing in All tab")
        if leaked:
            bad.append(f"present in other tabs {leaked}")
    mb = re.search(r'<div class="full" data-block="conv-bars"[^>]*>(.*?)</div>(?=<div class="full" data-block="conv")', page, re.S)
    if not mb:
        mb = re.search(r'<div class="full" data-block="conv-bars"[^>]*>.*?</svg><div class="legend">.*?</div></div>', page, re.S)
    trows = [(dict(FULL_ATTR.findall(a)), re.findall(r"<td>(.*?)</td>", body, re.S)) for a, body in re.findall(r'<tr class="conv" ([^>]*)>(.*?)</tr>', page, re.S)]
    m_sh = re.search(r'<span class="muted cd-shown"([^>]*)>(.*?)</span>', page, re.S)
    if not trows:
        blk = mb.group(0) if mb else ""
        if not mb or "<svg" in blk or qr.t("conv_empty") not in htmllib.unescape(blk):
            bad.append("empty range lacks clear message or has blank svg")
        if m_sh:
            sa = dict(FULL_ATTR.findall(m_sh.group(1)))
            if int(sa.get("data-n", -1)) != 0 or abs(float(sa.get("data-usd", -1))) > 1e-6 or "$0.00" not in htmllib.unescape(m_sh.group(2)):
                bad.append(f"empty total wrong: {sa} {m_sh.group(2)!r}")
        for e in bad[:5]:
            print("FAIL conv bars: " + e)
        print(f"{'FAIL' if bad else 'PASS'} conv bars: empty range (clear message, no svg, $0.00 total)")
        return int(bool(bad))
    if not mb:
        print("FAIL conv bars: block missing")
        return 1
    blk = mb.group(0)
    bar_re = re.compile(r'((?:<use href="#ic-\w+"[^>]*(?:/>|></use>))*)<text class="lb"[^>]*>(.*?)</text><rect class="[^"]+"[^>]*width="([\d.]+)"[^>]*/>'
                        r'<text class="val"[^>]*>(.*?)</text><rect class="hit" ([^>]*)/>', re.S)
    bars = [(re.findall(r'#ic-(\w+)', ics), htmllib.unescape(lb), float(w), htmllib.unescape(val), dict(FULL_ATTR.findall(ha))) for ics, lb, w, val, ha in bar_re.findall(blk)]
    conv_b = [b for b in bars if b[4].get("data-bar") == "conv"]
    other_b = [b for b in bars if b[4].get("data-bar") == "other"]
    want_conv, want_rest = trows[:top], trows[top:]
    if len(conv_b) != len(want_conv) or len(other_b) != int(bool(want_rest)):
        bad.append(f"count {len(conv_b)}+{len(other_b)} vs {len(want_conv)}+{int(bool(want_rest))}")
    usds = [float(b[4]["data-usd"]) for b in conv_b]
    if usds != sorted(usds, reverse=True):
        bad.append(f"not sorted desc: {usds[:5]}")
    bar_sum = sum(float(b[4]["data-usd"]) for b in bars)
    tbl_sum = sum(float(a["data-usd"]) for a, _ in trows)
    if abs(bar_sum - tbl_sum) > 1e-5 * len(trows) + 1e-6:
        bad.append(f"sum mismatch bars {bar_sum:.6f} vs table {tbl_sum:.6f}")
    if m_sh:
        sa = dict(FULL_ATTR.findall(m_sh.group(1)))
        sh_txt = htmllib.unescape(m_sh.group(2))
        if int(sa.get("data-n", -1)) != len(trows) or abs(float(sa.get("data-usd", -1)) - tbl_sum) > 1e-5 * len(trows) + 1e-6 or f"${tbl_sum:.2f}" not in sh_txt:
            bad.append(f"printed total mismatch: {sa} {sh_txt!r} vs n={len(trows)} ${tbl_sum:.2f}")
    plain_cell = lambda h: htmllib.unescape(re.sub(r"<[^>]*>", "", h))
    for b, (ta, tds) in zip(conv_b, want_conv):
        ics, lb, _, val, ba = b
        p = ta["data-platform"]
        models = htmllib.unescape(ta["data-models"]).split("|")
        priced = plain_cell(tds[4]) != "–"
        want_usd = f"${float(ta['data-usd']):.2f}" if priced else "–"
        want_val = f"{want_usd} · 5h {plain_cell(tds[6])} · 7d {plain_cell(tds[7])}"
        if ics != [qr.PLATFORM_MARK[p]]:
            bad.append(f"icon {ics} vs {[qr.PLATFORM_MARK[p]]}")
        if not any(m in lb for m in models) and models[0][:10] not in lb:
            bad.append(f"model {models} missing from label {lb!r}")
        if abs(float(ba["data-usd"]) - float(ta["data-usd"])) > 1e-5 or int(ba["data-priced"]) != int(priced):
            bad.append(f"usd/priced mismatch {ba} vs {ta}")
        if val != want_val:
            bad.append(f"val {val!r} vs {want_val!r}")
    if want_rest and other_b:
        ics, lb, _, val, ba = other_b[0]
        rc = sum(float(a["data-usd"]) for a, _ in want_rest)
        if ics or int(ba["data-n"]) != len(want_rest) or str(len(want_rest)) not in lb or abs(float(ba["data-usd"]) - rc) > 1e-5 or val != f"${rc:.2f}" or "%" in val:
            bad.append(f"other bar wrong: ics={ics} n={ba.get('data-n')} lb={lb!r} val={val!r} expect n={len(want_rest)} ${rc:.2f}")
    for e in bad[:5]:
        print("FAIL conv bars: " + e)
    print(f"{'FAIL' if bad else 'PASS'} conv bars: {len(conv_b)} bars + {len(other_b)} other (top {top}), sum ${bar_sum:.2f} vs table ${tbl_sum:.2f}, {len(bad)} wrong")
    return int(bool(bad))


def check_conv_view(dom, want_cd, want_from, want_to, want_rows, top=15):
    """Rendered All-tab DOM for one date-filter state vs hand-derived rows [(name, platform, usd, mtok, p5, p7)]. Checks URL-restored state, active preset, inputs, bars/table/total sums, and per-row values. -> 1 on FAIL."""
    bad = []
    if check_conv_bars(dom, top) != 0:
        bad.append("conv_bars")
    mf = re.search(r'<div class="cdpick" id="conv-filter"([^>]*)>(.*?)</div>', dom, re.S)
    if not mf:
        print("FAIL conv view: filter missing")
        return 1
    fa = dict(FULL_ATTR.findall(mf.group(1)))
    if fa.get("data-cd") != want_cd or (want_from is not None and fa.get("data-from") != want_from) or (want_to is not None and fa.get("data-to") != want_to):
        bad.append(f"state {fa} vs cd={want_cd} {want_from}..{want_to}")
    on_btns = re.findall(r'<button[^>]*data-cd="([^"]*)"[^>]*class="on"|<button[^>]*class="on"[^>]*data-cd="([^"]*)"', mf.group(2))
    on = [a or b for a, b in on_btns]
    if on != [want_cd]:
        bad.append(f"active button {on} vs {[want_cd]}")
    if want_from and f'value="{want_from}"' not in mf.group(2):
        bad.append(f"from input lacks {want_from}")
    if want_to and f'value="{want_to}"' not in mf.group(2):
        bad.append(f"to input lacks {want_to}")
    plain_cell = lambda h: htmllib.unescape(re.sub(r"<[^>]*>", "", h))
    got = []
    for a, body in re.findall(r'<tr class="conv" ([^>]*)>(.*?)</tr>', dom, re.S):
        da = dict(FULL_ATTR.findall(a))
        tds = [plain_cell(c) for c in re.findall(r"<td>(.*?)</td>", body, re.S)]
        got.append((tds[3], da["data-platform"], round(float(da["data-usd"]), 4), round(float(da["data-mtok"]), 4), tds[6], tds[7]))
    if got != want_rows:
        bad.append(f"rows {got} vs {want_rows}")
    for e in bad[:5]:
        print("FAIL conv view: " + e)
    print(f"{'FAIL' if bad else 'PASS'} conv view {want_cd} ({fa.get('data-tz', '?')}): {len(got)} rows, sums & state ok {not bad}")
    return int(bool(bad))


def conv_filter_selftest():
    """All-tab conversation date filter (item 4): hand-derived records over 3+ days & 2 platforms (claude + codex), presets (today/yesterday/7d/30d/all), custom range, midnight split across UTC vs PT, non-additive fallback, empty range, fold, URL fragment restore, no range controls on All; broken control per rule. -> 1 on FAIL."""
    ts = lambda y, m, d, H, M=0: datetime(y, m, d, H, M, tzinfo=timezone.utc).timestamp()
    now = ts(2026, 11, 25, 12, 0)  # 2026-11-25 12:00 UTC = 2026-11-25 04:00 PT
    ctx = weight_ctx({"opus": (0.50, 0.48, 0.52)}, {"opus": (0.05, 0.048, 0.052)}, {}, {}, "opus")
    # Claude records: c-mid spans PT midnight (02:30Z = Nov 24 18:30 PT, $10; 10:30Z = Nov 25 02:30 PT, $4); c-old40 on Oct 16 ($3)
    c_recs = [
        (ts(2026, 11, 25, 2, 30), "opus", "c-mid", (1_000_000, 0, 0, 0, 0), 10.0, "A"),
        (ts(2026, 11, 25, 10, 30), "opus", "c-mid", (500_000, 0, 0, 0, 0), 4.0, "A"),
        (ts(2026, 10, 16, 12, 0), "opus", "c-old40", (500_000, 0, 0, 0, 0), 3.0, "A"),
    ]
    c_sess = {k: {"project": "P", "title": k, "prompt": "", "id": k} for k in ("c-mid", "c-old40")}
    by_s = collections.defaultdict(lambda: [0.0, 0])
    sess_af = collections.defaultdict(lambda: collections.defaultdict(float))
    for _, fam, sid, tok, c, ac in c_recs:
        by_s[sid][0] += c
        by_s[sid][1] += sum(tok)
        sess_af[sid][(ac, fam)] += c
    # Codex records: x-span on Nov 24 ($6, 2 MTok) and Nov 23 ($8, 3 MTok); x-old10 on Nov 15 ($5, 1 MTok); sol 5h weight 0.500, 7d few samples 3/20
    cx = {
        "platform": "codex", "accts": ["codex"],
        "recs": [
            (ts(2026, 11, 24, 12, 0), "gpt-6.1-sol", "x-span", (2_000_000, 0, 0, 0, 0), 6.0, "codex"),
            (ts(2026, 11, 23, 12, 0), "gpt-6.1-sol", "x-span", (3_000_000, 0, 0, 0, 0), 8.0, "codex"),
            (ts(2026, 11, 15, 12, 0), "gpt-6.1-sol", "x-old10", (1_000_000, 0, 0, 0, 0), 5.0, "codex"),
        ],
        "sess": {k: {"project": "C", "title": k, "prompt": "", "id": k} for k in ("x-span", "x-old10")},
        "ctx": weight_ctx({"gpt-6.1-sol": (0.5, 0.48, 0.52)}, {}, {}, {}, "gpt-6.1-sol", samples={"5h": {"gpt-6.1-sol": 25}, "7d": {"gpt-6.1-sol": 3}}),
    }
    conv = qr.all_conv_rows(by_s, c_sess, sess_af, ctx, False, {"codex": cx}, c_recs)
    # Also one non-additive conversation (Nov 25, $2) to verify non-additive fallback ("–" + title) on filtered ranges vs full text on "all"
    na_pct = [qr.Raw('<span class="cpct" data-acct="A" data-why="" data-n="" data-v="">1.00 %</span>'),
              qr.Raw('<span class="cpct" data-acct="A" data-why="" data-n="" data-v="">0.10 %</span>')]
    na_bins = [[int(ts(2026, 11, 25, 11, 0) // 3600) * 3600, 2.0, 1, 0.2, ["opus"], [["A", [1.0, "", []], [0.1, "", []]]]]]
    conv_na = sorted(conv + [qr.conv_row("claude", ["opus"], "P", "c-nonadd", 2.0, True, 0.2, na_pct, na_bins, False, "acct", True)], key=lambda r: (-r["usd"], -r["mtok"]))
    rows_m = [{"t": now - 3600, "acct": "A", "used5": 10, "reset5": now + 3600, "used7": 5, "reset": now + 86400},
              {"t": now, "acct": "A", "used5": 12, "reset5": now + 3600, "used7": 6, "reset": now + 86400}]
    qd = qr.make_qdata(rows_m, now, now - 3600, ["A"], [], {}, {}, {}, {}, [], conv=qr.conv_qdata(conv, top=2))
    tabs = ("all", "claude", "codex", "antigravity")
    sc = " ".join(tabs[1:])
    controls = (f'<div class="controls"><div class="ctl-row pvpick" id="ctl-pv"></div><div class="ctl-row" id="ctl-mode" data-pv="{sc}"></div>'
                f'<div class="ctl-row" id="ctl-range5" data-pv="{sc}"></div><div class="ctl-row" id="ctl-range7" data-pv="{sc}"></div></div>')
    body = f'<section data-pv="all"><h2 id="sec-conv">c</h2>{qr.conv_table(conv, top=2)}</section><section data-pv="claude"><h2 id="sec-quota">q</h2></section>'
    page = qr.page_html(qd, "selftest", "", controls, body, tabs)
    few7 = few_txt(("gpt-6.1-sol", 3))
    # Hand-derived expected rows per preset/custom/timezone
    cases = [
        ("all_utc", "p=all&tz=utc", "all", "", "", [("x-span", "codex", 14.0, 5.0, "7.00 %", few7), ("c-mid", "claude", 14.0, 1.5, "7.00 %", "0.70 %"), ("x-old10", "codex", 5.0, 1.0, "2.50 %", few7), ("c-old40", "claude", 3.0, 0.5, "1.50 %", "0.15 %")]),
        ("today_utc", "p=all&tz=utc&cd=today", "today", "2026-11-25", "2026-11-25", [("c-mid", "claude", 14.0, 1.5, "7.00 %", "0.70 %")]),
        ("today_pt", "p=all&tz=pt&cd=today", "today", "2026-11-25", "2026-11-25", [("c-mid", "claude", 4.0, 0.5, "2.00 %", "0.20 %")]),
        ("yest_utc", "p=all&tz=utc&cd=yesterday", "yesterday", "2026-11-24", "2026-11-24", [("x-span", "codex", 6.0, 2.0, "3.00 %", few7)]),
        ("yest_pt", "p=all&tz=pt&cd=yesterday", "yesterday", "2026-11-24", "2026-11-24", [("c-mid", "claude", 10.0, 1.0, "5.00 %", "0.50 %"), ("x-span", "codex", 6.0, 2.0, "3.00 %", few7)]),
        ("7d_utc", "p=all&tz=utc&cd=7d", "7d", "2026-11-19", "2026-11-25", [("x-span", "codex", 14.0, 5.0, "7.00 %", few7), ("c-mid", "claude", 14.0, 1.5, "7.00 %", "0.70 %")]),
        ("30d_utc", "p=all&tz=utc&cd=30d", "30d", "2026-10-27", "2026-11-25", [("x-span", "codex", 14.0, 5.0, "7.00 %", few7), ("c-mid", "claude", 14.0, 1.5, "7.00 %", "0.70 %"), ("x-old10", "codex", 5.0, 1.0, "2.50 %", few7)]),
        ("custom_utc", "p=all&tz=utc&cd=2026-11-23..2026-11-24", "custom", "2026-11-23", "2026-11-24", [("x-span", "codex", 14.0, 5.0, "7.00 %", few7)]),
        ("empty_utc", "p=all&tz=utc&cd=2026-11-01..2026-11-02", "custom", "2026-11-01", "2026-11-02", []),
    ]
    doms = {k: render(page, frag) for k, frag, *_ in cases}
    ok_cases = {k: check_conv_view(doms[k], cd, a, b, want, top=2) == 0 for k, _, cd, a, b, want in cases}
    # Non-additive check: "–" with title on filtered range, full % on "all"
    page_na = qr.page_html(qr.make_qdata(rows_m, now, now - 3600, ["A"], [], {}, {}, {}, {}, [], conv=qr.conv_qdata(conv_na, top=15)), "selftest", "", controls,
                           f'<section data-pv="all"><h2 id="sec-conv">c</h2>{qr.conv_table(conv_na, top=15)}</section>', tabs)
    d_na = render(page_na, "p=all&tz=utc&cd=today")
    ok_na = (check_conv_view(d_na, "today", "2026-11-25", "2026-11-25", [("c-mid", "claude", 14.0, 1.5, "7.00 %", "0.70 %"), ("c-nonadd", "claude", 2.0, 0.2, "–", "–")], top=15) == 0
             and f'title="{qr.t("conv_nonadd")}"' in d_na)
    ok_ctl = controls_check(page) == 0
    # Broken controls for every rule
    breaks = {
        "preset_wrong": lambda: check_conv_view(doms["today_utc"].replace('data-cd="today"', 'data-cd="all"', 1), "today", "2026-11-25", "2026-11-25", cases[1][5], top=2),
        "midnight_tz_ignored": lambda: check_conv_view(doms["today_utc"], "today", "2026-11-25", "2026-11-25", cases[2][5], top=2),
        "span_not_split": lambda: check_conv_view(doms["yest_utc"].replace('data-usd="6.000000"', 'data-usd="14.000000"', 1), "yesterday", "2026-11-24", "2026-11-24", cases[3][5], top=2),
        "total_mismatch": lambda: check_conv_bars(doms["30d_utc"].replace('$33.00', '$99.00', 1), top=2),
        "empty_blank_svg": lambda: check_conv_bars(doms["empty_utc"].replace(qr.t("conv_empty"), "<svg></svg>", 1), top=2),
        "frag_not_restored": lambda: check_conv_view(doms["custom_utc"].replace('value="2026-11-23"', 'value="2026-11-25"', 1), "custom", "2026-11-23", "2026-11-24", cases[7][5], top=2),
        "range_ctl_on_all": lambda: controls_check(page.replace(f'id="ctl-range5" data-pv="{sc}"', f'id="ctl-range5" data-pv="{sc} all"', 1)),
        "filter_leaked": lambda: check_conv_bars(page.replace('<section data-pv="all">', '<section data-pv="all claude">', 1), top=2),
        "nonadd_shows_pct": lambda: check_conv_view(d_na.replace('<td><span class="cpct" data-acct="" data-why="nonadd" data-n="" data-v="" title="' + qr.t("conv_nonadd") + '">–</span></td>', '<td>1.00 %</td>', 1),
                                                    "today", "2026-11-25", "2026-11-25", [("c-mid", "claude", 14.0, 1.5, "7.00 %", "0.70 %"), ("c-nonadd", "claude", 2.0, 0.2, "–", "–")], top=15),
    }
    caught = {k: broken(fn) >= 1 for k, fn in breaks.items()}
    ok = all(ok_cases.values()) and ok_na and ok_ctl and all(caught.values())
    print(f"{'PASS' if ok else 'FAIL'} conv filter selftest: views {sum(ok_cases.values())}/{len(ok_cases)} ({[k for k, v in ok_cases.items() if not v]}), nonadd {ok_na}, controls {ok_ctl}, breaks caught {sum(caught.values())}/{len(caught)} ({[k for k, v in caught.items() if not v]})")
    return int(not ok)


def conv_bars_selftest():
    """All-tab conversation bar chart selftest: All-only tab placement, sorted by $ desc, top-15 fold + count + $, sum = table's, no-price and no-percentage conversations, and broken controls for each. -> 1 on FAIL."""
    pct_span = lambda ac, txt, why="": qr.Raw(f'<span class="cpct" data-acct="{ac}" data-why="{why}" data-n="" data-v="">{txt}</span>')
    # Case A: 18 conversations across all 3 platforms (tests default top=15 fold with non-zero other $, plus a priced conversation with no %)
    rows_a = []
    for i in range(18):
        p = ("claude", "codex", "antigravity")[i % 3]
        m = {"claude": ["opus"], "codex": ["gpt-6.1-sol"], "antigravity": ["gemini-3.8-flash"]}[p]
        usd = round(20.0 - i, 2)
        if i == 2:
            pct = [pct_span("Gemini Models", few_txt(("gemini-3.8-flash", 1)), "few"), pct_span("Gemini Models", few_txt(("gemini-3.8-flash", 1)), "few")]
        else:
            pct = [pct_span("A", f"{usd * 0.5:.2f} %"), pct_span("A", f"{usd * 0.05:.2f} %")]
        rows_a.append(qr.conv_row(p, m, "proj", f"conv-{i:02d}", usd, True, 1.0 + i * 0.1, pct))
    # Case B: 4 conversations including unpriced (no price, no %) and priced with no %
    rows_b = [
        qr.conv_row("claude", ["opus"], "p", "priced-ok", 10.0, True, 2.0, [pct_span("A", "5.00 %"), pct_span("A", "0.50 %")]),
        qr.conv_row("codex", ["gpt-6-luna"], "p", "no-pct", 3.5, True, 1.5, [pct_span("codex", few_txt(("gpt-6-luna", 3)), "few"), pct_span("codex", few_txt(("gpt-6-luna", 1)), "few")]),
        qr.conv_row("antigravity", ["gemini-4-neon"], "p", "no-price", 0.0, False, 4.0, [pct_span("Gemini Models", t("conv_unp"), "unp"), pct_span("Gemini Models", t("conv_unp"), "unp")]),
    ]
    wrap = lambda inner, pv="all": f'<section data-pv="{pv}"><h2 id="sec-conv">c</h2>{inner}</section><section data-pv="claude"><h2 id="sec-quota">q</h2></section>'
    pa, pb = wrap(qr.conv_table(rows_a)), wrap(qr.conv_table(rows_b))
    ok_a, ok_b = check_conv_bars(pa) == 0, check_conv_bars(pb) == 0
    # Broken controls for every assertion
    swap_hits = list(re.finditer(r'(<use href="#ic-\w+"[^>]*/>)<text class="lb"[^>]*>.*?</text><rect class="[^"]+"[^>]*/>'
                                 r'<text class="val"[^>]*>.*?</text><rect class="hit" [^>]*data-bar="conv"[^>]*/>', pa, re.S))
    swapped = pa[:swap_hits[0].start()] + swap_hits[1].group(0) + swap_hits[0].group(0) + pa[swap_hits[1].end():]
    breaks = {
        "missing_all": lambda: check_conv_bars(wrap(qr.conv_table(rows_a), pv="claude")),
        "leaked_tab": lambda: check_conv_bars(wrap(qr.conv_table(rows_a), pv="all claude")),
        "unsorted": lambda: check_conv_bars(swapped),
        "fold_count": lambda: check_conv_bars(pa.replace('data-bar="other" data-platform="" data-usd="12.000000" data-priced="1" data-models="" data-n="3"',
                                                         'data-bar="other" data-platform="" data-usd="12.000000" data-priced="1" data-models="" data-n="4"', 1)),
        "sum_off": lambda: check_conv_bars(pa.replace('data-usd="20.000000" data-priced="1"', 'data-usd="21.000000" data-priced="1"', 1)),
        "unpriced_given_usd": lambda: check_conv_bars(pb.replace("– · 5h " + t("conv_unp"), "$0.00 · 5h " + t("conv_unp"), 1)),
        "nopct_given_pct": lambda: check_conv_bars(pb.replace("$3.50 · 5h " + few_txt(("gpt-6-luna", 3)), "$3.50 · 5h 1.00 %", 1)),
        "wrong_icon": lambda: check_conv_bars(pb.replace('#ic-openai', '#ic-claude', 1)),
    }
    caught = {k: broken(fn) >= 1 for k, fn in breaks.items()}
    ok = ok_a and ok_b and all(caught.values())
    print(f"{'PASS' if ok else 'FAIL'} conv bars selftest: fold+18 pass {ok_a}, unpriced+nopct pass {ok_b}, breaks caught {sum(caught.values())}/{len(caught)} ({[k for k, v in caught.items() if not v]})")
    return int(not ok)


def status_keys_selftest():
    """quota_status.py prints each account under its full key: two keys sharing a 6-char prefix give two lines (the pace hook keys on that token). -> 1 on FAIL."""
    now = int(datetime.now(timezone.utc).timestamp())
    keys = ["aaaa00000001", "aaaa00000006"]
    with tempfile.TemporaryDirectory() as home:
        os.makedirs(os.path.join(home, "." + _paths.NAME))
        with open(os.path.join(home, "." + _paths.NAME, "usage-log.jsonl"), "w", encoding="utf-8") as f:
            for i, k in enumerate(keys):
                for dt in (7200, 0):
                    f.write(json.dumps({"t": now - dt, "acct": k, "used5": 10 + i, "reset5": now + 3600, "used7": 20 + i - dt // 3600, "reset": now + 3 * 86400}) + "\n")
        r = subprocess.run([sys.executable, "-I", os.path.join(os.path.dirname(os.path.abspath(__file__)), "quota_status.py")], env={**os.environ, "HOME": home, "USERPROFILE": home}, capture_output=True, text=True, encoding="utf-8")
    heads = [l.split(" ", 1)[0] for l in r.stdout.splitlines() if l and not l.startswith(" ")]
    good = sorted(heads) == sorted(keys)
    print(f"{'PASS' if good else 'FAIL'} quota_status: full account keys, prefix-sharing accounts kept apart ({heads}; rc {r.returncode}{'; ' + r.stderr[-200:] if not good else ''})")
    return 0 if good else 1


def meter_tick_selftest():
    """Quota meter theoretical-usage tick: hand-derived 5h (2h elapsed -> 40%) and 7d (42h elapsed -> 25%), none for unstarted / expired / no reset, quota_status agrees with page; broken control for each. -> 1 on FAIL."""
    B = 1794682800
    now = B + 42 * 3600
    r5 = now + 3 * 3600  # 5h window, 2h elapsed -> 40.0%
    r7 = B + 168 * 3600  # 7d window, 42h elapsed -> 25.0%
    rows_ok = [{"t": now - 3600, "acct": "A", "used5": 50, "reset5": r5, "used7": 10, "reset": r7},
               {"t": now, "acct": "A", "used5": 55, "reset5": r5, "used7": 15, "reset": r7}]
    rows_edge = [{"t": now - 3600, "acct": "U", "used5": 0, "reset5": None, "used7": 20, "reset": None},  # U 5h unstarted, U 7d active no reset
                 {"t": now, "acct": "U", "used5": 0, "reset5": None, "used7": 20, "reset": None},
                 {"t": now - 3600, "acct": "E", "used5": 40, "reset5": now - 60, "used7": 30, "reset": now - 60}]  # E both expired
    fcs_ok = qpool.forecasts(rows_ok, ["A"], RATE_S)
    fcs_edge = qpool.forecasts(rows_edge, ["U", "E"], RATE_S)
    p_ok = qr.meter_cards("claude", ["A"], fcs_ok, {}, now)
    p_edge = qr.meter_cards("claude", ["U", "E"], fcs_edge, {}, now)
    by = {f["quota"]: f for f in fcs_ok}
    st = qst.account(by["5h"], by["7d"], now)
    m5 = re.search(r'data-quota="5h".*?data-linear="([\d.]+)"', p_ok, re.S)
    m7 = re.search(r'data-quota="7d".*?data-linear="([\d.]+)"', p_ok, re.S)
    hand = (abs(q.linear_pct("5h", r5, now) - 40.0) < 1e-9 and abs(q.linear_pct("7d", r7, now) - 25.0) < 1e-9
            and q.linear_pct("5h", None, now) is None and q.linear_pct("5h", now - 60, now) is None
            and m5 is not None and abs(float(m5.group(1)) - 40.0) < 1e-6 and m7 is not None and abs(float(m7.group(1)) - 25.0) < 1e-6
            and st["linear"] is not None and abs(st["linear"] - float(m7.group(1))) < 1e-9 and abs(st["ahead"] - (15.0 - 25.0)) < 1e-9)
    good = check_tiles(p_ok, "claude", rows_ok, now) == 0 and check_tiles(p_edge, "claude", rows_edge, now) == 0
    fake_tick = '<span class="mtick" style="left:10.00%" data-linear="10.0000" title="' + t("mt_tick", lin=10.0, diff=0.0) + '"></span>'
    add_tick = lambda pg, pat: re.sub(pat, lambda m: m.group(0) + fake_tick, pg, count=1, flags=re.S)
    breaks = {
        "5h_moved": lambda: check_tiles(p_ok.replace("left:40.00%", "left:50.00%", 1), "claude", rows_ok, now),
        "7d_moved": lambda: check_tiles(p_ok.replace("left:25.00%", "left:30.00%", 1), "claude", rows_ok, now),
        "title_diff": lambda: check_tiles(p_ok.replace("+15.0", "+12.0", 1), "claude", rows_ok, now),
        "tick_missing": lambda: check_tiles(TICK_RE.sub("", p_ok, count=1), "claude", rows_ok, now),
        "unstarted_tick": lambda: check_tiles(add_tick(p_edge, r'data-acct="U" data-quota="5h".*?<div class="mbarw"><i[^>]*></i>'), "claude", rows_edge, now),
        "noreset_tick": lambda: check_tiles(add_tick(p_edge, r'data-acct="U" data-quota="7d".*?<div class="mbarw"><i[^>]*></i>'), "claude", rows_edge, now),
        "expired_tick": lambda: check_tiles(add_tick(p_edge, r'data-acct="E" data-quota="5h".*?<div class="mv">–</div>'), "claude", rows_edge, now),
        "status_disagree": lambda: int(abs((st["linear"] + 1.0) - float(m7.group(1))) >= 1e-6),
    }
    caught = {k: broken(fn) >= 1 for k, fn in breaks.items()}
    ok = hand and good and all(caught.values())
    print(f"{'PASS' if ok else 'FAIL'} meter tick selftest: hand 5h=40% 7d=25% status-agree {hand}, tiles pass {good}, breaks caught {sum(caught.values())}/{len(caught)} ({[k for k, v in caught.items() if not v]})")
    return int(not ok)


def title_selftest():
    """Transcript title extraction (quota_parse): last non-empty customTitle wins (including incremental append), else last summary, else first prompt; broken controls for each. -> 1 on FAIL."""
    ts = "2026-11-16T01:00:00Z"
    usr = lambda txt: json.dumps({"type": "user", "timestamp": ts, "message": {"role": "user", "content": txt}}, separators=(",", ":"))
    use = lambda mid: json.dumps({"type": "assistant", "timestamp": ts, "requestId": "r-" + mid, "message": {"id": mid, "model": "claude-opus-5-5", "usage": {"input_tokens": 100, "output_tokens": 10}}}, separators=(",", ":"))
    ct = lambda s: json.dumps({"type": "custom-title", "customTitle": s}, separators=(",", ":"))
    sm = lambda s: json.dumps({"type": "summary", "summary": s}, separators=(",", ":"))

    def run_cases():
        with tempfile.TemporaryDirectory() as d:
            proj, cache = os.path.join(d, "projects", "p"), os.path.join(d, "cache.bin")
            os.makedirs(proj)
            p_multi, p_sum, p_none = [os.path.join(proj, n) for n in ("multi.jsonl", "sum.jsonl", "none.jsonl")]
            open(p_multi, "w", encoding="utf-8").write("\n".join([usr("raw prompt"), ct("first raw title"), ct("final summary title"), ct("   "), sm("later summary"), use("m1")]) + "\n")
            open(p_sum, "w", encoding="utf-8").write("\n".join([usr("sum prompt"), sm("first summary"), sm("last summary"), sm(""), use("s1")]) + "\n")
            open(p_none, "w", encoding="utf-8").write("\n".join([usr("fallback prompt"), use("n1")]) + "\n")
            roots = [(q.LOCAL, os.path.join(d, "projects"))]
            q.configure(enabled=True, path=cache)
            _, s1 = q.load_usage(0, roots=roots, resolve=lambda sid, t: "A", acct_log=os.path.join(d, "none.jsonl"))
            open(p_multi, "a", encoding="utf-8").write(ct("appended newer title") + "\n")
            t_ns = os.stat(p_multi).st_mtime_ns + 10 ** 9
            os.utime(p_multi, ns=(t_ns, t_ns))
            _, s2 = q.load_usage(0, roots=roots, resolve=lambda sid, t: "A", acct_log=os.path.join(d, "none.jsonl"))
            q.configure(enabled=False)
        got = {"multi": s1[p_multi]["title"], "appended": s2[p_multi]["title"], "summary": s1[p_sum]["title"],
               "none_title": s1[p_none]["title"], "none_disp": s1[p_none]["title"] or s1[p_none]["prompt"] or s1[p_none]["id"]}
        want = {"multi": "final summary title", "appended": "appended newer title", "summary": "last summary", "none_title": None, "none_disp": "fallback prompt"}
        bad = [k for k in want if got[k] != want[k]]
        print(f"{'FAIL' if bad else 'PASS'} title cases: {got} (bad {bad})")
        return int(bool(bad))

    ok_good = run_cases() == 0
    real_line, real_upd = qp._line, qp.update

    def test_break(patch):
        try:
            patch()
            return broken(run_cases) >= 1
        finally:
            qp._line, qp.update = real_line, real_upd

    def first_wins_line(line, ent):
        if '"usage"' not in line and '"customTitle"' in line and ent["title"] is not None:
            return
        real_line(line, ent)

    def ignore_summary_line(line, ent):
        if '"usage"' not in line and '"summary"' in line:
            return
        real_line(line, ent)

    def first_summary_line(line, ent):
        if '"usage"' not in line and '"summary"' in line and ent["summary"] is not None:
            return
        real_line(line, ent)

    def summary_overrides_line(line, ent):
        real_line(line, ent)
        if ent["summary"] is not None:
            ent["title"] = ent["summary"]

    def no_append_upd(path, ent, size, mtime_ns):
        if ent is not None:
            return ent, False
        return real_upd(path, ent, size, mtime_ns)

    def blank_none_line(line, ent):
        real_line(line, ent)
        if ent["title"] is None:
            ent["title"] = " "

    breaks = {
        "first_customTitle_wins": lambda: setattr(qp, "_line", first_wins_line),
        "append_ignored": lambda: setattr(qp, "update", no_append_upd),
        "summary_ignored": lambda: setattr(qp, "_line", ignore_summary_line),
        "first_summary_wins": lambda: setattr(qp, "_line", first_summary_line),
        "summary_overrides_custom": lambda: setattr(qp, "_line", summary_overrides_line),
        "none_breaks_fallback": lambda: setattr(qp, "_line", blank_none_line),
    }
    caught = {k: test_break(fn) for k, fn in breaks.items()}
    ok = ok_good and all(caught.values())
    print(f"{'PASS' if ok else 'FAIL'} title selftest: all cases pass {ok_good}, breaks caught {sum(caught.values())}/{len(caught)} ({[k for k, v in caught.items() if not v]})")
    return int(not ok)


def check_nosum(page):
    """No % summed across accounts unlabelled: each conversation % cell has one segment per account (never repeated); the cross-account charts carry the sum label (spend-est chart, model bars). Estimate cells: check_est. -> 1 on FAIL."""
    bad = []
    for body in re.findall(r'<tr class="conv" [^>]*>(.*?)</tr>', page, re.S):
        for td in re.findall(r"<td>(.*?)</td>", body, re.S)[6:8]:
            acs = re.findall(r'<span class="cpct" data-acct="([^"]*)"', td)
            if not acs or len(acs) != len(set(acs)):
                bad.append(f"conversation cell accounts {acs}")
    m = re.search(r'data-slot="spend-est".*?</div>', page, re.S)
    if 'data-slot="spend-est"' in page and (not m or qr.t("sum_note") not in m.group(0)):
        bad.append("spend-est chart without the sum label")
    if 'data-block="model-bars"' in page and qr.t("mb_cap") not in page:
        bad.append("model bars without the sum label")
    for b in bad[:5]:
        print("FAIL no-%-sum " + b)
    print(f"{'FAIL' if bad else 'PASS'} no % summed across accounts unlabelled: {len(bad)} sites wrong")
    return int(bool(bad))


def report_pages(raw):
    """Report file -> {plan key: page HTML} of its tabs (quota_report.report_html: one iframe srcdoc per pane); {} for a single page."""
    return {htmllib.unescape(k): htmllib.unescape(v) for k, v in re.findall(r'<div class="pane" data-plan="([^"]*)"><iframe title="[^"]*" srcdoc="([^"]*)"></iframe></div>', raw)}


def check_report_shell(raw, pages):
    """The file around the tabs: one radio + one label per pane in the same order, every key a plan of the log, a Claude mark on every label, no external reference outside the panes. -> 1 on FAIL."""
    keys = list(pages)
    radios = [htmllib.unescape(v) for v in re.findall(r'<input type="radio" name="plan" id="pl-\d+" class="pl-in" value="([^"]*)"', raw)]
    labels = re.findall(r'<label for="pl-\d+" data-plan="([^"]*)">(.*?)</label>', raw, re.S)
    shell = re.sub(r'srcdoc="[^"]*"', "", raw)
    external = re.findall(r'(?:src|href)="(?!#|data:)[^"]{0,60}', shell)
    log_plans = set(q.by_plan(q.load_samples(0), q.policies()))
    ok = (radios == keys == [htmllib.unescape(k) for k, _ in labels] and all(MARKS_RE.findall(b) == ["claude"] for _, b in labels) and not external and set(keys) <= log_plans
          and all(f'data-plan="{htmllib.escape(k)}"' in pg for k, pg in pages.items()))
    print(f"{'PASS' if ok else 'FAIL'} report tabs: {len(keys)} panes, radios {len(radios)}, labels {len(labels)}, external references {len(external)}, keys not in the log {sorted(set(keys) - log_plans)}")
    return int(not ok)


def check_page(f):
    """Every real-log check of one plan's page (a file path; the report's tab saved apart). -> failures."""
    raw = open(f, encoding="utf-8").read()
    ml = re.search(r'<html lang="([^"]*)">', raw)
    set_lang(ml.group(1) if ml else "")
    s = plain(only(raw, q.DEFAULT_PLATFORM))  # the claude view, marks stripped; the other platforms are checked on raw (check_platform), the marks by check_icons
    bad, doms = 0, []
    # sections located by id (sec-*), never by visible prose: the page text is localized (quota_report.T)
    def sec(sid):  # the sec-hourly h2 carries data-accts, so match the opening tag by regex
        m = re.search(rf'<h2 id="{sid}"[^>]*>', s)
        return s[m.end():].split("<h2", 1)[0] if m else ""
    if not ml or ml.group(1) != qr.LANG:  # a lang without a string table of its own was checked against English
        print(f"FAIL html lang {ml.group(1) if ml else None!r} has no string table (shipped: {', '.join(qr.strings.LANGS)})")
        bad += 1
    h = sec("sec-hourly")
    pm = re.search(r'<span class="plans" data-plan="([^"]*)"', s)  # one page per plan: every claude figure is re-derived from that plan's rows
    rows_real = q.by_plan(q.load_samples(0), q.policies()).get(htmllib.unescape(pm.group(1)) if pm else None, [])
    if not rows_real:
        print(f"FAIL {f}: no data-plan marker, or no sample of that plan in the log")
        return 1
    n_gen = int(re.search(tmpl_re("gen", n=r"(\d+)"), s).group(1))  # t("gen"): rows the report read; the sampler appends while this runs
    since = next(r["t"] for r in rows_real if r.get("used5") is not None)  # as quota_report.build (no --since)
    rows_rep = [r for r in rows_real if r["t"] >= since][:n_gen]
    qd = json.loads(re.search(r'<script type="application/json" id="qdata">(.*?)</script>', s, re.S).group(1)) if 'id="qdata"' in s else {}  # "<\/" is a valid JSON escape
    hm = re.search(r'<h2 id="sec-hourly" data-accts="([^"]*)"', s)
    accts = hm.group(1).split(",") if hm and hm.group(1) else []
    dom = ""
    ends = fc_ends(s)
    # every hourly point starts at minute 00 (qdata; the page script draws the points and their tooltips, so the data is the check)
    starts = [datetime.fromtimestamp(p[0]).minute for ch in qd.get("hourly", {}).values() for d in ch.values() for p in d["pts"]]
    off = [m for m in starts if m != 0]
    ok = bool(starts) and not off
    bad += not ok
    print(f"{'PASS' if ok else 'FAIL'} hourly points: {len(starts)} hours in qdata, {len(off)} not at minute 00")
    now_t = qd.get("now", 0)
    bad += check_trend_fit(qd)  # hourly trend: kernel sums re-derived from qdata (view-independent)
    for frag in ("", "r5=all&r7=all"):  # default view, then every sample
        doms.append((f"#{frag or 'default'}", render(f, "&".join(x for x in ("p=claude", frag) if x))))  # a hidden tab draws nothing at width: each platform is checked in its own tab
        dom = only(doms[-1][1], q.DEFAULT_PLATFORM)
        slots = slot_list(dom)
        print(f"view #{frag or 'default'}:")
        bad += check_slots(slots, accts, now_t, qd)  # each slot re-derived from its own data-n / data-trend and its stamp (imported predicates)
        bad += check_marks(dom, qd, f"#{frag or 'default'}")  # flag counts and legend marks per chart, from the real qdata
        bad += check_hourly_axis(dom, qd, f"#{frag or 'default'}")  # hourly y max / off-scale / readability, from the real qdata
        bad += check_fc_stamps(dom, ends, now_t, None, f"#{frag or 'default'}")[0]
        if not frag:
            bad += check_ranges(slots, rows_rep, qd.get("now", 0), ends)
            dom_default = dom
    bad += check_fc_stamps(only(render(f, "p=claude&tz=utc"), q.DEFAULT_PLATFORM), ends, now_t, timezone.utc, "#tz=utc")[0]  # run-out labels follow the page time zone
    bad += check_forecast(s, rows_rep)
    ref = ref_check(s)
    bad += check_est(sec("sec-fit"), s, ref)
    bad += check_mode(s, fit_rows(sec("sec-fit")), ref)
    m_ac = re.search(r'<table class="accts"[^>]*>.*?</table>', s, re.S)  # the accounts table sits beside the model table (sec-permodel)
    ac = m_ac.group(0) if m_ac else ""
    na_rows = len(re.findall(r"<tr><td>", ac)) - 1  # minus the total row
    pol = q.policies()  # accounts.json: the policy names are the owner's (catch-up, pace, burn, ...), not a fixed set
    pols = {a: q.policy_of(pol, a) for a in accts}
    ok = na_rows >= len(accts) and all(f"<td>{p}</td>" in ac for p in pols.values())
    bad += not ok
    print(f"{'PASS' if ok else 'FAIL'} accounts table: {na_rows} account rows, policies shown {sorted(set(pols.values()))}")
    if ".now{pointer-events:none}" not in s:
        print("FAIL css: .now does not disable pointer events (marker would cover hit targets)")
        bad += 1
    bad += check_spans(rows_real)
    bad += check_fable(s, sec("sec-fit"), dom_default, sec("sec-methods"), rows_rep)
    plat_accts, facts = {q.DEFAULT_PLATFORM: accts}, {}
    tab_doms = {q.DEFAULT_PLATFORM: doms[0][1]}
    bad += check_tiles(raw, q.DEFAULT_PLATFORM, rows_rep, now_t)
    for p in q.PLATFORMS + q.WINDOW_PLATFORMS:
        if p == q.DEFAULT_PLATFORM:
            continue
        head, _ = platform_sec(raw, p)
        rows_p = q.load_meters(p)[:int(head.get("rows", 0))]  # the rows the report read; the sampler appends while this runs
        plat_accts[p] = qr.accounts(rows_p)
        truth = (*codex_truth(now_t), 0) if p == "codex" else t3_truth(now_t)
        if truth is None:  # no T3 database: this platform's truth checks have nothing to compare with
            print(f"SKIP {p} truth checks: no T3 database at {q.T3_DB}")
            continue
        facts[p] = any(r[3] is not None for r in truth[0])
        pdoms = [(tag, render(f, "&".join(x for x in (f"p={p}", frag) if x))) for tag, frag in (("#default", ""), ("#r5=all&r7=all", "r5=all&r7=all"))]
        tab_doms[p] = pdoms[0][1]
        bad += check_platform(raw, pdoms, qd, p, rows_p, truth)
    bad += check_avail(raw, facts)
    tab_doms["all"] = render(f, "p=all")
    bad += check_tabs(raw, tab_doms)
    bad += check_conv(raw) + check_conv_bars(raw) + check_nosum(raw)
    shown = only(doms[0][1], q.DEFAULT_PLATFORM) + "".join(re.sub(r'<div class="mbox" [^>]*>', "", only(d, p)) for p, d in tab_doms.items() if p not in ("all", q.DEFAULT_PLATFORM))  # every chart measured in its own tab (the model bars are claude's)
    bad += check_icons(raw, shown)
    bad += check_layout(raw, accts, shown, plat_accts)  # block scope / placement, details open per class, chart widths measured with the details open
    bad += controls_check(raw)  # ctl-* rows: each names the tabs where it changes something (All: tab row alone); no page-wide key
    bad += check_bars(dom_default, bars_expected(s), "#default")  # per-model bars vs the permodel table's own cells
    EX = '<p class="muted excl">'  # caption of the excluded-stretches table (structural anchor)
    rows = re.findall(r"<tr>(.*?)</tr>", h.split(EX, 1)[0])
    print("hourly series, last 6 rows (start local | PT | $ | +% | %/$):")
    for r in rows[-6:]:
        print("  " + " | ".join(re.findall(r"<td>(.*?)</td>", r)))
    ex = re.findall(r"<tr>(.*?)</tr>", h.split(EX, 1)[-1]) if EX in h else []
    print(f"excluded rows: {len(ex)} ({sum(flag_name('other') in r for r in ex)} other machine, {sum(flag_name('outlier') in r for r in ex)} outlier, "
          f"{sum(t('r_nostep') in r for r in ex)} no quota step); last 3:")
    # $/% tile + fit table: the inverted display exists and 100 % = 100 x $/% (derived, not stored)
    m = re.search(r"<tr><td>5h</td><td>opus</td><td>([\d.]+)</td><td>[\d.]+</td><td>[^<]+</td><td>(\d+)</td>", sec("sec-fit"))
    ok = bool(m) and abs(100 * float(m.group(1)) - int(m.group(2))) <= 1
    bad += not ok
    print(f"{'PASS' if ok else 'FAIL'} fit table: 5h opus $/% {m.group(1) if m else '?'}, 100 % = ${m.group(2) if m else '?'}")
    ms = sec("sec-machines")
    nrow = len(re.findall(r"<tr><td>", ms))
    ok = nrow == len(q.usage_roots())  # one row per root (local + every import dir); imports added after generation make this FAIL until regenerated
    bad += not ok
    print(f"{'PASS' if ok else 'FAIL'} machines: {nrow} rows for {len(q.usage_roots())} roots, stale warning {'shown' if 'machines-stale' in ms else 'none'}")
    for r in ex[-3:]:
        print("  " + " | ".join(re.findall(r"<td>(.*?)</td>", r)))
    return bad


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("report", nargs="?", metavar="REPORT", help="quota report HTML to check (default: newest <state>/reports/quota-*.html); its html lang picks the string table")
    ap.add_argument("--selftest", action="store_true", help="run the synthetic self-tests instead (temp files only)")
    ap.add_argument("--lang", default=None, help="--selftest only: language of the synthetic pages, BCP-47 as quota_report --lang (default: reply_language in <state>/options.json, else English)")
    ap.add_argument("--browser", metavar="PATH", default="", help="headless Chrome/Edge for the chart renders: a path or a PATH name (default: first found, see BROWSERS / BROWSER_NAMES)")
    a = ap.parse_args()
    if a.lang and not a.selftest:
        ap.error("--lang is for --selftest; a REPORT's language is its html lang")
    if a.browser:
        exe = shutil.which(a.browser)  # a path that exists and is executable, or a name on PATH
        if not exe:
            ap.error(f"--browser: no executable {a.browser}")
        _BROWSER["path"] = exe
    if a.selftest:
        if a.report is not None:
            ap.error("--selftest takes no REPORT")
        set_lang(_paths.reply_language() if a.lang is None else a.lang)
        b = selftest()
        print("FAIL selftest" if b else "PASS selftest")
        sys.exit(1 if b else 0)
    f = a.report
    if f is None:
        reports = glob.glob(os.path.join(_paths.STATE, "reports", "quota-*.html"))
        if not reports:
            ap.error(f"no REPORT given and no {os.path.join(_paths.STATE, 'reports', 'quota-*.html')} found")
        f = max(reports, key=os.path.getmtime)
    if not os.path.isfile(f):
        ap.error(f"no such report: {f}")
    raw = open(f, encoding="utf-8").read()
    pages = report_pages(raw)
    bad = 0
    if not pages:  # a single page (one tab's document, saved apart) is checked as it is
        bad += check_page(f)
    else:
        bad += check_report_shell(raw, pages)
        for key, page in pages.items():
            print(f"== tab {key}")
            fd, tmp = tempfile.mkstemp(suffix=".html")
            with os.fdopen(fd, "w", encoding="utf-8") as fh:
                fh.write(page)
            try:
                bad += check_page(tmp)
            finally:
                os.remove(tmp)
    bad += len(RENDER_ERRORS)
    print(f"{'FAIL' if bad else 'PASS'} {f}")
    sys.exit(1 if bad else 0)


if __name__ == "__main__":
    main()
