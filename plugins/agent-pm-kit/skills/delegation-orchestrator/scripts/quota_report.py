# /// script
# requires-python = ">=3.11"
# dependencies = ["numpy"]
# ///
"""Writes a self-contained HTML quota report of every platform: used %, spend, %/$ fits.

uPlot and platform marks inlined, no network; platforms = quota_lib PLATFORMS + WINDOW_PLATFORMS.

One page, one tab row: All, then a tab per pool (a Claude plan: quota_lib.plan_of = accounts.json "plan", else the tier the CLI recorded, an account with neither its own pool; Codex; Antigravity), each pool computed once (quota_pool.load_run).
Every tab renders the same fixed section list (SECTIONS) and items; what a tab cannot compute (CAPS, or a % summed across pools in All) or has too little data for shows an explicit empty state with its reason, never a missing block. Charts draw when their tab is first shown.
Marks: <state>/icons/<mark>.svg (mark = claude, openai, gemini, antigravity; user-dropped or --fetch-icons) inlined after sanitising (shape elements and geometry attributes only; a raster <image> only as a base64 png/jpeg/webp data URL), else a letter in a box.
A Claude account's mark carries a badge with its plan (quota_lib.plan_of).
Attribution: each account is its own series; spend goes to the account of its session (quota_lib.account_map: <state>/session-acct.jsonl, else the config dir whose history.jsonl names the session, else the default dir's account). "Other client suspected" compares an account's rise with that account's own spend.

Every pool: a tile per account or group and window, quota over time, burn and projection to the reset, tokens and spend by hour and model, today, main vs sub-agent, conversations, sessions, tasks, token-type fit; where a price exists also hourly and time-of-day $/%, %/$ fits
(intervals with an unpriced response left out, and with a free one while its band excludes 0; the free-model and unpriced-column checks say why) and the quota estimate beside each spend figure (methods list the weights used).
Antigravity tokens = the turns T3 ran (~/.t3 database); $ only for a model in quota_lib.T3_PRICE, else tokens only. Claude only: Fable's share of used7 (scoped.Fable) against Fable's cap on the 7 d chart, and the Fable 7 d fit (multiplier vs Opus); spend per machine.

Reads: <state>/options.json (--lang default), <state>/icons/*.svg, <state>/usage-log.jsonl, <config dir>/projects/**/*.jsonl (via quota_lib), $CODEX_HOME/{sessions/**,archived_sessions}/rollout-*.jsonl, ~/.t3/userdata/statev2.sqlite (mode=ro), vendor/uplot, <state>/quota-remote/<host>/ imports, <state>/session-acct.jsonl, <config dir>/history.jsonl, <state>/accounts.json, <state>/cache/quota-report/cache.bin,
  --ledger (default: the current dir's project docs/.agent/.ledger.jsonl) for the dispatch section: per ledger dispatch row the PM lookup, brief, worker turn 1, worker start-up and worker total (dispatch_cost), medians and a per-day trend
Writes: the report file, --out (default <state>/reports/quota-<date>.html, overwritten on each run), and the cache (<state>/cache/quota-report/cache.bin; --no-cache rebuilds it)
--fetch-icons: downloads the marks from Simple Icons (SIMPLE_ICONS, pinned version) into <state>/icons/, prints each saved or missing mark, writes no report; the only network access, and only with this flag.
Page language: --lang (strings/<lang>.py), default <state>/options.json reply_language (the plugin option, saved by the SessionStart hook), else English; a non-English code without its own table falls back to English and the page names it. Prints the written path.
Default: mutating
"""
import argparse, base64, bisect, collections, html, json, math, os, re, statistics, sys, urllib.request, webbrowser
import xml.etree.ElementTree as ET
from datetime import datetime, timedelta, timezone
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import _config
import _paths
import quota_lib as q
import quota_pool as qp
from quota_pool import COND_MAX, EST_BAND_MAX, MIN_ACCT_INTERVALS, MIN_RATE_SPAN_S, UNPRICED, WEIGHT_DP, accounts, kind, midnight_of, model_spend, spend_groups, usable
import strings
import quota_parse_codex
import dispatch_cost as dc
from quota_series import MIN_DOLLARS
from quota_numeric import RATIO_MIN_DPCT, TREND_SPAN_S
boot_band = q.boot_band  # memoized quota_numeric.boot_band; its key is quota_numeric.py only
kernel_ratio_band = q.ratio_band  # memoized quota_numeric.ratio_band (hourly trend; the per-interval ratio_band below is another function); same key rule

FAM_ORDER = ["opus", "fable", "haiku", "sonnet"]  # fixed categorical slots 1-4, never by rank
TOD_DAYS = 7  # days with their own hue on the time-of-day chart; + "older" = 8 legend entries (categorical cap)
WEEKLY_CAP_PCT = None  # optional 7-day used-% ceiling drawn as a reference line on the 7-day chart; None: no line
FABLE_CAP_PCT = q.FABLE_ALLOWANCE_PCT  # Fable's cap as % of seven_day: its share of used7 tops out here; reference line on the 7-day chart
WINDOW7_S = 3600  # 7 d fit interval (s): --window7 default; check and selftests use the same value
UPLOT_VER = "1.6.32"  # vendor/uplot/uplot.min.js header; build() refuses another build (the page script uses this API: focus.dist, focus.alpha, paths.stepped/bars, sync)
UPLOT_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "vendor", "uplot")  # MIT (README there); inlined into the page: the report renders offline
# a remote import older than the newest quota sample by more than one default 5h fit interval (--window5 1800 s) leaves at least one
# fit interval without that machine's spend -> local %/$ inflated ($/% understated); flagged on the page
STALE_IMPORT_S = 1800
PCT_HEADROOM = 0.1  # 10 % air above the series max so the top step is not glued to the frame
HOURLY_YMAX_Q = 0.95  # hourly $/% row axis = this quantile (nearest rank) of the in-range drawn values (points + trend, both accounts); values above it are off scale (top edge, marked, real value in the tooltip). Rule, not measured on a fixed set: a 7 d row had q95 35.8 vs max 4711 (one near-zero trend spike, which set the old axis to $10000); a single hour is 1 of ~1000 values
BOUNDED, GROWING = "bounded", "growing"  # table row count: fixed set (models, accounts, windows, kinds) | grows with time or use (hours, intervals, sessions, tasks, conversations, samples, excluded stretches)
DETAIL_OPEN = {"chart": True, "growing": False, "reference": False}  # THE folding rule (table_block): a growing table sits in details "growing" (closed, row count in the summary); a bounded table sits in no details; method / notes prose in "reference" (closed); charts in "chart" (open); quota_report_check.table_check + details_check enforce it
RESET_PAD = 0.02  # a group's right edge lies past its latest point (now, a projection end, any account's reset) by this fraction of the span from the left edge to that point (~ share of the plot width): a reset stays off the border
W, H, PAD_L, PAD_R, PAD_T, PAD_B = 720, 220, 52, 16, 14, 34  # W: server-drawn charts (fits, sessions); script charts take their card's width (>= MIN_CHART_W) and these H / PAD
MIN_CHART_W = 420  # px: below this an hour bar or a time label no longer fits; the card grid wraps to one column first
TREND_MIN_PTS = 3  # trend needs >= 3 points: per run (hourly) or unflagged hours (time of day); fewer -> no trend line, legend says why
QUOTA_MIN_PTS = 2  # quota-% line needs 2 samples
SLOT_IDS = ("over-5h", "over-7d", "tod-5h", "tod-7d")  # per-account chart slots (chart_data); time zone is a page toggle, not a slot; quota_report_check expects exactly these
# range presets (key, seconds; None = all) and each chart group's initial selection: 5h charts + hourly spend 24 h, 7d charts a month
RANGE_PRESETS = [["24h", 86400], ["3d", 3 * 86400], ["7d", 7 * 86400], ["30d", 30 * 86400], ["all", None]]
DEFAULT_RANGE = _config.get("delegation-orchestrator", "report.default_range")  # initial chart range per quota window
TZ_KEYS = ("local", "utc", "pt")  # page_tzs; first = default
TZ_DEFAULT = TZ_KEYS[0]
# forecast rate windows (--rate5 / --rate7). 5h: used5 moves ~5-20 %/h under load, so 1 h gathers enough integer steps that +-1 % rounding is <= ~20 % of the rate, and still follows a change of pace.
# 7d: used7 moves ~0-2 %/h, so 24 h gathers ~10-30 steps and spans one daily load cycle (a shorter window swings with time of day).
RATE_S = {"5h": 3600, "7d": 86400}
EST_FLOOR = 0.01  # estimates below this show as "<0.01 %"
MODE_INPUTS = '<input type="radio" name="qmode" id="qm-est" class="qm-in" checked><input type="radio" name="qmode" id="qm-usd" class="qm-in">'  # quota-estimate mode default, no-JS safe

esc = html.escape

# Every user-visible string of the page: strings/<lang>.py, chosen by set_lang (--lang). Values may hold HTML entities (inserted raw) and str.format fields.
LANG, T, LANG_ASKED = "", {}, ""  # LANG_ASKED: the code set_lang got; a fallback to English is named on the page
STATE_SHOWN = "~/." + _paths.NAME  # state root as the page names it ({state} in strings)


def set_lang(code):
    """Page language: BCP-47 code -> strings module (strings.load: zh* -> zh_hant, else en). Module-level state: the page builders read T through t()."""
    global LANG, T, LANG_ASKED
    m = strings.load(code)
    LANG, T, LANG_ASKED = m.LANG, m.T, code or ""


set_lang("")


def t(key, **kw):
    v = T[key]
    return v.format(**kw) if kw else v


def band3(w, lo, hi):
    """Weight with its 10-90 % band at WEIGHT_DP digits: w (lo..hi), in the page's punctuation."""
    return f"{w:.3f}{t('lp')}{lo:.3f}..{hi:.3f}{t('rp')}"


def reason(en):
    """quota_lib's English skip reason -> T["reasons"] (prefix match: some carry numbers, e.g. 'sample gap > 90 s ...')."""
    return next((loc for k, loc in T["reasons"].items() if en.startswith(k)), en)


def flag_why(info):
    """q.flag info -> localized detail."""
    if info["rule"] == "bound":
        return t("why_bound", du=info["du"], hi=info["hi"], share=q.OTHER_LOCAL_SHARE, upper=info["upper"])
    return t("why_resid", r=info["du"] - info["pred"], k=q.OUTLIER_K, sigma=info["sigma"])


def flag_name(kind):
    return t("flag_" + kind)


def machine_label(m):
    return t("machine_local") if m == q.LOCAL else t("machine_remote", h=m)


def nice_max(v):
    if v <= 0:
        return 1
    for e in range(-4, 6):  # exponent outer: m outer returned 10^k for any v <= 10^k (nice_max(18.7) == 100)
        for m in (1, 2, 2.5, 5):
            c = m * 10 ** e
            if c >= v:
                return c
    return v


def svg(body, label, w=W, h=H):
    return f'<svg class="srv" viewBox="0 0 {w} {h}" role="img" aria-label="{esc(label)}">{body}</svg>'  # fixed-geometry chart (W wide): CSS svg.srv caps its width so its text keeps chart scale on wide screens


# --- platform marks: one hidden <symbol> per mark, referenced by <use>; a text glyph (logos are not publishable), always beside a text label, so aria-hidden ---
ICON_NAMES = ("claude", "openai", "gemini", "antigravity")
MARK_GLYPH = {"claude": "C", "openai": "O", "gemini": "G", "antigravity": "A"}
BRANDS = (("claude", re.compile(r"claude|opus|fable|haiku|sonnet", re.I)), ("openai", re.compile(r"gpt|codex|openai", re.I)), ("gemini", re.compile(r"gemini", re.I)))  # mark <- model or group name; a name may match several (shared group)
PLATFORM_MARK = {"claude": "claude", "codex": "openai", "antigravity": "antigravity"}
PLATFORM_NAME = {"claude": "Claude", "codex": "Codex", "antigravity": "Antigravity"}
ICON_RE = re.compile(r'<svg class="ic" [^>]*><use href="#ic-(\w+)"/></svg>')  # icon()'s output; the checker strips it before it reads cell text


SIMPLE_ICONS_VER = "16.39.0"  # pinned: slugs checked against this release: claude, googlegemini exist; openai is gone since 16.0.0 (in 15.x, removed upstream: not taken from an old release); gemini, antigravity, googleantigravity never existed
SIMPLE_ICONS = {"claude": "claude", "gemini": "googlegemini"}  # mark -> Simple Icons slug; a mark without one keeps its letter (a user SVG in the icons dir still replaces it)
SIMPLE_ICONS_URL = "https://cdn.jsdelivr.net/npm/simple-icons@{ver}/icons/{slug}.svg"
MARK_TAGS = {"path", "circle", "ellipse", "rect", "line", "polyline", "polygon", "g"}  # shape elements kept from a user SVG; anything else is dropped with its subtree
_NUM = r"[-+0-9.eE%\s,]*"
MARK_ATTRS = {k: re.compile(rf"^{v}$") for k, v in {  # attribute -> allowed value: geometry only (no letters beyond path commands, no '(' outside a transform) -> no url(), script or reference
    **{k: _NUM for k in ("cx", "cy", "r", "rx", "ry", "x", "y", "width", "height", "x1", "y1", "x2", "y2", "points", "opacity", "fill-opacity")},
    "d": r"[MmLlHhVvCcSsQqTtAaZz0-9.eE,+\-\s]*", "fill-rule": "(?:nonzero|evenodd)", "clip-rule": "(?:nonzero|evenodd)",
    "transform": rf"(?:\s*(?:matrix|translate|scale|rotate|skewX|skewY)\s*\({_NUM}\)\s*,?)*\s*"}.items()}
MARK_MAX = 64 << 10  # bytes; a mark is a few KB
XLINK_HREF = "{http://www.w3.org/1999/xlink}href"
_LEN = re.compile(r"\s*[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?\s*")  # one length
MARK_IMG_ATTRS = {"x": _LEN, "y": _LEN, "width": _LEN, "height": _LEN,  # the only attributes a raster <image> keeps besides its href
                  "preserveAspectRatio": re.compile(r"\s*(?:defer\s+)?(?:none|x(?:Min|Mid|Max)Y(?:Min|Mid|Max)(?:\s+(?:meet|slice))?)\s*")}
MARK_IMG_HREF = re.compile(r"data:image/(png|jpeg|webp);base64,([A-Za-z0-9+/=\s]+)")  # the only href form: svg+xml, gif, http, relative and javascript: do not match
MARK_IMG_MAGIC = {  # declared kind -> magic of the decoded bytes
    "png": lambda b: b.startswith(b"\x89PNG\r\n\x1a\n"),
    "jpeg": lambda b: b.startswith(b"\xff\xd8\xff"),
    "webp": lambda b: b[:4] == b"RIFF" and b[8:12] == b"WEBP"}


def mark_image(el):
    """<image> of a user SVG -> <image x y width height preserveAspectRatio href="data:image/<kind>;base64,<re-encoded>"/> from the parsed values, or None (dropped).
    Rejected: an attribute beyond geometry and one href; href not a base64 png/jpeg/webp data URL; base64 that does not decode; magic not the declared kind. Size: MARK_MAX bounds the whole file (so one image's decoded bytes stay under 48 KB); no second cap here.
    Whitespace inside the base64 is allowed (wrapped exports) and gone after re-encoding."""
    hrefs = [v for k, v in el.attrib.items() if k in ("href", XLINK_HREF)]
    if len(hrefs) != 1 or set(el.attrib) - {"href", XLINK_HREF, *MARK_IMG_ATTRS}:
        return None
    m = MARK_IMG_HREF.fullmatch(hrefs[0])
    if m is None:
        return None
    kind = m.group(1)
    try:
        raw = base64.b64decode(re.sub(r"\s+", "", m.group(2)), validate=True)
    except ValueError:
        return None
    if not MARK_IMG_MAGIC[kind](raw):
        return None
    geo = ""
    for k, pat in MARK_IMG_ATTRS.items():
        if k in el.attrib:
            if pat.fullmatch(el.attrib[k]) is None:
                return None
            geo += f' {k}="{esc(" ".join(el.attrib[k].split()))}"'
    return f'<image{geo} href="data:image/{kind};base64,{base64.b64encode(raw).decode("ascii")}"/>'


def icons_dir():
    return os.path.join(_paths.state_root(), "icons")


def mark_symbol(name, text):
    """User or fetched SVG text -> <symbol id="ic-name"> of its shapes in currentColor and its validated raster <image>s (own colours), or None (not SVG, DOCTYPE / entity, no viewBox, nothing drawable left).
    Kept: MARK_TAGS with MARK_ATTRS whose value matches its pattern; <image> only through mark_image. Dropped: script, style, foreignObject, use, links, every on* handler, fill / stroke colours, namespaced attributes."""
    if len(text) > MARK_MAX or re.search(r"<!\s*(DOCTYPE|ENTITY)", text, re.I):
        return None
    try:
        root = ET.fromstring(text)
    except ET.ParseError:
        return None
    local = lambda tag: tag.rsplit("}", 1)[-1] if isinstance(tag, str) else ""
    if local(root.tag) != "svg":
        return None
    vb = (root.get("viewBox") or "").replace(",", " ").split()
    try:
        vb = [float(v) for v in vb]
    except ValueError:
        return None
    if len(vb) != 4 or vb[2] <= 0 or vb[3] <= 0:
        return None

    def walk(el):
        out = []
        for c in el:
            tag = local(c.tag)
            if tag == "image":  # raster: rebuilt by mark_image, or dropped with its element
                out.append(mark_image(c) or "")
                continue
            if tag not in MARK_TAGS:
                continue
            attrs = "".join(f' {k}="{esc(v)}"' for k, v in c.attrib.items() if k in MARK_ATTRS and MARK_ATTRS[k].match(v))
            if tag == "g":
                inner = walk(c)
                out.append(f"<g{attrs}>{inner}</g>" if inner else "")
            else:
                out.append(f"<{tag}{attrs}/>")
        return "".join(out)
    body = walk(root)
    if "<" not in body.replace("<g", "").replace("</g>", ""):
        return None
    return f'<symbol id="ic-{name}" viewBox="{" ".join(f"{v:g}" for v in vb)}"><g fill="currentColor">{body}</g></symbol>'


def letter_symbol(name):
    return (f'<symbol id="ic-{name}" viewBox="0 0 16 16"><rect x="1" y="1" width="14" height="14" rx="3" fill="none" stroke="currentColor" stroke-width="1.5"/>'
            f'<text x="8" y="12" text-anchor="middle" font-family="sans-serif" font-size="10" font-weight="700" fill="currentColor">{MARK_GLYPH[name]}</text></symbol>')


def user_mark(name, d=None):
    """-> sanitised symbol from <d or icons_dir()>/<name>.svg, or None (absent, unreadable or nothing usable)."""
    try:
        with open(os.path.join(d or icons_dir(), name + ".svg"), encoding="utf-8-sig") as f:
            return mark_symbol(name, f.read(MARK_MAX + 1))
    except (OSError, UnicodeDecodeError):
        return None


def icon_defs(d=None):
    """The page's mark symbols, currentColor, inlined (no files at view time, no network): each mark from the icons dir when it sanitises, else a letter in a rounded box."""
    return f'<svg class="icdefs" aria-hidden="true">{"".join(user_mark(n, d) or letter_symbol(n) for n in ICON_NAMES)}</svg>'


def fetch_icons(dest, get=None):
    """--fetch-icons: each SIMPLE_ICONS mark -> <dest>/<mark>.svg when the download sanitises; prints one line per mark. get(url) -> bytes (tests pass a fake; default urllib). -> count saved."""
    def default_get(url):
        with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": f"{_paths.NAME}-quota-report"}), timeout=30) as r:
            return r.read(MARK_MAX + 1)
    get = get or default_get
    os.makedirs(dest, exist_ok=True)
    saved = 0
    for name in ICON_NAMES:
        slug = SIMPLE_ICONS.get(name)
        if not slug:
            print(f"missing {name}: no Simple Icons slug, letter mark kept")
            continue
        url = SIMPLE_ICONS_URL.format(ver=SIMPLE_ICONS_VER, slug=slug)
        try:
            text = get(url).decode("utf-8")
        except Exception as e:  # HTTPError 404, no network, bad bytes: that mark keeps its letter, the others still come
            print(f"missing {name}: {url}: {e}, letter mark kept")
            continue
        if mark_symbol(name, text) is None:
            print(f"missing {name}: {url}: not a usable SVG, letter mark kept")
            continue
        path = os.path.join(dest, name + ".svg")
        with open(path, "w", encoding="utf-8") as f:
            f.write(text)
        saved += 1
        print(f"saved {path} ({url})")
    return saved


def tier_text(plan):
    """plan key (quota_lib.plan_of) -> badge text: "max5x" -> "max 5x"; other values as given."""
    m = re.fullmatch(r"([A-Za-z]+)[\s_-]*(\d+x)", plan or "")
    return f"{m.group(1).lower()} {m.group(2)}" if m else (plan or "")


def acct_tier(platform, pol, ac):
    """Badge of one quota owner: a Claude account's plan (quota_lib.plan_of); "" = no badge."""
    if platform != q.DEFAULT_PLATFORM:
        return ""
    return tier_text(q.plan_of(pol, ac))


def icon(*names, tier=""):
    """Marks; tier -> wrapped with a bottom-right badge (CSS ::after from data-tier: no text node, so cell and label text stay the name)."""
    s = "".join(f'<svg class="ic" aria-hidden="true"><use href="#ic-{n}"/></svg>' for n in names)
    return f'<span class="icw" data-tier="{esc(tier)}">{s}</span>' if tier else s


def brand_icons(name):
    """Marks of a model or group name ([] = no known brand in it)."""
    return [k for k, rx in BRANDS if rx.search(name)]


def meter_icons(platform, owner):
    """Marks of one quota owner: an account takes its platform's mark, a group (WINDOW_PLATFORMS) the brands its name holds."""
    return (brand_icons(owner) if platform in q.WINDOW_PLATFORMS else []) or [PLATFORM_MARK[platform]]


def model_icons(platform, model):
    return brand_icons(model) or [PLATFORM_MARK[platform]]


def model_label(platform, model):
    """Table cell / legend label of one model: its marks + its name."""
    return Raw(icon(*model_icons(platform, model)) + esc(model))


def svg_icons(names, x, y, size=13):
    """Marks inside a server-drawn chart: right edge at x, top at y."""
    return "".join(f'<use href="#ic-{n}" x="{x - size * (k + 1):.1f}" y="{y:.1f}" width="{size}" height="{size}"/>' for k, n in enumerate(reversed(names)))


def slot_div(slot, acct, kind, group, key, platform=q.DEFAULT_PLATFORM, pool=""):
    """Empty chart slot of one pool; the page script renders it from that pool's qdata block (data-pool; "*all" = the All tab's own stacks) when its tab is first shown (kind: line | hourly | tod | spend),
    stamps data-n / data-trend, and (uPlot kinds) data-stamp = what it drew; quota_report_check re-derives the chart from these."""
    return f'<figure class="slot" data-slot="{slot}" data-acct="{esc(acct)}" data-kind="{kind}" data-g="{group}" data-key="{esc(key)}" data-platform="{platform}" data-pool="{esc(pool)}" data-scope="{"acct" if acct else "pooled"}" data-place="{"col" if acct else "full"}"></figure>'


def plotted(n):
    """n = intervals with du >= 1 (a finite $/% exists). 0 -> the chart is replaced by its reason line."""
    return n >= 1


def trended(n):
    """n = trend input size (run length / unflagged hours). Below TREND_MIN_PTS no trend line."""
    return n >= TREND_MIN_PTS


def window_segments(pts):
    """[(t, v, reset, acct)] -> list of runs sharing one quota window of one account (q.same_window + acct)."""
    segs = []
    for p in pts:
        if segs and p[3] == segs[-1][-1][3] and q.same_window(p[2], segs[-1][-1][2]):
            segs[-1].append(p)
        else:
            segs.append([p])
    return segs


def line_data(rows, key, suspects=()):
    """Quota-% series for the page script. Per account: windows (q.same_window runs) of change points [t, v] (a vertex where the value changes + each window's last sample: the step line's exact geometry, ~30x fewer points than the log).
    used7 only: the same for Fable's share (fable7) and Fable's cap. suspects: [(t0, t1, kind, info, acct)] (sus_line) -> flags [t1, value at the nearest own sample, kind, acct, tip, t0]; bisect on each account's sorted times (O(flags log rows))."""
    rkey = dict(q.QUOTAS.values())[key]

    def windows(vk, ac):
        segs = window_segments([(r["t"], r[vk], r.get(rkey), ac) for r in rows if r.get("acct") == ac and r.get(vk) is not None])
        return [[[p[0], p[1]] for i, p in enumerate(seg) if i == 0 or i == len(seg) - 1 or p[1] != seg[i - 1][1]] for seg in segs]
    accts = accounts(rows)
    ser = [{"a": ac, "cls": f"s{i + 1}", "win": windows(key, ac)} for i, ac in enumerate(accts)]
    fab = [{"a": ac, "win": w} for ac in accts if key == "used7" for w in [windows("fable7", ac)] if w]
    caps = ([[WEEKLY_CAP_PCT, t("cap", v=WEEKLY_CAP_PCT)]] if key == "used7" and WEEKLY_CAP_PCT is not None else []) + ([[FABLE_CAP_PCT, t("fable_cap", v=FABLE_CAP_PCT)]] if fab else [])
    own = {}
    for r in sorted(rows, key=lambda r: r["t"]):
        if r.get("acct") is not None and r.get(key) is not None:
            own.setdefault(r["acct"], []).append((r["t"], r[key]))
    flags = []
    for a0, a1, kd, info, ac in suspects:
        pts = own.get(ac)
        if pts:
            i = bisect.bisect_left(pts, (a1,))
            near = min(pts[max(0, i - 1):i + 1], key=lambda p: abs(p[0] - a1))
            flags.append([a1, near[1], kd, ac, t("flag_tip_k", kind=flag_name(kd), why=flag_why(info)), a0])
    return {"ser": ser, "fable": fab, "caps": caps, "flags": flags}


def spend_data(hours, fams):
    """hours {hour start: {fam: value or None (no usable weight)}} -> [[h, [value per fam]]] for the stacked bars (an hour holding a None is not drawn; its tooltip says why)."""
    return [[h, [None if hours[h].get(f, 0) is None else round(hours[h].get(f, 0), 4) for f in fams]] for h in sorted(hours)]


def dot_whisker(items, label, unit):
    """items: [(name, cls, w, lo, hi)] -> horizontal dot + 10-90 % band."""
    rh = 34
    h = PAD_T + rh * len(items) + PAD_B
    fin = [v for *_, w, lo, hi in items for v in (w, hi) if v != float("inf")]  # an inverted band can be unbounded (p10 <= 0): clipped at the frame
    xmax = nice_max(max(fin) * 1.1)
    xmin = min(0, min(lo for *_, lo, _ in items))
    L = 110
    sx = lambda v: L + (min(v, xmax) - xmin) / (xmax - xmin) * (W - L - PAD_R)
    out = []
    for i in range(5):
        v = xmin + (xmax - xmin) * i / 4
        out.append(f'<line class="grid" x1="{sx(v):.1f}" x2="{sx(v):.1f}" y1="{PAD_T}" y2="{h - PAD_B}"/><text class="ax" x="{sx(v):.1f}" y="{h - PAD_B + 16}" text-anchor="middle">{v:.3g}</text>')
    for k, (name, cls, w, lo, hi) in enumerate(items):
        y = PAD_T + rh * k + rh / 2
        ics = brand_icons(name)  # token-type rows name no brand: no mark
        out.append(svg_icons(ics, L - 8, y - 7) + f'<text class="lb" x="{L - 8 - 16 * len(ics)}" y="{y + 4}" text-anchor="end">{esc(name)}</text>'
                   f'<line class="band {cls}" x1="{sx(lo):.1f}" x2="{sx(hi):.1f}" y1="{y}" y2="{y}"/>'
                   f'<circle class="pt {cls}" cx="{sx(w):.1f}" cy="{y}" r="5"/>'
                   f'<text class="val" x="{sx(hi) + 8:.1f}" y="{y + 4}">{w:.3g}</text>'
                   f'<rect class="hit" x="{L}" y="{y - rh / 2}" width="{W - L - PAD_R}" height="{rh}" data-tip="{esc(t("dw_tip", name=name, w=w, unit=unit, lo=lo, hi=hi))}"/>')
    return svg("".join(out), label, h=h)


def tod_data(ser, tzs, day_tz, suspects=frozenset()):
    """Hourly $/% folded onto the time of day, for the page script (ser: (t0, $, du) per clock hour; plotted where du >= 1; trend over all unflagged hours, smoothed as %/$ and inverted).
    Not range-filtered: the circular trend is a whole-period fit. Trend precomputed per page time zone (tzs {key: tzinfo}): the fold moves with the zone.
    Colour = sample's date in day_tz (local), same in every zone (colour follows the entity). -> {pts [[t0, $, du]], ndays, ntr, trend {tz key: [grid, fit, lo, hi] or None}, older}."""
    trend_in = [(t0, s, du) for t0, s, du in ser if t0 not in suspects]
    tr = {}
    for k, tz in tzs.items():  # x = interval centre HH:30 in tz
        tt = tod_trend([(datetime.fromtimestamp(t0, tz).hour + 0.5, s, du / s) for t0, s, du in trend_in])
        tr[k] = [jnums(tt[0]), *map(jnums, invert_band(*tt[1:]))] if tt else None
    ndays = len({datetime.fromtimestamp(t0, day_tz).date() for t0, *_ in trend_in})
    days = sorted({datetime.fromtimestamp(t0, day_tz).date() for t0, s, du in ser if du >= 1}, reverse=True)  # newest day = slot 1; past TOD_DAYS -> "older"
    day = {d: i for i, d in enumerate(days)}
    pts = [pt_row(t0, s, du) + [day[datetime.fromtimestamp(t0, day_tz).date()] if du >= 1 else -1] for t0, s, du in ser]
    return {"pts": pts, "days": [f"{d:%m-%d}" for d in days], "ndays": ndays, "ntr": len(trend_in), "n_all": len(ser), "trend": tr}


TREND_GRID = 60  # evaluation points per segment: enough for a smooth 720 px path


TOD_SPAN_H = TREND_SPAN_S / 3600  # same +-3 h kernel as Over time, so the two views smooth alike
TOD_GRID = 97  # 0..24 h every 15 min; grid[0] and grid[-1] are the same instant -> the closed wrap is checkable


def tod_trend(pts):
    """pts [(hour float, s, r)] -> (grid, fit, lo, hi) of circular LOWESS over 24 h, or None with < 3 points."""
    if len(pts) < TREND_MIN_PTS:
        return None
    grid = [24 * i / (TOD_GRID - 1) for i in range(TOD_GRID)]
    return (grid, *boot_band([p[0] for p in pts], [p[2] for p in pts], [p[1] for p in pts], grid, span=TOD_SPAN_H, period=24))


# Display is $/% (other-client use then reads as a drop). Fits stay %/$ (du is the noisy integer, linear in spend) and are inverted for display.
# Trends: smooth %/$ = du/s and invert the curve. du/s is linear in the rounding noise (mean ~0), so its local mean is unbiased and the inverse consistent;
# smoothing s/du directly is Jensen-inflated at small du and must drop du = 0 hours, which biases it upward again.
def inv(w, lo, hi):
    """%/$ fit (w, p10, p90) -> $/% (1/w, 1/p90, 1/p10); a non-positive bound -> inf (unbounded)."""
    f = lambda v: 1 / v if v > 0 else float("inf")
    return f(w), f(hi), f(lo)


def invert_band(fit, lo, hi):
    """Smoothed %/$ (fit, lo, hi) lists -> $/% lists; fit <= 0 -> None (gap), bounds via inv."""
    r = lambda v: None if v is None else 1 / v if v > 0 else float("inf")
    return [None if f is None or f <= 0 else 1 / f for f in fit], [r(h) for h in hi], [r(l) for l in lo]


def ratio_band(s, du):
    """Per-interval $/% for du >= 1 -> (s/du, s/(du+1), s/(du-1) or inf at du = 1): the +-1 integer rounding of du."""
    return s / du, s / (du + 1), (s / (du - 1) if du > 1 else float("inf"))


def jnums(vs):
    """Curve values for qdata: 4 dp (sub-pixel at any chart height); inf (unbounded band end) -> None, as JSON has no inf; None stays (no support)."""
    return [None if v is None or v == float("inf") else round(v, 4) for v in vs]


def pt_row(t0, s, du):
    """Hourly point for the page script: [t0, $, du, $/%, lo, hi]; $/% and its rounding band (ratio_band) only where du >= 1, hi None = unbounded (JSON has no inf)."""
    if du < 1:
        return [t0, round(s, 4), du, None, None, None]
    r, lo, hi = ratio_band(s, du)
    return [t0, round(s, 4), du, round(r, 4), round(lo, 4), None if hi == float("inf") else round(hi, 4)]


def fmt_inf(v):
    return "∞" if v == float("inf") else f"{v:.2f}"


def trend_runs(ser, segs_of):
    """ser (t0, s, du) -> runs of consecutive points per segment (segs_of splits at account switches; a gap > TREND_SPAN_S breaks a run)."""
    runs = []
    for seg in segs_of(ser):
        if not seg:  # every point flagged: nothing to fit (was an IndexError)
            continue
        cur = [seg[0]]
        for p in seg[1:]:
            if p[0] - cur[-1][0] > TREND_SPAN_S:
                runs.append(cur)
                cur = [p]
            else:
                cur.append(p)
        runs.append(cur)
    return runs


def trend_fit(run, window):
    """run -> (grid x-times, fit, lo, hi) in $/%: kernel sums of spend / du (quota_numeric.ratio_band); no value where the kernel holds < RATIO_MIN_DPCT of du."""
    tc = [p[0] + window / 2 for p in run]
    grid = [tc[0] + (tc[-1] - tc[0]) * i / (TREND_GRID - 1) for i in range(TREND_GRID)]
    return (grid, *kernel_ratio_band(tc, [p[1] for p in run], [p[2] for p in run], grid))


def hourly_data(ser, window, suspects=None):
    """Hourly $/% on a continuous time axis, for the page script (time grows to the right). ser: (t0, $, du) per clock hour; each point sits at its interval's midpoint.
    suspects: {t0: flag kind} (q.flag) -> drawn as a flag shape; flagged hours stay out of the trend. Trend runs (trend_runs; a gap > TREND_SPAN_S breaks one) are evaluated here over the whole period (quota_numeric.ratio_band);
    the page clips them to the selected range, which is exact because the kernel is local (+-TREND_SPAN_S). -> {pts [pt_row + kind], runs [[n points, grid, fit, lo, hi]], window}."""
    suspects = suspects or {}
    trend_in = [p for p in ser if p[0] not in suspects]
    runs = [[len(run), *map(jnums, trend_fit(run, window))] if trended(len(run)) else [len(run), [run[0][0] + window / 2, run[-1][0] + window / 2], None, None, None] for run in trend_runs(trend_in, one_run)]
    return {"pts": [pt_row(t0, s, du) + [suspects.get(t0, "")] for t0, s, du in ser], "runs": runs, "window": window}


def hbar(items, label, fmt, icons_of=lambda name: ["claude"], w=W, L=300, R=60, attrs_of=None):
    """items: [(name, value, cls, tip[, label[, icons]])] sorted desc; label defaults to fmt applied to value. icons_of(name) -> the row's marks (default: the session rows, all claude transcripts)."""
    rh = 24
    h = PAD_T + rh * len(items) + PAD_B
    xmax = nice_max(max(it[1] for it in items))
    out = []
    for i in range(5):
        x = L + (w - L - R) * i / 4
        out.append(f'<line class="grid" x1="{x:.1f}" x2="{x:.1f}" y1="{PAD_T}" y2="{h - PAD_B}"/><text class="ax" x="{x:.1f}" y="{h - PAD_B + 16}" text-anchor="middle">{fmt.format(xmax * i / 4)}</text>')
    for k, it in enumerate(items):
        name, v, cls, tip = it[:4]
        lab = it[4] if len(it) > 4 else fmt.format(v)
        y = PAD_T + rh * k
        bw = v / xmax * (w - L - R)
        short = name if len(name) <= 46 else name[:45] + "…"
        ics = it[5] if len(it) > 5 else icons_of(name)
        extra = (" " + attrs_of(k, it)) if attrs_of else ""
        out.append(svg_icons(ics, L - 8, y + rh / 2 - 7) + f'<text class="lb" x="{L - 8 - 16 * len(ics)}" y="{y + rh / 2 + 4}" text-anchor="end">{esc(short)}</text>'
                   f'<rect class="{cls}" x="{L}" y="{y + 4}" width="{max(bw, 1):.1f}" height="{rh - 8}" rx="2"/>'
                   f'<text class="val" x="{L + bw + 6:.1f}" y="{y + rh / 2 + 4}">{lab}</text>'
                   f'<rect class="hit" x="0" y="{y}" width="{w}" height="{rh}" data-tip="{esc(tip)}"{extra}/>')
    return svg("".join(out), label, w=w, h=h)


class Raw(str):
    """Pre-built HTML cell or header: table() leaves it unescaped."""


def table(head, rows, cls="", growing=None, lead=""):
    """growing=None: bounded row set (models, accounts, windows, kinds), shown in place. growing=<summary key> (e.g. "tbl"): row count grows with time or use, folded by table_block; the key formats n=len(rows). lead: HTML before the table, in the same block (the list's caption)."""
    cell_html = lambda c: str(c) if isinstance(c, Raw) else esc(str(c))
    th = "".join(f"<th>{cell_html(h)}</th>" for h in head)
    tr = "".join("<tr>" + "".join(f"<td>{cell_html(c)}</td>" for c in r) + "</tr>" for r in rows)
    return table_block(f'<table class="{cls}" data-class="{BOUNDED if growing is None else GROWING}"><thead><tr>{th}</tr></thead><tbody>{tr}</tbody></table>', len(rows), growing, lead)


def table_block(markup, n, growing=None, lead=""):
    """THE folding rule; every table goes through it (table, conv_table). Bounded -> lead + markup in place; growing -> closed details "growing" with summary t(growing, n=n), so the row count is always shown. markup = one <table> carrying its data-class."""
    return lead + markup if growing is None else details(t(growing, n=n), lead + markup, GROWING)


def details(summary, inner, cls):
    """Collapsible block of class cls (DETAIL_OPEN: default open state; the toggle stays). data-class = the checker's anchor. Charts inside a closed block are not measured: no chart in a "growing" or "reference" block."""
    if cls not in DETAIL_OPEN:
        raise ValueError(f"details class {cls!r} not in DETAIL_OPEN")
    return f'<details data-class="{cls}"{" open" if DETAIL_OPEN[cls] else ""}><summary>{esc(summary)}</summary>{inner}</details>'


def pooled(name, inner):
    """Block that combines both accounts (pooled / all-account data): full width, never inside a column grid (quota_report_check layout rule)."""
    return f'<div class="full" data-block="{name}" data-scope="pooled" data-place="full">{inner}</div>'


def bars_block(pool="", platform=q.DEFAULT_PLATFORM, hues=()):
    """Per-model quota estimate bars of one pool (full width): 5 h and 7 d as two charts side by side on one category order (the model table's), hue = model; the page script draws them from the pool's qdata models."""
    return (pooled("model-bars", '<div class="mbars">'
            + f'<div class="mbar"><h3>{t("mb_5h")}</h3><div class="mbox" data-win="5h" data-pool="{esc(pool)}"></div></div>'
            + f'<div class="mbar"><h3>{t("mb_7d")}</h3><div class="mbox" data-win="7d" data-pool="{esc(pool)}"></div></div>'
            + f'<p class="muted cap">{t("mb_cap")}</p></div>' + legend(platform, hues)))


def legend(platform, hues):
    return '<div class="legend">' + "".join(f'<span><i style="background:var({c})"></i>{model_label(platform, f)}</span>' for f, c in hues) + "</div>"


def session_label(m):
    name = " ".join((m["title"] or m["prompt"] or m["id"]).split())
    return f"{name[:40]} · {m['project'].split('-')[-1][:18]}"


def one_run(pts):
    return [pts]  # each account's series is one trend run (gaps > span still break it)


def page_tzs(tz_local):
    """Page time zones {key: tzinfo}: one toggle drives every time axis, tooltip and the time-of-day fold. Keys = TZ_KEYS; the page script maps them to Intl zones (local = the browser's)."""
    return {"local": tz_local, "utc": timezone.utc, "pt": q.PACIFIC}


def chart_data(accts, sers, sus_hr, tzs, tz_local):
    """Per-account hourly series -> qdata "hourly" and "tod" ({quota: {acct: data}}); every account gets every slot (SLOT_IDS), an empty series renders its reason."""
    hourly = {nm: {ac: hourly_data(sers.get((nm, ac), []), 3600, sus_hr.get((nm, ac), {})) for ac in accts} for nm in ("5h", "7d")}
    tod = {nm: {ac: tod_data(sers.get((nm, ac), []), tzs, tz_local, frozenset(sus_hr.get((nm, ac), {}))) for ac in accts} for nm in ("5h", "7d")}
    return hourly, tod


# --- quota estimate (quota_pool.estimate): amount x fitted weight; the weights are exactly the rows the fit table shows; here only its words ---
def rule_txt(rule):
    """quota_pool.usable's broken rule -> its words."""
    return t("qm_rule_zero") if rule == "zero" else t("qm_rule_wide", band=EST_BAND_MAX)


def why_txt(why):
    """quota_pool.resolve reasons -> one tooltip text, in order."""
    def one(key, *v):
        if key in ("own_band", "band"):
            return t("qm_why_band", lo=v[0], hi=v[1], why=rule_txt(v[2]))
        if key == "derived_band":
            return t("qm_why_derived_band", lo=v[0], hi=v[1], why=rule_txt(v[2]))
        if key == "free_band":
            return t("qm_why_band", lo=v[0], hi=v[1], why=rule_txt(v[2])) + t("sep") + t("qm_why_free")
        return t({"nofit": "qm_why_nofit", "no5h": "qm_why_no5h", "noratio": "qm_why_noratio", "unp": "qm_why_unp", "free": "qm_why_free"}[key])
    return t("sep").join(one(*w) for w in why)


def scope_label(ctx, basis, ac):
    """Tooltip label of the weight a term used."""
    if basis == "own":
        return t("qm_basis_own", a=ac)
    if basis == "pooled":
        return t("qm_basis_pooled")
    if basis == "fallback":
        return t("qm_basis_fallback", a=ac)
    if basis == "derived":
        return t("qm_basis_derived", r=ctx["ratio"][0])
    if basis == "free":
        return t("qm_basis_free")
    return t("qm_basis_none")


def term_line(ctx, win, detail):
    """One quota_pool.estimate detail -> its tooltip line."""
    ac, m, amt, row, basis, why, v = detail
    head = f"{win} {m} · {scope_label(ctx, basis, ac)}"
    if row is None:
        return f"{head}: {why_txt(why)}"
    w, lo, hi = row
    return f"{head}: " + (t("qm_term_free", w=w, lo=lo, hi=hi, mt=amt, v=v) if basis == "free" else t("qm_term", w=w, lo=lo, hi=hi, usd=amt, v=v))


def group_est(ctx, win, terms):
    """[(owner, model, amount)] -> (estimate % or None, tooltip lines, sorted weight bases): quota_pool.estimate in words."""
    v, details, bases = qp.estimate(ctx, win, terms)
    return v, [term_line(ctx, win, d) for d in details], bases


def pct_txt(v):
    """estimate % -> display text; None -> dash."""
    if v is None:
        return t("qm_none")
    return t("qm_small") if v < EST_FLOOR else f"{v:.2f} %"


def sub_terms(d, acct=None, fam=None):
    """{(acct, fam): amount} -> [(acct, fam, amount)], optionally restricted to one account and/or one model."""
    return [(ac, f, c) for (ac, f), c in d.items() if (acct is None or ac == acct) and (fam is None or f == fam)]


def dual(ctx, terms, usd_txt, label=None):
    """Spend figure as two spans: the $ text ($ mode) and the 5h / 7d estimate (quota-estimate mode, default). data-spend and data-basis = the inputs and the weight bases quota_report_check re-derives from."""
    tips, basis, segs = [], [], []
    owners = list(dict.fromkeys(ac for ac, _, _ in terms))
    for ac in owners:  # one segment per account: each account has its own quota, so a % is never summed across accounts
        texts = []
        for win in ("5h", "7d"):
            v, lines, _ = group_est(ctx, win, [x for x in terms if x[0] == ac])
            texts.append(f"{win} {pct_txt(v)}")
            tips += lines
        segs.append((t("acct_seg", a=ac) if len(owners) > 1 else "") + " · ".join(texts))
    for win in ("5h", "7d"):
        basis.append(f"{win}={','.join(sorted({b for ac in owners for b in group_est(ctx, win, [x for x in terms if x[0] == ac])[2]}))}")
    spend = json.dumps([[ac, f, round(usd, 6)] for ac, f, usd in terms])
    est = (f"{label} " if label else "") + t("seg_sep").join(segs)
    return Raw(f'<span class="q-usd">{usd_txt}</span>'
               f'<span class="q-est" data-spend="{esc(spend)}" data-basis="{esc(";".join(basis))}" data-tip="{esc(" · ".join(tips))}">{est}</span>')


def cell(ctx, terms, usd_txt, label=None):
    """Spend cell: dual when there is spend to estimate, else the plain text."""
    return dual(ctx, terms, usd_txt, label) if terms else usd_txt


def est_bar(ctx, terms, lab, cls):
    """hbar item for the estimate view: (name, 5h value or 0, class, tip, label); the label is a dash when no usable weight."""
    e5, lines, _ = group_est(ctx, "5h", terms)
    e7, _, _ = group_est(ctx, "7d", terms)
    return (lab, e5 or 0.0, cls, t("sess_est_tip", lab=lab, p5=pct_txt(e5), p7=pct_txt(e7)) + " · " + " · ".join(lines), pct_txt(e5))


def weights_head(ctx, ivs5, ivs7):
    """Header above the estimate tables: every weight the estimates use (pooled, then per-account rows) and the window of the fit intervals."""
    def item(fam, row):
        return t("qm_item", fam=fam, w=row[0], lo=row[1], hi=row[2], mark=t("qm_not_used") if usable(row) else "")
    parts = []
    for win in ("5h", "7d"):
        pool, per = ctx[win]
        if pool:
            parts.append(t("qm_pool", win=win, items=t("lsep").join(item(f, r) for f, r in pool.items())))
        for ac, rows in per.items():
            parts.append(t("qm_acct", a=ac, win=win, items=t("lsep").join(item(f, r) for f, r in rows.items())))
    wins = [t("qm_win", win=win, n=len(ivs), t0=f"{datetime.fromtimestamp(ivs[0][0]):%m-%d %H:%M}", t1=f"{datetime.fromtimestamp(ivs[-1][1]):%m-%d %H:%M}") if ivs else t("qm_win_none", win=win)
            for win, ivs in (("5h", ivs5), ("7d", ivs7))]
    r = ctx["ratio"]
    ratio = t("qm_ratio", m=ctx["ref"] or "–", r=r[0], lo=r[1], hi=r[2]) if r else t("qm_ratio_none", m=ctx["ref"] or "–")
    return t("qm_head", weights=t("sep").join(parts) or t("qm_none"), ratio=ratio, windows=t("sep").join(wins), band=EST_BAND_MAX)


# --- Fable 7 d: Fable's share of used7 from the model-scoped fields (row fable7); direct fit + remainder fit on the same intervals ---
def fable_mult(res_d, res_r):
    """Fable %/$ ÷ Opus %/$ (7 d, same intervals) -> (M, lo, hi), band lo_F/hi_O .. hi_F/lo_O (the rule of quota_pool.ratio_of). None unless both rows are usable."""
    a, b = qp.displayed(res_d).get(q.FABLE), qp.displayed(res_r).get("opus")
    if a is None or b is None or usable(a) or usable(b):
        return None
    return a[0] / b[0], a[1] / b[2], a[2] / b[1]


def fable_head(res_d, res_r, n, n7):
    """Page header line: Fable multiplier with band, and the API price ratio Fable ÷ Opus (PRICE). Below MIN_ACCT_INTERVALS the value is marked insufficient."""
    price = {k: q.PRICE[q.FABLE][i] / q.PRICE["opus"][i] for i, k in enumerate(("pi", "po", "pcr"))}
    m = fable_mult(res_d, res_r)
    if m is None:
        return t("fable_head_none", why=t("fable_none", n7=n7) if not n else t("fable_why_nofit", band=EST_BAND_MAX), **price)
    insuf = t("fable_insuf", n=n, min=MIN_ACCT_INTERVALS) if n < MIN_ACCT_INTERVALS else ""
    return t("fable_head", m=m[0], lo=m[1], hi=m[2], **price) + insuf


def fable_block(res_d, res_r, direct, n7):
    """sec-fit block: direct Fable fit and remainder rows as dot-whiskers ($/%, as the other fits); interval count and insufficiency marker in data-n / data-min."""
    n = len(direct)
    if not n:
        return f'<h3>{t("h_fable")}</h3><p class="muted fable-cap" data-n="0" data-min="{MIN_ACCT_INTERVALS}">{t("fable_none", n7=n7)}</p>'
    insuf = t("fable_insuf", n=n, min=MIN_ACCT_INTERVALS) if n < MIN_ACCT_INTERVALS else ""
    cap = (f'<p class="muted fable-cap" data-n="{n}" data-min="{MIN_ACCT_INTERVALS}">'
           + t("fable_cap_txt", n=n, n7=n7, t0=f"{datetime.fromtimestamp(direct[0][0]):%m-%d %H:%M}", t1=f"{datetime.fromtimestamp(direct[-1][1]):%m-%d %H:%M}") + insuf + "</p>")
    items = [(t("fable_dot"), "f-fable", *inv(*res_d[q.FABLE]))] if q.FABLE in res_d else []
    items += [(t("rem_dot", fam=f), f"f-{f}", *inv(*res_r[f])) for f in FAM_ORDER if f in res_r]
    body = dot_whisker(items, t("aria_fable"), "$/%") if items else f"<p class=muted>{t('fable_why_nofit', band=EST_BAND_MAX)}</p>"
    return f'<h3>{t("h_fable")}</h3>{cap}{body}'


def tok_block(rows, recs, fam, fit5, window5, ivs=None, unit=None, platform=q.DEFAULT_PLATFORM):
    """Token-type fit of one model (5h): same regression, columns = the model's MTok per token type; price-ratio prediction = the model's pooled 5h %/$ x each type's list price
    (a band containing it gives no evidence of a different quota weight). Another platform passes its own intervals (ivs) and unit prices (unit; {} = no prediction). One <div class="tokm" data-fam> per model; the model switch (tokpick) shows one or all."""
    if ivs is None:
        ivs = q.intervals(rows, q.token_buckets(recs, fam), "5h", window5)
    tfit, trms, tn, tcond = q.fit(ivs, min_dollars=0.05, with_cond=True)  # min 0.05 MTok per column
    identified = bool(tfit) and tcond is not None and tcond < COND_MAX and all(lo > 0 for _, lo, _ in tfit.values())
    if unit is None:
        pi, po, pcr = q.PRICE[fam]
        unit = {"input": pi, "output": po, "cache_read": pcr, "cache_write_5m": pi * q.CACHE_WRITE_5M_MULT, "cache_write_1h": pi * q.CACHE_WRITE_1H_MULT}
    w5 = fit5.get(fam, (None,))[0]
    pred = {k: w5 * unit[k] for k in tfit} if w5 and all(k in unit for k in tfit) else {}
    tok_rows = [[k, f"{w:.3f}", f"{lo:.3f}", f"{hi:.3f}"] + ([f"{pred[k]:.3f}", t("yes") if lo <= pred[k] <= hi else t("no")] if pred else ["", ""]) for k, (w, lo, hi) in tfit.items()]
    share = collections.defaultdict(float)
    for _, f, _, tok, _, _ in recs:
        if f == fam:
            for k, v in zip(q.TOKEN_TYPES, tok):
                share[k] += v
    tot = sum(share.values()) or 1
    off = [k for k, (_, lo, hi) in tfit.items() if pred and not lo <= pred[k] <= hi]
    verdict = (t("tok_ok", c=COND_MAX, rest=t("tok_off", ks=", ".join(off)) if off else t("tok_in")) if identified else
               t("tok_bad", c=f"{tcond:.0f}" if tcond else "n/a", cm=COND_MAX, ks=", ".join(k for k, (_, lo, _) in tfit.items() if lo <= 0) or t("tok_none")))
    return (f'<div class="tokm" data-fam="{fam}" data-block="tok-{fam}" data-scope="pooled" data-place="full"><h3>{model_label(platform, fam)}</h3><p class="{"ok" if identified else "warn"}"><b>{"&#10003;" if identified else "&#9888;"}</b> {esc(verdict)}</p>'
            + (dot_whisker([(k, f"f-{fam}" if platform == q.DEFAULT_PLATFORM else "s1", *v) for k, v in tfit.items()], t("aria_tok", fam=fam), "%/MTok") if identified else "")
            + f'<p class="muted">{t("tok_raw")}{"" if identified else t("tok_raw_bad")}</p>' + table(T["th_tok"], tok_rows) + f"<p class=muted>{t('tok_foot', n=tn, rms=trms or 0, c=tcond or 0)}</p>"
            + f'<p class="muted">{t("tok_mix")}</p>' + table(T["th_mix"], [[k, f"{share[k] / 1e6:.1f}", f"{share[k] / tot:.1%}"] for k in q.TOKEN_TYPES]) + "</div>")


def projection(f):
    """Chart projection of one forecast row -> [t_end, %_end] or None: out -> (run-out, 100); lasts / idle -> (reset, % at reset); full / short / no reset -> none. Same numbers as the row."""
    if f["status"] == "out":
        return [f["out"], 100.0]
    if f["status"] in ("lasts", "idle") and f["reset"] is not None:
        return [f["reset"], f["at_reset"]]
    return None


def fc_rows(fcs):
    """qdata "fc": one row per forecast row: acct, quota, st, last sample t / u, base t0, reset, out, the chart projection end et / eu (projection(); None = no line) and rt (rate text as in the table)."""
    out = []
    for f in fcs:
        p = projection(f)
        out.append({"acct": f["acct"], "quota": f["quota"], "st": f["status"], "t": f["t"], "u": f["used"], "t0": f["t0"], "reset": f["reset"], "out": f["out"],
                    "et": p[0] if p else None, "eu": p[1] if p else None,
                    "rt": t("fc_rate", r=f["rate"], h=(f["t"] - f["t0"]) / 3600) if f["rate"] is not None else ""})
    return out


def time_tag(v):
    """<time data-t>: the page script writes the time in the page zone; "–" for no time."""
    return f'<time data-t="{v:.0f}">{datetime.fromtimestamp(v):%m-%d %H:%M}</time>' if v else "–"


def meter_state(f, now_t):
    """State of one forecast row at generation: unstarted (0 %, no reset time: the window has not begun) | expired (its reset has passed and no reading came since) | the row's own status."""
    if f["reset"] is None and f["used"] == 0:
        return "unstarted"
    return "expired" if f["reset"] is not None and f["reset"] <= now_t else f["status"]


def fc_verdict(f, now_t):
    """Verdict text of one forecast row: the forecast table and the quota tiles."""
    dur = lambda s: f"{s / 3600:.1f} h"
    return {"unstarted": lambda: t("fc_unstarted"), "expired": lambda: t("fc_expired"),"full": lambda: t("fc_full"), "short": lambda: t("fc_short", m=MIN_RATE_SPAN_S // 60), "idle": lambda: t("fc_idle"),
            "out": lambda: t("fc_out", d=dur(f["reset"] - f["out"])) if f["reset"] else t("fc_out_nr"), "lasts": lambda: t("fc_lasts", p=f["at_reset"])}[meter_state(f, now_t)]()


def forecast_html(fcs, multi, rates, now_t=0, platform=q.DEFAULT_PLATFORM):
    """Forecast table of one platform. Each row carries the inputs and results as data-* (quota_report_check re-derives them from the log); times are <time data-t> so the page time zone applies."""
    tm = time_tag
    rows = []
    for f in fcs:
        st = f["status"]
        verdict = fc_verdict(f, now_t)
        cls = "warn" if st in ("out", "full") else ""
        attrs = " ".join(f'data-{k}="{"" if f[k] is None else (round(f[k], 4) if isinstance(f[k], float) else f[k])}"' for k in ("acct", "quota", "used", "t", "reset", "t0", "u0", "rate", "out", "at_reset"))
        rate = t("fc_rate", r=f["rate"], h=(f["t"] - f["t0"]) / 3600) if f["rate"] is not None else "–"
        rows.append(f'<tr class="fc {cls}" data-status="{st}" data-platform="{platform}" {attrs}>' + "".join(f"<td>{c}</td>" for c in (
            *([icon(*meter_icons(platform, f["acct"] or "")) + esc(f["acct"] or "?")] if multi else []), f["quota"], pct_used(f["used"]), rate, tm(f["out"]) if st == "out" else "–", tm(f["reset"]), verdict)) + "</tr>")
    head = "".join(f"<th>{h}</th>" for h in (T["th_fc"] if multi else T["th_fc"][1:]))
    return f'<table class="fc" data-class="{BOUNDED}"><thead><tr>{head}</tr></thead><tbody>{"".join(rows)}</tbody></table><p class="muted">{t("fc_cap" if platform in q.PLATFORMS else "fc_cap_win", r5=rates["5h"] / 3600, r7=rates["7d"] / 3600)}</p>'


# --- one page: a tab per pool + All, the same fixed section list in every tab; what a tab lacks is an explicit empty state (cannot / few), never a missing block ---
NM = {"5h": "nm5", "7d": "nm7"}
PLAT_COLS = tuple(f"--d{i}" for i in range(1, 8))  # hues of a platform's models: the page's 7 categorical slots, fixed order
PLAT_OTHER = "--mu"
FAM_COLS = {f: f"--m{i + 1}" for i, f in enumerate(FAM_ORDER)}  # Claude families keep their fixed slots (f-opus = --m1 ...)
ALL_TAB = "all"
TIER_ORDER = ("max20x", "max5x", "pro")  # Claude plan tabs by tier, desc; other plan names after them by name; unknown plans last
CAPS = {  # what a platform's source can ever produce (never a data count): kinds = main / sub-agent / delegated split, machines = remote import roots, extra = its sec-extra block, free / unpriced = the price source can mark a model free / leave it unpriced,
    # dispatch = its PM transcripts carry the dispatch tool calls the ledger rows name (dispatch_cost)
    "claude": {"kinds": True, "machines": True, "extra": "claude", "free": False, "unpriced": False, "dispatch": True},
    "codex": {"kinds": True, "machines": False, "extra": None, "free": True, "unpriced": True, "dispatch": False},
    "antigravity": {"kinds": True, "machines": False, "extra": "antigravity", "free": False, "unpriced": True, "dispatch": False},
}
SECTIONS = (  # THE section list: every tab renders every section and every item, in this order; sec-extra is left out only where no pool of the tab has CAPS extra (quota_report_check keeps its own copy)
    ("sec-meters", ("meters",)), ("sec-today", ("today", "split", "dpp")), ("sec-conv", ("conv-filter", "conv-bars", "conv")), ("sec-quota", ("quota",)),
    ("sec-hourly", ("hourly",)), ("sec-tod", ("tod",)), ("sec-stack", ("stack-mtok", "stack-usd", "stack-est")), ("sec-forecast", ("forecast",)),
    ("sec-models", ("model-bars", "model-table", "model-hours")), ("sec-owners", ("owners",)), ("sec-sess", ("sess-bars", "sess-table", "tasks")),
    ("sec-dispatch", ("dispatch",)), ("sec-fit", ("fit-dots", "fit-table", "free", "unpriced")), ("sec-tok", ("tok",)), ("sec-extra", ("extra",)), ("sec-series", ("series", "excluded")),
    ("sec-machines", ("machines",)), ("sec-methods", ("methods", "prices")))
SEC_HEAD = {"sec-meters": "h_meters", "sec-today": "h_today", "sec-conv": "h_conv", "sec-quota": "h_qsec", "sec-hourly": "h_hourly_d", "sec-tod": "h_tod", "sec-stack": "h_stack", "sec-forecast": "h_fc",
            "sec-models": "h_permodel", "sec-owners": "h_accts", "sec-sess": "h_sess", "sec-dispatch": "h_dispatch", "sec-fit": "h_fit", "sec-tok": "h_tok", "sec-extra": "h_extra", "sec-series": "h_hourly", "sec-machines": "h_machines", "sec-methods": "h_methods"}


def pct_used(v):
    """Used %: whole readings as they are (claude, codex), fractional ones (antigravity) at 2 decimals."""
    return f"{v:g}%" if float(v).is_integer() else f"{v:.2f}%"


def dur_txt(s):
    m = int(s // 60)
    return t("dur_dh", d=m // 1440, h=m % 1440 // 60) if m >= 1440 else t("dur_hm", h=m // 60, m=m % 60) if m >= 60 else t("dur_m", m=m)


def owner_label(platform, ac, multi, pol):
    """Visible name of one account or group."""
    if platform == q.DEFAULT_PLATFORM:
        return t("acct_pol", a=ac, pol=q.policy_of(pol, ac)) if multi else q.policy_of(pol, ac)
    return ac if platform in q.WINDOW_PLATFORMS else PLATFORM_NAME[platform]


def meter_tile(platform, ac, qq, f, label, now_t, tier=""):
    """One quota window of one account or group: used %, left %, time to reset, verdict, age of the reading. data-* = the numbers quota_report_check re-derives from the log."""
    head = f'<div class="mk">{icon(*meter_icons(platform, ac), tier=tier)}{esc(label)} · {t(NM[qq])}</div>'
    at = f'data-block="meter" data-platform="{platform}" data-acct="{esc(ac)}" data-quota="{qq}"'
    if f is None:
        return f'<div class="meter" {at} data-state="none">{head}<div class="mv">–</div><div class="ms">{t("mt_none")}</div></div>'
    st, live = meter_state(f, now_t), f["reset"] is not None and f["reset"] > now_t
    data = f'{at} data-state="{st}" data-used="{f["used"]:.4f}" data-left="{100 - f["used"]:.4f}" data-reset="{f["reset"] if live else ""}" data-read="{f["read_t"]}"'
    age = now_t - f["read_t"]
    read = t("mt_read", when=time_tag(f["read_t"]), age=dur_txt(age))
    if st == "expired":  # the last reading belongs to a window that is over: not shown as current
        return f'<div class="meter" {data}>{head}<div class="mv">–</div><div class="ms"><span>{t("mt_expired", when=time_tag(f["reset"]), p=pct_used(f["used"]))}</span><span>{read}</span></div></div>'
    reset = t("mt_reset", d=dur_txt(f["reset"] - now_t), when=time_tag(f["reset"])) if live else t("mt_noreset")
    warn = " warn" if st in ("out", "full") else ""
    rate = t("mt_rate", r=f["rate"]) if f["rate"] is not None and st != "unstarted" else ""
    lin = None if st in ("unstarted", "expired") else q.linear_pct(qq, f["reset"], now_t)
    tick = f'<span class="mtick" style="left:{lin:.2f}%" data-linear="{lin:.4f}" title="{esc(t("mt_tick", lin=lin, diff=f["used"] - lin))}"></span>' if lin is not None else ""
    return (f'<div class="meter" {data}>{head}<div class="mv">{pct_used(f["used"])}<small>{t("col_used")} · {t("mt_left", p=pct_used(100 - f["used"]))}</small></div>'
            f'<div class="mbarw"><i style="width:{min(100, f["used"]):.2f}%"></i>{tick}</div>'
            f'<div class="ms"><span>{reset}</span><span class="verdict{warn}">{"&#9888; " if warn else ""}{esc(fc_verdict(f, now_t))}{rate}</span><span>{read}</span></div></div>')


def meter_cards(platform, accts, fcs, pol, now_t, pool=""):
    """One card per account or group of one pool, each holding its 5 h and 7 d tiles."""
    by = {(f["acct"], f["quota"]): f for f in fcs}
    multi = len(accts) > 1
    cards = "".join(f'<div class="acc" data-block="acct-head" data-platform="{platform}" data-scope="acct" data-acct="{esc(ac)}" data-place="col" data-pool="{esc(pool)}">'
                    + "".join(meter_tile(platform, ac, qq, by.get((ac, qq)), owner_label(platform, ac, multi, pol), now_t, acct_tier(platform, pol, ac)) for qq in q.QUOTAS) + "</div>" for ac in accts)
    return f'<div class="cols" style="--n:{max(2, len(accts))}">{cards}</div>'


def col_heads(platform, accts, pol, pool=""):
    """Column headings of a pool's chart grid: mark + account or group name."""
    multi = len(accts) > 1
    return [f'<div class="colh" data-block="col-head" data-platform="{platform}" data-scope="acct" data-acct="{esc(ac)}" data-place="col" data-pool="{esc(pool)}">{icon(*meter_icons(platform, ac), tier=acct_tier(platform, pol, ac))}{esc(owner_label(platform, ac, multi, pol))}</div>' for ac in accts]


def chart_row(title, slots, cap=""):
    """One row of a chart grid: title over every column, one slot per account or group (x and y shared across the row), caption."""
    return [f'<h3 class="rowh">{title}</h3>', *slots, *([f'<p class="muted cap rowc">{cap}</p>'] if cap else [])]


# --- pools on the page ---
def pool_key(d):
    """Pool id on the page (data-pool, qdata pools, tab key): the platform, or claude:<plan key>."""
    return d["platform"] if d["platform"] != q.DEFAULT_PLATFORM else f"{q.DEFAULT_PLATFORM}:{d['plan']}"


def plan_label(plan):
    """Plan key -> tab label part: "max5x" -> "Max 5x", "pro" -> "Pro"."""
    m = re.fullmatch(r"([A-Za-z]+)[\s_-]*(\d+x)", plan or "")
    return f"{m.group(1).capitalize()} {m.group(2)}" if m else (plan or "").capitalize()


def model_hues(recs, platform):
    """[(model, css var)] of one pool's or the All tab's models: Claude families on their fixed slots (FAM_COLS) in a Claude pool; any other model (and every model in All) on PLAT_COLS in order of first appearance,
    so a new model never repaints an older one; past the hues one "other" entry (PLAT_OTHER)."""
    if platform == q.DEFAULT_PLATFORM:
        present = {r[1] for r in recs}
        return [(f, FAM_COLS[f]) for f in FAM_ORDER if f in present]
    first = {}
    for r in sorted(recs, key=lambda r: r[0]):
        first.setdefault(r[1], r[0])
    models = list(first)
    own = models[:len(PLAT_COLS)]
    return list(zip(own, PLAT_COLS)) + ([(t("sp_other"), PLAT_OTHER)] if len(models) > len(own) else [])


def hue_cls(hues, m):
    """Server-drawn chart class of one model: f-<family> (Claude slots) or d<i> (PLAT_COLS slot i)."""
    col = dict(hues).get(m, PLAT_OTHER)
    return f"f-{m}" if col.startswith("--m") else "dold" if col == PLAT_OTHER else "d" + col[3:]


def hour_stacks(recs, hues, ctx=None, hour_af=None):
    """Per-hour stacks by model -> {"mtok", "usd"[, "est"]} (spend_data rows): MTok of every response, $ of the priced ones (a free response has no $), est = quota_pool.estimate of the hour's 5 h terms per model
    (None = no usable weight: that hour is not drawn). A model past the hues stacks as "other"."""
    fams = [m for m, _ in hues]
    other = t("sp_other")
    of = lambda m: m if m in fams else other
    hours = {"mtok": collections.defaultdict(lambda: collections.defaultdict(float)), "usd": collections.defaultdict(lambda: collections.defaultdict(float))}
    for ts, m, _, tok, usd, _ in recs:
        h, f = int(ts // 3600) * 3600, of(m)
        hours["mtok"][h][f] += sum(tok) / 1e6
        if usd is not None and m not in quota_parse_codex.CODEX_FREE:
            hours["usd"][h][f] += usd
    out = {k: spend_data(v, fams) for k, v in hours.items()}
    if ctx is not None:
        est = {}
        for h, d in hour_af.items():
            by = collections.defaultdict(list)
            for (ac, m), c in d.items():
                by[of(m)].append((ac, m, c))
            est[h] = {f: qp.estimate(ctx, "5h", terms)[0] for f, terms in by.items()}
        out["est"] = spend_data(est, fams)
    return out


def model_bars_data(d):
    """Per-model estimate bars of one pool, in the model table's order (priced $ desc): {fam, usd, share, e5, e7}; e = quota_pool.estimate of the model's total terms (None = no usable weight)."""
    usd = collections.defaultdict(float)
    for r in qp.priced_recs(d["recs"]):
        usd[r[1]] += r[4]
    tot = sum(usd.values()) or 1
    order = [m["model"] for m in model_spend(d["recs"], 0) if m["model"] in usd]
    return [{"fam": m, "usd": usd[m], "share": usd[m] / tot, **{k: qp.estimate(d["ctx"], w, sub_terms(d["tot_af"], fam=m))[0] for k, w in (("e5", "5h"), ("e7", "7d"))}} for m in order if usd[m] > 0]


def pool_block(platform, rows, since, accts, fcs, hourly, tod, sus_line, hues=(), spend=None, models=(), conv=None):
    """One pool's qdata block (every platform the same keys): quota lines, forecast rows, hourly $/% and time of day, range starts, marks per owner, model hues + hourly stacks, estimate bars, conversation rows."""
    return {**series_qdata(rows, since, accts, fcs, hourly, sus_line, platform), "platform": platform, "tod": tod, "fams": [m for m, _ in hues], "cols": [c for _, c in hues],
            "spend": spend or {}, "models": list(models), "conv": conv or []}


def all_block(blocks, hues=(), spend=None):
    """The All tab's own block: hourly stacks across pools (MTok, $), range starts = the earliest of the pools', every pool's forecast rows (the range's right edge reaches every reset)."""
    first = lambda g: min((b["ranges"][g]["first"] for b in blocks), default=0)
    return {"ranges": {g: {"def": d, "first": first(g)} for g, d in DEFAULT_RANGE.items()}, "fc": [f for b in blocks for f in b["fc"]], "accts": [], "icons": {}, "platform": ALL_TAB,
            "fams": [m for m, _ in hues], "cols": [c for _, c in hues], "spend": spend or {}}


def pool_view(d, a, now_t, tzs, tz_local):
    """One pool (quota_pool.pool_of) + what the page draws from it: key, hues, chart data, conversation rows and its qdata block."""
    v = dict(d)
    p, rows, accts = d["platform"], d["rows"], d["accts"]
    v["key"] = pool_key(d)
    v["multi"] = len(accts) > 1
    v["hues"] = model_hues(d["recs"], p)
    hourly, tod = chart_data(accts, d["sers"], d["sus_hr"], tzs, tz_local)
    v["conv"] = conv_rows(v)
    since = d.get("since") or (rows[0]["t"] if rows else now_t)
    v["block"] = pool_block(p, rows, since, accts, d["fcs"], hourly, tod, d["sus_line"], v["hues"], hour_stacks(d["recs"], v["hues"], d["ctx"], d["hour_af"]), model_bars_data(d), conv_qdata(v["conv"]))
    return v


def tabs_of(views, pol):
    """Tab row: All (every pool), then one tab per pool with a reading or a record: platforms in PLATFORM_NAME order, Claude plans by tier (TIER_ORDER), other plan names after them, unknown plans last ("unknown plan n", never the account id).
    -> [{key, label, marks, tier, pools, all}]; sets each view's label and tier."""
    def unknown(v):
        plan = v.get("plan") or ""
        return plan.startswith("unknown-") and q.plan_of(pol, plan[len("unknown-"):]) is None
    live = sorted((v for v in views if v["rows"] or v["recs"]), key=lambda v: (list(PLATFORM_NAME).index(v["platform"]), unknown(v), TIER_ORDER.index(v.get("plan")) if v.get("plan") in TIER_ORDER else len(TIER_ORDER), v.get("plan") or ""))
    tabs, n = [], 0
    for v in live:
        p = v["platform"]
        if p == q.DEFAULT_PLATFORM:
            if unknown(v):
                n += 1
                v["label"], v["tier"] = t("tab_plan", p=PLATFORM_NAME[p], tier=t("tab_unknown", n=n)), ""
            else:
                v["label"], v["tier"] = t("tab_plan", p=PLATFORM_NAME[p], tier=plan_label(v["plan"])), tier_text(v["plan"])
        else:
            v["label"], v["tier"] = PLATFORM_NAME[p], ""
        tabs.append({"key": v["key"], "label": v["label"], "marks": [PLATFORM_MARK[p]], "tier": v["tier"], "pools": [v], "all": False})
    marks = list(dict.fromkeys(PLATFORM_MARK[v["platform"]] for v in live))
    return [{"key": ALL_TAB, "label": t("tab_all"), "marks": marks, "tier": "", "pools": live, "all": True}] + tabs


# --- items: content, or the item's frame with one explicit empty state ---
def empty(kind, why, n=0, k=1):
    """Empty state of one item: kind "cannot" (why = reason key: the tab can never compute it, CAPS or the All pooling rule) | "few" (why = unit key: it can, the data holds n of k needed; n may be 0)."""
    txt = t("empty_cannot", why=t(why)) if kind == "cannot" else t("empty_few", n=n, k=k, unit=t(why))
    return ("empty", kind, why, txt, n, k)


def ok(html_):
    return ("ok", html_)


def item_html(name, res):
    """One item: its content, or its frame holding one centred .empty (data-empty, data-why, data-n / data-k for few)."""
    if res[0] == "ok":
        return f'<div class="item" data-item="{name}">{res[1]}</div>'
    _, kind, why, txt, n, k = res
    nk = f' data-n="{n}" data-k="{k}"' if kind == "few" else ""
    return f'<div class="item" data-item="{name}"><div class="frame"><div class="empty" data-empty="{kind}" data-why="{why}"{nk}>{esc(txt)}</div></div></div>'


def pool_head(v):
    """Heading of one pool's block inside All."""
    return f'<h3 class="plath" data-pool="{esc(v["key"])}">{icon(PLATFORM_MARK[v["platform"]], tier=v.get("tier", ""))}{esc(v.get("label", PLATFORM_NAME[v["platform"]]))}</h3>'


def per_pool(tab, fn, pools_rule=False):
    """Item of a tab from fn(view) -> ok(html) | empty(...). A pool tab: its pool's result. All: pools_rule -> cannot (a % of one quota is never summed across pools);
    else every pool's content under its heading; no content -> the first few, else the first cannot."""
    if tab["all"] and pools_rule:
        return empty("cannot", "why_pools")
    res = [(v, fn(v)) for v in tab["pools"]]
    if not tab["all"]:
        return res[0][1]
    got = [pool_head(v) + r[1] for v, r in res if r[0] == "ok"]
    if got:
        return ok("".join(got))
    few = [r for _, r in res if r[1] == "few"]
    return (few or [r for _, r in res] or [empty("few", "u_readings", 0, 1)])[0]


def no_price(v):
    """Empty state of a $ item in a pool without a priced response, else None."""
    return None if v["priced"] else empty("cannot", "why_noprice")


# --- section items, one function each for every platform ---
def meters_item(v, env):
    if not v["accts"]:
        return empty("few", "u_readings", 0, 1)
    return ok(meter_cards(v["platform"], v["accts"], v["fcs"], env["pol"], env["now_t"], v["key"]))


def today_item(v, env):
    """Today's tile of one pool: $ (priced) and MTok, per model, each spend figure with its quota estimate (dual); data-* = the counts quota_report_check adds up."""
    mid = midnight_of(env["now_t"])
    recs = [r for r in v["recs"] if r[0] >= mid]
    if not recs:
        return empty("few", "u_records", 0, 1)
    ctx, today = v["ctx"], spend_groups(recs, lambda r: r[1])
    tn, tu, tt = (sum(g[k] for g in today.values()) for k in ("n", "usd", "tok"))
    head = (cell(ctx, sub_terms(v["today_af"]), f"${tu:.2f}") + " · ") if v["priced"] else ""  # MTok counts priced and unpriced tokens: not a sum with the $
    per_model = " &#183; ".join(cell(ctx, sub_terms(v["today_af"], fam=m), f"{esc(m)} {g['tok'] / 1e6:.2f} MTok", label=esc(m)) for m, g in sorted(today.items(), key=lambda kv: -kv[1]["tok"]))
    return ok(f'<div class="tiles"><div class="tile ptoday" data-n="{tn}" data-usd="{tu:.4f}" data-mtok="{tt / 1e6:.4f}"><div class="k">{t("tile_today") if v["priced"] else t("tile_today_tok")}</div>'
              f'<div class="v">{head}{tt / 1e6:.2f} MTok</div><div class="s">{per_model}</div></div></div>')


def group_cells(g, tot):
    """Cells of one spend group: responses, priced $ ("–" when none is priced; "free" when every response is free), unpriced MTok, MTok, token share."""
    usd = t("ps_free") if g["nf"] == g["n"] else f"{g['usd']:.2f}" if g["utok"] < g["tok"] or g["usd"] else "–"
    return [g["n"], usd, f"{g['utok'] / 1e6:.2f}", f"{g['tok'] / 1e6:.2f}", f"{g['tok'] / tot:.1%}" if tot else "–"]


def split_item(v, env):
    """Main / sub-agent / delegated of one pool: the kind table + each kind's spend with its estimate."""
    if not CAPS[v["platform"]]["kinds"]:
        return empty("cannot", "why_nokinds")
    recs, sess = v["recs"], v["sess"]
    if not recs:
        return empty("few", "u_records", 0, 1)
    tot = sum(sum(r[3]) for r in recs)
    kinds = spend_groups(recs, lambda r: kind(sess[r[2]]))
    n_s = collections.Counter(kind(sess[f]) for f in {r[2] for r in recs})
    rows = [[T["kind"][k], n_s[k], *group_cells(kinds[k], tot)] for k in qp.KINDS if k in kinds]
    est = " &#183; ".join(cell(v["ctx"], sub_terms(v["kind_af"][k]), f"{T['kind'][k]} ${kinds[k]['usd']:.2f}", label=T["kind"][k]) for k in qp.KINDS if k in kinds) if v["priced"] else ""  # no price: the table's MTok is all there is
    note = T.get("pk_" + v["platform"])
    return ok(table(T["th_pkind"], rows, "pkind") + (f'<p class="muted">{est}</p>' if est else "") + (f'<p class="muted">{note}</p>' if note else ""))


def dpp_item(v, env):
    """Headline: what 1 % of the 5 h quota buys in API-equivalent $ = 1 / the pooled 5 h weight of the pool's reference model (quota_pool.ref_model); full window = 100 x that."""
    e = no_price(v)
    if e:
        return e
    ref = v["ctx"]["ref"]
    row = v["fits"]["fit5"].get(ref)
    if row is None:
        return empty("few", "u_samples", v["fits"]["samples"]["5h"].get(ref, 0), MIN_ACCT_INTERVALS)
    dw, dlo, dhi = inv(*row)
    return ok(f'<div class="tiles"><div class="tile dpp" data-model="{esc(ref)}" data-w="{row[0]:.6f}"><div class="k">{t("tile_dpp")}</div><div class="v">${dw:.2f}</div>'
              f'<div class="s">{t("tile_dpp_sub", m=esc(ref), lo=dlo, hi=fmt_inf(dhi), full=100 * dw)}</div></div></div>')


def quota_item(v, env):
    """Used % over time, one column per owner: 5 h row, 7 d row; the pool's sample count and owners as data-* (quota_report_check reads the rows it covers)."""
    p, accts, pk = v["platform"], v["accts"], v["key"]
    if not v["rows"]:
        return empty("few", "u_readings", 0, QUOTA_MIN_PTS)
    grid = col_heads(p, accts, env["pol"], pk) + chart_row(t("row_used5"), [slot_div("quota-used5", ac, "line", "5h", "used5", p, pk) for ac in accts]) + chart_row(t("row_used7"), [slot_div("quota-used7", ac, "line", "7d", "used7", p, pk) for ac in accts])
    left = "" if not v["left"] else " " + t("t3_left", items=t("lsep").join(f"{k} {n}" for k, n in sorted(v["left"].items())))
    src = "" if p == q.DEFAULT_PLATFORM else f'<p class="muted src" data-left="{sum(v["left"].values())}">{t("src_" + p)}' + (" " + t("src_price" if v["priced"] else "src_noprice") if p in q.WINDOW_PLATFORMS else "") + f"{left}</p>"
    return ok(f'<div class="pool" data-pool="{esc(pk)}" data-platform="{p}" data-rows="{len(v["rows"])}" data-recs="{len(v["recs"])}" data-accts="{esc("|".join(accts))}" data-since="{v.get("since") or 0}">'
              + src + f'<div class="cols" style="--n:{len(accts)}">{"".join(grid)}</div></div>')


def hours_few(v):
    """few when neither window has TREND_MIN_PTS usable hours (quota_pool.pool_hours counts), else None."""
    n = max(v["hours"][qq][0] for qq in q.QUOTAS)
    return empty("few", "u_hours", n, TREND_MIN_PTS) if n < TREND_MIN_PTS else None


def hourly_item(v, env):
    e = no_price(v) or hours_few(v)
    if e:
        return e
    p, accts, pk = v["platform"], v["accts"], v["key"]
    grid = col_heads(p, accts, env["pol"], pk)
    for qq in q.QUOTAS:
        n, left = v["hours"][qq]
        grid += chart_row(t("h3_hourly5" if qq == "5h" else "h3_hourly7"), [slot_div(f"over-{qq}", ac, "hourly", qq, qq, p, pk) for ac in accts], t("ph_cap", n=n, left=left, m=MIN_DOLLARS, k=TREND_MIN_PTS))
    return ok(f'<div class="cols" style="--n:{len(accts)}">{"".join(grid)}</div><p class="muted cap">{t("cap_hourly")}</p>')


def tod_item(v, env):
    e = no_price(v) or hours_few(v)
    if e:
        return e
    p, accts, pk = v["platform"], v["accts"], v["key"]
    grid = col_heads(p, accts, env["pol"], pk)
    for qq in q.QUOTAS:
        grid += chart_row(t("h3_tod", nm=t(NM[qq])), [slot_div(f"tod-{qq}", ac, "tod", "", qq, p, pk) for ac in accts], t("cap_tod") if qq == "5h" else "")
    return ok(details(t("det_tod"), f'<div class="cols" style="--n:{len(accts)}">{"".join(grid)}</div>', "chart"))


def hues_legend(plat_of, hues):
    """Legend of a stack chart: hue + marks + name per model (plat_of: model -> its platform, for the marks)."""
    return '<div class="legend">' + "".join(f'<span><i style="background:var({c})"></i>{model_label(plat_of[f], f) if f in plat_of else esc(f)}</span>' for f, c in hues) + "</div>"


def stack_item(tab, key, env):
    """Hourly stacks by model, full width: MTok of every model, $ of priced ones, quota estimate (5 h weights; never across pools: All -> cannot). All stacks every pool's models on its own hues (D.all)."""
    if key == "est" and tab["all"]:
        return empty("cannot", "why_pools")
    pools = tab["pools"]
    if not any(v["recs"] for v in pools):
        return empty("few", "u_records", 0, 1)
    if key != "mtok" and not any(v["priced"] for v in pools):
        return empty("cannot", "why_noprice")
    pk, p, hues = (env["all_key"], ALL_TAB, env["all_hues"]) if tab["all"] else (pools[0]["key"], pools[0]["platform"], pools[0]["hues"])
    plat_of = {r[1]: v["platform"] for v in pools for r in v["recs"]}
    note = f'<p class="muted sumnote">{t("sum_note")}</p>' if key == "est" else ""
    first = min((v["block"]["ranges"]["5h"]["first"] for v in pools), default=0)  # the 5 h range starts at the first reading: earlier records are in the tables only
    early = sum(sum(r[3]) for v in pools for r in v["recs"] if int(r[0] // 3600) * 3600 < first) / 1e6 if key == "mtok" else 0
    return ok(pooled(f"stack-{key}", f'<h3 class="rowh">{t("h_sp_" + key)}</h3>' + slot_div(f"spend-{key}", "", "spend", "5h", key, p, pk) + note
                     + hues_legend(plat_of, hues) + (f'<p class="muted">{t("sp_early", when=time_tag(first), mt=early)}</p>' if early else "")))


def forecast_item(v, env):
    if not v["fcs"]:
        return empty("few", "u_readings", 0, 1)
    return ok(pooled("fc-table", forecast_html(v["fcs"], True, env["rates"], env["now_t"], v["platform"])))


def model_bars_item(v, env):
    e = no_price(v)
    if e:
        return e
    if not v["block"]["models"]:
        return empty("few", "u_records", 0, 1)
    return ok(bars_block(v["key"], v["platform"], [(m["fam"], dict(v["hues"]).get(m["fam"], PLAT_OTHER)) for m in v["block"]["models"]]))


def model_table_item(v, env):
    """Spend by model: a row per model (responses, MTok per token type, priced $, share, last 24 h / 7 d $, quota estimate of the model's spend); a free model is a row with its tokens and the label "free",
    an unpriced one a row with its responses and tokens; neither enters the $ total."""
    p, recs, ctx = v["platform"], v["recs"], v["ctx"]
    if not recs:
        return empty("few", "u_records", 0, 1)
    models = model_spend(recs, env["now_t"])
    free_m = lambda m: m["model"] in quota_parse_codex.CODEX_FREE and m["usd"] is not None
    priced, free, unpriced = [m for m in models if m["usd"] is not None and not free_m(m)], [m for m in models if free_m(m)], [m for m in models if m["usd"] is None]
    models = priced + free + unpriced
    tot = sum(m["usd"] for m in priced)
    mt = lambda m: sum(m["tok"]) / 1e6
    mtok = lambda k, m: f"{m['tok'][q.TOKEN_TYPES.index(k)] / 1e6:.2f}"
    est = lambda terms: dual(ctx, terms, "") if terms else ""
    line = lambda m: [model_label(p, m["model"]), m["n"], mtok("input", m), mtok("cache_read", m), mtok("output", m)] + (
        [f"{m['usd']:.2f}", f"{m['usd'] / tot:.1%}" if tot else "–", f"{m['d1']:.2f}", f"{m['d7']:.2f}"] if m["usd"] is not None and not free_m(m) else [t("ps_free"), "–", "–", "–"] if free_m(m) else [t("ps_unpriced"), "–", "–", "–"]) + [est(sub_terms(v["tot_af"], fam=m["model"]))]
    total = [t("ps_total"), 0] + ["–"] * 8 if not priced else [t("ps_total"), sum(m["n"] for m in priced), *(f"{sum(m['tok'][q.TOKEN_TYPES.index(k)] for m in priced) / 1e6:.2f}" for k in ("input", "cache_read", "output")), f"{tot:.2f}", "100%" if tot else "–",
             f"{sum(m['d1'] for m in priced):.2f}", f"{sum(m['d7'] for m in priced):.2f}", est(sub_terms(v["tot_af"]))]
    ts = [r[0] for r in recs]
    cap = t("ps_cap", a=f"{datetime.fromtimestamp(min(ts)):%Y-%m-%d}", b=f"{datetime.fromtimestamp(max(ts)):%Y-%m-%d %H:%M}")
    unp = (f'<p class="unpriced" data-n="{sum(m["n"] for m in unpriced)}"><b>&#9888;</b> '
           + t("ps_unp", items=t("lsep").join(t("ps_unp_item", m=esc(m["model"]), n=m["n"], mt=mt(m)) for m in unpriced)) + "</p>") if unpriced else ""
    bars = hbar([(m["model"], m["usd"], hue_cls(v["hues"], m["model"]), t("ps_tip", m=m["model"], c=m["usd"], n=m["n"])) for m in priced], t("aria_ps"), "${:.2f}", lambda name: model_icons(p, name)) if priced else \
        hbar([(m["model"], mt(m), hue_cls(v["hues"], m["model"]), t("ps_tip_tok", m=m["model"], mt=mt(m), n=m["n"])) for m in models], t("aria_ps_tok"), "{:.2f}", lambda name: model_icons(p, name))
    return ok(pooled("permodel-table", '<div class="q-usd">' + bars + "</div>" + table([*T["th_ps"], Raw(f'<span class="q-est">{t("qm_th")}</span>')], [line(m) for m in models] + [total], "pspend") + unp + f'<p class="muted">{cap}</p>'))


def model_hours_item(v, env):
    """Per hour and model: priced $ (growing table; the hour's estimate per model is the sec-stack estimate chart, so these cells carry no estimate of their own)."""
    p, fams = v["platform"], [m for m, _ in v["hues"]]
    usd = collections.defaultdict(lambda: collections.defaultdict(float))
    for r in qp.priced_recs(v["recs"]):
        usd[int(r[0] // 3600) * 3600][r[1]] += r[4]
    hours = sorted(v["hour_af"])
    if not hours:
        return empty("few", "u_hours", 0, 1)
    rows = [[f"{datetime.fromtimestamp(h):%m-%d %H}:00"] + [f"{usd[h][m]:.2f}" if usd[h].get(m) else "–" for m in fams] for h in hours]
    return ok(pooled("permodel-hourly", table([t("th_hour")] + [model_label(p, m) for m in fams], rows, growing="tbl_hour")))


def owners_item(v, env):
    """Owner table: per account or group its $ with the estimate, $ share, last used5 / used7, its own fit's $/% of the pool's reference model; a combined % has no meaning across quotas: $ only in the total."""
    p, rows, ctx, pol = v["platform"], v["rows"], v["ctx"], env["pol"]
    acct_c = collections.defaultdict(float)
    for *_, c, ac in v["recs"]:
        acct_c[ac] += c or 0.0
    owners = list(dict.fromkeys(v["accts"] + list(acct_c)))
    if not owners:
        return empty("few", "u_readings", 0, 1)
    tot = sum(acct_c.values()) or 1
    ref = ctx["ref"]
    out = []
    for ac in owners:
        lr = next((r for r in reversed(rows) if r.get("acct") == ac), {})
        f5 = v["fits"]["acct_fit5"].get(ac, {}).get(ref)
        claude = p == q.DEFAULT_PLATFORM
        used = lambda k: pct_used(lr[k]) if lr.get(k) is not None else "–"
        out.append([ac, (pol.get(ac) or {}).get("cfg", "") if claude else "", q.policy_of(pol, ac) if claude else "–", cell(ctx, sub_terms(v["tot_af"], acct=ac), f"{acct_c[ac]:.2f}"), f"{acct_c[ac] / tot:.1%}", used("used5"), used("used7"), f"{inv(*f5)[0]:.2f}" if f5 else "–"])
    out.append([t("acct_total"), "", "", cell(ctx, sub_terms(v["tot_af"]), f"{sum(acct_c.values()):.2f}"), "100%", "", "", ""])
    head = [t("th_group") if p in q.WINDOW_PLATFORMS else T["th_accts"][0], *T["th_accts"][1:3], Raw(f'<span class="q-usd">$</span><span class="q-est">{t("qm_th")}</span>'), *T["th_accts"][4:]]
    return ok(pooled("accts-table", table(head, out, "accts") + (f'<p class=muted>{t("accts_cap", state=STATE_SHOWN)}</p>' if p == q.DEFAULT_PLATFORM else "")))


def sess_bars_item(v, env):
    """Top conversations by $ ($ mode) and by 5 h estimate (estimate mode); past --top one "other" bar."""
    by_s, sess, ctx, p = v["by_s"], v["sess"], v["ctx"], v["platform"]
    if not by_s:
        return empty("few", "u_records", 0, 1)
    tot_c = sum(x[0] for x in by_s.values()) or 1
    tot_t = sum(x[1] for x in by_s.values()) or 1
    ranked = sorted(by_s.items(), key=lambda kv: (-kv[1][0], -kv[1][1], kv[0]))
    top, rest = ranked[:env["top"]], ranked[env["top"]:]
    items, ests = [], []
    for f, (c, tk) in top:
        m = sess[f]
        lab, kz = session_label(m), T["kind"][kind(m)]
        cls = {"main": "s1", "subagent": "s2", "delegated": "s3"}[kind(m)]
        items.append((lab, c, cls, t("sess_tip", kind=kz, lab=lab, c=c, pc=c / tot_c, pt=tk / tot_t)))
        ests.append(est_bar(ctx, sub_terms(v["sess_af"][f]), lab, cls))
    rest_d = collections.defaultdict(float)
    if rest:
        for sid, _ in rest:
            for key, c2 in v["sess_af"][sid].items():
                rest_d[key] += c2
        c, lab = sum(x[0] for _, x in rest), t("sess_other", n=len(rest))
        items.append((lab, c, "s4", t("sess_other_tip", c=c)))
        ests.append(est_bar(ctx, sub_terms(rest_d), lab, "s4"))
    ic = icon(PLATFORM_MARK[p])
    mk = lambda name: [PLATFORM_MARK[p]]
    leg = f'<div class="legend"><span><i class="s1"></i>{ic}{t("leg_main")}</span><span><i class="s2"></i>{ic}{t("leg_subagent")}</span><span><i class="s3"></i>{ic}{t("leg_delegated")}</span><span><i class="s4"></i>{ic}{t("leg_other_sess")}</span></div>'
    usd_bars = hbar(items, t("aria_sess"), "${:.0f}" if max(x[1] for x in items) >= 4 else "${:.2f}", mk) if any(x[1] > 0 for x in items) else f'<p class="muted nochart">{t("no_spend")}</p>'
    sumnote = f'<p class="muted sumnote">{t("sum_note")}</p>' if rest and len({k[0] for k in rest_d}) > 1 else ""  # only the "other" bar can hold two owners
    return ok(pooled("sess-bars", '<div class="q-usd">' + usd_bars + '</div><div class="q-est">' + hbar(ests, t("aria_sess_est"), "{:.2f} %", mk) + sumnote + "</div>" + leg))


def sess_table_item(v, env):
    """Conversation table of one pool (growing): kind, project, title, session, responses, priced $, unpriced MTok, MTok, token share; past --top one folded row."""
    recs, sess, top = v["recs"], v["sess"], env["top"]
    if not recs:
        return empty("few", "u_records", 0, 1)
    tot = sum(sum(r[3]) for r in recs)
    by_s = sorted(spend_groups(recs, lambda r: r[2]).items(), key=lambda kv: (-kv[1]["usd"], -kv[1]["tok"], kv[0]))
    rows = [[T["kind"][kind(sess[f])], sess[f]["project"], " ".join((sess[f]["title"] or sess[f]["prompt"] or sess[f]["id"]).split())[:60], sess[f]["id"][:13], *group_cells(g, tot)] for f, g in by_s[:top]]
    if by_s[top:]:
        rest = {k: sum(g[k] for _, g in by_s[top:]) for k in ("n", "usd", "tok", "utok", "nf")}
        rows.append(["", "", t("sess_other", n=len(by_s) - top), "", *group_cells(rest, tot)])
    return ok(pooled("sess-table", table(T["th_psess"], rows, "psess", growing="tbl")))


def tasks_item(v, env):
    """Per task (q.task_of: the Task: line of a worker brief); none tagged -> few."""
    recs, sess = v["recs"], v["sess"]
    tot = sum(sum(r[3]) for r in recs)
    tasks = sorted(spend_groups(recs, lambda r: sess[r[2]]["task"]).items(), key=lambda kv: (-kv[1]["usd"], -kv[1]["tok"], kv[0]))
    if not any(k is not None for k, _ in tasks):
        return empty("few", "u_tagged", 0, 1)
    t_n = collections.Counter(sess[f]["task"] for f in {r[2] for r in recs})
    rows = [[k, t_n[k], *group_cells(g, tot)] for k, g in tasks]
    tagged = sum(g["tok"] for k, g in tasks if k is not None)
    return ok(pooled("task", table(T["th_ptask"], rows, "ptask", growing="ptask_open") + f'<p class="muted">{t("pt_cap", a=tagged / tot if tot else 0)}</p>'))


def dispatch_rows(live, ledger):
    """Every ledger dispatch row whose PM transcript is among the Claude pools' records, measured once per report (dispatch_cost.measure); no ledger -> none."""
    claude = [v for v in live if v["platform"] == q.DEFAULT_PLATFORM]
    if not ledger or not claude:
        return []
    return dc.measure_ledger(ledger, [r for v in claude for r in v["recs"]], claude[0]["sess"])


def dispatch_item(tab, env):
    """Dispatch overhead per phase (dispatch_cost): medians, per-day medians (the trend) and one row per dispatch whose PM session spends in this tab's Claude pools.
    No Claude pool -> cannot (CAPS dispatch); no such dispatch -> few."""
    pools = [v for v in tab["pools"] if CAPS[v["platform"]]["dispatch"]]
    if not pools:
        return empty("cannot", "why_nodispatch")
    paths = {r[2] for v in pools for r in v["recs"]}
    ds = [d for d in env["dispatch"] if d["pm"] in paths]
    if not ds:
        return empty("few", "u_dispatch", 0, 1)
    tok = lambda v: "–" if v is None else dc.ktok(v)
    pct = lambda v: "–" if v is None else f"{v:.0%}"
    med = dc.medians(ds)
    usd = {k: [d[k]["usd"] for d in ds if d[k] is not None and not (k == "D" and d["running"])] for k in dc.PARTS}
    fmt = {"B_tok": lambda v: "–" if v is None else f"{v:,.0f}", "share": pct}
    summary = [[t(f"dph_{k}"), n, *(fmt.get(k, tok)(x) for x in (m, lo, hi)), f"{statistics.median(usd[k]):.2f}" if usd.get(k) else "–"] for k, (n, m, lo, hi) in med.items()]
    days = [[day, len(g), *(fmt.get(k, tok)(dc.medians(g)[k][1]) for k in med)] for day, g in dc.by_day(ds)]
    ph = lambda d, k: tok(d[k]["tok"]) if d[k] is not None else "–"
    rows = [[f"{datetime.fromtimestamp(d['ts']):%m-%d %H:%M}" if d["ts"] else "–", d["task"] or "?", d["role"] or "?", d["model"] or "?", ph(d, "A"), "–" if d["shared"] is None else d["shared"],
             "–" if d["B_chars"] is None else d["B_chars"], fmt["B_tok"](d["B_tok"]), ph(d, "C1"), ph(d, "I"), "–" if d["calls"] is None else d["calls"],
             "–" if d["wall_s"] is None else f"{d['wall_s']:.0f} s", ph(d, "D") + (f" ({t('d_running')})" if d["running"] and d["D"] else ""), pct(d["share"])] for d in reversed(ds)]
    cap = f'<p class="muted">{esc(t("d_cap", ledger=env["ledger"], cpt=dc.CHARS_PER_TOKEN))}</p>'
    return ok(pooled("dispatch", cap + table(T["th_dsum"], summary, "dsum") + table(T["th_dday"], days, "dday", growing="dday_open") + table(T["th_drow"], rows, "drow", growing="drow_open")))


def fit_dots_item(v, env):
    """Pooled %/$ fits shown as $/% (1 / w, band 1/p90..1/p10), 5 h and 7 d: one dot + band per model."""
    e = no_price(v)
    if e:
        return e
    fp = v["fits"]
    if not fp["fit5"] and not fp["fit7"]:
        return empty("few", "u_samples", max([*fp["samples"]["5h"].values(), *fp["samples"]["7d"].values(), 0]), MIN_ACCT_INTERVALS)
    out = ""
    for qq in q.QUOTAS:
        fit = fp["fit" + qq[0]]
        items = [(f"{qq} {m}", hue_cls(v["hues"], m), *inv(*w)) for m, w in fit.items()]
        out += pooled(f"fit-{qq}", dot_whisker(items, t("aria_fit5" if qq == "5h" else "aria_fit7"), "$/%") if items else f'<p class="muted">{t("pf_none", nm=t(NM[qq]))}</p>')
    return ok(out)


def fit_table_item(v, env):
    """Fit rows of one pool, one form for every platform: pooled 5 h / 7 d (robust; the estimate weights), least squares beside them, Fable 7 d direct + remainder (Claude), per owner (account or group),
    the free model's measured weight (free_check); a priced model without a weight says why ("n samples, k needed" or not fitted). Every weight the estimates may use is a row here."""
    e = no_price(v)
    if e:
        return e
    p, fp = v["platform"], v["fits"]
    ml = lambda m: model_label(p, m)

    def frow(k, m, w, lo, hi, n, rms, smp):
        dw, dlo, dhi = inv(w, lo, hi)
        return [k, ml(m), f"{dw:.2f}", f"{dlo:.2f}", fmt_inf(dhi), f"{100 * dw:.0f}", f"{w:.3f}", f"{lo:.3f}..{hi:.3f}", n, f"{rms:.2f}" + (t("sep") + rule_txt(usable((w, lo, hi))) if usable((w, lo, hi)) else ""), smp.get(m, 0)]
    rows = []
    for qq in q.QUOTAS:
        k = qq[0]
        fit, smp = fp["fit" + k], fp["samples"][qq]
        rows += [frow(qq, m, *w, fp["n" + k], fp["rms" + k] or 0, smp) for m, w in fit.items()]
        rows += [[qq, ml(m), t("pf_few", n=smp[m], k=MIN_ACCT_INTERVALS) if smp[m] < MIN_ACCT_INTERVALS else t("pf_nofit"), *["–"] * 7, smp[m]] for m in sorted(smp, key=lambda x: (-smp[x], x)) if m not in fit]
    for qq in q.QUOTAS:
        ls, smp = fp["ls" + qq[0]], fp["samples"][qq]
        rows += [frow(t("ls_old", k=qq), m, *w, ls[2], ls[1] or 0, smp) for m, w in ls[0].items()]
    fd, fr = fp["fable_d"], fp["fable_r"]
    if q.FABLE in fd[0]:  # Fable 7 d rows: not estimate weights; their labels stay outside quota_report_check's 5h/7d weight pattern
        rows.append(frow(t("fable_lab"), q.FABLE, *fd[0][q.FABLE], fd[2], fd[1] or 0, qp.samples(fp["fab_d"], [q.FABLE])))
    rows += [frow(t("fable_rem_lab"), f, *fr[0][f], fr[2], fr[1] or 0, qp.samples(fp["fab_r"], fr[0])) for f in FAM_ORDER if f in fr[0]]
    row_key = "grp_row" if p in q.WINDOW_PLATFORMS else "acct_row"
    for (qq, ac), (fit, rms, n) in fp["acct_fits"].items():
        rows += [frow(t(row_key, k=qq, a=ac), m, *w, n, rms or 0, fp["acct_samples"][qq, ac]) for m, w in fit.items()]
    for qq, c in v["free"].items():
        if c and c["w"]:
            w, lo, hi = c["w"]
            rows.append([qq, t("fr_col"), "–", "–", "–", "–", f"{w:.3f}", f"{lo:.3f}..{hi:.3f}", c["n"], f"{c['rms'] or 0:.2f}" + t("sep") + t("fr_keep" if c["rule"] == "keep" else "fr_excl"), "–"])
    cnt = lambda fl, kd: sum(x == kd for x, *_ in fl.values())
    note = (t("fit_note", c=q.HUBER_C, sd=q.ROUND_SD)
            + t("sep").join(t("fit_note_q", nm=nm, other=cnt(fl, "other"), out=cnt(fl, "outlier"), n=len(ivs), sg=sg or 0) for nm, fl, ivs, sg in (("5h", fp["fl5"], fp["ivs5"], fp["sig5"]), ("7d", fp["fl7"], fp["ivs7"], fp["sig7"])))
            + t("fit_rules", rb=q.ROUND_BOUND, k=q.OUTLIER_K, share=q.OTHER_LOCAL_SHARE, tail=q.OTHER_TAIL_K))
    head = t("sep").join(t("pf_kept", nm=t(NM[qq]), k=fp["n_kept"][qq], n=fp["n_all"][qq], out=fp["n_all"][qq] - fp["n_kept"][qq]) for qq in q.QUOTAS)
    return ok(details(t("fit_open"), f'<p class=muted>{t("fit_cap")}{note}</p>', "reference") + pooled("fit-table", f'<p class="muted">{head}{t("pf_rule", k=MIN_ACCT_INTERVALS)}</p>' + table(T["th_fit"], rows, "fit")))


def free_item(v, env):
    if not CAPS[v["platform"]]["free"]:
        return empty("cannot", "why_nofree")
    body = free_table(v)
    return ok(body or f'<p class="muted">{t("fr_nofree")}</p>')


def unpriced_item(v, env):
    if not CAPS[v["platform"]]["unpriced"]:
        return empty("cannot", "why_allpriced")
    body = unpriced_table(v)
    return ok(body or f'<p class="muted">{t("pu_nounp")}</p>')


def tok_item(v, env):
    """Token-type fit per model (tok_block): a model below MIN_ACCT_INTERVALS samples says how many it has; the switch shows one model (first) or all."""
    p, toks = v["platform"], v["toks"]
    if not toks:
        return empty("few", "u_records", 0, 1)
    uid = re.sub(r"\W", "-", v["key"])
    body = []
    for i, (m, x) in enumerate(toks.items()):
        if x["n"] < MIN_ACCT_INTERVALS:
            body.append(f'<p class="ptok" data-model="{esc(m)}" data-n="{x["n"]}" data-fit="0" data-i="{i}">{model_label(p, m)}{t("colon")}{t("pf_few", n=x["n"], k=MIN_ACCT_INTERVALS)}</p>')
            continue
        unit = None
        if p != q.DEFAULT_PLATFORM:
            price = quota_parse_codex.CODEX_PRICE[m][0] if m in quota_parse_codex.CODEX_PRICE else q.T3_PRICE.get(m, ())[:3] or None
            unit = dict(zip(("input", "output", "cache_read"), price)) if price else {}
        body.append(f'<div class="ptok" data-model="{esc(m)}" data-n="{x["n"]}" data-fit="1" data-i="{i}">' + tok_block(v["rows"], v["recs"], m, v["fits"]["fit5"], 0, ivs=x["ivs"], unit=unit, platform=p) + "</div>")
    pick = "".join(f'<input type="radio" name="tk-{uid}" id="tk-{uid}-{k}" class="qm-in" data-i="{k}"{" checked" if k == 0 else ""}><label for="tk-{uid}-{k}">{lbl}</label>'
                   for k, lbl in [("all", esc(t("tok_all")))] + [(i, model_label(p, m)) for i, m in enumerate(toks)])
    return ok(details(t("tok_open"), f'<p class="muted">{t("tok_cap")}</p>', "reference") + f'<div class="tokpick">{pick}{"".join(body)}</div>')


def extra_item(v, env):
    """The platform's own block (CAPS extra): Claude = Fable 7 d allowance (direct + remainder fit, multiplier vs Opus); Antigravity = which quota group each model draws from; None = no block."""
    kind_ = CAPS[v["platform"]]["extra"]
    if kind_ == "claude":
        fp = v["fits"]
        fd, fr = fp["fable_d"], fp["fable_r"]
        return ok(f'<p class="muted fable-head">{esc(fable_head(fd[0], fr[0], len(fp["fab_d"]), fp["n7_all"]))}</p>' + pooled("fable", fable_block(fd[0], fr[0], fp["fab_d"], fp["n7_all"])))
    if kind_ == "antigravity":
        models = sorted({r[1] for r in v["recs"]})
        if not models:
            return empty("few", "u_records", 0, 1)
        return ok(pooled("groups", f'<h3>{t("h_groups")}</h3>' + table(T["th_groups"], [[model_label(v["platform"], m), q.quota_group(m) or "–"] for m in models], "groups")))
    return None


def excl_why(w, apre):
    """Text of one excluded-table row from its quota_pool.pool_hours reason (tag, owner, window, kind, info); apre = the owner prefix (several owners) or ""."""
    tag, ac, nm, kd, info = w
    pre = "" if nm == "5h" else t("r_7d")
    if tag == "fit":
        return apre(ac) + t("r_fit", nm=nm, kind=flag_name(kd), why=flag_why(info)) + ("" if kd in q.EXCLUDE else t("r_kept"))
    if tag == "hourly":
        return apre(ac) + t("r_hourly", pre=pre, kind=flag_name(kd), why=flag_why(info))
    if tag == "spend":
        return apre(ac) + t("r_spend", m=MIN_DOLLARS)
    if tag == "left":
        return apre(ac) + pre + t("r_left")
    return apre(ac) + pre + (t("r_nostep") if tag == "nostep" else reason(info))


def series_item(v, env):
    """Clock-hour 5 h series of every owner (growing table): start local / PT, $, +%, $/%."""
    e = no_price(v)
    if e:
        return e
    ser = sorted((t0, s, du, ac) for (nm, ac), sr in v["sers"].items() if nm == "5h" for t0, s, du in sr)
    if not ser:
        return empty("few", "u_hours", 0, 1)
    return ok(pooled("hourly-series", table(T["th_series"], [[ac, f"{datetime.fromtimestamp(t0):%m-%d %H:%M}", f"{datetime.fromtimestamp(t0, q.PACIFIC):%H:%M}", f"{s:.1f}", du, f"{s / du:.2f}" if du >= 1 else "–"] for t0, s, du, ac in ser], growing="hourly_open", lead=f'<p class=muted>{t("hourly_cap", m=MIN_DOLLARS)}</p>')))


def excluded_item(v, env):
    """Excluded stretches (fit flags, flagged hours, left-out and skipped intervals) with their reasons (growing table); none is content: a table of 0 rows. They exclude hours from $ fits: no price -> cannot."""
    e = no_price(v)
    if e:
        return e
    apre = (lambda ac: t("acct_pre", a=ac)) if v["multi"] else (lambda ac: "")
    ex = sorted(((t0, t1, s, du, excl_why(w, apre)) for t0, t1, s, du, w in v["excluded"]), key=lambda e: e[0])
    return ok(pooled("excl-table", table(T["th_excl"], [[f"{datetime.fromtimestamp(t0):%m-%d %H:%M}", f"{datetime.fromtimestamp(t1):%m-%d %H:%M}", "" if s is None else f"{s:.1f}", "" if du is None else du, html.unescape(why)] for t0, t1, s, du, why in ex], "excl", growing="excl_open", lead=f'<p class="muted excl">{t("excl_cap")}</p>')))


def machines_item(v, env):
    """Spend per machine (local + every remote import root) and the freshness of each import against the newest quota sample; a platform read from this machine only -> cannot."""
    if not CAPS[v["platform"]]["machines"]:
        return empty("cannot", "why_local_only")
    if not v["rows"]:
        return empty("few", "u_readings", 0, 1)
    mach, last = v["mach"], v["rows"][-1]
    tot_c = sum(x[0] for x in mach.values()) or 1
    rows, stale = [], []
    for mn in dict.fromkeys([m for m, _ in q.usage_roots()] + sorted(mach)):  # every import dir, even one with no records in the window
        c, n, newest = mach.get(mn, (0.0, 0, 0.0))
        lag = last["t"] - newest if newest else None
        st = "" if mn == q.LOCAL else t("m_empty") if lag is None else t("m_stale", h=lag / 3600) if lag > STALE_IMPORT_S else t("m_fresh")
        if mn != q.LOCAL and (lag is None or lag > STALE_IMPORT_S):
            stale.append(mn)
        rows.append([machine_label(mn), f"{c:.2f}", f"{c / tot_c:.1%}", n, f"{datetime.fromtimestamp(newest):%m-%d %H:%M}" if newest else "–", st])
    return ok((f'<p class="warn machines-stale"><b>&#9888;</b> {t("m_warn", hosts=", ".join(stale), m=STALE_IMPORT_S // 60)}</p>' if stale else "")
              + pooled("machines", table(T["th_machines"], rows, "machines") + f'<p class=muted>{t("m_cap", state=STATE_SHOWN)}</p>'))


def methods_item(tab, env):
    """Methods (reference): the estimate weights of each pool, the method notes, each pool's window and a sample of its rows."""
    parts = []
    for v in tab["pools"]:
        fp, rows = v["fits"], v["rows"]
        head = pool_head(v) if tab["all"] else ""
        win = t("m_window", a=f"{datetime.fromtimestamp(rows[0]['t']):%Y-%m-%d %H:%M}", b=f"{datetime.fromtimestamp(rows[-1]['t']):%Y-%m-%d %H:%M}") if rows else t("no_samples")
        xn, xb = v["xcheck"]
        fable = f'<li>{t("m_fable", allow=q.FABLE_ALLOWANCE_PCT, xchk=t("xchk", n=xn, bad=xb))}</li>' if v["platform"] == q.DEFAULT_PLATFORM else ""
        sample = rows[::10]
        parts.append(head + f'<p class="muted qhead">{esc(weights_head(v["ctx"], fp["ivs5"], fp["ivs7"]))}</p><ul>{fable}<li>{win}</li></ul>'
                     + table([t("th_time"), "used5", "used7", t("th_fable7")], [[f"{datetime.fromtimestamp(r['t']):%m-%d %H:%M}", "–" if r.get("used5") is None else f"{r['used5']:g}", "–" if r.get("used7") is None else f"{r['used7']:g}", "–" if r.get("fable7") is None else f"{r['fable7']:g}"] for r in sample], growing="samples_tbl"))
    notes = "<ul>" + "".join(f"<li>{t(k)}</li>" for k in ("m_round", "m_inv", "m_clients", "m_price", "m_jitter", "m_est", "m_range")) + "</ul>"
    return ok(pooled("methods", details(t("methods_open"), notes + "".join(parts), "reference")))


def prices_item(tab, env):
    """API list prices of the tab's platforms ($/MTok); cache writes where the platform has them."""
    rows, seen = [], set()
    for v in tab["pools"]:
        p = v["platform"]
        if p in seen:
            continue
        seen.add(p)
        if p == q.DEFAULT_PLATFORM:
            rows += [[model_label(p, f), i, o, cr, f"{i * q.CACHE_WRITE_5M_MULT:g}", f"{i * q.CACHE_WRITE_1H_MULT:g}"] for f, (i, o, cr) in q.PRICE.items()]
        elif p == "codex":
            rows += [[model_label(p, m), *pr[0], "–", "–"] for m, pr in quota_parse_codex.CODEX_PRICE.items()]
        else:
            rows += [[model_label(p, m), *pr] for m, pr in q.T3_PRICE.items()]
    return ok(pooled("price-table", f'<h3>{t("h_price")}</h3>' + table(T["th_price"], rows, "prices")))


# --- conversations: one row builder for every platform, one control + bars + table per tab ---
PLAT_BAR_CLS = {"claude": "s1", "codex": "s2", "antigravity": "s3"}  # bar hue per platform in the conversation chart (s4 = folded other)
CD_PRESETS = ("today", "yesterday", "7d", "30d", "all")  # conversation date filter presets


def conv_row(platform, models, project, name, usd, priced, mtok, pct, bins=None, multi=False, seg="acct", nonadd=False):
    """One row of a tab's conversation chart and table; bins = per-hour additive slices for the date filter."""
    return {"platform": platform, "models": list(models), "project": project, "name": name, "usd": usd, "priced": priced, "mtok": mtok, "pct": pct, "bins": bins, "multi": multi, "seg": seg, "nonadd": nonadd}


def conv_pct_plain(cell_):
    return html.unescape(re.sub(r"<[^>]*>", "", str(cell_)))


def text_cols(s):
    """Display columns: 2 per CJK / full-width character (U+2E80 up), else 1. Same rule as the page script's textCols."""
    return sum(2 if ord(c) >= 0x2E80 else 1 for c in s)


def cut_cols(s, cols):
    """Longest prefix of s within cols display columns."""
    n = 0
    for i, c in enumerate(s):
        n += text_cols(c)
        if n > cols:
            return s[:i]
    return s


def conv_bar_name(name, models, limit=46):
    """Conversation name + model for hbar left label, keeping the model visible within limit display columns."""
    ms = ", ".join(models)
    sep = " · "
    room = limit - text_cols(sep) - text_cols(ms)
    if room >= text_cols(name):
        return f"{name}{sep}{ms}"
    if room >= 8:
        return f"{cut_cols(name, room - 1)}…{sep}{ms}"
    return cut_cols(f"{cut_cols(name, 14)}…{sep}{ms}", limit)


def pack_pct(per):
    """quota_pool.owner_pct -> the qdata bin form {owner: [value, why, [[model, samples]]]} (page script convPctAgg)."""
    return {ac: [None if v is None else round(v, 8), why or "", [[m, n] for m, n in few.items()]] for ac, v, why, few in per}


def pct_seg(per, multi, seg="acct_seg"):
    """[(owner, value, why, few)] -> cell HTML: one segment per owner (seg_sep), never a sum across owners. few = {model: samples}: every lacking model with its own count (conv_few_m; names it, so "0 / k" is never read as the platform's); "few" with none listed = conv_band. data-n = fewest listed."""
    segs = []
    for ac, v, why, few in per:
        if why is None:
            txt = pct_txt(v)
        elif why == "few":
            txt = t("conv_few", items=t("sep").join(t("conv_few_m", m=m, n=n, k=MIN_ACCT_INTERVALS) for m, n in few.items())) if few else t("conv_band")
        else:
            txt = t("conv_unp") if why == "unp" else t("conv_free")
        n = min(few.values(), default=None) if why == "few" else None
        segs.append(f'<span class="cpct" data-acct="{esc(ac)}" data-why="{why or ""}" data-n="{"" if n is None else n}" data-v="{"" if v is None else f"{v:.6f}"}">{t(seg, a=esc(ac)) if multi else ""}{txt}</span>')
    return Raw(t("seg_sep").join(segs))


def conv_rows(d):
    """Conversation rows of one pool, every platform: one per conversation (session file) -> [conv_row], models in first-appearance order, % per owner and window (quota_pool.owner_pct), per-hour additive bins (owner_pct is linear over records per owner and window)."""
    p, sess, by = d["platform"], d["sess"], collections.defaultdict(list)
    for r in d["recs"]:
        by[r[2]].append(r)
    multi = len(d["accts"]) > 1
    seg = "grp" if p in q.WINDOW_PLATFORMS else "acct"
    out = []
    for f, rs in by.items():
        usd = sum(r[4] for r in rs if r[4] is not None)
        priced = any(r[4] is not None for r in rs)
        mt = sum(sum(r[3]) for r in rs) / 1e6
        models = list(dict.fromkeys(r[1] for r in rs))
        m = sess[f]
        name = " ".join((m["title"] or m["prompt"] or m["id"]).split())[:80]
        pct = [pct_seg(qp.owner_pct(d["ctx"], qq, qp.terms_of(rs)), multi, seg + "_seg") for qq in q.QUOTAS]
        by_h = collections.defaultdict(list)
        for r in rs:
            by_h[int(r[0] // 3600) * 3600].append(r)
        bins = []
        for h in sorted(by_h):
            hrs = by_h[h]
            p5, p7 = (pack_pct(qp.owner_pct(d["ctx"], qq, qp.terms_of(hrs))) for qq in q.QUOTAS)
            owners = [[ac, p5[ac], p7[ac]] for ac in dict.fromkeys(r[5] for r in hrs)]
            bins.append([h, round(sum(r[4] for r in hrs if r[4] is not None), 6), int(any(r[4] is not None for r in hrs)),
                         round(sum(sum(r[3]) for r in hrs) / 1e6, 6), list(dict.fromkeys(r[1] for r in hrs)), owners])
        out.append(conv_row(p, models, m["project"], name, usd, priced, mt, pct, bins, multi, seg))
    return out


def conv_qdata(rows):
    """One pool's conversation rows for the page script's date filter (per-hour additive bins)."""
    return [{"p": r["platform"], "proj": r["project"], "name": r["name"], "multi": r["multi"], "seg": r["seg"], "nonadd": int(r["nonadd"]),
             "models": r["models"], "usd": round(r["usd"], 6), "priced": int(r["priced"]), "mtok": round(r["mtok"], 6),
             "p5": conv_pct_plain(r["pct"][0]), "p7": conv_pct_plain(r["pct"][1]), "bins": r["bins"]} for r in sorted(rows, key=lambda x: (-x["usd"], -x["mtok"]))]


def conv_txt(usd, mt, tok):
    """A conversation value as printed: MTok on the token axis (conv_tok), else $."""
    return f"{mt:.2f} MTok" if tok else f"${usd:.2f}"


def conv_tok(pools):
    """Token axis for a tab's conversation bars and total: the tab has conversations and none is priced (every $ bar would be 0)."""
    rows = [r for v in pools for r in v["conv"]]
    return bool(rows) and not any(r["priced"] for r in rows)


def conv_filter_html(rows, tok=False):
    """Conversation date filter of one tab (presets + inclusive from/to + printed total), one state for its chart and table."""
    tot_usd, tot_mt = sum(r["usd"] for r in rows), sum(r["mtok"] for r in rows)
    shown = t("cd_shown", rng=t("cd_all"), n=len(rows), tot=conv_txt(tot_usd, tot_mt, tok))
    btns = "".join(f'<button type="button" data-cd="{k}"' + (' class="on"' if k == "all" else "") + f'>{t("cd_" + k)}</button>' for k in CD_PRESETS)
    return pooled("conv-filter", f'<div class="cdpick" data-cd="all"><span class="muted">{t("cd_label")}</span>{btns}'
                  f'<span class="cust"><input type="date" class="cd-from"> – <input type="date" class="cd-to"><button type="button" data-cd="custom">{t("rng_apply")}</button></span>'
                  f'<span class="muted cd-shown" data-n="{len(rows)}" data-usd="{tot_usd:.6f}" data-mtok="{tot_mt:.6f}">{esc(shown)}</span></div>')


def conv_bars(rows, top=15, tok=False):
    """Horizontal bar chart of a tab's conversations: top N by value desc + folded other, reading the same rows as conv_table. tok: MTok bars (conv_tok), else $."""
    val = (lambda r: r["mtok"]) if tok else (lambda r: r["usd"])
    rows = sorted(rows, key=(lambda r: (-r["mtok"], -r["usd"])) if tok else (lambda r: (-r["usd"], -r["mtok"])))
    head, rest = rows[:top], rows[top:]
    items, metas = [], []
    for r in head:
        p = r["platform"]
        vtxt = conv_txt(r["usd"], r["mtok"], tok) if tok or r["priced"] else "–"
        p5, p7 = conv_pct_plain(r["pct"][0]), conv_pct_plain(r["pct"][1])
        lab = esc(f"{vtxt} · 5h {p5} · 7d {p7}")
        tip = t("conv_bar_tip", p=PLATFORM_NAME[p], lab=r["name"], models=", ".join(r["models"]), usd=vtxt, p5=p5, p7=p7)
        items.append((conv_bar_name(r["name"], r["models"]), val(r), PLAT_BAR_CLS.get(p, "mag"), tip, lab, [PLATFORM_MARK[p]]))
        metas.append(f'data-bar="conv" data-platform="{p}" data-usd="{r["usd"]:.6f}" data-mtok="{r["mtok"]:.6f}" data-priced="{int(r["priced"])}" data-models="{esc("|".join(r["models"]))}" data-n="1"')
    if rest:
        rc, rm = sum(r["usd"] for r in rest), sum(r["mtok"] for r in rest)
        rtxt = conv_txt(rc, rm, tok)
        items.append((t("conv_other", n=len(rest)), rm if tok else rc, "s4", t("conv_other_tip", n=len(rest), c=rtxt), esc(rtxt), []))
        metas.append(f'data-bar="other" data-platform="" data-usd="{rc:.6f}" data-mtok="{rm:.6f}" data-priced="1" data-models="" data-n="{len(rest)}"')
    top_v = nice_max(max(it[1] for it in items))
    fmt = ("{:.0f} MTok" if top_v >= 4 else "{:.2f} MTok") if tok else ("${:.0f}" if top_v >= 4 else "${:.2f}")
    plats = list(dict.fromkeys(r["platform"] for r in head))
    leg = '<div class="legend">' + "".join(f'<span><i class="{PLAT_BAR_CLS.get(p, "mag")}"></i>{icon(PLATFORM_MARK[p])}{PLATFORM_NAME[p]}</span>' for p in plats) + (f'<span><i class="s4"></i>{t("leg_other_sess")}</span>' if rest else "") + "</div>"
    return pooled("conv-bars", f'<h3>{t("h_conv_bars_tok" if tok else "h_conv_bars")}</h3>' + hbar(items, t("aria_conv_bars_tok" if tok else "aria_conv_bars"), fmt, w=960, L=320, R=300, attrs_of=lambda k, _: metas[k]) + leg)


def conv_table(rows, static=False):
    """Full conversation table of a tab (growing), sorted by $ then MTok, no cap. Its rows are the page script's (renderConv, from the pools' qdata conv rows, for the date range): static=True writes them here too (the checker's selftest fragments).
    A copy in every tab's HTML would repeat each pool's rows in All (~1 MB per 1000 conversations)."""
    rows = sorted(rows, key=lambda r: (-r["usd"], -r["mtok"]))
    head = "".join(f"<th>{esc(h)}</th>" for h in T["th_conv"])
    cell_html = lambda c: str(c) if isinstance(c, Raw) else esc(str(c))
    tr_rows = []
    for r in rows if static else ():
        p = r["platform"]
        cells = [Raw(" ".join(model_label(p, x) for x in r["models"])), Raw(icon(PLATFORM_MARK[p]) + PLATFORM_NAME[p]), r["project"], r["name"],
                 f"{r['usd']:.2f}" if r["priced"] else "–", f"{r['mtok']:.2f}", *r["pct"]]
        a = f'data-platform="{p}" data-usd="{r["usd"]:.6f}" data-mtok="{r["mtok"]:.6f}" data-models="{esc("|".join(r["models"]))}"'
        tr_rows.append(f'<tr class="conv" {a}>' + "".join(f"<td>{cell_html(c)}</td>" for c in cells) + "</tr>")
    tbl = f'<table class="conv wide" data-class="{GROWING}"><thead><tr>{head}</tr></thead><tbody class="conv-body">{"".join(tr_rows)}</tbody></table>'
    return pooled("conv", f'<p class="muted">{t("conv_cap", k=MIN_ACCT_INTERVALS)}</p>' + table_block(tbl, len(rows), "conv_open"))


def conv_items(tab, top):
    """The three conversation items of a tab: the date control (always), the bars and the table (few without a conversation). Rows = the tab's pools' rows (All = their concatenation)."""
    rows = sorted((r for v in tab["pools"] for r in v["conv"]), key=lambda r: (-r["usd"], -r["mtok"]))
    few = empty("few", "u_records", 0, 1)
    tok = conv_tok(tab["pools"])
    return {"conv-filter": ok(conv_filter_html(rows, tok)), "conv-bars": ok(conv_bars(rows, top, tok)) if rows else few, "conv": ok(conv_table(rows)) if rows else few}


# --- the unpriced-column and free-model checks ---
def pu_why(w):
    """One quota_pool.unpriced_check reason (key, *values) -> its words."""
    key, *v = w
    if key == "none":
        return t("pu_none")
    if key == "cond":
        return t("pu_cond", c=v[0], m=COND_MAX)
    if key == "band":
        return t("pu_band", why=rule_txt(v[0]))
    if key == "neg":
        return t("pu_neg", m=v[0])
    if key == "differs":
        return t("pu_differs", m=v[0], a=v[1], b=v[2], c=v[3], d=v[4])
    return t("pu_few", n=v[0], k=MIN_ACCT_INTERVALS)


def unpriced_table(d):
    """The unpriced-column check per quota window: conditioning, the fitted unpriced weight, each priced model's clean band against its band here, verdict. Its weights are printed as check values; used only when every condition holds."""
    p, rows = d["platform"], []
    for qq, c in d["unp"].items():
        if c is None:
            continue
        band = lambda v: band3(*v)
        for m in sorted({UNPRICED, *c["fit"]}, key=lambda k: (k != UNPRICED, k)):  # the unpriced row is there even when the column was dropped: it carries the verdict
            clean, w = c["clean"].get(m), c["fit"].get(m)
            rows.append([qq, t("pu_col") if m == UNPRICED else model_label(p, m), c["n"], "–" if c["cond"] is None else f"{c['cond']:.2f}", band(w) if w else "–", (band(clean[0]) + t("pu_n", n=clean[1])) if clean else "–",
                         ((t("sep").join(pu_why(w) for w in c["why"]) or t("pu_ok")) if m == UNPRICED else "")])
    if not rows:
        return ""
    used = any(c and not c["why"] for c in d["unp"].values())
    return pooled("unp", f'<h3>{t("h_pu")}</h3><p class="muted">{t("pu_cap", k=MIN_ACCT_INTERVALS, c=COND_MAX, b=EST_BAND_MAX)}</p>' + table(T["th_pu"], rows, "punp")
                  + f'<p class="{"ok" if used else "warn"} puv" data-used="{int(used)}">{t("pu_used" if used else "pu_notused")}</p>')


def free_table(d):
    """Free model per quota window: the measured band (10-90 %) next to the official claim, the rule the fits use (free_check), and the readings-pair rates (pair_rates). Nothing without free responses."""
    rows = []
    for qq, c in d["free"].items():
        if c is None:
            continue
        w = c["w"]
        verdict = t("fr_none") if w is None else t("fr_keep") if c["rule"] == "keep" else t("fr_excl")
        rows.append([qq, t("fr_col"), c["n"], "–" if c["cond"] is None else f"{c['cond']:.2f}", band3(*w) if w else "–", verdict])
    if not rows:
        return ""
    prow = [[qq, t("pair_free") if c == "A" else t("pair_other"), n, f"{du:.0f}", f"{mt:.2f}", f"{du / mt:.3f}" if mt else "–"] for qq, pr in d["pairs"].items() for c, (n, du, mt) in pr.items()]
    return pooled("free", f'<h3>{t("h_free")}</h3><p class="muted">{t("fr_claim")}</p>' + table(T["th_free"], rows, "pfree")
                  + table(T["th_pair"], prow, "pfreepair") + f'<p class="muted">{t("pair_note")}</p>')


# --- the page ---
POOL_ITEMS = {  # item -> fn(view, env): one pool's result (per_pool combines them for All); pools_rule items are cannot in All
    "meters": meters_item, "today": today_item, "split": split_item, "dpp": dpp_item, "quota": quota_item, "hourly": hourly_item, "tod": tod_item, "forecast": forecast_item,
    "model-bars": model_bars_item, "model-table": model_table_item, "model-hours": model_hours_item, "owners": owners_item, "sess-bars": sess_bars_item, "sess-table": sess_table_item, "tasks": tasks_item,
    "fit-dots": fit_dots_item, "fit-table": fit_table_item, "free": free_item, "unpriced": unpriced_item, "tok": tok_item, "series": series_item, "excluded": excluded_item, "machines": machines_item}
POOLS_RULE = {"model-bars"}  # a % summed over models is one pool's; across pools it would add separate quotas


def pool_item(v, it, env):
    """One pool's item, rendered once: its own tab and All reuse the same result."""
    memo = v.setdefault("items", {})
    if it not in memo:
        memo[it] = POOL_ITEMS[it](v, env)
    return memo[it]


def tab_sections(tab, i, env):
    """Every section of one tab, SECTIONS order; sec-extra only where a pool of the tab has CAPS extra."""
    conv = conv_items(tab, env["top"])
    out = []
    for sid, items in SECTIONS:
        if sid == "sec-extra":
            res = [(v, extra_item(v, env)) for v in tab["pools"] if CAPS[v["platform"]]["extra"]]
            if not res:
                continue
            got = [(pool_head(v) if tab["all"] else "") + r[1] for v, r in res if r[0] == "ok"]
            body = item_html("extra", ok("".join(got)) if got else res[0][1])
        else:
            parts = []
            for it in items:
                if it in conv:
                    r = conv[it]
                elif it.startswith("stack-"):
                    r = stack_item(tab, it[6:], env)
                elif it == "methods":
                    r = methods_item(tab, env)
                elif it == "prices":
                    r = prices_item(tab, env)
                elif it == "dispatch":
                    r = dispatch_item(tab, env)
                else:
                    r = per_pool(tab, lambda v: pool_item(v, it, env), it in POOLS_RULE)
                parts.append(item_html(it, r))
            body = "".join(parts)
            if sid == "sec-meters":
                body = f'<p class="muted">{t("mt_cap")}</p>' + body
            if sid == "sec-conv":
                body = f'<div class="convroot" data-tab="{esc(tab["key"])}">{body}</div>'
        out.append(f'<section class="sec" data-sec="{sid}"><h2 id="t{i}-{sid}" data-sec="{sid}">{t(SEC_HEAD[sid])}</h2>{body}</section>')
    return "".join(out)


def controls_html(tz_local):
    """Sticky controls, one row each, page-wide (every tab): display mode + time zone; 5 h range; 7 d range. quota_report_check: controls_check."""
    return (f'<div class="controls"><div class="ctl-row" id="ctl-mode"><div class="qmode"><span class="muted">{t("ctl_mode")}</span><label for="qm-est">{t("qm_est")}</label><label for="qm-usd">{t("qm_usd")}</label></div>'
            f'<div class="tzpick"><span class="muted">{t("ctl_tz")}</span>' + "".join(f'<button type="button" data-tz="{k}">{t("tz_" + k, tz=tz_local)}</button>' for k in TZ_KEYS) + '</div></div>'
            + f'<div class="ctl-row" id="ctl-range5">{range_row("5h")}</div><div class="ctl-row" id="ctl-range7">{range_row("7d")}</div></div>')


def tab_parts(tabs):
    """Tab radios (before main: first checked, no-JS safe), the tab row (labels), and its CSS: a checked radio shows its pane and underlines its label."""
    radios = "".join(f'<input type="radio" name="tab" id="tb-{i}" class="qm-in tab-in" value="{esc(tb["key"])}"{" checked" if i == 0 else ""}>' for i, tb in enumerate(tabs))
    labels = '<nav class="tabs">' + "".join(f'<label for="tb-{i}" data-tab="{esc(tb["key"])}">{icon(*tb["marks"], tier=tb["tier"])}{esc(tb["label"])}</label>' for i, tb in enumerate(tabs)) + "</nav>"
    css = "".join(f"#tb-{i}:checked~main .tabp[data-tabi=\"{i}\"]{{display:block}}#tb-{i}:checked~main .tabs label[for=tb-{i}]{{color:var(--t1);border-bottom-color:var(--t1)}}" for i in range(len(tabs)))
    return radios, labels, css


def qdata_of(now_t, blocks, tabs=None, all_=None, top=15):
    """The page's one data object: pools {key: pool_block} (each owner's series once), tabs {key: {pools: [key]}} (views as id lists), all = the All tab's own stacks, rules / geometry / strings for the script."""
    return {"now": now_t, "geom": {"H": H, "PAD_L": PAD_L, "PAD_R": PAD_R, "PAD_T": PAD_T, "PAD_B": PAD_B, "MIN_W": MIN_CHART_W},
            "rules": {"TREND_MIN_PTS": TREND_MIN_PTS, "QUOTA_MIN_PTS": QUOTA_MIN_PTS, "PCT_HEADROOM": PCT_HEADROOM, "HOURLY_YMAX_Q": HOURLY_YMAX_Q, "RESET_PAD": RESET_PAD, "TOD_DAYS": TOD_DAYS, "TZ_DEFAULT": TZ_DEFAULT, "MIN_ACCT_INTERVALS": MIN_ACCT_INTERVALS, "EST_FLOOR": EST_FLOOR},
            "presets": RANGE_PRESETS, "T": js_strings(), "pools": blocks, "tabs": tabs or {}, "all": all_ if all_ is not None else all_block(list(blocks.values())), "conv_top": top}


def report(a, now=None, icon_dir=None):
    """The report page: every pool computed once (quota_pool.load_run) at one generation instant; a tab per pool + All, each the same SECTIONS. -> (page HTML, tabs) or (None, []) without any reading or record."""
    now = now or datetime.now()
    now_t = now.timestamp()
    pol = q.policies()
    tz_local = datetime.now().astimezone().tzinfo
    tzs = page_tzs(tz_local)
    views = [pool_view(d, a, now_t, tzs, tz_local) for d in qp.load_run(a, now_t).values()]
    tabs = tabs_of(views, pol)
    live = tabs[0]["pools"]
    if not live:
        return None, []
    all_recs = [r for v in live for r in v["recs"]]
    all_hues = model_hues(all_recs, ALL_TAB)
    blocks = {v["key"]: v["block"] for v in live}
    env = {"now_t": now_t, "pol": pol, "rates": {"5h": a.rate5, "7d": a.rate7}, "top": a.top, "all_key": "*all", "all_hues": all_hues, "ledger": a.ledger}
    env["dispatch"] = dispatch_rows(live, a.ledger)
    qd = qdata_of(now_t, blocks, {tb["key"]: {"pools": [v["key"] for v in tb["pools"]], "tok": conv_tok(tb["pools"])} for tb in tabs}, all_block(list(blocks.values()), all_hues, hour_stacks(all_recs, all_hues)), a.top)
    body = "".join(f'<div class="tabp" data-tab="{esc(tb["key"])}" data-tabi="{i}">{tab_sections(tb, i, env)}</div><!--tabp-->' for i, tb in enumerate(tabs))
    claude = [v for v in live if v["platform"] == q.DEFAULT_PLATFORM]
    gen = t("gen", when=f"{now:%Y-%m-%d %H:%M}", n=sum(len(v["rows"]) for v in claude), calls=sum(len(v["recs"]) for v in claude)) + "".join(" &#183; " + t("gen_p", p=PLATFORM_NAME[v["platform"]], n=len(v["rows"])) for v in live if v["platform"] != q.DEFAULT_PLATFORM)
    if strings.fallback(LANG_ASKED):
        gen += " &#183; " + t("lang_fallback", lang=html.escape(LANG_ASKED.strip()))
    return page_html(qd, t("title", date=f"{now:%Y-%m-%d}"), gen, controls_html(tz_local), body, tabs, icon_dir), tabs


def series_qdata(rows, since, accts, fcs, hourly_d, sus_line, platform=q.DEFAULT_PLATFORM):
    """One pool's chart series (the same keys for every platform): quota lines, forecast rows, hourly $/% (empty without spend data), range starts, marks per account or group."""
    return {"ranges": {g: {"def": d, "first": next((r["t"] for r in rows if r.get(q.QUOTAS[g][0]) is not None), since)} for g, d in DEFAULT_RANGE.items()},
            "accts": accts, "icons": {ac: meter_icons(platform, ac) for ac in accts},
            "line": {u: line_data(rows, u, sus_line.get(u, ())) for u, _ in q.QUOTAS.values()},
            "fc": fc_rows(fcs), "hourly": hourly_d}


def range_row(group):
    """Range control of one chart group (one mechanism, one row above the charts it scopes): presets + custom from/to; the page script fills the state."""
    return (f'<div class="rng" data-g="{group}"><span class="muted">{t("ctl_range_g", g=t("nm5") if group == "5h" else t("nm7"))}</span>'
            + "".join(f'<button type="button" data-r="{k}">{t("rng_" + k)}</button>' for k, _ in RANGE_PRESETS)
            + f'<span class="cust"><input type="datetime-local" class="r-from"> – <input type="datetime-local" class="r-to"><button type="button" data-r="custom">{t("rng_apply")}</button></span>'
            + '<span class="muted r-shown"></span></div>')


def js_strings():
    """Strings the page script shows (T subset, constants already formatted in); {n}-style fields are filled by the script."""
    keys = ("no_samples", "no_spend", "nochart_few", "leg_older", "leg_days", "leg_mean", "leg_other", "leg_outlier", "leg_fable7", "flag_other", "flag_outlier", "qm_hour_gap", "now", "leg_fc", "fc_end_out", "fc_end_at", "fc_reset",
            "key_used", "key_fc", "key_run", "key_rst", "key_cap", "key_hour", "key_trend", "leg_now", "leg_band", "leg_off", "lbl_used", "mb_usd", "mb_share", "mb_none", "mb_win5", "mb_win7",
            "h_conv_bars", "aria_conv_bars", "h_conv_bars_tok", "aria_conv_bars_tok", "conv_open", "conv_other", "conv_empty", "conv_nonadd", "conv_unp", "conv_free", "conv_band", "leg_other_sess", "qm_none",
            "cd_all", "acct_seg", "grp_seg", "conv_few", "conv_few_m", "conv_bar_tip", "conv_other_tip", "sep", "seg_sep")
    out = {k: t(k) for k in keys}
    out.update(nochart_none=t("nochart_none", m=MIN_DOLLARS), nochart_nostep=T["nochart_nostep"], leg_trend=t("leg_trend", h=TREND_SPAN_S // 3600),
               notrend_few=T["notrend_few"].replace("{none}", t("trend_none")).replace("{min}", str(TREND_MIN_PTS)).replace("{span:g}", f"{TREND_SPAN_S / 3600:g}"),
               notrend_nostep=T["notrend_nostep"].replace("{none}", t("trend_none")).replace("{floor:g}", f"{RATIO_MIN_DPCT:g}"),
               notrend_tod=T["notrend_tod"].replace("{none}", t("trend_none")).replace("{min}", str(TREND_MIN_PTS)), leg_tod_trend=T["leg_tod_trend"].replace("{h:g}", f"{TOD_SPAN_H:g}"),
               shown=t("rng_shown"), pt_tip=T["pt_tip"], mean_tip=T["mean_tip_js"], cd_shown=T["cd_shown"],
               qm_small="<0.01 %")
    return out


def uplot_text(name):
    """vendor/uplot file, script-safe. The version check guards the API the page script uses (focus.dist / focus.alpha, paths.stepped / bars, sync)."""
    text = open(os.path.join(UPLOT_DIR, name), encoding="utf-8").read()
    if name.endswith(".js") and f"v{UPLOT_VER})" not in text[:200]:
        raise SystemExit(f"quota_report: vendor/uplot/{name} is not uPlot {UPLOT_VER}")
    return text.replace("</script", "<\\/script")


BADGE_CSS = ".icw{position:relative;display:inline-block;margin-right:.35em}.icw>svg.ic{margin-right:0}.icw::after{content:attr(data-tier);position:absolute;right:-.45em;bottom:-.45em;font-size:9px;line-height:1;font-weight:600;padding:1px 2px;border-radius:3px;background:var(--t1);color:var(--bg);white-space:nowrap}"


def page_html(qdata, title, gen, controls, body, tabs=None, icon_dir=None):
    """The page: tab radios + row (tabs; None = a bare body, the checker's mini pages), controls, body, qdata (JSON, '</' escaped so it cannot close the script), the renderer script; uPlot is inlined last so its text is never scanned for placeholders."""
    data = json.dumps(qdata, ensure_ascii=False, separators=(",", ":"), allow_nan=False).replace("</", "<\\/")
    radios, labels, css = tab_parts(tabs) if tabs else ("", "", "")
    return (PAGE.replace("%LANG%", LANG).replace("%TITLE%", title).replace("%MODE%", MODE_INPUTS + radios).replace("%TABCSS%", css).replace("%TABS%", labels).replace("%GEN%", gen).replace("%CONTROLS%", controls)
            .replace("%ICONS%", icon_defs(icon_dir)).replace("%BADGECSS%", BADGE_CSS).replace("%TOKCSS%", TOK_CSS).replace("%BODY%", body).replace("%DATA%", data).replace("%JS%", PAGE_JS)
            .replace("%ULIBCSS%", uplot_text("uplot.min.css")).replace("%ULIBJS%", uplot_text("uplot.min.js")))


PAGE = """<!doctype html><html lang="%LANG%"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>%TITLE%</title>
<style>%ULIBCSS%
:root{color-scheme:light;--bg:#fcfcfb;--t1:#0b0b0b;--t2:#52514e;--mu:#898781;--grid:#e1e0d9;--card:#f3f2ee;--warn:#9a5b00;--ok:#1a7a1a;--m1:#2a78d6;--m2:#eb6834;--m3:#1baf7a;--m4:#dea92b;--qu:#ec82b4;--qr:#6437ce;--d1:#2a78d6;--d2:#eb6834;--d3:#1baf7a;--d4:#eda100;--d5:#e87ba4;--d6:#008300;--d7:#6250d6}
@media (prefers-color-scheme:dark){:root:not([data-theme="light"]){color-scheme:dark;--bg:#1a1a19;--t1:#f0efec;--t2:#c3c2b7;--mu:#898781;--grid:#2c2c2a;--card:#232322;--warn:#e0a040;--ok:#4cc14c;--m1:#3987e5;--m2:#cb4c14;--m3:#199e70;--m4:#ac8b14;--qu:#de5f9e;--qr:#9158bf;--d1:#3987e5;--d2:#d95926;--d3:#199e70;--d4:#c98500;--d5:#d55181;--d6:#0ca30c;--d7:#9085e9}}
:root[data-theme="dark"]{color-scheme:dark;--bg:#1a1a19;--t1:#f0efec;--t2:#c3c2b7;--mu:#898781;--grid:#2c2c2a;--card:#232322;--warn:#e0a040;--ok:#4cc14c;--m1:#3987e5;--m2:#cb4c14;--m3:#199e70;--m4:#ac8b14;--qu:#de5f9e;--qr:#9158bf;--d1:#3987e5;--d2:#d95926;--d3:#199e70;--d4:#c98500;--d5:#d55181;--d6:#0ca30c;--d7:#9085e9}
body{background:var(--bg);color:var(--t1);font:14px/1.45 system-ui,sans-serif;margin:0;padding:16px 24px}main{max-width:1880px;margin:auto}
h1{font-size:22px;margin:0 0 4px}h2{font-size:17px;margin:28px 0 6px}h3{font-size:13px;color:var(--t2);margin:14px 0 2px;font-weight:600}
.muted,.gen{color:var(--t2);font-size:12.5px}.tiles{display:grid;grid-template-columns:minmax(0,1fr);gap:10px;margin:14px 0}
.tile{background:var(--card);border-radius:8px;padding:10px 12px}.tile .k{color:var(--t2);font-size:12px}.tile .v{font-size:24px;font-weight:600}.tile .s{color:var(--t2);font-size:12px}
svg{width:100%;height:auto;display:block;overflow:visible}.grid{stroke:var(--grid);stroke-width:1}.ax{fill:var(--mu);font-size:11px}.lb,.val{fill:var(--t2);font-size:12px}
.s1,.f-opus{fill:var(--m1);stroke:var(--m1)}.s2,.f-fable{fill:var(--m2);stroke:var(--m2)}.s3,.f-haiku{fill:var(--m3);stroke:var(--m3)}.s4,.f-sonnet{fill:var(--m4);stroke:var(--m4)}
rect[class^="f-"],rect.s1,rect.s2,rect.s3,rect.s4{stroke:none}.band{stroke-width:3;stroke-linecap:round;opacity:.45}.pt{stroke:var(--bg);stroke-width:2}
.d1{fill:var(--d1);stroke:var(--d1)}.d2{fill:var(--d2);stroke:var(--d2)}.d3{fill:var(--d3);stroke:var(--d3)}.d4{fill:var(--d4);stroke:var(--d4)}.d5{fill:var(--d5);stroke:var(--d5)}.d6{fill:var(--d6);stroke:var(--d6)}.d7{fill:var(--d7);stroke:var(--d7)}.dold{fill:var(--mu);stroke:var(--mu)}
.ref{stroke:var(--mu);stroke-width:1;stroke-dasharray:4 3}.now{pointer-events:none}.mean{stroke:var(--t1);stroke-width:2;stroke-linecap:round}.legend i.d1{background:var(--d1)}.legend i.d2{background:var(--d2)}.legend i.d3{background:var(--d3)}.legend i.d4{background:var(--d4)}.legend i.d5{background:var(--d5)}.legend i.d6{background:var(--d6)}.legend i.d7{background:var(--d7)}.legend i.dold{background:var(--mu)}.legend i.mean{background:var(--t1);height:2px;vertical-align:middle}
path.trend{fill:none;stroke:var(--t1);stroke-width:2;stroke-linejoin:round;pointer-events:none}path.tband{fill:var(--t1);fill-opacity:.08;stroke:none;pointer-events:none}.legend i.trend{background:var(--t1);height:2px;vertical-align:middle}
path.sus,rect.out{fill:var(--bg);stroke:var(--t1);stroke-width:2}.legend i.out{background:none;border:2px solid var(--t1);box-sizing:border-box}.legend i.sus{background:none;border:2px solid var(--t1);transform:rotate(45deg) scale(.8);box-sizing:border-box}
.hit{fill:transparent;stroke:none}.hit:hover{fill:var(--t1);fill-opacity:.05}
.hrbg{fill:transparent;stroke:none}.hr:hover .hrbg{fill:var(--t1);fill-opacity:.06}.hr .hit:hover{fill-opacity:0}
nav.tabs{display:flex;flex-wrap:wrap;gap:4px 6px;margin:10px 0 0;border-bottom:1px solid var(--grid)}nav.tabs label{display:inline-flex;align-items:center;padding:8px 14px;cursor:pointer;color:var(--t2);border-bottom:2px solid transparent;font-size:14px;font-weight:600}
.tabp{display:none}.frame{display:flex;align-items:center;justify-content:center;min-height:120px;border:1px dashed var(--grid);border-radius:8px;margin:6px 0}.empty{color:var(--t2);font-size:13px;text-align:center;padding:12px}
svg.srv{max-width:960px}.legend{display:flex;flex-wrap:wrap;gap:2px 14px;font-size:12px;color:var(--t2);margin:4px 0}.legend i{display:inline-block;width:10px;height:10px;border-radius:2px;margin-right:5px;background:currentColor}
.legend i.f-opus,.legend i.s1{background:var(--m1)}.legend i.f-fable,.legend i.s2{background:var(--m2)}.legend i.f-haiku,.legend i.s3{background:var(--m3)}.legend i.f-sonnet,.legend i.s4{background:var(--m4)}
table{border-collapse:collapse;font-size:12px;margin:6px 0;width:100%}th,td{text-align:left;padding:3px 6px;border-bottom:1px solid var(--grid)}th{color:var(--t2);font-weight:600}
table.wide{display:block;overflow-x:auto}details{margin:6px 0}summary{cursor:pointer;color:var(--t2);font-size:12.5px}
.warn{color:var(--warn)}.ok{color:var(--ok)}figure.slot{margin:6px 0}.qm-in{position:absolute;opacity:0;pointer-events:none}#qm-est:checked ~ main .q-usd,#qm-usd:checked ~ main .q-est{display:none}.qmode{display:flex;gap:4px;margin-top:12px}.qmode label{padding:6px 12px;cursor:pointer;color:var(--t2);border-bottom:2px solid transparent}#qm-est:checked ~ main .qmode label[for=qm-est],#qm-usd:checked ~ main .qmode label[for=qm-usd]{color:var(--t1);border-bottom-color:var(--t1)}.qhead{margin:4px 0 8px}#tip{position:fixed;pointer-events:none;background:var(--t1);color:var(--bg);font-size:12px;padding:4px 8px;border-radius:4px;display:none;max-width:420px;z-index:9}
.mbars{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,360px),1fr));gap:4px 22px;align-items:start}.mbars>.cap{grid-column:1/-1;margin:2px 0 0}.mbar{min-width:0}.mbar h3{margin:6px 0 2px}.card{min-width:0}.card h3{margin-top:4px}.cap{margin:2px 0 0}
.controls{display:flex;flex-direction:column;gap:2px;margin:10px 0 4px;position:sticky;top:0;background:var(--bg);z-index:5;padding:6px 0;border-bottom:1px solid var(--grid)}.ctl-row{display:flex;flex-wrap:wrap;gap:8px 28px;align-items:center}.controls .qmode{margin:0}
.rng,.tzpick,.cdpick{display:flex;flex-wrap:wrap;gap:4px;align-items:center;font-size:12.5px;margin:4px 0 8px}.rng button,.tzpick button,.cdpick button{font:inherit;background:none;border:1px solid var(--grid);border-radius:4px;color:var(--t2);padding:3px 9px;cursor:pointer}
.rng button.on,.tzpick button.on,.cdpick button.on{color:var(--t1);border-color:var(--t1);font-weight:600}.rng input,.cdpick input{font:inherit;color:var(--t1);background:var(--card);border:1px solid var(--grid);border-radius:4px;padding:2px 4px}.cust{margin-left:8px}.r-shown,.cd-shown{margin-left:8px}
table.fc{width:auto;font-size:13px}table.fc td,table.fc th{padding:4px 12px}tr.fc.warn td{color:var(--warn);font-weight:600}h2{border-top:1px solid var(--grid);padding-top:14px}
.tokpick>label{display:inline-block;padding:4px 10px;cursor:pointer;color:var(--t2);border-bottom:2px solid transparent}.tokpick>input:checked+label{color:var(--t1);border-bottom-color:var(--t1)}.cols{display:grid;grid-template-columns:repeat(var(--n,1),minmax(0,1fr));gap:4px 26px;align-items:start}
.cols>.rowh{grid-column:1/-1;font-size:13px;color:var(--t2);font-weight:600;margin:14px 0 0}.cols>.rowc{grid-column:1/-1;margin:0 0 4px}
.cols>figure.slot{min-width:0;margin:2px 0}.full{margin-top:6px}
.acc{background:var(--card);border-radius:8px;padding:10px 12px}.acc .nm{font-weight:600}
.qrow{display:grid;grid-template-columns:auto 1fr;gap:2px 12px;margin-top:6px;align-items:baseline}.qrow .v{font-size:22px;font-weight:600}
.qrow .s{display:flex;flex-direction:column;color:var(--t2);font-size:12px}.verdict.warn{color:var(--warn);font-weight:600}
.legend i.off{background:none;width:0;height:0;border-radius:0;border-left:5px solid transparent;border-right:5px solid transparent;border-bottom:9px solid var(--t1)}
.u-legend{display:none}.u-cursor-y{display:none}.u-cursor-x{border-right:1px solid var(--mu)!important}  /* crosshair solid: dashes are reserved for forecast and markers */
#tip .r{display:flex;gap:6px;align-items:center;white-space:nowrap}#tip .r i{display:inline-block;width:12px;border-top:2px solid}#tip .r i.d{border-top-style:dashed}#tip .r i.p{width:6px;height:6px;border:0;border-radius:50%}
:root{--ic-claude:#c8623f}:root[data-theme="dark"]{--ic-claude:#d97757}@media (prefers-color-scheme:dark){:root:not([data-theme="light"]){--ic-claude:#d97757}}
svg.icdefs{position:absolute;width:0;height:0}svg.ic{display:inline-block;width:1.05em;height:1.05em;vertical-align:-.16em;margin-right:.35em;flex:none}svg use{color:var(--t1)}%BADGECSS%
.plath{font-size:15px;color:var(--t1);margin:16px 0 4px}.plath a{color:inherit;text-decoration:none}.plath a:hover{text-decoration:underline}.colh{font-weight:600;font-size:13px;border-bottom:1px solid var(--grid);padding:6px 0 4px;min-width:0}
.acc{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,210px),1fr));gap:12px 20px}.meter{min-width:0}.mk{font-size:12.5px;color:var(--t1);font-weight:600}.mv{font-size:24px;font-weight:600;margin-top:2px}.mv small{font-size:12px;font-weight:400;color:var(--t2);margin-left:8px}
.mbarw{position:relative;height:6px;border-radius:3px;background:var(--grid);margin:4px 0 5px}.mbarw i{display:block;height:100%;border-radius:3px;background:var(--qu)}.mtick{position:absolute;top:-3px;bottom:-3px;width:2px;padding:0 3px;margin-left:-4px;background:var(--t1);background-clip:content-box}.ms{display:flex;flex-direction:column;color:var(--t2);font-size:12px}
rect.mag{fill:var(--t2)}table.pspend td:nth-child(n+2),table.pspend th:nth-child(n+2){text-align:right;font-variant-numeric:tabular-nums}.unpriced{color:var(--warn);font-size:12.5px}table.pkind td:nth-child(n+2),table.pkind th:nth-child(n+2),table.ptask td:nth-child(n+2),table.ptask th:nth-child(n+2),table.psess td:nth-child(n+5),table.psess th:nth-child(n+5){text-align:right;font-variant-numeric:tabular-nums}.ptok{margin:4px 0}.full>figure.slot{min-width:0}
@media (max-width:720px){body{padding:12px}.controls{position:static}.cols{grid-template-columns:minmax(0,1fr)}.cols>figure.slot::before{content:attr(data-acct);display:block;font-size:12px;color:var(--t2);font-weight:600}.rng input,.cdpick input{max-width:150px}.cust{margin-left:0}table{display:block;overflow-x:auto}table.fc td,table.fc th,table.pspend td,table.pfit td,table.pkind td,table.ptask td,table.punp td:not(:last-child){white-space:nowrap}table.punp td:last-child{min-width:260px}.full{overflow-x:auto}svg.srv{min-width:560px}}
%TOKCSS%
%TABCSS%
table.conv td:nth-child(n+5),table.conv th:nth-child(n+5){text-align:right;font-variant-numeric:tabular-nums}table.conv td:first-child{min-width:150px}.sumnote{margin:2px 0 6px}
@media print{.controls{position:static}details{display:block}}
</style></head><body>%ICONS%%MODE%<main><h1>%TITLE%</h1><div class="gen">%GEN%</div>%TABS%%CONTROLS%%BODY%</main><div id="tip"></div>
<script type="application/json" id="qdata">%DATA%</script>
<script>%ULIBJS%</script><script>%JS%</script><script>(function(){var K='qmode',E=document.getElementById('qm-est'),U=document.getElementById('qm-usd');
function rd(){try{return localStorage.getItem(K)}catch(e){return null}}
function wr(v){try{localStorage.setItem(K,v)}catch(e){}}
if(rd()==='usd'){U.checked=true}
E.addEventListener('change',function(){wr('est')});U.addEventListener('change',function(){wr('usd')});})();</script></body></html>"""
TOK_MAX = 24  # token-type switch: CSS rules for this many models per pool (a pool past it shows the rest only under "all")
TOK_CSS = '.tokpick>input:checked:not([data-i="all"])~.ptok{display:none}' + "".join(f'.tokpick>input[data-i="{i}"]:checked~.ptok[data-i="{i}"]{{display:block}}' for i in range(TOK_MAX))  # each selector carries the same specificity + an attribute more than the hide rule

# Page script: draws every chart slot from qdata for the group's range and the page time zone. Quota, hourly and spend charts are uPlot (inlined; one instance per slot, x shared by a row, synced crosshair);
# time of day stays SVG in the collapsed detail. Every chart stamps what it drew into data-stamp (quota_report_check reads it back: y max, forecast segment, end label, reset, run-out, now, trend).
# Initial state: DEFAULT_RANGE / TZ_DEFAULT, overridden by the URL hash (#r5=all&r7=7d&tz=utc&theme=dark; custom = r5=<from>-<to> epoch s); #selftest runs the hover check.
PAGE_JS = r"""(function(){
const D=JSON.parse(document.getElementById('qdata').textContent),G=D.geom,R=D.rules,T=D.T;
const SRC=b=>b.dataset.pool==='*all'?D.all:D.pools[b.dataset.pool];  // a slot's pool block (line, fc, ranges, hourly, icons, stacks); "*all" = the All tab's stacks
const ics=(S,a)=>((S.icons||{})[a]||[]).map(n=>`<svg class="ic" aria-hidden="true"><use href="#ic-${n}"></use></svg>`).join('');  // platform marks of one account or group (quota_report.icon)
const ZONE={local:undefined,utc:'UTC',pt:'America/Los_Angeles'},FC={},st={};
const H=new URLSearchParams(location.hash.slice(1));let tz=R.TZ_DEFAULT;
if(H.get('theme'))document.documentElement.dataset.theme=H.get('theme');
if(ZONE.hasOwnProperty(H.get('tz')))tz=H.get('tz');
for(const g in D.all.ranges){const v=H.get('r'+g[0]),m=v&&v.match(/^(\d+)-(\d+)$/);st[g]=m?{k:'custom',a:+m[1],b:+m[2]}:{k:D.presets.some(p=>p[0]===v)?v:D.all.ranges[g].def}}
const CD_PRESETS=['today','yesterday','7d','30d','all'];
const PMARK={claude:'claude',codex:'openai',antigravity:'antigravity'},PNAME={claude:'Claude',codex:'Codex',antigravity:'Antigravity'},PCLS={claude:'s1',codex:'s2',antigravity:'s3'};
const BRANDS=[['claude',/claude|opus|fable|haiku|sonnet/i],['openai',/gpt|codex|openai/i],['gemini',/gemini/i]];
let cdSt={k:'all'};
{const v=H.get('cd'),m=v&&v.match(/^(\d{4}-\d{2}-\d{2})\.\.(\d{4}-\d{2}-\d{2})$/);
 if(m&&m[1]<=m[2])cdSt={k:'custom',a:m[1],b:m[2]};else if(CD_PRESETS.includes(v))cdSt={k:v}}
function parts(t){let f=FC[tz];if(!f)f=FC[tz]=new Intl.DateTimeFormat('en-GB',{timeZone:ZONE[tz],year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
const o={};for(const p of f.formatToParts(new Date(t*1000)))o[p.type]=p.value;return o}
const md=t=>{const p=parts(t);return p.month+'-'+p.day},hm=t=>{const p=parts(t);return p.hour+':'+p.minute},mdhm=t=>md(t)+' '+hm(t),ymd=t=>{const p=parts(t);return p.year+'-'+p.month+'-'+p.day};
const shiftYmd=(s,d)=>{const [y,m,day]=s.split('-').map(Number);return new Date(Date.UTC(y,m-1,day+d)).toISOString().slice(0,10)};
const esc=s=>String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/"/g,'&quot;'),fill=(s,o)=>s.replace(/\{(\w+)\}/g,(m,k)=>k in o?o[k]:m);
const f1=v=>v.toFixed(1),f2=v=>v.toFixed(2),g6=v=>String(+v.toPrecision(6)),css=n=>getComputedStyle(document.documentElement).getPropertyValue(n).trim();
const el=(tag,cls,txt)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(txt!=null)e.textContent=txt;return e};
const tip=document.getElementById('tip'),SYNC=uPlot.sync('q');let lastEv=null,charts=[];
addEventListener('error',e=>{const p=el('pre',null,'ERR '+e.message+' @'+e.lineno);p.id='jserror';document.body.append(p)});  // a script error stays visible in the DOM dump; quota_report_check fails on it
addEventListener('mousemove',e=>{lastEv=e},{passive:true,capture:true});  // capture: runs before uPlot's own listener, so the hook sees this event
function niceMax(v){if(v<=0)return 1;for(let e=-4;e<6;e++)for(const m of [1,2,2.5,5]){const c=m*10**e;if(c>=v)return c}return v}
function stepAt(win,t){for(const w of win){if(t<w[0][0]||t>w[w.length-1][0])continue;let v=w[0][1];for(const p of w){if(p[0]>t)break;v=p[1]}return v}return null}
const fcOf=(S,a,q)=>S.fc.find(f=>f.acct===a&&f.quota===q);
function rEnd(g,a,S){const b=Math.max(D.now,...S.fc.filter(f=>f.quota===g).flatMap(f=>[f.et,f.reset]).filter(v=>v!=null));return b+R.RESET_PAD*Math.max(0,b-a)}  // right edge: latest of now, projection ends and every account's reset (short / full rows too), + RESET_PAD of the span from a: a reset is never on the border
function rng(g,S=D.all){const s=st[g],first=S.ranges[g].first;if(s.k==='custom'){const a=Math.max(s.a,first);return [a,Math.min(Math.max(s.b,s.a+3600),rEnd(g,a,S))]}
const sec=D.presets.find(p=>p[0]===s.k)[1],a=sec?Math.max(first,D.now-sec):first;return [a,rEnd(g,a,S)]}
// one y max per row (both accounts): the HOURLY_YMAX_Q quantile (nearest rank) of every in-range drawn value (points + trend); the max is not used: one near-zero trend spike set the old axis to $10000
function hourlyVals(g,S){const [a,b]=rng(g,S),v=[];for(const ac of S.accts){const d=S.hourly[g][ac];
 for(const p of d.pts)if(p[3]!=null&&p[0]+d.window/2>=a&&p[0]+d.window/2<=b)v.push(p[3]);
 for(const r of d.runs)if(r[2])for(let j=0;j<r[1].length;j++)if(r[1][j]>=a&&r[1][j]<=b&&r[2][j]!=null)v.push(r[2][j])}return v}
function hourlyMax(g,S){const v=hourlyVals(g,S).sort((x,y)=>x-y);if(!v.length)return 1;const i=Math.min(v.length-1,Math.max(0,Math.ceil(R.HOURLY_YMAX_Q*v.length)-1));return niceMax(v[i]*(1+R.PCT_HEADROOM))}
// flag marks on canvas (ink stroke, surface fill): other client = hollow diamond, outlier = hollow square; off scale = triangle on the top edge
const FLAG_HIT=7;  // hover radius of a flag mark, CSS px (mark half-size 4.5 px x 1.3)
function flagShape(c,x,y,kind,dpr){const r=4.5*dpr;c.beginPath();if(kind==='other'){c.moveTo(x,y-r*1.3);c.lineTo(x+r*1.3,y);c.lineTo(x,y+r*1.3);c.lineTo(x-r*1.3,y);c.closePath()}else c.rect(x-r,y-r,2*r,2*r);c.fill();c.stroke()}
function offMark(c,x,y,dpr){c.beginPath();c.moveTo(x,y);c.lineTo(x+4.5*dpr,y+8*dpr);c.lineTo(x-4.5*dpr,y+8*dpr);c.closePath();c.fill()}
const stamp=(box,o)=>{box.dataset.stamp=JSON.stringify({...o,cw:box.clientWidth})},sw=(c,dash)=>dash?`<i style="width:16px;height:0;background:none;border-top:2px dashed ${c}"></i>`:`<i style="background:${c}"></i>`;
const leg=(items,marks)=>items?`<div class="legend"${marks?` data-marks="${marks.join(' ')}"`:''}>${items}</div>`:'',none=txt=>`<p class="muted nochart">${esc(txt)}</p>`;
const fcEndText=f=>f.st==='out'?fill(T.fc_end_out,{when:mdhm(f.out)}):fill(T.fc_end_at,{p:Math.round(f.eu)});
// tooltip: one div, rows built with textContent; the picked series leads
function showTip(e,head,rows,extra){tip.replaceChildren(el('div','t',head));for(const r of rows){const d=el('div','r '+(r.pick?'pick':'other')),k=el('i',r.dash?'d':(r.pt?'p':''));
 if(r.pt)k.style.background=r.col;else k.style.borderTopColor=r.col;d.append(k,el(r.pick?'b':'span',null,r.v),el('span',null,r.lab));tip.append(d)}
 if(extra)tip.append(el('div','x',extra));tip.style.display='block';tip.style.left=Math.min(e.clientX+14,innerWidth-tip.offsetWidth-8)+'px';tip.style.top=(e.clientY+16)+'px'}
// uPlot options: x = time, crosshair synced by value, nearest-series focus by true pointer distance (SER.at = the series' value at the pointer's time)
function axes(yfmt,yt){const m=css('--mu'),g=css('--grid');return [
 {stroke:m,grid:{stroke:g,width:1},ticks:{show:false},space:80,font:'11px system-ui',values:(u,sp,ax,space,incr)=>sp.map(t=>t==null?'':(incr>=86400||hm(t)==='00:00')?md(t):hm(t))},
 {stroke:m,grid:{stroke:g,width:1},ticks:{show:false},size:46,font:'11px system-ui',values:(u,sp)=>{yt.v=sp;return sp.map(yfmt)}}]}
function chartOpts(box,yfmt,series,yr,xr,SER,draw,customTip,hgt,yt,hit){let pick=1;
const o={width:Math.max(320,box.clientWidth),height:hgt,padding:[10,10,0,0],legend:{show:false},series,axes:axes(yfmt,yt),scales:{x:{time:true,range:()=>xr},y:{range:()=>yr}},
 cursor:{sync:{key:SYNC.key,setSeries:false},drag:{x:false,y:false},points:{size:8,one:true},
  focus:{prox:SER?1e6:-1,dist:SER?((u,si,di,vp,cp)=>{const S=SER[si-1];if(!S)return Infinity;const v=S.at(u.posToVal(u.cursor.left,'x'));return v==null?Infinity:Math.abs(u.valToPos(Math.min(v,yr[1]),'y')-cp)}):undefined}},
 focus:{alpha:0.25},
 hooks:{draw:[draw],setSeries:[(u,i,op)=>{if(op&&op.focus&&i!=null)pick=i}],
  setCursor:[u=>{const e=lastEv;if(!e||!box.contains(e.target)||u.cursor.left==null||u.cursor.left<0){tip.style.display='none';return}
   if(hit&&hit(u,e))return;  // a flag mark shows its own tooltip (hit: true = handled)
   if(customTip){if(!customTip(u,e))tip.style.display='none';return}
   const t=u.posToVal(u.cursor.left,'x'),rows=[];let ex='';SER.forEach((S,k)=>{const v=S.at(t);if(v==null)return;rows.push({pick:k+1===pick,col:S.col,dash:S.dash,pt:S.pt,v:S.fmt(v),lab:S.lab});if(k+1===pick&&S.extra)ex=S.extra(t)});
   rows.sort((p,q)=>q.pick-p.pick);if(!rows.length){tip.style.display='none';return}showTip(e,mdhm(t),rows,ex)}]}};
if(tz!=='local')o.tzDate=ts=>uPlot.tzDate(new Date(ts*1e3),ZONE[tz]);return o}
// canvas marks: vertical line at t (dash = not measured / marker), horizontal cap line, labels at the plot top (rows) or beside a point (halo = surface colour)
function vline(u,t,col,w,dash){const x=Math.round(u.valToPos(t,'x',true))+.5,c=u.ctx,b=u.bbox,dpr=devicePixelRatio;if(x<b.left||x>b.left+b.width)return null;
 c.save();c.strokeStyle=col;c.lineWidth=w*dpr;c.setLineDash(dash.map(v=>v*dpr));c.beginPath();c.moveTo(x,b.top);c.lineTo(x,b.top+b.height);c.stroke();c.restore();return x}
function hline(u,v,col,txt){const y=Math.round(u.valToPos(v,'y',true))+.5,c=u.ctx,b=u.bbox,dpr=devicePixelRatio;c.save();c.strokeStyle=col;c.lineWidth=dpr;c.setLineDash([4*dpr,3*dpr]);c.beginPath();c.moveTo(b.left,y);c.lineTo(b.left+b.width,y);c.stroke();
 c.font=(11*dpr)+'px system-ui';c.textAlign='left';c.textBaseline='bottom';c.lineWidth=3*dpr;c.strokeStyle=css('--bg');c.strokeText(txt,b.left+4*dpr,y-2*dpr);c.fillStyle=col;c.fillText(txt,b.left+4*dpr,y-2*dpr);c.restore()}
function topLabels(u,labs){const c=u.ctx,dpr=devicePixelRatio,b=u.bbox;c.save();c.textBaseline='top';const placed=[];
 for(const L of labs.sort((p,q)=>p.x-q.x)){c.font=(L.bold?'600 ':'')+(11*dpr)+'px system-ui';const w=c.measureText(L.txt).width;let x=L.x+4*dpr,anc='left';
  if((L.left&&x-8*dpr-w>=b.left)||x+w>b.left+b.width){x=L.x-4*dpr;anc='right'}const x0=anc==='left'?x:x-w;let row=0;while(placed.some(p=>p.row===row&&x0<p.x1+6*dpr&&x0+w>p.x0-6*dpr))row++;placed.push({x0,x1:x0+w,row});
  const y=b.top+2*dpr+row*14*dpr;c.textAlign=anc;c.lineWidth=3*dpr;c.strokeStyle=css('--bg');c.strokeText(L.txt,x,y);c.fillStyle=L.col;c.fillText(L.txt,x,y)}c.restore()}
function pointLabel(u,t,v,txt,col,bold){const c=u.ctx,dpr=devicePixelRatio,b=u.bbox,x=u.valToPos(t,'x',true),y=u.valToPos(v,'y',true);c.save();c.font=(bold?'600 ':'')+(11*dpr)+'px system-ui';c.textBaseline='bottom';c.lineWidth=3*dpr;c.strokeStyle=css('--bg');
 const w=c.measureText(txt).width;let X=x+4*dpr,al='left';if(X+w>b.left+b.width){X=x-4*dpr;al='right'}c.textAlign=al;let Y=y-4*dpr;if(Y<b.top+11*dpr)Y=y+13*dpr;  // above the point; below it when that would leave the plot top (the top row holds now / reset / run-out)
 c.strokeText(txt,X,Y);c.fillStyle=col;c.fillText(txt,X,Y);c.restore()}
// quota % of one account (one column): used = solid step line (slot 5), Fable share = model hue 2 (step), forecast = slot 5 dashed; reset = muted dashed, run-out = slot 6 dashed, now = muted solid; 0-100 %
function quotaChart(box,a,key){const S0=SRC(box),q=key==='used5'?'5h':'7d',L=S0.line[key],s=L.ser.find(z=>z.a===a),fab=L.fable.find(z=>z.a===a),f=fcOf(S0,a,q),[x0,x1]=rng(q,S0),p1=v=>+v.toFixed(1),inR=t=>t!=null&&t>=x0&&t<=x1;
 const n=s.win.reduce((c,w)=>c+w.filter(p=>inR(p[0])).length,0);
 if(n<R.QUOTA_MIN_PTS){box.innerHTML=none(T.no_samples);return [n,0]}
 const fls=(L.flags||[]).filter(z=>z[3]===a&&inR(z[0])),cnt={other:0,outlier:0};for(const z of fls)cnt[z[2]]++;  // flagged intervals ending in range: [t1, value, kind, acct, tip, t0]
 const hit=(u,e)=>{const cx=u.cursor.left,cy=u.cursor.top;for(const z of fls)if(Math.hypot(u.valToPos(z[0],'x')-cx,u.valToPos(z[1],'y')-cy)<=FLAG_HIT){showTip(e,mdhm(z[5])+' – '+hm(z[0]),[{pick:true,col:css('--t1'),pt:0,dash:0,v:'',lab:z[4]}]);return true}return false};
 const p=f&&f.et!=null?[f.et,f.eu]:null,fcAt=t=>f.u+(p[1]-f.u)*(t-f.t)/(p[0]-f.t),xs=new Set();
 for(const w of s.win)for(const pt of w)xs.add(pt[0]);if(fab)for(const w of fab.win)for(const pt of w)xs.add(pt[0]);
 if(p){xs.add(f.t);xs.add(p[0]);for(let i=1;i<60;i++)xs.add(f.t+(p[0]-f.t)*i/60)}
 const X=[...xs].sort((u,v)=>u-v),used=X.map(t=>stepAt(s.win,t)),fv=fab?X.map(t=>stepAt(fab.win,t)):null,fcv=p?X.map(t=>t>=f.t&&t<=p[0]?fcAt(t):null):null;
 const qu=css('--qu'),qr=css('--qr'),fo=css('--m2'),mu=css('--mu');
 const lastUsed=()=>{let r=null;for(const w of s.win)for(const pt of w)if(pt[0]>=x0&&pt[0]<=D.now&&(!r||pt[0]>=r[0]))r=pt;return r};
 const ser=[{},{stroke:qu,width:2,paths:uPlot.paths.stepped({align:1}),points:{show:false}}],data=[X,used],SER=[{lab:T.key_used,col:qu,fmt:v=>p1(v)+' %',at:t=>stepAt(s.win,t)}];
 if(fv){ser.push({stroke:fo,width:2,paths:uPlot.paths.stepped({align:1}),points:{show:false}});data.push(fv);SER.push({lab:T.leg_fable7,col:fo,fmt:v=>f1(v)+' %',at:t=>stepAt(fab.win,t)})}
 if(fcv){ser.push({stroke:qu,width:2,dash:[6,4],points:{show:false},spanGaps:true});data.push(fcv);SER.push({lab:fill(T.leg_fc,{rt:f.rt}),col:qu,dash:1,fmt:v=>f1(v)+' %',at:t=>t>=f.t&&t<=p[0]?fcAt(t):null})}
 const draw=u=>{const labs=[],last=lastUsed();
  if(inR(D.now)){vline(u,D.now,mu,1,[]);labs.push({x:u.valToPos(D.now,'x',true),txt:fill(T.now,{hhmm:hm(D.now)})+(last?' · '+fill(T.lbl_used,{p:p1(last[1])}):''),col:mu,left:1})}  // left of the line: the reset / end labels sit at the right edge
  for(const [v,txt] of L.caps)if(fab)hline(u,v,mu,txt);
  if(f&&inR(f.reset)){const x=vline(u,f.reset,mu,1,[4,3]);if(x!=null)labs.push({x,txt:fill(T.fc_reset,{when:mdhm(f.reset)}),col:mu})}
  if(f&&f.st==='out'&&inR(f.out)){const x=vline(u,f.out,qr,1.5,[6,4]);if(x!=null)labs.push({x,txt:fcEndText(f),col:qr,bold:1})}
  const c=u.ctx,dpr=devicePixelRatio;c.save();c.strokeStyle=css('--t1');c.fillStyle=css('--bg');c.lineWidth=1.5*dpr;  // flags: hollow shape on the line at the interval's end
  for(const z of fls)flagShape(c,u.valToPos(z[0],'x',true),u.valToPos(z[1],'y',true),z[2],dpr);c.restore();
  topLabels(u,labs);
  if(p&&inR(p[0])&&f.st!=='out')pointLabel(u,p[0],p[1],fcEndText(f),qu,false)};
 const it=[['used',`<span data-mark="used">${sw(qu)}${ics(S0,a)}${esc(T.key_used)}</span>`]];  // legend = the marks this chart draws (checker: legend data-marks = stamp marks)
 if(fv)it.push(['fable',`<span data-mark="fable">${sw(fo)}${ics(S0,a)}${esc(T.leg_fable7)}</span>`]);
 if(fcv)it.push(['fc',`<span data-mark="fc">${sw(qu,1)}${esc(fill(T.leg_fc,{rt:f.rt}))}</span>`]);
 if(inR(D.now))it.push(['now',`<span data-mark="now"><i style="background:${mu};width:2px;height:10px"></i>${esc(T.leg_now)}</span>`]);
 if(f&&inR(f.reset))it.push(['reset',`<span data-mark="reset"><i style="background:none;width:0;height:12px;border-left:1px dashed ${mu}"></i>${esc(T.key_rst)}</span>`]);
 if(f&&f.st==='out'&&inR(f.out))it.push(['runout',`<span data-mark="runout"><i style="background:none;width:0;height:12px;border-left:2px dashed ${qr}"></i>${esc(T.key_run)}</span>`]);
 if(fab&&L.caps.length)it.push(['cap',`<span data-mark="cap"><i style="background:none;width:16px;height:0;border-top:1px dashed ${mu}"></i>${esc(T.key_cap)}</span>`]);
 if(cnt.other)it.push(['other',`<span data-mark="other"><i class="sus"></i>${esc(T.leg_other)}</span>`]);
 if(cnt.outlier)it.push(['outlier',`<span data-mark="outlier"><i class="out"></i>${esc(T.leg_outlier)}</span>`]);
 const mk=it.map(x=>x[0]);
 const yt={},u=new uPlot(chartOpts(box,v=>v+'%',ser,[0,100],[x0,x1],SER,draw,undefined,180,yt,hit),data,box);
 charts.push(u);box.uplot=u;const tk=yt.v||[100],seg=!!p&&f.t<x1&&p[0]>x0;
 const fl=fab?fab.win.flatMap(w=>w.filter(pt=>inR(pt[0]))).slice(-1)[0]:null;
 stamp(box,{ymax:100,yt:tk[tk.length-1],range:[x0,x1],n,now:inR(D.now)?D.now:null,wins:s.win.filter(w=>w.some(pt=>inR(pt[0]))).length,caps:fab?L.caps.map(c=>c[0]):[],fable:fl?[fl[0],fl[1]]:null,flags:cnt,marks:mk,
  fc:seg?[Math.max(f.t,x0),fcAt(Math.max(f.t,x0)),Math.min(p[0],x1),fcAt(Math.min(p[0],x1))]:null,
  end:p&&inR(p[0])?[p[0],p[1]]:null,end_label:p&&inR(p[0])?fcEndText(f):null,reset:f&&inR(f.reset)?f.reset:null,out:f&&f.st==='out'&&inR(f.out)?f.out:null});
 box.insertAdjacentHTML('beforeend',leg(it.map(x=>x[1]).join(''),mk));
 return [n,0]}
// hourly $/% of one account (one column): points = that hour's $/% (muted), trend = kernel ratio (ink; spend and Δ% sums over ±3 h) with its bootstrap 10-90 % band (clipped to the plot); hollow shapes = flagged hours; ▲ on the top edge = off scale (value above the row's axis; tooltip has the real value)
function hourlyChart(box,a,g,ymax){const S0=SRC(box),d=S0.hourly[g][a],w=d.window,[x0,x1]=rng(g,S0),inR=t=>t>=x0&&t<=x1,mu=css('--mu'),ink=css('--t1'),bg=css('--bg');
 const vis=d.pts.filter(p=>inR(p[0]+w/2)),pl=vis.filter(p=>p[3]!=null);
 if(!pl.length){box.innerHTML=none(vis.length?fill(T.nochart_nostep,{n:vis.length}):S0.platform==='claude'?T.nochart_none:T.nochart_few);return [0,0]}  // another platform leaves out hours with unpriced responses: "no hour above $" would be untrue there
 const runs=d.runs.filter(r=>r[2]);let ntr=0;
 for(const r of d.runs){const gr=r[1];if(r[2]){if(gr.filter(x=>inR(x)).length>=2)ntr=Math.max(ntr,r[0])}else if(gr[1]>=x0&&gr[0]<=x1)ntr=Math.max(ntr,r[0])}
 const xs=new Set(pl.map(p=>p[0]+w/2));for(const r of runs)for(const x of r[1])xs.add(x);
 const X=[...xs].sort((u,v)=>u-v),byT=new Map(pl.map(p=>[p[0]+w/2,p])),pvRaw=X.map(t=>{const p=byT.get(t);return p&&!p[6]?p[3]:null});
 const trAt=t=>{for(const r of runs){const gr=r[1],fit=r[2];if(t<gr[0]||t>gr[gr.length-1])continue;for(let j=1;j<gr.length;j++)if(t<=gr[j]){const a0=fit[j-1],a1=fit[j];if(a0==null||a1==null)return null;return a0+(a1-a0)*(t-gr[j-1])/(gr[j]-gr[j-1])}}return null};
 // values above the row axis are off scale: drawn clamped at the top edge (triangle), tooltips read the real values
 const trV=X.map(trAt),hasTr=ntr>=R.TREND_MIN_PTS&&X.some((t,j)=>inR(t)&&trV[j]!=null);  // no trend line below TREND_MIN_PTS, or with no value in view (the legend says why)
 const cl=v=>v==null?null:Math.min(v,ymax),pv=pvRaw.map(cl),tv=hasTr?trV.map(cl):trV.map(()=>null);
 const offPts=pl.filter(p=>p[3]>ymax),offTr=[];let prevOff=false;  // off-scale points; first in-range grid point of each off-scale trend stretch
 X.forEach((t,j)=>{const on=hasTr&&inR(t)&&trV[j]!=null&&trV[j]>ymax;if(on&&!prevOff)offTr.push(t);prevOff=on});
 const cnt={other:0,outlier:0};for(const p of vis)if(p[6])cnt[p[6]]++;
 const near=t=>{let b=null;for(const p of pl){const c=p[0]+w/2;if(Math.abs(c-t)<=w/2&&(!b||Math.abs(c-t)<Math.abs(b[0]+w/2-t)))b=p}return b};
 const bands=hasTr?runs.filter(r=>r[0]>=R.TREND_MIN_PTS&&r[3]&&r[1].filter((x,j)=>inR(x)&&r[3][j]!=null&&r[2][j]!=null).length>=2):[];  // trend runs whose band is drawn in range
 const ser=[{},{stroke:mu,width:0,paths:()=>null,points:{show:true,size:6,width:0,fill:mu,stroke:mu}},{stroke:ink,width:2,points:{show:false}}],data=[X,pv,tv];
 const SER=[{lab:T.key_hour,col:mu,pt:1,fmt:v=>'$'+f2(v),at:t=>{const p=near(t);return p&&!p[6]?p[3]:null},extra:t=>{const p=near(t);return p?mdhm(p[0])+' · '+fill(T.pt_tip,{s:f1(p[1]),du:p[2],r:f2(p[3]),lo:f2(p[4]),hi:p[5]==null?'∞':f2(p[5])})+(p[3]>ymax?' · '+T.leg_off:'')+(p[6]?' · '+T['flag_'+p[6]]:''):''}},
  {lab:T.key_trend,col:ink,fmt:v=>'$'+f2(v),at:trAt}];
 const draw=u=>{const c=u.ctx,dpr=devicePixelRatio,bx=u.bbox;if(inR(D.now))vline(u,D.now,mu,1,[]);
  c.save();c.beginPath();c.rect(bx.left,bx.top,bx.width,bx.height);c.clip();  // band and marks stay inside the plot (off-scale band ends reach the top edge only)
  c.fillStyle=ink;c.globalAlpha=0.08;
  for(const r of bands){const gr=r[1],lo=r[3],hi=r[4],segs=[];let cur=[];  // band drawn per run of consecutive values: a null (no value) breaks it
   gr.forEach((x,j)=>{if(lo[j]!=null&&r[2][j]!=null)cur.push(j);else{if(cur.length)segs.push(cur);cur=[]}});if(cur.length)segs.push(cur);
   for(const ok of segs){if(ok.length<2)continue;
   c.beginPath();ok.forEach((j,k)=>{const x=u.valToPos(gr[j],'x',true),y=u.valToPos(Math.min(hi[j]==null?ymax:hi[j],ymax),'y',true);k?c.lineTo(x,y):c.moveTo(x,y)});
   for(let k=ok.length-1;k>=0;k--){const j=ok[k];c.lineTo(u.valToPos(gr[j],'x',true),u.valToPos(Math.min(lo[j],ymax),'y',true))}c.closePath();c.fill()}}
  c.restore();c.save();c.strokeStyle=ink;c.fillStyle=bg;c.lineWidth=1.5*dpr;
  for(const p of pl){if(!p[6])continue;const t=p[0]+w/2;if(!inR(t))continue;flagShape(c,u.valToPos(t,'x',true),u.valToPos(Math.min(p[3],ymax),'y',true),p[6],dpr)}
  c.restore();c.save();c.fillStyle=ink;
  for(const p of offPts)offMark(c,u.valToPos(p[0]+w/2,'x',true),bx.top+dpr,dpr);
  for(const t of offTr)offMark(c,u.valToPos(t,'x',true),bx.top+dpr,dpr);
  c.restore()};
 const yt={},u=new uPlot(chartOpts(box,v=>'$'+(+v.toPrecision(3)),ser,[0,ymax],[x0,x1],SER,draw,undefined,180,yt),data,box);
 charts.push(u);box.uplot=u;const tk=yt.v||[ymax];
 // legend = the marks drawn (checker: legend data-marks = stamp marks); the stamp holds what was drawn (clamped trend), not the real values
 const mk=[],html=[],mark=(m,h)=>{mk.push(m);html.push(h)};
 if(pv.some(v=>v!=null))mark('point',`<span data-mark="point"><i style="background:${mu}"></i>${ics(S0,a)}${esc(T.key_hour)}</span>`);
 if(hasTr)mark('trend',`<span data-mark="trend"><i class="trend"></i>${T.leg_trend}</span>`);  // T.leg_trend holds HTML entities (inserted raw)
 else html.push(`<span>${esc(ntr>=R.TREND_MIN_PTS?T.notrend_nostep:fill(T.notrend_few,{k:ntr}))}</span>`);
 if(bands.length)mark('band',`<span data-mark="band"><i style="background:${ink};opacity:.25"></i>${esc(T.leg_band)}</span>`);
 if(offPts.length||offTr.length)mark('off',`<span data-mark="off"><i class="off"></i>${esc(T.leg_off)}</span>`);
 if(cnt.other)mark('other',`<span data-mark="other"><i class="sus"></i>${esc(T.leg_other)}</span>`);
 if(cnt.outlier)mark('outlier',`<span data-mark="outlier"><i class="out"></i>${esc(T.leg_outlier)}</span>`);
 if(inR(D.now))mark('now',`<span data-mark="now"><i style="background:${mu};width:2px;height:10px"></i>${esc(T.leg_now)}</span>`);
 stamp(box,{ymax,yt:tk[tk.length-1],range:[x0,x1],now:inR(D.now)?D.now:null,n:pl.length,flags:cnt,marks:mk,off:{pts:offPts.length,trend:offTr.length},
  trend:hasTr?X.map((t,j)=>inR(t)&&tv[j]!=null?[t,+tv[j].toFixed(4)]:null).filter(Boolean):null});
 box.insertAdjacentHTML('beforeend',leg(html.join(''),mk));
 return [pl.length,ntr]}
// spend per hour, stacked by model (hue = model), full width; hours with an unknown share (null) are not drawn, their tooltip says so
function spendChart(box,key){const S=SRC(box),[a,b]=rng('5h',S),fams=S.fams,col=i=>css(S.cols[i]),hs=S.spend[key].filter(h=>h[0]>=a&&h[0]<b);  // cols: a platform block's own hue per model
 if(!hs.length){box.innerHTML=none(T.no_spend);return [0,0]}
 const ok=hs.filter(h=>!h[1].includes(null)),X=hs.map(h=>h[0]+1800),cum=fams.map((f,i)=>hs.map(h=>h[1].slice(0,i+1).reduce((s,v)=>s+(v||0),0)));
 const ymax=niceMax(Math.max(1e-9,...ok.map(h=>h[1].reduce((s,v)=>s+(v||0),0)))),unit=key==='mtok'?' MTok':' %',fmt=key==='usd'?(v=>'$'+g6(v)):key==='mtok'?(v=>g6(v)):(v=>g6(v)+unit),tf=key==='usd'?(v=>'$'+f2(v)):(v=>f2(v)+unit);
 const ser=[{}],data=[X];
 for(let i=fams.length-1;i>=0;i--){const c=col(i);ser.push({stroke:c,fill:c,width:0,paths:uPlot.paths.bars({size:[0.86,60],align:0,gap:1}),points:{show:false}});data.push(cum[i])}
 const tipFn=(u,e)=>{const t=u.posToVal(u.cursor.left,'x'),i=hs.findIndex(h=>t>=h[0]&&t<h[0]+3600);if(i<0)return false;const h=hs[i],tot=h[1].reduce((s,v)=>s+(v||0),0);
  showTip(e,md(h[0])+' '+hm(h[0])+'–'+hm(h[0]+3600)+' · '+tf(tot),fams.map((f,k)=>({pick:0,col:col(k),pt:1,v:h[1][k]==null?'–':tf(h[1][k]),lab:f})).reverse(),h[1].includes(null)?fill(T.qm_hour_gap,{h:md(h[0])+' '+hm(h[0])}):'');return true};
 const yt={},u=new uPlot(chartOpts(box,fmt,ser,[0,ymax],[a,b],null,u=>{if(inR5(D.now,a,b))vline(u,D.now,css('--mu'),1,[])},tipFn,200,yt),data,box);
 charts.push(u);box.uplot=u;const tk=yt.v||[ymax];
 stamp(box,{ymax,yt:tk[tk.length-1],range:[a,b],now:inR5(D.now,a,b)?D.now:null,bars:hs.length,gaps:hs.length-ok.length});
 return [hs.length,0]}
// per-model quota estimate: one bar per model with spend (table order, hue = model), value label on each bar, hover = estimate / $ / $ share; 5h and 7d are two charts, never a dual axis
function modelBars(box,win){const S=SRC(box),MCo=f=>S.cols[S.fams.indexOf(f)]||'--mu',ms=S.models.filter(m=>m.usd>0),k=win==='5h'?'e5':'e7',o=win==='5h'?'e7':'e5',n=ms.length,vals=ms.map(m=>m[k]),shown=vals.filter(v=>v!=null);
 if(!shown.length){box.innerHTML=none(T.mb_none);return [0,0]}
 const X=ms.map((_,i)=>i),ser=[{}],data=[X],ymax=niceMax(Math.max(...shown)*(1+R.PCT_HEADROOM)),wn=w=>T[w==='e5'?'mb_win5':'mb_win7'];
 ms.forEach((m,i)=>{const c=css(MCo(m.fam));ser.push({stroke:c,fill:c,width:0,paths:uPlot.paths.bars({size:[0.5,60],align:0,gap:2}),points:{show:false}});data.push(ms.map((_,j)=>j===i?vals[i]:null))});
 const tipFn=(u,e)=>{const x=u.posToVal(u.cursor.left,'x'),i=Math.round(x);if(i<0||i>=n||Math.abs(x-i)>0.5)return false;const m=ms[i],c=css(MCo(m.fam)),pc=(v,lab,dpick)=>({pick:dpick,col:c,pt:1,v,lab});
  showTip(e,m.fam,[pc(m[k]==null?'–':f2(m[k])+' %',wn(k),1),pc(m[o]==null?'–':f2(m[o])+' %',wn(o),0),pc('$'+f2(m.usd),T.mb_usd,0),pc(f1(100*m.share)+' %',T.mb_share,0)],'');return true};
 const draw=u=>{ms.forEach((m,i)=>{if(vals[i]!=null)pointLabel(u,i,vals[i],f2(vals[i])+' %',css('--t1'),false)})};
 const yt={},op=chartOpts(box,v=>+v.toPrecision(3)+' %',ser,[0,ymax],[-0.5,n-0.5],null,draw,tipFn,170,yt);
 op.scales.x.time=false;op.axes[0].splits=()=>X;op.axes[0].values=(u,sp)=>sp.map(i=>ms[i]?ms[i].fam:'');op.cursor.sync={key:'mbars',setSeries:false};
 const u=new uPlot(op,data,box);charts.push(u);box.uplot=u;const tk=yt.v||[ymax];
 stamp(box,{ymax,yt:tk[tk.length-1],names:ms.map(m=>m.fam),vals:vals.map(v=>v==null?null:+v.toFixed(4)),bars:shown.length,gaps:n-shown.length});
 return [shown.length,0]}
const inR5=(t,a,b)=>t>=a&&t<=b;
// time of day (SVG, collapsed detail): every hour folded onto 0-24 h; colour = local date (d1-d7, older = dold)
function frame(e){const w=Math.max(G.MIN_W,Math.floor(e.clientWidth||0));return {w,cw:e.clientWidth||0,L:G.PAD_L,R:w-G.PAD_R,T:G.PAD_T,B:G.H-G.PAD_B}}
function svg(f,body,label){return `<svg viewBox="0 0 ${f.w} ${G.H}" data-w="${f.w}" data-cw="${f.cw}" role="img" aria-label="${esc(label)}">${body}</svg>`}
function axisY(f,ymax,n,fmt){let s='';for(let i=0;i<=n;i++){const y=f.B-(f.B-f.T)*i/n;s+=`<line class="grid" x1="${f.L}" x2="${f.R}" y1="${f1(y)}" y2="${f1(y)}"/><text class="ax" x="${f.L-6}" y="${f1(y+4)}" text-anchor="end">${fmt(ymax*i/n)}</text>`}return s}
function nowMark(f,x,label){const end=x>f.R-60,dx=end?-4:4;return `<g class="now" data-now="${f1(x)}"><line class="ref" x1="${f1(x)}" x2="${f1(x)}" y1="${f.T}" y2="${f.B}"/><text class="ax" x="${f1(x+dx)}" y="${f.T+10}" text-anchor="${end?'end':'start'}">${esc(fill(T.now,{hhmm:label}))}</text></g>`}
function band(f,x,p,sy,cls){return `<line class="band ${cls}" x1="${f1(x)}" x2="${f1(x)}" y1="${f1(sy(p[4]))}" y2="${f1(p[5]==null?f.T:sy(p[5]))}"/>`}
function trendPaths(grid,fit,lo,hi,idx,sx,sy,ymax){const c=v=>Math.min(Math.max(v,0),ymax),Y=v=>v==null?null:sy(c(v===Infinity?ymax:v));
 const runs=ok=>{const o=[];let cur=[];for(const j of idx){if(ok(j))cur.push(j);else if(cur.length){o.push(cur);cur=[]}}if(cur.length)o.push(cur);return o.filter(r=>r.length>=2)};
 const line=runs(j=>fit[j]!=null).map(r=>'M'+r.map(j=>`${f1(sx(grid[j]))},${f1(Y(fit[j]))}`).join('L')).join('');
 const bd=runs(j=>lo[j]!=null).map(r=>'M'+r.map(j=>`${f1(sx(grid[j]))},${f1(hi[j]==null?G.PAD_T:Y(hi[j]))}`).join('L')+'L'+r.slice().reverse().map(j=>`${f1(sx(grid[j]))},${f1(Y(lo[j]))}`).join('L')+'Z').join('');
 return [bd?`<path class="tband" d="${bd}"/>`:'',line?`<path class="trend" d="${line}"/>`:'']}
function tipPt(p){return fill(T.pt_tip,{s:f1(p[1]),du:p[2],r:f2(p[3]),lo:f2(p[4]),hi:p[5]==null?'∞':f2(p[5])})}
function todChart(e){const S=SRC(e),d=S.tod[e.dataset.key][e.dataset.acct],f=frame(e),pl=d.pts.filter(p=>p[3]!=null);
 if(!pl.length)return [0,0,none(d.n_all?fill(T.nochart_nostep,{n:d.n_all}):S.platform==='claude'?T.nochart_none:T.nochart_few)];
 const ymax=niceMax(Math.max(...pl.map(p=>p[3]))*(1+R.PCT_HEADROOM)),sx=h=>f.L+h/24*(f.R-f.L),sy=v=>f.B-Math.min(Math.max(v,0),ymax)/ymax*(f.B-f.T);
 const out=[axisY(f,ymax,4,v=>'$'+g6(v))];for(let h=0;h<=24;h+=3)out.push(`<text class="ax" x="${f1(sx(h))}" y="${G.H-G.PAD_B+16}" text-anchor="middle">${String(h).padStart(2,'0')}:00</text>`);
 const nd=Math.min(d.days.length,R.TOD_DAYS),shown=nd+(d.days.length>R.TOD_DAYS?1:0),step=0.8/Math.max(shown,1),by={};
 for(const p of pl){const hr=+parts(p[0]).hour,slot=Math.min(p[6],R.TOD_DAYS),c=p[6]<R.TOD_DAYS?'d'+(p[6]+1):'dold',x=sx(hr+0.5+(slot-(shown-1)/2)*step);
  (by[hr]=by[hr]||{m:[],s:0,du:0,n:0});const B=by[hr];B.s+=p[1];B.du+=p[2];B.n++;
  B.m.push(band(f,x,p,sy,c)+`<circle class="pt ${c}" cx="${f1(x)}" cy="${f1(sy(p[3]))}" r="4"/><rect class="hit" x="${f1(x-4)}" y="${f.T}" width="8" height="${f.B-f.T}" data-tip="${esc(mdhm(p[0])+' · '+tipPt(p))}"/>`)}
 for(const hr of Object.keys(by).map(Number).sort((x,y)=>x-y)){const B=by[hr];let mean='';
  if(B.n>=2){const m=B.s/B.du,x0=sx(hr+0.08),x1=sx(hr+0.92);mean=`<line class="mean" x1="${f1(x0)}" x2="${f1(x1)}" y1="${f1(sy(m))}" y2="${f1(sy(m))}"/><rect class="hit" x="${f1(x0)}" y="${f1(sy(m)-3)}" width="${f1(x1-x0)}" height="6" data-tip="${esc(fill(T.mean_tip,{hr:String(hr).padStart(2,'0'),n:B.n,m:f2(m)}))}"/>`}
  out.push(`<g class="hr"><rect class="hrbg" x="${f1(sx(hr))}" y="${f.T}" width="${f1(sx(hr+1)-sx(hr))}" height="${f.B-f.T}"/>${B.m.join('')}${mean}</g>`)}
 const tr=d.trend[tz];if(tr){const [bd,ln]=trendPaths(tr[0],tr[1],tr[2],tr[3],tr[0].map((g,j)=>j),sx,sy,ymax);out.splice(1,0,bd);out.push(ln)}
 const np=parts(D.now);out.push(nowMark(f,sx(+np.hour+np.minute/60),np.hour+':'+np.minute));
 const items=`<span>${esc(T.leg_days)}</span>`+d.days.slice(0,R.TOD_DAYS).map((x,i)=>`<span><i class="d${i+1}"></i>${esc(x)}</span>`).join('')+(d.days.length>R.TOD_DAYS?`<span><i class="dold"></i>${esc(T.leg_older)}</span>`:'')
  +`<span><i class="mean"></i>${T.leg_mean}</span>`+(tr?`<span><i class="trend"></i>${fill(T.leg_tod_trend,{n:d.ndays})}</span>`:`<span>${esc(fill(T.notrend_tod,{k:d.ntr}))}</span>`);
 return [pl.length,d.ntr,leg(items)+svg(f,out.join(''),e.dataset.slot)]}
// All tab conversation date filter: recomputes bars, order, fold, totals and table rows from per-hour additive bins in the page time zone
const icHtml=ns=>ns.map(n=>`<svg class="ic" aria-hidden="true"><use href="#ic-${n}"></use></svg>`).join('');
const mIcons=(p,m)=>{const b=BRANDS.filter(([,rx])=>rx.test(m)).map(([k])=>k);return b.length?b:[PMARK[p]]};
const svgIcs=(ns,x,y,sz=13)=>[...ns].reverse().map((n,k)=>`<use href="#ic-${n}" x="${f1(x-sz*(k+1))}" y="${f1(y)}" width="${sz}" height="${sz}"/>`).join('');
const pctTxtJs=v=>v==null?T.qm_none:v<R.EST_FLOOR?T.qm_small:f2(v)+' %';
const textCols=s=>[...s].reduce((n,c)=>n+(c.codePointAt(0)>=0x2E80?2:1),0);
function cutCols(s,cols){let n=0,o='';for(const c of s){n+=textCols(c);if(n>cols)break;o+=c}return o}
function convBarName(name,models,lim=46){const ms=models.join(', '),sep=' · ',rm=lim-textCols(sep)-textCols(ms);
 if(rm>=textCols(name))return name+sep+ms;if(rm>=8)return cutCols(name,rm-1)+'…'+sep+ms;return cutCols(cutCols(name,14)+'…'+sep+ms,lim)}
function cdBounds(){const td=ymd(D.now);if(cdSt.k==='all')return [null,null];if(cdSt.k==='today')return [td,td];
 if(cdSt.k==='yesterday'){const y=shiftYmd(td,-1);return [y,y]}if(cdSt.k==='7d')return [shiftYmd(td,-6),td];
 if(cdSt.k==='30d')return [shiftYmd(td,-29),td];return [cdSt.a,cdSt.b]}
function setCdHash(){const h=new URLSearchParams(location.hash.slice(1));
 if(cdSt.k==='all')h.delete('cd');else h.set('cd',cdSt.k==='custom'?cdSt.a+'..'+cdSt.b:cdSt.k);
 try{history.replaceState(null,'',h.toString()?'#'+h.toString():location.pathname+location.search)}catch(e){}}
function convPctAgg(bins,wi,multi,seg){const ord=[],by=new Map();
 for(const b of bins)for(const e of b[5]){const ac=e[0];if(!by.has(ac)){ord.push(ac);by.set(ac,{v:0,why:'',few:new Map()})}
  const s=by.get(ac),[val,w,fs]=e[wi+1];
  if(w==='unp')s.why='unp';
  else if(w==='few'){if(s.why!=='unp')s.why='few';for(const [m,n] of fs)if(!s.few.has(m))s.few.set(m,n)}
  else if(w==='free'){if(!s.why)s.why='free'}
  else if(val!=null)s.v+=val}
 const segs=ord.map(ac=>{const s=by.get(ac),pre=multi?fill(seg==='grp'?T.grp_seg:T.acct_seg,{a:ac}):'';
  let txt,dn='',dv='';
  if(!s.why){txt=pctTxtJs(s.v);dv=s.v.toFixed(6)}
  else if(s.why==='unp'){txt=T.conv_unp}
  else if(s.why==='free'){txt=T.conv_free}
  else if(s.why==='few'){if(s.few.size){txt=fill(T.conv_few,{items:[...s.few].map(([m,n])=>fill(T.conv_few_m,{m,n,k:R.MIN_ACCT_INTERVALS})).join(T.sep)});dn=String(Math.min(...s.few.values()))}else txt=T.conv_band}
  return {plain:pre+txt,html:'<span class=' + `"cpct" data-acct="${esc(ac)}" data-why="${s.why}" data-n="${dn}" data-v="${dv}">${esc(pre+txt)}</span>`}});
 return {plain:segs.map(s=>s.plain).join(T.seg_sep),html:segs.map(s=>s.html).join(T.seg_sep)}}
function renderConv(root){
 const flt=root.querySelector('.cdpick'),barBox=root.querySelector('[data-block="conv-bars"]'),tblBox=root.querySelector('[data-block="conv"]'),tb0=D.tabs[root.dataset.tab];
 if(!flt||!tb0)return;
 const tok=!!tb0.tok,src=[].concat(...tb0.pools.map(k=>D.pools[k].conv)),[a,b]=cdBounds(),rows=[];let dMin=null,dMax=null;
 for(const r of src){
  if(r.bins){for(const bn of r.bins){const d=ymd(bn[0]);if(!dMin||d<dMin)dMin=d;if(!dMax||d>dMax)dMax=d}}
  if(cdSt.k==='all'&&!r.bins){rows.push({p:r.p,proj:r.proj,name:r.name,models:r.models,usd:r.usd,priced:!!r.priced,mtok:r.mtok,p5:{plain:r.p5,html:'<span class=' + `"cpct" data-acct="" data-why="" data-n="" data-v="">${esc(r.p5)}</span>`},p7:{plain:r.p7,html:'<span class=' + `"cpct" data-acct="" data-why="" data-n="" data-v="">${esc(r.p7)}</span>`}});continue}
  if(!r.bins)continue;
  const bs=a==null?r.bins:r.bins.filter(bn=>{const d=ymd(bn[0]);return d>=a&&d<=b});
  if(!bs.length)continue;
  let usd=0,priced=false,mtok=0;const ms=[];
  for(const bn of bs){usd+=bn[1];if(bn[2])priced=true;mtok+=bn[3];for(const m of bn[4])if(!ms.includes(m))ms.push(m)}
  const nonadd=r.nonadd&&cdSt.k!=='all',na={plain:'–',html:'<span class=' + `"cpct" data-acct="" data-why="nonadd" data-n="" data-v="" title="${esc(T.conv_nonadd)}">–</span>`};
  rows.push({p:r.p,proj:r.proj,name:r.name,models:ms,usd,priced,mtok,p5:nonadd?na:convPctAgg(bs,0,r.multi,r.seg),p7:nonadd?na:convPctAgg(bs,1,r.multi,r.seg)})}
 rows.sort((x,y)=>tok?((y.mtok-x.mtok)||(y.usd-x.usd)):((y.usd-x.usd)||(y.mtok-x.mtok)));
 const totUsd=rows.reduce((s,r)=>s+r.usd,0),totMt=rows.reduce((s,r)=>s+r.mtok,0);
 flt.dataset.cd=cdSt.k;flt.dataset.tz=tz;flt.dataset.from=a||'';flt.dataset.to=b||'';
 for(const btn of flt.querySelectorAll('button[data-cd]'))btn.classList.toggle('on',btn.dataset.cd===cdSt.k);
 const fi=flt.querySelector('.cd-from'),ti=flt.querySelector('.cd-to');
 if(fi){fi.value=a||dMin||'';fi.setAttribute('value',fi.value)}
 if(ti){ti.value=b||dMax||'';ti.setAttribute('value',ti.value)}
 const rngTxt=a==null?T.cd_all:(a===b?a:a+' → '+b),sh=flt.querySelector('.cd-shown');
 if(sh){sh.dataset.n=String(rows.length);sh.dataset.usd=totUsd.toFixed(6);sh.dataset.mtok=totMt.toFixed(6);sh.textContent=fill(T.cd_shown,{rng:rngTxt,n:rows.length,tot:tok?f2(totMt)+' MTok':'$'+f2(totUsd)})}
 if(!barBox||!tblBox)return;  // no conversation in this tab at all: its bars and table items hold their empty state
 if(!rows.length){barBox.innerHTML=`<h3>${esc(tok?T.h_conv_bars_tok:T.h_conv_bars)}</h3><p class="muted nochart">${esc(T.conv_empty)}</p>`}
 else{
  const top=D.conv_top||15,head=rows.slice(0,top),rest=rows.slice(top),items=[],W=960,L=320,RR=300,rh=24;
  for(const r of head){const ut=tok?f2(r.mtok)+' MTok':(r.priced?'$'+f2(r.usd):'–'),lab=esc(`${ut} · 5h ${r.p5.plain} · 7d ${r.p7.plain}`),tip=fill(T.conv_bar_tip,{p:PNAME[r.p],lab:r.name,models:r.models.join(', '),usd:ut,p5:r.p5.plain,p7:r.p7.plain});
   items.push({name:convBarName(r.name,r.models),v:tok?r.mtok:r.usd,cls:PCLS[r.p]||'mag',tip,lab,ics:[PMARK[r.p]],extra:`data-bar="conv" data-platform="${r.p}" data-usd="${r.usd.toFixed(6)}" data-mtok="${r.mtok.toFixed(6)}" data-priced="${r.priced?1:0}" data-models="${esc(r.models.join('|'))}" data-n="1"`})}
  if(rest.length){const rc=rest.reduce((s,r)=>s+r.usd,0),rm=rest.reduce((s,r)=>s+r.mtok,0),rtxt=tok?f2(rm)+' MTok':'$'+f2(rc);items.push({name:fill(T.conv_other,{n:rest.length}),v:tok?rm:rc,cls:'s4',tip:fill(T.conv_other_tip,{n:rest.length,c:rtxt}),lab:esc(rtxt),ics:[],extra:`data-bar="other" data-platform="" data-usd="${rc.toFixed(6)}" data-mtok="${rm.toFixed(6)}" data-priced="1" data-models="" data-n="${rest.length}"`})}
  const h=G.PAD_T+rh*items.length+G.PAD_B,xmax=niceMax(Math.max(...items.map(it=>it.v))),fmt=tok?(xmax>=4?(v=>v.toFixed(0)+' MTok'):(v=>f2(v)+' MTok')):(xmax>=4?(v=>'$'+v.toFixed(0)):(v=>'$'+f2(v))),out=[];
  for(let i=0;i<5;i++){const x=L+(W-L-RR)*i/4;out.push(`<line class="grid" x1="${f1(x)}" x2="${f1(x)}" y1="${G.PAD_T}" y2="${h-G.PAD_B}"/><text class="ax" x="${f1(x)}" y="${h-G.PAD_B+16}" text-anchor="middle">${fmt(xmax*i/4)}</text>`)}
  items.forEach((it,k)=>{const y=G.PAD_T+rh*k,bw=it.v/xmax*(W-L-RR),short=it.name.length<=46?it.name:it.name.slice(0,45)+'…';
   out.push(svgIcs(it.ics,L-8,y+rh/2-7)+`<text class="lb" x="${L-8-16*it.ics.length}" y="${y+rh/2+4}" text-anchor="end">${esc(short)}</text><rect class="${it.cls}" x="${L}" y="${y+4}" width="${f1(Math.max(bw,1))}" height="${rh-8}" rx="2"/><text class="val" x="${f1(L+bw+6)}" y="${y+rh/2+4}">${it.lab}</text><rect class="hit" x="0" y="${y}" width="${W}" height="${rh}" data-tip="${esc(it.tip)}" ${it.extra}/>`)});
  const plats=[...new Set(head.map(r=>r.p))],lg='<div class="legend">'+plats.map(p=>`<span><i class="${PCLS[p]||'mag'}"></i>${icHtml([PMARK[p]])}${PNAME[p]}</span>`).join('')+(rest.length?`<span><i class="s4"></i>${esc(T.leg_other_sess)}</span>`:'')+'</div>';
  barBox.innerHTML=`<h3>${esc(tok?T.h_conv_bars_tok:T.h_conv_bars)}</h3><svg class="srv" viewBox="0 0 ${W} ${h}" role="img" aria-label="${esc(tok?T.aria_conv_bars_tok:T.aria_conv_bars)}">${out.join('')}</svg>`+lg}
 const sum=tblBox.querySelector('details>summary'),tb=tblBox.querySelector('tbody.conv-body');
 if(sum)sum.textContent=fill(T.conv_open,{n:rows.length});
 if(tb)tb.innerHTML=rows.map(r=>'<tr class=' + `"conv" data-platform="${r.p}" data-usd="${r.usd.toFixed(6)}" data-mtok="${r.mtok.toFixed(6)}" data-models="${esc(r.models.join('|'))}"><td>${r.models.map(m=>icHtml(mIcons(r.p,m))+esc(m)).join(' ')}</td><td>${icHtml([PMARK[r.p]])}${PNAME[r.p]}</td><td>${esc(r.proj)}</td><td>${esc(r.name)}</td><td>${r.priced?f2(r.usd):'–'}</td><td>${f2(r.mtok)}</td><td>${r.p5.html}</td><td>${r.p7.html}</td></tr>`).join('')}
// lazy per tab: a tab's slots render on its first show (a hidden chart has no width) and again after a range / zone / mode / size change; gen counts those changes, done[tab] = the gen it was drawn at
const TABS=[...document.querySelectorAll('.tab-in')],K='qtab',pane=k=>[...document.querySelectorAll('.tabp')].find(e=>e.dataset.tab===k)||null,done={};let gen=0;
const curTab=()=>{const r=TABS.find(x=>x.checked);return r?r.value:null};
function renderTab(k){const P=pane(k)||document;charts=charts.filter(u=>{if(P.contains(u.root)){u.destroy();return false}return true});
 for(const b of P.querySelectorAll('figure.slot')){b.replaceChildren();delete b.dataset.stamp;const kd=b.dataset.kind;let r;
  if(kd==='line')r=quotaChart(b,b.dataset.acct,b.dataset.key);
  else if(kd==='hourly')r=hourlyChart(b,b.dataset.acct,b.dataset.key,hourlyMax(b.dataset.key,SRC(b)));
  else if(kd==='spend')r=spendChart(b,b.dataset.key);
  else{r=todChart(b);b.innerHTML=r[2]}
  b.dataset.n=r[0];b.dataset.trend=r[1];
  if(b.dataset.g){const [x,y]=rng(b.dataset.g,SRC(b));b.dataset.a=x;b.dataset.b=y}}
 for(const b of P.querySelectorAll('.mbox')){b.replaceChildren();delete b.dataset.stamp;modelBars(b,b.dataset.win)}
 for(const c of P.querySelectorAll('.convroot'))renderConv(c);
 done[k]=gen;document.documentElement.dataset.tab=k||'';document.documentElement.dataset.rendered=Object.keys(done).filter(x=>done[x]===gen).join(',')}
function renderAll(){gen++;
 document.documentElement.dataset.details=[...document.querySelectorAll('details')].filter(d=>d.open).length+'/'+document.querySelectorAll('details').length;
 for(const t of document.querySelectorAll('time[data-t]'))t.textContent=mdhm(+t.dataset.t);
 for(const r of document.querySelectorAll('.rng')){const g=r.dataset.g,[a,b]=rng(g);for(const btn of r.querySelectorAll('button[data-r]'))btn.classList.toggle('on',btn.dataset.r===st[g].k);
  r.querySelector('.r-shown').textContent=fill(T.shown,{a:mdhm(a),b:mdhm(b)})}
 for(const btn of document.querySelectorAll('.tzpick button'))btn.classList.toggle('on',btn.dataset.tz===tz);
 renderTab(curTab())}
{const rd=()=>{try{return localStorage.getItem(K)}catch(e){return null}},v=H.has('tab')?H.get('tab'):rd(),r=TABS.find(x=>x.value===v);if(r)r.checked=true}  // tab: #tab= wins, else the last choice, else the first
for(const r of TABS)r.addEventListener('change',()=>{try{localStorage.setItem(K,r.value)}catch(e){}const h=new URLSearchParams(location.hash.slice(1));h.set('tab',r.value);
 try{history.replaceState(null,'','#'+h.toString())}catch(e){}if(done[r.value]!==gen)renderTab(r.value);else{document.documentElement.dataset.tab=r.value}});
const dl=t=>{const x=new Date(t*1000-new Date(t*1000).getTimezoneOffset()*60000);return x.toISOString().slice(0,16)};
for(const r of document.querySelectorAll('.rng')){const g=r.dataset.g,[a,b]=rng(g);r.querySelector('.r-from').value=dl(a);r.querySelector('.r-to').value=dl(b);
 r.addEventListener('click',e=>{const k=e.target.dataset&&e.target.dataset.r;if(!k)return;
  if(k==='custom'){const A=Date.parse(r.querySelector('.r-from').value)/1000,B=Date.parse(r.querySelector('.r-to').value)/1000;if(!(A<B))return;st[g]={k,a:A,b:B}}else st[g]={k};renderAll()})}
for(const cf of document.querySelectorAll('.cdpick'))cf.addEventListener('click',e=>{const k=e.target.dataset&&e.target.dataset.cd;if(!k)return;
 if(k==='custom'){const A=cf.querySelector('.cd-from').value,B=cf.querySelector('.cd-to').value;if(!A||!B||A>B)return;cdSt={k,a:A,b:B}}else cdSt={k};setCdHash();
 for(const c of document.querySelectorAll('.convroot'))if(c.contains(cf))renderConv(c)});  // one date state for the page: switching tabs keeps it (the next tab renders with it)
for(const btn of document.querySelectorAll('.tzpick button'))btn.addEventListener('click',()=>{tz=btn.dataset.tz;renderAll()});
let rt=0;addEventListener('resize',()=>{clearTimeout(rt);rt=setTimeout(renderAll,150)});
for(const r of document.querySelectorAll('#qm-est,#qm-usd'))r.addEventListener('change',renderAll);  // a chart drawn while hidden has no width: redraw when its mode or section opens
document.addEventListener('toggle',e=>{if(e.target.tagName==='DETAILS'&&e.target.open)renderAll()},true);
matchMedia('(prefers-color-scheme: dark)').addEventListener('change',renderAll);
document.addEventListener('mousemove',e=>{if(e.target.closest&&e.target.closest('.uplot'))return;const h=e.target.closest&&e.target.closest('[data-tip]');if(!h){tip.style.display='none';return}
 tip.innerHTML=h.dataset.tip;tip.style.display='block';tip.style.left=Math.min(e.clientX+12,innerWidth-tip.offsetWidth-8)+'px';tip.style.top=(e.clientY+14)+'px'});
document.addEventListener('mouseleave',()=>{tip.style.display='none'});
renderAll();
// #selftest: synthetic pointer 3 px off a chosen series at a chosen time -> the lead row of the tooltip must be that series (results in <pre id=selftest> for --dump-dom)
if(H.has('selftest'))setTimeout(()=>{const out=[],P=pane(curTab())||document,box=P.querySelector('figure.slot[data-slot="quota-used7"]'),S=SRC(box),a=box.dataset.acct,L=S.line.used7,s=L.ser.find(z=>z.a===a),fab=L.fable.find(z=>z.a===a),[x0,x1]=rng('7d',S),cases=[];
 let tf=null;
 if(fab)for(let t=x0;t<D.now;t+=3600){const v1=stepAt(s.win,t),v2=stepAt(fab.win,t);if(v1!=null&&v2!=null&&v1-v2>20){tf=t;break}}
 if(tf!=null){cases.push([box,tf,stepAt(fab.win,tf),T.leg_fable7]);cases.push([box,tf,stepAt(s.win,tf),T.key_used])}
 const f=fcOf(S,a,'7d');if(f&&f.et!=null){const t=(f.t+f.et)/2;cases.push([box,t,f.u+(f.eu-f.u)*(t-f.t)/(f.et-f.t),T.key_fc])}
 const hb=[...P.querySelectorAll('figure.slot[data-slot="over-5h"]')].find(x=>x.dataset.acct===a&&x.dataset.pool===box.dataset.pool),hu=hb&&hb.uplot;
 if(hu){const [X,pv,tv]=hu.data;let bi=-1,bg=-1;for(let i=0;i<X.length;i++){if(pv[i]==null)continue;const g=tv[i]==null?1e9:Math.abs(pv[i]-tv[i]);if(g>bg){bg=g;bi=i}}  // the point farthest from its trend: 3 px off it is nearest to the point
  if(bi>=0)cases.push([hb,X[bi],pv[bi],T.key_hour])}
 for(const [b,t,v,want] of cases){const uu=b.uplot,r=uu.over.getBoundingClientRect();
  uu.over.dispatchEvent(new MouseEvent('mousemove',{clientX:r.left+uu.valToPos(t,'x'),clientY:r.top+uu.valToPos(v,'y')+3,bubbles:true}));
  const lead=tip.querySelector('.r.pick'),txt=lead?lead.textContent:'(none)';out.push((tip.style.display==='block'&&txt.includes(want)?'PASS':'FAIL')+' want '+want+' at '+mdhm(t)+' v='+f2(+v)+' -> lead row: '+txt)}
 const pre=el('pre',null,out.join('\n'));pre.id='selftest';document.body.append(pre)},300);
})();"""


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--since", help="epoch seconds or ISO local date/time (default: first sample with used5)")
    ap.add_argument("--out", help=f"output HTML path, one page with a tab per pool + All (default {STATE_SHOWN}/reports/quota-<date>.html)")
    ap.add_argument("--lang", default=None, help=f"page language, BCP-47 (zh* -> Traditional Chinese, anything else or empty -> English, a non-English code named on the page; default: reply_language in {STATE_SHOWN}/options.json, else English)")
    ap.add_argument("--open", action="store_true", help="open the report in the default browser")
    ap.add_argument("--fetch-icons", action="store_true", help=f"download the platform marks from Simple Icons {SIMPLE_ICONS_VER} (cdn.jsdelivr.net) into {STATE_SHOWN}/icons/ and exit; the only network access of this tool")
    ap.add_argument("--window5", type=int, default=1800, help="interval seconds for the 5h fits")
    ap.add_argument("--window7", type=int, default=WINDOW7_S, help="interval seconds for the 7d fit (1 %% of 7d ~ 8x 1 %% of 5h, so longer)")
    ap.add_argument("--series-window", type=int, default=3600, help="interval seconds for the time-of-day series")
    ap.add_argument("--top", type=int, default=15, help="conversations shown before folding into 'other'")
    ap.add_argument("--rate5", type=int, default=RATE_S["5h"], help="forecast burn-rate window for the 5h quota, seconds (default %(default)s)")
    ap.add_argument("--rate7", type=int, default=RATE_S["7d"], help="forecast burn-rate window for the 7d quota, seconds (default %(default)s)")
    ap.add_argument("--ledger", help="project ledger for the dispatch section (default: docs/.agent/.ledger.jsonl of the current dir's project; none -> the section says so)")
    ap.add_argument("--no-cache", action="store_true", help="ignore the cache (<state>/cache/quota-report/cache.bin): full transcript parse, every fit and band recomputed, then the cache is replaced; output is the same")
    a = ap.parse_args()
    if a.fetch_icons:
        fetch_icons(icons_dir())
        return
    set_lang(_paths.reply_language() if a.lang is None else a.lang)
    if not os.path.isfile(_paths.LOG):
        raise SystemExit(f"quota_report: no usage log at {_paths.LOG}: the sampler has not run yet (tools/schedule.py install --job sample starts it)")
    q.configure(rebuild=a.no_cache)
    if a.ledger is None:
        led = dc.ledger_of(os.getcwd())
        a.ledger = str(led) if led is not None and led.is_file() else None
    out = out_path(a)
    os.makedirs(os.path.dirname(os.path.abspath(out)), exist_ok=True)
    page, _ = report(a)
    if page is None:
        raise SystemExit("quota_report: no reading or record since --since: nothing written")
    with open(out, "w", encoding="utf-8") as f:
        f.write(page)
    print(out)
    if a.open:
        webbrowser.open("file:///" + os.path.abspath(out).replace("\\", "/"))


def out_path(a):
    """--out or the dated default."""
    return a.out or os.path.join(_paths.STATE, "reports", f"quota-{datetime.now():%Y-%m-%d}.html")


if __name__ == "__main__":
    main()
