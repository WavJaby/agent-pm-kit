# /// script
# requires-python = ">=3.11"
# dependencies = ["numpy"]
# ///
"""Smoke check of a generated quota report in a headless browser: the page script runs in every tab and every chart slot draws or says why not.

Render: Chrome or Edge headless --dump-dom at RENDER_W px, one tab per run (#tab=<key>). Quota, hourly and spend charts are uPlot (canvas): the page script stamps what it drew into data-stamp; time of day and the bars are SVG.
REPORT: per tab no script error, the tab is the one shown, no slot is left empty. The figures are not compared with the log: tests/test_quota_report.py holds the page to hand-worked values.
--selftest: fixture() rendered, one test per chart kind (quota line, hourly, time of day, hourly stack, model bars, conversation bars) against values worked out by hand from the fixture, the zh-TW page, an unusable browser. Temp files only.
Exit 1 on any FAIL, 2 on a usage error or without a working browser.

Reads: REPORT (default: newest <state>/reports/quota-*.html); the browser (--browser PATH, default: first executable of BROWSERS, then BROWSER_NAMES on PATH)
Default: read-only
"""
import argparse, contextlib, glob, html as htmllib, io, json, os, re, shutil, sqlite3, subprocess, sys, tempfile
from datetime import datetime, timezone

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import _paths
import quota_lib as q
import quota_pool as qpool
import quota_report as qr

BROWSERS = [r"C:\Program Files\Google\Chrome\Application\chrome.exe", r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe", r"C:\Program Files\Microsoft\Edge\Application\msedge.exe", "/usr/bin/chromium", "/usr/bin/google-chrome", "/opt/google/chrome/chrome", "/opt/microsoft/msedge/msedge", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"]
BROWSER_NAMES = ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "microsoft-edge", "msedge", "chrome"]  # PATH lookup, tried after BROWSERS
RENDER_W = 1280  # px window width for the DOM dump: the narrower of the two owner-named widths (1280 / 1920) -> the tighter layout
RENDER_BUDGET_MS = 8000  # virtual time for the page script; it renders synchronously on load, this only bounds a hang
_BROWSER = {"path": None}
RENDER_ERRORS = []  # uncaught page-script errors and failed renders seen by render(); each one is a FAIL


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
    """-> browser executable (--browser, else find_browser()); exits 2 when none: nothing to check without rendering."""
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


SLOT_RE = re.compile(r'<figure class="slot" ([^>]*)>(.*?)</figure>', re.S)
TAB_RE = re.compile(r'<div class="tabp" data-tab="([^"]*)" data-tabi="(\d+)">(.*?)</div><!--tabp-->', re.S)  # quota_report.report: one pane per tab, closed by its marker comment


def page_tabs(page):
    """Page or DOM -> {tab key: pane HTML} in tab-row order."""
    return {htmllib.unescape(k): body for k, _, body in TAB_RE.findall(page)}


def slots(pane):
    """-> {(slot, acct): (attrs, inner HTML, stamp or None)} of a rendered pane."""
    out = {}
    for a, body in SLOT_RE.findall(pane):
        at = {k: htmllib.unescape(v) for k, v in re.findall(r'([\w-]+)="([^"]*)"', a)}
        out[at["data-slot"], at["data-acct"]] = at, body, json.loads(at["data-stamp"]) if "data-stamp" in at else None
    return out


def t3_fake(path, end):
    """Fake T3 database (no primary keys, so one turn can be there twice). Antigravity turns, completed before `end`: flash 1000 in (400 cached) 50 out, delegated thread with Task: probe-x, at end - 3000 (in a 5 h interval of the 15 min samples);
    the same turn a second time; neon 5000 in (3000 cached, 500 created) 100 out of which 40 reasoning, the manager's own thread; opus 10 in 5 out, delegated thread whose prompt has no task; one partial turn, one without usage.
    A codex turn of another instance, which no antigravity figure may count. Uncached input 600, 5000 - 3000 - 500 = 1500, 10."""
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


def fixture(prices):
    """Synthetic report of three platforms (temp files; no transcript, no cache) -> (page HTML, {platform: its quota_pool.platform_pool}, end = the generation instant).
    prices: the antigravity price table ({} = every model unpriced).
    Codex: samples every 60 s for 12 h from B (a whole UTC hour), one 5 h window; every 30 min used5 +2, gpt-6.1-sol 400000 output tokens = $4 (10 / MTok), so 0.5 %/$ = $2.00/%; gpt-6-luna 1000000 output = $0.50 (0.5 / MTok)
    and +1 more used5 in half hours 0, 1, 2. codex-auto-review (free under the ChatGPT sign-in) in half hours 3, 7 and 10. used7 = half hours done // 2.
    So per hour: $8 of sol for 4 %, plus $1.00 and 2 % in hour 0, $0.50 and 1 % in hour 1. used7 = half hours done // 2.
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
    load, samples_of = q.load_meters, q.load_samples
    saved = {n: getattr(q, n) for n in ("load_meters", "load_samples", "load_usage", "policies", "PLATFORM_USAGE", "CODEX_HOME")}
    q.configure(enabled=False)  # never the real cache
    with tempfile.TemporaryDirectory() as d:
        p_log, root = os.path.join(d, "usage-log.jsonl"), os.path.join(d, "sessions")
        os.makedirs(root)
        open(p_log, "w", encoding="utf-8").write("\n".join(map(json.dumps, log)))
        for name, ls in (("rollout-synth.jsonl", lines), ("rollout-synth-review.jsonl", lines_r)):
            open(os.path.join(root, name), "w", encoding="utf-8").write("\n".join(json.dumps(x, separators=(",", ":")) for x in ls))
        db = os.path.join(d, "state.sqlite")
        t3_fake(db, end)
        open(os.path.join(d, "auth.json"), "w", encoding="utf-8").write('{"auth_mode": "chatgpt"}')  # the sign-in the synthetic codex data assumes (its one field)
        q.CODEX_HOME = d
        try:
            q.load_meters = lambda platform=q.DEFAULT_PLATFORM, since=0: load(platform, since, log=p_log)
            q.load_samples = lambda since=0, log=None, platform=q.DEFAULT_PLATFORM: samples_of(since, log=p_log, platform=platform)
            q.load_usage = lambda since=0, **kw: ([], {})  # Claude: readings only (account A), no transcript
            q.policies = lambda: {}
            q.PLATFORM_USAGE = {**saved["PLATFORM_USAGE"], **dict(codex=lambda since=0: q.codex_usage(since, d), antigravity=lambda since=0: q.t3_usage("antigravity", since, db, prices))}
            args = argparse.Namespace(since=None, window5=1800, window7=qr.WINDOW7_S, rate5=qpool.RATE_S["5h"], rate7=qpool.RATE_S["7d"], top=15, ledger=None)
            pools = {p: qpool.platform_pool(p, args, end) for p in ("codex", "antigravity")}
            page, _ = qr.report(args, now=datetime.fromtimestamp(end), icon_dir=os.path.join(d, "none"))
        finally:
            for n, v in saved.items():
                setattr(q, n, v)
    return page, pools, end


def check_page(f):
    """Render every tab of one report file -> problem lines ([] = fine)."""
    with open(f, encoding="utf-8") as fh:
        tabs = list(page_tabs(fh.read()))
    bad = [] if tabs else ["no tab on the page: not a quota report"]
    for key in tabs:
        n_err = len(RENDER_ERRORS)
        dom = render(f, f"tab={key}")
        bad += [f"tab {key}: {e}" for e in RENDER_ERRORS[n_err:]]
        shown = re.search(r'<html[^>]*\sdata-tab="([^"]*)"', dom)
        if not shown or htmllib.unescape(shown.group(1)) != key:
            bad.append(f"tab {key}: the page shows {shown and shown.group(1)}")
        found = slots(page_tabs(dom).get(key, ""))
        drawn = 0
        for (slot, acct), (_, body, _) in found.items():
            here = "<svg" in body or 'class="uplot' in body
            drawn += here
            if not here and not re.sub(r"<[^>]*>", "", body).strip():
                bad.append(f"tab {key}: chart {slot} {acct} is neither drawn nor explained")
        print(f"tab {key}: {len(found)} charts, {drawn} drawn")
    return bad


def unusable_browser():
    """An installed browser that cannot start (fake: a line on stderr, exit 1) is skipped for the working one, named when it is the only one, and a render with it is an error, not an empty page."""
    global BROWSERS, BROWSER_NAMES
    real, saved, n_err = browser(), (BROWSERS, BROWSER_NAMES, dict(_BROWSER)), len(RENDER_ERRORS)
    with tempfile.TemporaryDirectory() as d:
        fake = os.path.join(d, "fakechrome.cmd" if os.name == "nt" else "fakechrome")
        with open(fake, "w", newline="") as f:
            f.write("@echo No usable sandbox! 1>&2\r\n@exit /b 1\r\n" if os.name == "nt" else "#!/bin/sh\necho 'No usable sandbox!' >&2\nexit 1\n")
        os.chmod(fake, 0o755)
        try:
            BROWSER_NAMES, BROWSERS = [], [fake, real]
            skipped = os.path.realpath(find_browser()) == os.path.realpath(real)
            BROWSERS = [fake]
            named = find_browser() == "" and "No usable sandbox!" in " ".join(_BROWSER.get("tried", []))
            _BROWSER["path"] = fake
            with contextlib.redirect_stdout(io.StringIO()):
                render(PROBE_PAGE)
            flagged = "No usable sandbox!" in " ".join(RENDER_ERRORS[n_err:])
        finally:
            BROWSERS, BROWSER_NAMES = saved[:2]
            _BROWSER.clear()
            _BROWSER.update(saved[2])
            del RENDER_ERRORS[n_err:]  # the fake's failure is the expected detection
    return skipped, named, flagged


def selftest():
    """One browser smoke test per chart kind on fixture(). Every expected value is worked out from the fixture's construction, none is read from the report's own functions. -> failures."""
    bad = 0

    def check(name, got, want):
        nonlocal bad
        bad += got != want
        print(f"{'PASS' if got == want else 'FAIL'} {name}" + ("" if got == want else f": got {got}, want {want}"))
    qr.set_lang("en")
    page, _, end = fixture({})
    view = lambda frag, key="codex": page_tabs(render(page, f"tab={key}&tz=utc&{frag}"))[key]
    pane = view("r5=all&r7=all")
    at = slots(pane)
    st = lambda slot, acct="codex": at.get((slot, acct), ({}, "", None))[2] or {}
    near = lambda pairs: [round(v, 2) for v in pairs or ()]
    # 51 % read right at a step: a whole-number meter is at its lower edge, 50.5. 4 % an hour for the 2 h to the reset: + 8 = 58.5
    s = st("quota-used5")
    check("quota line 5 h: one window, axis 100, forecast segment", (s.get("wins"), s.get("ymax"), near(s.get("fc")), s.get("end_label"), "runout" in s.get("marks", [])), (1, 100, [end, 50.5, end + 7200, 58.5], "59% at the reset", False))
    # 12 % read at a step: 11.5 in 12 h; the other 88.5 take 88.5 / (11.5 / 12) h = 332452 s, before the reset 132 h away -> run-out mark, line capped at 100
    s = st("quota-used7")
    check("quota line 7 d: run-out before the reset", (near(s.get("fc")), round((s.get("out") or 0) - end), "runout" in s.get("marks", [])), ([end, 11.5, end + 475200, 100], 332452, True))
    # 12 hours less the 3 with a free response = 9 dots at $8 / 4 % = 2.00 (hour 0: 9 / 6 = 1.50): 95 % rank 2.00 x 1.1 = 2.2 -> axis 2.5
    s = st("over-5h")
    check("hourly 5 h: dots, axis, trend", (s.get("n"), s.get("ymax"), s.get("trend") is not None, s.get("flags")), (9, 2.5, True, {"other": 0, "outlier": 0}))
    # time of day: the same 9 hours, one curve and one band
    _, body, _ = at.get(("tod-5h", "codex"), ({}, "", None))
    check("time of day 5 h: one trend, one band", (body.count('<path class="trend"'), body.count('<path class="tband"')), (1, 1))
    # tallest hour = hour 0: 2 x 0.4 + 2 x 1 = 2.8 MTok (x 1.1 -> 5), $8 + $1 = $9 (-> 10), 8 x 0.5 + 1 x 2 = 6 % (-> 10); % unknown in the 3 hours of the free model
    check("hourly stacks: hours, unknown hours, axis", {k: (st(k, "").get("bars"), st(k, "").get("gaps"), st(k, "").get("ymax")) for k in ("spend-mtok", "spend-usd", "spend-est")},
          {"spend-mtok": (12, 0, 5), "spend-usd": (12, 0, 10), "spend-est": (12, 3, 10)})
    # $96 x 0.5 %/$ = 48 %, $1.50 x 2 %/$ = 3 %
    m = re.search(r'<div class="mbox" data-win="5h"[^>]*data-stamp="([^"]*)"', pane)
    s = json.loads(htmllib.unescape(m.group(1))) if m else {}
    check("model bars 5 h: names and values", list(zip(s.get("names", []), near(s.get("vals")))), [("gpt-6.1-sol", 48.0), ("gpt-6-luna", 3.0)])
    # bars of the conversations: $97.50 = 48 + 3 = 51 %. The day 2026-11-14 in UTC holds hours 0-4 (19:00Z on): 5 x 8 + 1.50 = $41.50; in Pacific time (11:00 on) all 12
    bars = lambda p: [float(v) for v in re.findall(r'data-bar="conv"[^>]*data-usd="([\d.]+)"', p)]
    check("conversation bars: values, quota share", (bars(pane), "$97.50 · 5h 51.00 %" in pane), ([97.5, 0.0], True))
    day = "cd=2026-11-14..2026-11-14"
    check("conversation bars: date filter in UTC and Pacific time", (bars(view(day))[:1], bars(page_tabs(render(page, f"tab=codex&tz=pt&{day}"))["codex"])[:1]), ([41.5], [97.5]))
    with tempfile.TemporaryDirectory() as d:
        for lang in ("en", "zh-Hant-TW"):
            qr.set_lang(lang)
            f = os.path.join(d, lang + ".html")
            with open(f, "w", encoding="utf-8") as fh:
                fh.write(page if lang == "en" else fixture({})[0])
            with open(f, encoding="utf-8") as fh:
                check(f"page language {lang}", f'<html lang="{lang}"' in fh.read(), True)
            check(f"every tab of the {lang} page", check_page(f), [])
    qr.set_lang("en")
    check("browser that cannot start: skipped, named, flagged", unusable_browser(), (True, True, True))
    return bad + len(RENDER_ERRORS)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("report", nargs="?", metavar="REPORT", help="quota report HTML to check (default: newest <state>/reports/quota-*.html)")
    ap.add_argument("--selftest", action="store_true", help="render the synthetic report instead, one test per chart kind (temp files only)")
    ap.add_argument("--browser", metavar="PATH", default="", help="headless Chrome/Edge: a path or a PATH name (default: first found, see BROWSERS / BROWSER_NAMES)")
    a = ap.parse_args()
    if a.browser:
        exe = shutil.which(a.browser)
        if not exe:
            ap.error(f"--browser: no executable {a.browser}")
        _BROWSER["path"] = exe
    if a.selftest:
        if a.report is not None:
            ap.error("--selftest takes no REPORT")
        bad = selftest()
        print("FAIL selftest" if bad else "PASS selftest")
        sys.exit(1 if bad else 0)
    f = a.report
    if f is None:
        reports = glob.glob(os.path.join(_paths.STATE, "reports", "quota-*.html"))
        if not reports:
            ap.error(f"no REPORT given and no {os.path.join(_paths.STATE, 'reports', 'quota-*.html')} found")
        f = max(reports, key=os.path.getmtime)
    if not os.path.isfile(f):
        ap.error(f"no such report: {f}")
    bad = check_page(f)
    for line in bad:
        print(f"FAIL {line}")
    print(f"{'FAIL' if bad else 'PASS'} {f}")
    sys.exit(1 if bad else 0)


if __name__ == "__main__":
    main()
