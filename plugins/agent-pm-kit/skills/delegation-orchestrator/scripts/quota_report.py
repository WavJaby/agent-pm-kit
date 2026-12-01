# /// script
# requires-python = ">=3.11"
# dependencies = ["numpy"]
# ///
"""Writes a self-contained HTML quota report of every platform: used %, spend, %/$ fits.

uPlot and platform marks inlined, no network; platforms = quota_lib PLATFORMS + WINDOW_PLATFORMS.

One file, one top-level tab per Claude plan (quota_lib.plan_of: accounts.json "plan", else the tier the CLI recorded; an account with neither gets its own tab): each tab is a whole page in an iframe srcdoc (own ids, data and script), so its Claude figures (accounts table, tiles, pooled %/$ fits, estimates, spend) cover that plan's accounts only; the other platforms repeat in each tab. An account with spend but no sample and a plan without any sampled account get no tab.
Marks: <state>/icons/<mark>.svg (mark = claude, openai, gemini, antigravity; user-dropped or --fetch-icons) inlined after sanitising (shape elements and geometry attributes only; a raster <image> only as a base64 png/jpeg/webp data URL), else a letter in a box.
A Claude account's mark carries a badge with its plan (quota_lib.plan_of).

Every platform: a tile per account or group and window, quota over time, burn and projection to the reset. Codex and Antigravity also: tokens and spend by hour and model, today, main vs sub-agent, sessions, tasks, token-type fit; where a price exists (Codex) also hourly and time-of-day $/% and %/$ fits (intervals with an unpriced response left out, and with a free one while its band excludes 0; the free-model and unpriced-column checks say why).
Antigravity tokens = the turns T3 ran (~/.t3 database); $ only for a model in quota_lib.T3_PRICE, else tokens only. A table says which statistic each platform has. The rest is Claude's:
Shows used5 and used7 over time, spend by model, conversation and account, the %/$ fits with their bands, and the quota estimate beside each spend figure (the page header lists the weights used). The 7 d chart also draws Fable's share of used7 (scoped.Fable) against Fable's cap; a direct Fable 7 d fit and the remainder fit give the Fable multiplier vs Opus.

Reads: <state>/options.json (--lang default), <state>/icons/*.svg, <state>/usage-log.jsonl, <config dir>/projects/**/*.jsonl (via quota_lib), $CODEX_HOME/{sessions/**,archived_sessions}/rollout-*.jsonl, ~/.t3/userdata/statev2.sqlite (mode=ro), vendor/uplot, <state>/quota-remote/<host>/ imports, <state>/session-acct.jsonl, <config dir>/history.jsonl, <state>/accounts.json, <state>/cache/quota-report/cache.bin
Writes: the report file, --out (default <state>/reports/quota-<date>.html, overwritten on each run), and the cache (<state>/cache/quota-report/cache.bin; --no-cache rebuilds it)
--fetch-icons: downloads the marks from Simple Icons (SIMPLE_ICONS, pinned version) into <state>/icons/, prints each saved or missing mark, writes no report; the only network access, and only with this flag.
Page language: --lang (strings/<lang>.py), default <state>/options.json reply_language (the plugin option, saved by the SessionStart hook), else English. Prints the written path.
Default: mutating
"""
import argparse, base64, bisect, collections, html, json, math, os, re, sys, urllib.request, webbrowser
import xml.etree.ElementTree as ET
from datetime import datetime, timedelta, timezone
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import _config
import _paths
import quota_lib as q
import strings
import quota_parse_codex
from quota_series import MIN_DOLLARS
from quota_numeric import RATIO_MIN_DPCT, TREND_SPAN_S
boot_band = q.boot_band  # memoized quota_numeric.boot_band; its key is quota_numeric.py only
kernel_ratio_band = q.ratio_band  # memoized quota_numeric.ratio_band (hourly trend; the per-interval ratio_band below is another function); same key rule

FAM_ORDER = ["opus", "fable", "haiku", "sonnet"]  # fixed categorical slots 1-4, never by rank
# token-type fit counts as identified only if the normalised design is well conditioned and every band excludes 0
COND_MAX = 30.0
MIN_ACCT_INTERVALS = _config.get("delegation-orchestrator", "fit.min_intervals")  # per-account fit shown only with >= this many intervals; derivation in the key's doc
TOD_DAYS = 7  # days with their own hue on the time-of-day chart; + "older" = 8 legend entries (categorical cap)
WEEKLY_CAP_PCT = None  # optional 7-day used-% ceiling drawn as a reference line on the 7-day chart; None: no line
FABLE_CAP_PCT = q.FABLE_ALLOWANCE_PCT  # Fable's cap as % of seven_day: its share of used7 tops out here; reference line on the 7-day chart
WINDOW7_S = 3600  # 7 d fit interval (s): --window7 default; check and selftests use the same value
XCHK_TOL = 1.0  # % of seven_day: scoped_w is an integer of the same share and fable7 has 0.5 steps, so |diff| <= 1 allows either rounding
UPLOT_VER = "1.6.32"  # vendor/uplot/uplot.min.js header; build() refuses another build (the page script uses this API: focus.dist, focus.alpha, paths.stepped/bars, sync)
UPLOT_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "vendor", "uplot")  # MIT (README there); inlined into the page: the report renders offline
# a remote import older than the newest quota sample by more than one default 5h fit interval (--window5 1800 s) leaves at least one
# fit interval without that machine's spend -> local %/$ inflated ($/% understated); flagged on the page
STALE_IMPORT_S = 1800
PCT_HEADROOM = 0.1  # 10 % air above the series max so the top step is not glued to the frame
HOURLY_YMAX_Q = 0.95  # hourly $/% row axis = this quantile (nearest rank) of the in-range drawn values (points + trend, both accounts); values above it are off scale (top edge, marked, real value in the tooltip). Rule, not measured on a fixed set: a 7 d row had q95 35.8 vs max 4711 (one near-zero trend spike, which set the old axis to $10000); a single hour is 1 of ~1000 values
DETAIL_OPEN = {"chart": True, "history": False, "reference": False}  # THE folding rule: data tables take no <details> (table(kind="data")); long history lists sit in details "history" (closed, row count in the summary; table(kind="history")); method / notes prose in "reference" (closed); charts in "chart" (open); quota_report_check.table_check + details_check enforce it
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
TOK_DEFAULT = "opus"  # token-type fit shown first; the switch offers every model + all
# forecast rate windows (--rate5 / --rate7). 5h: used5 moves ~5-20 %/h under load, so 1 h gathers enough integer steps that +-1 % rounding is <= ~20 % of the rate, and still follows a change of pace.
# 7d: used7 moves ~0-2 %/h, so 24 h gathers ~10-30 steps and spans one daily load cycle (a shorter window swings with time of day).
RATE_S = {"5h": 3600, "7d": 86400}
MIN_RATE_SPAN_S = 600  # below 10 min of samples in the current window (just reset) one rounding step dominates the rate: no forecast
WEIGHT_DP = 3  # %/$ weights and bands are judged and shown at 3 decimals; quota_report_check re-derives the estimates from the same digits
EST_BAND_MAX = 2.0  # a judgement, not measured: a weight whose 90th percentile is more than 2x its 10th (hi > EST_BAND_MAX x lo) is not used; a fallback or derived weight takes its place, else a dash
EST_FLOOR = 0.01  # estimates below this show as "<0.01 %"
MODE_INPUTS = '<input type="radio" name="qmode" id="qm-est" class="qm-in" checked><input type="radio" name="qmode" id="qm-usd" class="qm-in">'  # quota-estimate mode default, no-JS safe

esc = html.escape

# Every user-visible string of the page: strings/<lang>.py, chosen by set_lang (--lang). Values may hold HTML entities (inserted raw) and str.format fields.
LANG, T = "", {}
STATE_SHOWN = "~/." + _paths.NAME  # state root as the page names it ({state} in strings)


def set_lang(code):
    """Page language: BCP-47 code -> strings module (strings.load: zh* -> zh_hant, else en). Module-level state: the page builders read T through t()."""
    global LANG, T
    m = strings.load(code)
    LANG, T = m.LANG, m.T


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
MARK_IMG_MAX = 48 << 10  # decoded bytes of one raster <image>; its base64 = 64 KB = MARK_MAX, so mark_symbol's file cap rejects first (mark_image's own check is the backstop)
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
    Rejected: an attribute beyond geometry and one href; href not a base64 png/jpeg/webp data URL; base64 that does not decode; decoded > MARK_IMG_MAX; magic not the declared kind.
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
    if len(raw) > MARK_IMG_MAX or not MARK_IMG_MAGIC[kind](raw):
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


def slot_div(slot, acct, kind, group, key, platform=q.DEFAULT_PLATFORM):
    """Empty chart slot of one platform; the page script renders it from that platform's qdata block (kind: line | hourly | tod | spend), stamps data-n / data-trend, and (uPlot kinds) data-stamp = what it drew; quota_report_check re-derives the chart from these."""
    return f'<figure class="slot" data-slot="{slot}" data-acct="{esc(acct)}" data-kind="{kind}" data-g="{group}" data-key="{esc(key)}" data-platform="{platform}" data-scope="{"acct" if acct else "pooled"}" data-place="{"col" if acct else "full"}"></figure>'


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


def accounts(rows):
    """Account keys in order of first appearance -> categorical slot (s1, s2, ...), fixed by appearance, never by rank."""
    return list(dict.fromkeys(r.get("acct") for r in rows))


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


def table(head, rows, cls="", kind="data"):
    """kind -> data-class on the <table>: "data" = bounded rows, shown directly, never inside a <details>; "history" = a long list, only inside details "history" (see DETAIL_OPEN)."""
    if kind not in ("data", "history"):
        raise ValueError(f"table kind {kind!r} not data/history")
    cell_html = lambda c: str(c) if isinstance(c, Raw) else esc(str(c))
    th = "".join(f"<th>{cell_html(h)}</th>" for h in head)
    tr = "".join("<tr>" + "".join(f"<td>{cell_html(c)}</td>" for c in r) + "</tr>" for r in rows)
    return f'<table class="{cls}" data-class="{kind}"><thead><tr>{th}</tr></thead><tbody>{tr}</tbody></table>'


def details(summary, inner, cls):
    """Collapsible block of class cls (DETAIL_OPEN: default open state; the toggle stays). data-class = the checker's anchor. Charts inside a closed block are not measured: no chart in a "history" or "reference" block."""
    if cls not in DETAIL_OPEN:
        raise ValueError(f"details class {cls!r} not in DETAIL_OPEN")
    return f'<details data-class="{cls}"{" open" if DETAIL_OPEN[cls] else ""}><summary>{esc(summary)}</summary>{inner}</details>'


def pooled(name, inner):
    """Block that combines both accounts (pooled / all-account data): full width, never inside a column grid (quota_report_check layout rule)."""
    return f'<div class="full" data-block="{name}" data-scope="pooled" data-place="full">{inner}</div>'


def bars_block(fams=()):
    """Per-model quota estimate bars (pooled, full width): 5 h and 7 d as two charts side by side on one category order (the table's), hue = model; the page script draws them from qdata models (quota-estimate mode only)."""
    return ('<div class="q-est">' + pooled("model-bars", '<div class="mbars">'
            + f'<div class="mbar"><h3>{t("mb_5h")}</h3><div class="mbox" data-win="5h"></div></div>'
            + f'<div class="mbar"><h3>{t("mb_7d")}</h3><div class="mbox" data-win="7d"></div></div>'
            + f'<p class="muted cap">{t("mb_cap")}</p></div>' + legend(fams)) + "</div>")


def legend(fams):
    return '<div class="legend">' + "".join(f'<span><i class="f-{f}"></i>{model_label("claude", f)}</span>' for f in fams) + "</div>"


def kind(m):
    return "subagent" if m["child"] else "delegated" if m["delegated"] else "main"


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


# --- quota estimate: spend x fitted %/$ weight; the weights are exactly the rows the fit table shows ---
def usable(row):
    """(w, lo, hi) %/$ -> (True, '') when the band excludes 0 and is at most x EST_BAND_MAX wide, else (False, reason). Judged at the shown precision."""
    w, lo, hi = (round(v, WEIGHT_DP) for v in row)
    if w <= 0 or lo <= 0:
        return False, t("qm_rule_zero")
    if hi > EST_BAND_MAX * lo:
        return False, t("qm_rule_wide", band=EST_BAND_MAX)
    return True, ""


def ratio_of(pool5, pool7):
    """Opus 5h/7d ratio from the pooled Opus rows -> (R, R_lo, R_hi), band = lo5/hi7 .. hi5/lo7; None unless both Opus rows are usable."""
    a, b = pool5.get("opus"), pool7.get("opus")
    if a is None or b is None or not usable(a)[0] or not usable(b)[0]:
        return None
    return a[0] / b[0], a[1] / b[2], a[2] / b[1]


def displayed(rows):
    """Fit rows at the precision the page shows, so every estimate can be re-derived from the page's own digits."""
    return {fam: tuple(round(v, WEIGHT_DP) for v in row) for fam, row in rows.items()}


def weight_ctx(fit5, fit7, acct5, acct7):
    """{'5h': (pooled {fam: row}, {acct: {fam: row}}), '7d': (...), 'ratio': Opus 5h/7d ratio or None}: the rows the fit table shows, at the shown precision."""
    p5, p7 = displayed(fit5), displayed(fit7)
    return {"5h": (p5, {ac: displayed(r) for ac, r in acct5.items()}), "7d": (p7, {ac: displayed(r) for ac, r in acct7.items()}), "ratio": ratio_of(p5, p7)}


def resolve(ctx, win, ac, fam):
    """-> (row or None, basis, why). Basis: own (the account's usable row) | pooled | fallback (the account's row is unusable, pooled used) | derived (7d only) | none."""
    pool, per = ctx[win]
    own = per.get(ac, {}).get(fam)
    why_own = "" if own is None or usable(own)[0] else t("qm_why_band", lo=own[1], hi=own[2], why=usable(own)[1])
    if own is not None and not why_own:
        return own, "own", ""
    pooled = pool.get(fam)
    if pooled is not None and usable(pooled)[0]:
        return pooled, ("fallback" if own is not None else "pooled"), ""
    why = t("qm_why_nofit") if pooled is None else t("qm_why_band", lo=pooled[1], hi=pooled[2], why=usable(pooled)[1])
    why = f"{why_own}{t('sep')}{why}" if why_own else why
    return derive(ctx, fam, why) if win == "7d" else (None, "none", why)


def derive(ctx, fam, why):
    """7d weight = the model's pooled 5h weight / the Opus 5h/7d ratio; band = the 5h band over the ratio band (corners). why: the 7d reasons so far, kept in the tooltip."""
    five, r = ctx["5h"][0].get(fam), ctx["ratio"]
    if five is None or not usable(five)[0]:
        return None, "none", f"{why}{t('sep')}{t('qm_why_no5h')}"
    if r is None:
        return None, "none", f"{why}{t('sep')}{t('qm_why_noratio')}"
    R, Rlo, Rhi = r
    w5, lo5, hi5 = five
    row = (w5 / R, lo5 / Rhi, hi5 / Rlo)
    ok, band_why = usable(row)
    if not ok:
        return None, "none", f"{why}{t('sep')}{t('qm_why_derived_band', lo=row[1], hi=row[2], why=band_why)}"
    return row, "derived", ""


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
    return t("qm_basis_none")


def term_est(ctx, win, ac, fam, usd):
    """One (account, model) spend -> (estimate % or None, weight basis, tooltip line)."""
    row, basis, why = resolve(ctx, win, ac, fam)
    head = f"{win} {fam} · {scope_label(ctx, basis, ac)}"
    if row is None:
        return None, basis, f"{head}: {why}"
    w, lo, hi = row
    return usd * w, basis, f"{head}: " + t("qm_term", w=w, lo=lo, hi=hi, usd=usd, v=usd * w)


def group_est(ctx, win, terms):
    """[(acct, fam, $)] -> (estimate % or None, tooltip lines, sorted weight bases). None as soon as one term has no usable weight: never a partial sum."""
    total, lines, bases, ok = 0.0, [], set(), True
    for ac, fam, usd in terms:
        v, basis, line = term_est(ctx, win, ac, fam, usd)
        lines.append(line)
        bases.add(basis)
        if v is None:
            ok = False
        else:
            total += v
    return (total if ok else None), lines, sorted(bases)


def pct_txt(v):
    """estimate % -> display text; None -> dash."""
    if v is None:
        return t("qm_none")
    return t("qm_small") if v < EST_FLOOR else f"{v:.2f} %"


def sub_terms(d, acct=None, fam=None):
    """{(acct, fam): $} -> [(acct, fam, $)], optionally restricted to one account and/or one model."""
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
        return t("qm_item", fam=fam, w=row[0], lo=row[1], hi=row[2], mark="" if usable(row)[0] else t("qm_not_used"))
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
    ratio = t("qm_ratio", r=r[0], lo=r[1], hi=r[2]) if r else t("qm_ratio_none")
    return t("qm_head", weights=t("sep").join(parts) or t("qm_none"), ratio=ratio, windows=t("sep").join(wins), band=EST_BAND_MAX)


# --- Fable 7 d: Fable's share of used7 from the model-scoped fields (row fable7); direct fit + remainder fit on the same intervals ---
def fable_fits(by7, rows, accounts=None):
    """by7 = intervals_by_acct of used7 (sample-anchored). Keeps the intervals whose two end samples both carry fable7 (read at the same t0/t1 samples, so both fits share one interval set)
    -> (direct, remainder), each sorted by t0. direct: (t0, t1, {fable: $}, d fable7). remainder: (t0, t1, non-Fable $, d used7 - d fable7)."""
    at = {(r.get("acct"), r["t"]): r for r in rows}
    direct, rem = [], []
    for ac, ivs in by7.items():
        for t0, t1, x, du7 in ivs:
            a, b = at.get((ac, t0)), at.get((ac, t1))
            if a is None or b is None or a.get("fable7") is None or b.get("fable7") is None:
                continue
            dF = b["fable7"] - a["fable7"]
            direct.append(((t0, t1, {q.FABLE: x[q.FABLE]} if q.FABLE in x else {}, dF), ac))
            rem.append((t0, t1, {f: v for f, v in x.items() if f != q.FABLE}, du7 - dF))
    direct.sort(key=lambda pair: pair[0][0])
    if accounts is not None:
        accounts.extend(ac for _, ac in direct)
    return [iv for iv, _ in direct], sorted(rem, key=lambda iv: iv[0])


def fable_mult(res_d, res_r):
    """Fable %/$ ÷ Opus %/$ (7 d, same intervals) -> (M, lo, hi), band lo_F/hi_O .. hi_F/lo_O (the rule of ratio_of). None unless both rows are usable."""
    a, b = displayed(res_d).get(q.FABLE), displayed(res_r).get("opus")
    if a is None or b is None or not usable(a)[0] or not usable(b)[0]:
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


def xcheck(rows):
    """scoped_w (the API's own integer share, positional) vs fable7, on rows where the pairing is unambiguous (one scoped model, one scoped_w entry) -> (rows, rows with |diff| > XCHK_TOL)."""
    pairs = [r for r in rows if r.get("fable7") is not None and len(r.get("scoped") or {}) == 1 and len(r.get("scoped_w") or []) == 1 and r["scoped_w"][0] is not None]
    return len(pairs), sum(abs(r["fable7"] - r["scoped_w"][0]) > XCHK_TOL for r in pairs)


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


def forecast(rows, acct, quota, rate_s):
    """Run-out forecast of one account's quota from its recent burn rate. Base = this window's latest sample at or before last - rate_s, else the window's first sample (window = q.same_window run of the reset field).
    rate = (used_last - used_base) / (t_last - t_base); run-out = t_last + (100 - used) / rate. Integer % readings: the rate carries +-1 % / elapsed of rounding.
    -> dict: acct, quota, used, t (last sample), reset, t0 + u0 (base), rate (%/h or None), status, out (run-out t or None), at_reset (% projected at reset, capped 100, or None).
    status: full (used >= 100) | short (elapsed < MIN_RATE_SPAN_S, e.g. just reset) | idle (rate <= 0) | out (runs out before reset) | lasts (reset comes first)."""
    used, reset = q.QUOTAS[quota]
    own = [r for r in rows if r.get("acct") == acct and r.get(used) is not None]
    if not own:
        return None
    last = own[-1]
    win = []
    for r in reversed(own):
        if not q.same_window(r.get(reset), last.get(reset)):
            break
        win.append(r)
    win.reverse()
    base = next((r for r in reversed(win) if r["t"] <= last["t"] - rate_s), win[0])
    dt, u = last["t"] - base["t"], last[used]
    f = {"acct": acct, "quota": quota, "used": u, "t": last["t"], "reset": last.get(reset), "t0": base["t"], "u0": base[used], "rate": None, "out": None, "at_reset": None}
    if u >= 100:
        return {**f, "status": "full"}
    if dt < MIN_RATE_SPAN_S:
        return {**f, "status": "short"}
    rate = (u - base[used]) / dt  # % per second
    f["rate"] = rate * 3600
    if rate <= 0:
        return {**f, "status": "idle", "at_reset": u}
    f["out"] = last["t"] + (100 - u) / rate
    if f["reset"] is not None and f["out"] >= f["reset"]:
        return {**f, "status": "lasts", "at_reset": min(100.0, u + rate * (f["reset"] - last["t"]))}
    return {**f, "status": "out"}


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
    return f'<table class="fc" data-class="data"><thead><tr>{head}</tr></thead><tbody>{"".join(rows)}</tbody></table><p class="muted">{t("fc_cap" if platform in q.PLATFORMS else "fc_cap_win", r5=rates["5h"] / 3600, r7=rates["7d"] / 3600)}</p>'


# --- quota tiles and platform sections: every platform runs the same code on load_meters rows; what a platform lacks (tokens, $) is named, never drawn empty ---
NM = {"5h": "nm5", "7d": "nm7"}
UNPRICED = "(unpriced)"  # fit column of the unpriced MTok (unpriced_check); never a model name
PLAT_COLS = tuple(f"--d{i}" for i in range(1, 8))  # hues of a platform's models: the page's 7 categorical slots, fixed order
PLAT_OTHER = "--mu"


def pct_used(v):
    """Used %: whole readings as they are (claude, codex), fractional ones (antigravity) at 2 decimals."""
    return f"{v:g}%" if float(v).is_integer() else f"{v:.2f}%"


def dur_txt(s):
    m = int(s // 60)
    return t("dur_dh", d=m // 1440, h=m % 1440 // 60) if m >= 1440 else t("dur_hm", h=m // 60, m=m % 60) if m >= 60 else t("dur_m", m=m)


def forecasts(rows, accts, rates):
    """forecast() of every account or group x quota that has a reading; read_t = the reading's own time (codex rows repeat the newest reading at the sampler's clock)."""
    read = {(r.get("acct"), qq): r.get("read_t", r["t"]) for r in rows for qq, (u, _) in q.QUOTAS.items() if r.get(u) is not None}
    return [{**f, "read_t": read[ac, qq]} for ac in accts for qq in q.QUOTAS for f in [forecast(rows, ac, qq, rates[qq])] if f]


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


def meter_cards(platform, accts, fcs, pol, now_t):
    """Overview of one platform: its heading (mark + name, links to its section) and one card per account or group holding its 5 h and 7 d tiles."""
    by = {(f["acct"], f["quota"]): f for f in fcs}
    multi = len(accts) > 1
    cards = "".join(f'<div class="acc" data-block="acct-head" data-platform="{platform}" data-scope="acct" data-acct="{esc(ac)}" data-place="col">'
                    + "".join(meter_tile(platform, ac, qq, by.get((ac, qq)), owner_label(platform, ac, multi, pol), now_t, acct_tier(platform, pol, ac)) for qq in q.QUOTAS) + "</div>" for ac in accts)
    sid = "sec-quota" if platform == q.DEFAULT_PLATFORM else f"sec-{platform}"
    return f'<h3 class="plath"><a href="#{sid}">{icon(PLATFORM_MARK[platform])}{PLATFORM_NAME[platform]}</a></h3><div class="cols" style="--n:{max(2, len(accts))}">{cards}</div>'


def col_heads(platform, accts, pol):
    """Column headings of a platform's chart grid: mark + account or group name."""
    multi = len(accts) > 1
    return [f'<div class="colh" data-block="col-head" data-platform="{platform}" data-scope="acct" data-acct="{esc(ac)}" data-place="col">{icon(*meter_icons(platform, ac), tier=acct_tier(platform, pol, ac))}{esc(owner_label(platform, ac, multi, pol))}</div>' for ac in accts]


def chart_row(title, slots, cap=""):
    """One row of a chart grid: title over every column, one slot per account or group (x and y shared across the row), caption."""
    return [f'<h3 class="rowh">{title}</h3>', *slots, *([f'<p class="muted cap rowc">{cap}</p>'] if cap else [])]


def model_spend(recs, now_t):
    """recs [(t, model, path, tokens, usd or None, acct)] -> one dict per model, priced ones by $ desc, then unpriced by tokens: n responses, tok (TOKEN_TYPES sums), usd (None = unpriced), d1 / d7 = $ of the last 24 h / 7 d."""
    by = {}
    for ts, model, _, tok, usd, _ in recs:
        m = by.setdefault(model, {"model": model, "n": 0, "tok": [0] * len(q.TOKEN_TYPES), "usd": None, "d1": 0.0, "d7": 0.0})
        m["n"] += 1
        m["tok"] = [x + y for x, y in zip(m["tok"], tok)]
        if usd is not None:
            m["usd"] = (m["usd"] or 0.0) + usd
            for k, s in (("d1", 86400), ("d7", 7 * 86400)):
                m[k] += usd if ts >= now_t - s else 0.0
    return sorted(by.values(), key=lambda m: (m["usd"] is None, -(m["usd"] or 0.0), -sum(m["tok"])))


def spend_fits(rows, recs, windows, rules):
    """Quota-% fits of a platform whose spend may hold unpriced or free responses: intervals holding one are left out (q.split_priced with the window's rule), so a weight never sets their quota against priced $.
    -> {quota: {fit (q.fit), rms, n_all, n_kept, samples {model: kept intervals with its spend}}}; a model's weight is shown from MIN_ACCT_INTERVALS samples."""
    spend = q.spend_buckets(priced_recs(recs))
    out = {}
    for qq, win in windows.items():
        ivs, kept = [], []
        for ac, v in q.intervals_by_acct(rows, spend, qq, win).items():
            ivs += v
            kept += q.split_priced(v, [r for r in recs if r[5] == ac], rules[qq])[0]  # a left-out response spoils its own account's or group's interval only
        kept.sort(key=lambda iv: iv[0])
        fit, rms, _ = q.fit(kept)
        out[qq] = {"fit": fit, "rms": rms, "n_all": len(ivs), "n_kept": len(kept), "samples": {m: sum(iv[2].get(m, 0) > 0 for iv in kept) for m in {r[1] for r in priced_recs(recs)}}}
    return out


def spend_hours(rows, recs, rules):
    """Clock-hour series of a platform -> ({(quota, acct): [(t0, $, du)]}, {quota: (priced hours kept, hours left out for an unpriced or excluded free response)}), hours above MIN_DOLLARS as on the claude charts."""
    spend = q.spend_buckets(priced_recs(recs))
    sers, count = {}, {qq: [0, 0] for qq in q.QUOTAS}
    for qq in q.QUOTAS:
        for ac, ivs in q.intervals_by_acct(rows, spend, qq, clock=True).items():
            kept, left = q.split_priced([iv for iv in ivs if sum(iv[2].values()) > MIN_DOLLARS], [r for r in recs if r[5] == ac], rules[qq])
            sers[qq, ac] = [(t0, sum(x.values()), du) for t0, _, x, du in kept]
            count[qq][0] += len(kept)
            count[qq][1] += len(left)
    return sers, count


def model_hours(recs):
    """Hourly stacks of a platform -> (fams, cols, {"mtok": spend_data, "usd": spend_data}). Models take the hues PLAT_COLS in the order they first appear (a new model never repaints an older one); past the hues they share one "other" entry. $ = priced records only."""
    first = {}
    for r in sorted(recs, key=lambda r: r[0]):
        first.setdefault(r[1], r[0])
    models = list(first)
    own = models[:len(PLAT_COLS)]
    fams, cols = own + ([t("sp_other")] if len(models) > len(own) else []), list(PLAT_COLS[:len(own)]) + ([PLAT_OTHER] if len(models) > len(own) else [])
    hours = {"mtok": collections.defaultdict(lambda: collections.defaultdict(float)), "usd": collections.defaultdict(lambda: collections.defaultdict(float))}
    for ts, m, _, tok, usd, _ in recs:
        h, f = int(ts // 3600) * 3600, m if m in own else t("sp_other")
        hours["mtok"][h][f] += sum(tok) / 1e6
        if usd is not None and m not in quota_parse_codex.CODEX_FREE:  # a free response has no $ column
            hours["usd"][h][f] += usd
    return fams, cols, {k: spend_data(v, fams) for k, v in hours.items()}


def platform_data(platform, a, rates, now_t):
    """Everything one non-claude platform's blocks read: rows, accounts or groups, forecasts, records + sessions + turns left out, hourly series, fits, checks, qdata block. priced = any record has a $."""
    since = q.parse_since(a.since) if a.since else 0
    rows = q.load_meters(platform, since)
    accts = accounts(rows)
    fcs = forecasts(rows, accts, rates)
    recs, sess, left = q.PLATFORM_USAGE[platform](since)
    d = {"platform": platform, "rows": rows, "accts": accts, "fcs": fcs, "recs": recs, "sess": sess, "left": left, "priced": any(r[4] is not None for r in recs)}
    windows = {"5h": a.window5, "7d": a.window7}
    d["free"] = {qq: free_check(rows, recs, qq, w) for qq, w in windows.items()}
    d["pairs"] = {qq: pair_rates(rows, recs, qq) for qq in windows} if any(d["free"].values()) else {}
    d["rules"] = {qq: (c["rule"] if c else "exclude") for qq, c in d["free"].items()}  # no free response: nothing to leave out
    sers, d["hours"] = spend_hours(rows, recs, d["rules"])
    tz_local = datetime.now().astimezone().tzinfo
    d["hourly"], tod = chart_data(accts, sers, {}, page_tzs(tz_local), tz_local)
    d["fits"] = spend_fits(rows, recs, windows, d["rules"])
    d["unp"] = {qq: unpriced_check(rows, recs, qq, w) for qq, w in windows.items()}
    d["toks"] = tok_fits(rows, recs, accts, a.window5, d["rules"]["5h"])
    fams, cols, hours = model_hours(recs)
    d["qdata"] = {**series_qdata(rows, rows[0]["t"] if rows else now_t, accts, fcs, d["hourly"], {}, platform), "tod": tod, "fams": fams, "cols": cols, "spend": hours}
    return d


def spend_tables(d, now_t):
    """Spend by model of one platform: bars (priced $ only) and the table; a free model (quota_parse_codex.CODEX_FREE, $0 by its sign-in) is a row with its tokens and the label "free", no $, outside the $ total; an unpriced model is a row with its responses and tokens and no $, outside the $ total."""
    p, models = d["platform"], model_spend(d["recs"], now_t)
    free_m = lambda m: m["model"] in quota_parse_codex.CODEX_FREE and m["usd"] is not None
    priced, free, unpriced = [m for m in models if m["usd"] is not None and not free_m(m)], [m for m in models if free_m(m)], [m for m in models if m["usd"] is None]
    models = priced + free + unpriced
    tot = sum(m["usd"] for m in priced)
    mt = lambda m: sum(m["tok"]) / 1e6
    bars = (hbar([(m["model"], m["usd"], "mag", t("ps_tip", m=m["model"], c=m["usd"], n=m["n"])) for m in priced], t("aria_ps"), "${:.2f}", lambda name: model_icons(p, name)) if priced else
            hbar([(m["model"], mt(m), "mag", t("ps_tip_tok", m=m["model"], mt=mt(m), n=m["n"])) for m in models], t("aria_ps_tok"), "{:.2f}", lambda name: model_icons(p, name)) if models else "")
    mtok = lambda k, m: f"{m['tok'][q.TOKEN_TYPES.index(k)] / 1e6:.2f}"
    line = lambda m: [model_label(p, m["model"]), m["n"], mtok("input", m), mtok("cache_read", m), mtok("output", m)] + (
        [f"{m['usd']:.2f}", f"{m['usd'] / tot:.1%}" if tot else "–", f"{m['d1']:.2f}", f"{m['d7']:.2f}"] if m["usd"] is not None and not free_m(m) else [t("ps_free"), "–", "–", "–"] if free_m(m) else [t("ps_unpriced"), "–", "–", "–"])
    total = [t("ps_total"), 0] + ["–"] * 7 if not priced else [t("ps_total"), sum(m["n"] for m in priced), *(f"{sum(m['tok'][q.TOKEN_TYPES.index(k)] for m in priced) / 1e6:.2f}" for k in ("input", "cache_read", "output")), f"{tot:.2f}", "100%" if tot else "–",
             f"{sum(m['d1'] for m in priced):.2f}", f"{sum(m['d7'] for m in priced):.2f}"]
    ts = [r[0] for r in d["recs"]]
    cap = t("ps_cap", a=f"{datetime.fromtimestamp(min(ts)):%Y-%m-%d}", b=f"{datetime.fromtimestamp(max(ts)):%Y-%m-%d %H:%M}") if ts else t("no_spend")
    unp = (f'<p class="unpriced" data-n="{sum(m["n"] for m in unpriced)}"><b>&#9888;</b> '
           + t("ps_unp", items=t("lsep").join(t("ps_unp_item", m=esc(m["model"]), n=m["n"], mt=sum(m["tok"]) / 1e6) for m in unpriced)) + "</p>") if unpriced else ""
    return pooled(f"{p}-spend", f'<h3>{icon(PLATFORM_MARK[p])}{t("h_ps" if priced else "h_ps_tok", p=PLATFORM_NAME[p])}</h3>{bars}{table(T["th_ps"], [line(m) for m in models] + [total], "pspend")}{unp}<p class="muted">{cap}</p>')


def fit_table(d):
    """Fits of one platform: a row per quota and model with its samples; a model below MIN_ACCT_INTERVALS samples shows "n samples, needs k", never a weight."""
    p, rows = d["platform"], []
    if not d["priced"]:  # availability "no": left out of the platform tab; the availability table (All) says why
        return ""
    for qq, f in d["fits"].items():
        for m in sorted(f["samples"], key=lambda k: (-f["samples"][k], k)):
            n = f["samples"][m]
            w = f["fit"].get(m)
            if n < MIN_ACCT_INTERVALS or w is None:
                rows.append([qq, model_label(p, m), t("pf_few", n=n, k=MIN_ACCT_INTERVALS) if n < MIN_ACCT_INTERVALS else t("pf_nofit"), "–", "–", n, "–"])
            else:
                dw, dlo, dhi = inv(*w)
                ok, why = usable(w)
                rows.append([qq, model_label(p, m), f"{dw:.2f}", f"{dlo:.2f}..{fmt_inf(dhi)}", band3(*w), n, f"{f['rms']:.2f}" + ("" if ok else t("sep") + why)])
    head = t("sep").join(t("pf_kept", nm=t(NM[qq]), k=f["n_kept"], n=f["n_all"], out=f["n_all"] - f["n_kept"]) for qq, f in d["fits"].items())
    return pooled(f"{p}-fit", f'<h3>{icon(PLATFORM_MARK[p])}{t("h_pf", p=PLATFORM_NAME[p])}</h3><p class="muted">{head}{t("pf_rule", k=MIN_ACCT_INTERVALS)}</p>{table(T["th_pf"], rows, "pfit")}')


def spend_charts(d):
    """Hourly stacks of one platform, full width: MTok of every model, and $ where a price exists. Hue = model (d["qdata"] fams / cols)."""
    p = d["platform"]
    fams, cols = d["qdata"]["fams"], d["qdata"]["cols"]
    leg = '<div class="legend">' + "".join(f'<span><i style="background:var({c})"></i>{model_label(p, f) if f != t("sp_other") else esc(f)}</span>' for f, c in zip(fams, cols)) + "</div>"
    one = lambda key: f'<h3 class="rowh">{t("h_sp_" + key)}</h3>' + slot_div(f"spend-{key}", "", "spend", "5h", key, p)
    first = d["qdata"]["ranges"]["5h"]["first"]  # the 5 h range starts at the first reading: earlier records are in the tables only
    early = sum(sum(r[3]) for r in d["recs"] if int(r[0] // 3600) * 3600 < first) / 1e6
    return pooled(f"{p}-hours", one("mtok") + (one("usd") if d["priced"] else "") + leg + (f'<p class="muted">{t("sp_early", when=time_tag(first), mt=early)}</p>' if early else ""))


def spend_groups(recs, key):
    """Records -> {key(record): {n, usd (priced $), tok (all tokens), utok (tokens of unpriced records)}}; records whose key is None are left out."""
    out = {}
    for r in recs:
        k = key(r)
        if k is not None:
            g = out.setdefault(k, {"n": 0, "usd": 0.0, "tok": 0, "utok": 0, "nf": 0})
            s = sum(r[3])
            g["n"] += 1
            g["tok"] += s
            g["usd"] += r[4] or 0.0
            g["utok"] += s if r[4] is None else 0
            g["nf"] += r[1] in quota_parse_codex.CODEX_FREE and r[4] is not None
    return out


def group_cells(g, tot):
    """Cells of one spend group: responses, priced $ ("–" when none is priced; "free" when every response is free), unpriced MTok, MTok, token share."""
    usd = t("ps_free") if g["nf"] == g["n"] else f"{g['usd']:.2f}" if g["utok"] < g["tok"] or g["usd"] else "–"
    return [g["n"], usd, f"{g['utok'] / 1e6:.2f}", f"{g['tok'] / 1e6:.2f}", f"{g['tok'] / tot:.1%}" if tot else "–"]


def sess_count(p, n, usd, mtok):
    """Marker of one platform's own session list: conversations, $ and MTok it covers (quota_report_check: the All tab's list holds the same per platform)."""
    return f'<i class="sessn" data-platform="{p}" data-n="{n}" data-usd="{usd:.6f}" data-mtok="{mtok:.6f}" hidden></i>'


def midnight_of(now_t):
    n = datetime.fromtimestamp(now_t)
    return datetime(n.year, n.month, n.day).timestamp()


def group_tables(d, now_t, top=15):
    """Today, main vs sub-agent, sessions and tasks of one platform, from one grouping (spend_groups) of its records. Sessions past `top` fold into one row; tasks = worker sessions with a Task: line or an older brief pattern (q.task_of)."""
    p, recs, sess = d["platform"], d["recs"], d["sess"]
    tot = sum(sum(r[3]) for r in recs)
    ic = icon(PLATFORM_MARK[p])
    today = spend_groups([r for r in recs if r[0] >= midnight_of(now_t)], lambda r: r[1])
    tn, tu, tt = (sum(g[k] for g in today.values()) for k in ("n", "usd", "tok"))
    head = f"${tu:.2f} · " if d["priced"] else ""  # MTok counts priced and unpriced tokens: not a sum with the $
    per_model = " &#183; ".join(f"{esc(m)} {g['tok'] / 1e6:.2f} MTok" for m, g in sorted(today.items(), key=lambda kv: -kv[1]["tok"]))
    tile = (f'<div class="tiles"><div class="tile ptoday" data-n="{tn}" data-usd="{tu:.4f}" data-mtok="{tt / 1e6:.4f}"><div class="k">{ic}{t("tile_today") if d["priced"] else t("tile_today_tok")}</div><div class="v">{head}{tt / 1e6:.2f} MTok</div>'
            f'<div class="s">{per_model or t("tile_none")}</div></div></div>')
    kinds = spend_groups(recs, lambda r: kind(sess[r[2]]))
    n_s = collections.Counter(kind(sess[f]) for f in {r[2] for r in recs})
    kind_rows = [[T["kind"][k], n_s[k], *group_cells(kinds[k], tot)] for k in ("main", "subagent", "delegated") if k in kinds]
    by_s = sorted(spend_groups(recs, lambda r: r[2]).items(), key=lambda kv: (-kv[1]["usd"], -kv[1]["tok"], kv[0]))
    s_rows = [[T["kind"][kind(sess[f])], sess[f]["project"], " ".join((sess[f]["title"] or sess[f]["prompt"] or sess[f]["id"]).split())[:60], sess[f]["id"][:13], *group_cells(g, tot)] for f, g in by_s[:top]]
    if by_s[top:]:
        rest = {k: sum(g[k] for _, g in by_s[top:]) for k in ("n", "usd", "tok", "utok", "nf")}
        s_rows.append(["", "", t("sess_other", n=len(by_s) - top), "", *group_cells(rest, tot)])
    tasks = sorted(spend_groups(recs, lambda r: sess[r[2]]["task"]).items(), key=lambda kv: (-kv[1]["usd"], -kv[1]["tok"], kv[0]))
    t_n = collections.Counter(sess[f]["task"] for f in {r[2] for r in recs})
    t_rows = [[k, t_n[k], *group_cells(g, tot)] for k, g in tasks]
    tagged = sum(g["tok"] for _, g in tasks)
    return (pooled(f"{p}-today", tile)
            + pooled(f"{p}-kind", f'<h3>{ic}{t("tile_split")}</h3>{table(T["th_pkind"], kind_rows, "pkind")}<p class="muted">{t("pk_" + p)}</p>')
            + pooled(f"{p}-sess", f'<h3>{ic}{t("h_sess")}</h3>' + details(t("tbl", n=len(s_rows)), table(T["th_psess"], s_rows, "psess", kind="history"), "history") + sess_count(p, len(by_s), sum(g["usd"] for _, g in by_s), tot / 1e6))
            + (pooled(f"{p}-task", f'<h3>{ic}{t("h_ptask")}</h3>' + table(T["th_ptask"], t_rows, "ptask") + f'<p class="muted">{t("pt_cap", a=tagged / tot if tot else 0)}</p>')
               if any(k is not None for k, _ in tasks) else ""))  # no task tag at all: availability "no", left out of the tab


def plat_weight(d, qq, m):
    """%/$ weight of model m on one non-claude platform -> (weight or None, kept samples). Shown only from MIN_ACCT_INTERVALS samples and a usable band (the claude estimate's rule)."""
    f = d["fits"][qq]
    n, w = f["samples"].get(m, 0), f["fit"].get(m)
    return (w[0] if w is not None and n >= MIN_ACCT_INTERVALS and usable(w)[0] else None), n


def plat_pct(d, qq, recs):
    """One conversation's share of one quota window on a non-claude platform, per account or group -> [(owner, value or None, why, few)], few = {model: its own samples}.
    Free model: 0 under rule "keep", the free %/MTok weight under "exclude" (free_check); unpriced: no weight; a model below MIN_ACCT_INTERVALS samples: why "few", listed in few; enough samples but no usable weight: why "few", few empty. Never a partial sum, never a split by $."""
    out = []
    for ac in dict.fromkeys(r[5] for r in recs):
        v, why, few = 0.0, None, {}
        for _, m, _, tok, usd, owner in recs:
            if owner != ac:
                continue
            if usd is None:
                why = "unp"
            elif m in quota_parse_codex.CODEX_FREE:
                c = d["free"][qq]
                if c and c["rule"] == "exclude":
                    w = c["w"]
                    if w and usable(w)[0]:
                        v += w[0] * sum(tok) / 1e6
                    else:
                        why = why or "free"
            else:
                w, n = plat_weight(d, qq, m)
                if w is None:
                    if n < MIN_ACCT_INTERVALS:
                        few[m] = n
                    why = why if why == "unp" else "few"
                else:
                    v += w * usd
        out.append((ac, None if why else v, why, few))
    return out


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


PLAT_BAR_CLS = {"claude": "s1", "codex": "s2", "antigravity": "s3"}  # bar hue per platform in All tab (reuses existing s1..s3, s4 = folded other)
CD_PRESETS = ("today", "yesterday", "7d", "30d", "all")  # All tab conversation date filter presets


def conv_row(platform, models, project, name, usd, priced, mtok, pct, bins=None, multi=False, seg="acct", nonadd=False):
    """One row of the All tab's conversation chart and table (shared by claude and non-claude builders); bins = per-UTC-hour additive slices for the date filter."""
    return {"platform": platform, "models": list(models), "project": project, "name": name, "usd": usd, "priced": priced, "mtok": mtok, "pct": pct, "bins": bins, "multi": multi, "seg": seg, "nonadd": nonadd}


def conv_pct_plain(cell):
    return html.unescape(re.sub(r"<[^>]*>", "", str(cell)))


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


def _pack_plat_pct(per):
    return {ac: [None if v is None else round(v, 8), why or "", [[m, n] for m, n in few.items()]] for ac, v, why, few in per}


def conv_rows(d):
    """Mixed-list rows of one non-claude platform: one per conversation (session file) -> [conv_row], with per-hour additive bins (plat_pct is linear over records per owner/window)."""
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
        pct = [pct_seg(plat_pct(d, qq, rs), multi, "grp_seg" if seg == "grp" else "acct_seg") for qq in q.QUOTAS]
        by_h = collections.defaultdict(list)
        for r in rs:
            by_h[int(r[0] // 3600) * 3600].append(r)
        bins = []
        for h in sorted(by_h):
            hrs = by_h[h]
            p5, p7 = _pack_plat_pct(plat_pct(d, "5h", hrs)), _pack_plat_pct(plat_pct(d, "7d", hrs))
            owners = [[ac, p5[ac], p7[ac]] for ac in dict.fromkeys(r[5] for r in hrs)]
            bins.append([h, round(sum(r[4] for r in hrs if r[4] is not None), 6), int(any(r[4] is not None for r in hrs)),
                         round(sum(sum(r[3]) for r in hrs) / 1e6, 6), list(dict.fromkeys(r[1] for r in hrs)), owners])
        out.append(conv_row(p, models, m["project"], name, usd, priced, mt, pct, bins, multi, seg))
    return out


def claude_conv_rows(by_s, sess, sess_af, ctx, multi, recs=()):
    """Mixed-list rows of claude: one per conversation -> [conv_row], with per-hour additive bins when recs are supplied (group_est is linear over records per account/window)."""
    by_h = collections.defaultdict(lambda: collections.defaultdict(list))
    for r in recs:
        by_h[r[2]][int(r[0] // 3600) * 3600].append(r)
    out = []
    for f, (c, tk) in by_s.items():
        m = sess[f]
        owners = list(dict.fromkeys(ac for ac, _ in sess_af[f]))
        pct = [Raw(t("seg_sep").join(f'<span class="cpct" data-acct="{esc(ac)}" data-why="" data-n="" data-v="">{t("acct_seg", a=esc(ac)) if multi else ""}{pct_txt(group_est(ctx, win, sub_terms(sess_af[f], acct=ac))[0])}</span>'
                                for ac in owners)) for win in q.QUOTAS]  # the claude estimate, per account
        models = [x for x in FAM_ORDER if any(fam == x for _, fam in sess_af[f])]
        name = " ".join((m["title"] or m["prompt"] or m["id"]).split())[:80]
        bins = None
        if f in by_h:
            bins = []
            for h in sorted(by_h[f]):
                hrs = by_h[f][h]
                baf = collections.defaultdict(float)
                for _, fam, _, _, cc, ac in hrs:
                    baf[(ac, fam)] += cc
                ho = []
                for ac in dict.fromkeys(r[5] for r in hrs):
                    e5 = group_est(ctx, "5h", sub_terms(baf, acct=ac))[0]
                    e7 = group_est(ctx, "7d", sub_terms(baf, acct=ac))[0]
                    ho.append([ac, [None if e5 is None else round(e5, 8), "" if e5 is not None else "none", []],
                               [None if e7 is None else round(e7, 8), "" if e7 is not None else "none", []]])
                bins.append([h, round(sum(r[4] for r in hrs), 6), 1, round(sum(sum(r[3]) for r in hrs) / 1e6, 6),
                             [x for x in FAM_ORDER if any(r[1] == x for r in hrs)], ho])
        out.append(conv_row(q.DEFAULT_PLATFORM, models, m["project"], name, c, True, tk / 1e6, pct, bins, multi, "acct"))
    return out


def all_conv_rows(by_s, sess, sess_af, ctx, multi, others, recs=()):
    """All conversations across every platform, sorted by $ desc then MTok desc: single source for conv_bars, conv_table and conv_qdata."""
    rows = claude_conv_rows(by_s, sess, sess_af, ctx, multi, recs)
    for d in others.values():
        rows += conv_rows(d)
    return sorted(rows, key=lambda r: (-r["usd"], -r["mtok"]))


def conv_qdata(rows, top=15):
    """qdata['conv']: per-conversation per-hour additive records for the All tab's date filter."""
    return {"top": top, "rows": [{"p": r["platform"], "proj": r["project"], "name": r["name"], "multi": r["multi"], "seg": r["seg"], "nonadd": int(r["nonadd"]),
                                  "models": r["models"], "usd": round(r["usd"], 6), "priced": int(r["priced"]), "mtok": round(r["mtok"], 6),
                                  "p5": conv_pct_plain(r["pct"][0]), "p7": conv_pct_plain(r["pct"][1]), "bins": r["bins"]}
                                 for r in sorted(rows, key=lambda x: (-x["usd"], -x["mtok"]))]}


def conv_filter_html(rows):
    """All tab conversation date filter (presets + inclusive from/to + printed total), one state for chart and table."""
    tot_usd, tot_mt = sum(r["usd"] for r in rows), sum(r["mtok"] for r in rows)
    shown = t("cd_shown", rng=t("cd_all"), n=len(rows), usd=tot_usd)
    btns = "".join(f'<button type="button" data-cd="{k}"' + (' class="on"' if k == "all" else "") + f'>{t("cd_" + k)}</button>' for k in CD_PRESETS)
    return pooled("conv-filter", f'<div class="cdpick" id="conv-filter" data-cd="all"><span class="muted">{t("cd_label")}</span>{btns}'
                  f'<span class="cust"><input type="date" class="cd-from"> – <input type="date" class="cd-to"><button type="button" data-cd="custom">{t("rng_apply")}</button></span>'
                  f'<span class="muted cd-shown" data-n="{len(rows)}" data-usd="{tot_usd:.6f}" data-mtok="{tot_mt:.6f}">{esc(shown)}</span></div>')


def conv_bars(rows, top=15):
    """All tab horizontal bar chart: top N conversations by $ desc + folded other, reading the same rows as conv_table."""
    if not rows:
        return pooled("conv-bars", f'<h3>{t("h_conv_bars")}</h3><p class="muted nochart">{t("conv_empty")}</p>')
    rows = sorted(rows, key=lambda r: (-r["usd"], -r["mtok"]))
    head, rest = rows[:top], rows[top:]
    items, metas = [], []
    for r in head:
        p = r["platform"]
        usd_txt = f"${r['usd']:.2f}" if r["priced"] else "–"
        p5, p7 = conv_pct_plain(r["pct"][0]), conv_pct_plain(r["pct"][1])
        lab = esc(f"{usd_txt} · 5h {p5} · 7d {p7}")
        tip = t("conv_bar_tip", p=PLATFORM_NAME[p], lab=r["name"], models=", ".join(r["models"]), usd=usd_txt, p5=p5, p7=p7)
        items.append((conv_bar_name(r["name"], r["models"]), r["usd"], PLAT_BAR_CLS.get(p, "mag"), tip, lab, [PLATFORM_MARK[p]]))
        metas.append(f'data-bar="conv" data-platform="{p}" data-usd="{r["usd"]:.6f}" data-priced="{int(r["priced"])}" data-models="{esc("|".join(r["models"]))}" data-n="1"')
    if rest:
        rc = sum(r["usd"] for r in rest)
        items.append((t("conv_other", n=len(rest)), rc, "s4", t("conv_other_tip", n=len(rest), c=rc), esc(f"${rc:.2f}"), []))
        metas.append(f'data-bar="other" data-platform="" data-usd="{rc:.6f}" data-priced="1" data-models="" data-n="{len(rest)}"')
    fmt = "${:.0f}" if nice_max(max(it[1] for it in items)) >= 4 else "${:.2f}"
    plats = list(dict.fromkeys(r["platform"] for r in head))
    leg = '<div class="legend">' + "".join(f'<span><i class="{PLAT_BAR_CLS.get(p, "mag")}"></i>{icon(PLATFORM_MARK[p])}{PLATFORM_NAME[p]}</span>' for p in plats) + (f'<span><i class="s4"></i>{t("leg_other_sess")}</span>' if rest else "") + "</div>"
    return pooled("conv-bars", f'<h3>{t("h_conv_bars")}</h3>' + hbar(items, t("aria_conv_bars"), fmt, w=960, L=320, R=300, attrs_of=lambda k, _: metas[k]) + leg)


def conv_table(rows, top=15):
    """The All tab's conversation filter, chart (top N + folded other) and full table (sorted by $ then MTok, no cap)."""
    rows = sorted(rows, key=lambda r: (-r["usd"], -r["mtok"]))
    head = "".join(f"<th>{esc(h)}</th>" for h in T["th_conv"])
    cell_html = lambda c: str(c) if isinstance(c, Raw) else esc(str(c))
    tr_rows = []
    for r in rows:
        p = r["platform"]
        cells = [Raw(" ".join(model_label(p, x) for x in r["models"])), Raw(icon(PLATFORM_MARK[p]) + PLATFORM_NAME[p]), r["project"], r["name"],
                 f"{r['usd']:.2f}" if r["priced"] else "–", f"{r['mtok']:.2f}", *r["pct"]]
        a = f'data-platform="{p}" data-usd="{r["usd"]:.6f}" data-mtok="{r["mtok"]:.6f}" data-models="{esc("|".join(r["models"]))}"'
        tr_rows.append(f'<tr class="conv" {a}>' + "".join(f"<td>{cell_html(c)}</td>" for c in cells) + "</tr>")
    tbl = f'<table class="conv wide" data-class="history"><thead><tr>{head}</tr></thead><tbody class="conv-body">{"".join(tr_rows)}</tbody></table>'
    return conv_filter_html(rows) + conv_bars(rows, top) + pooled("conv", f'<p class="muted">{t("conv_cap", k=MIN_ACCT_INTERVALS)}</p>' + details(t("conv_open", n=len(rows)), tbl, "history"))


def today_all(claude_today, others, now_t):
    """The All tab's spend today per platform in $ (API list price; free and unpriced tokens named, not priced) and the $ sum across platforms; no % here."""
    mid = midnight_of(now_t)
    rows, tot = [], claude_today[0]
    rows.append([Raw(icon(PLATFORM_MARK["claude"]) + "Claude"), t("ta_scope"), f"{claude_today[0]:.2f}", f"{claude_today[1]:.2f}", "–"])
    for p, d in others.items():
        rs = [r for r in d["recs"] if r[0] >= mid]
        usd = sum(r[4] for r in rs if r[4] is not None)
        free = sum(sum(r[3]) for r in rs if r[4] is not None and r[1] in quota_parse_codex.CODEX_FREE) / 1e6
        unp = sum(sum(r[3]) for r in rs if r[4] is None) / 1e6
        tot += usd
        notes = t("lsep").join(([t("ta_free", mt=free)] if free else []) + ([t("ta_unp", mt=unp)] if unp else [])) or "–"
        rows.append([Raw(icon(PLATFORM_MARK[p]) + PLATFORM_NAME[p]), t("ta_scope_groups") if p in q.WINDOW_PLATFORMS else t("ta_scope"), f"{usd:.2f}", f"{sum(sum(r[3]) for r in rs) / 1e6:.2f}", notes])
    rows.append([t("ta_sum"), "", f"{tot:.2f}", "–", ""])
    return pooled("today-all", table(T["th_today_all"], rows, "todayall") + f'<p class="muted">{t("ta_cap")}</p>')


def unpriced_check(rows, recs, qq, win):
    """Could the unpriced tokens be a fitted unknown, so that no interval is left out? Fit over every interval with one more column, the unpriced MTok, then four conditions, all required:
    the column-normalised design is conditioned below COND_MAX; the unpriced weight is usable (band excludes 0, not wider than EST_BAND_MAX); no priced model's weight is negative or crosses 0;
    and each priced model's band from the intervals without unpriced responses (a direct measurement of the same weight) overlaps its band here, with at least MIN_ACCT_INTERVALS such samples to compare.
    -> None without unpriced records, else {n, cond, fit, clean {model: (band row, samples)}, why [reasons it is not used]}."""
    priced, unp = priced_recs(recs), [r for r in recs if r[4] is None]
    if not priced or not unp:
        return None
    spend = q.spend_buckets(priced)
    clean_iv, _ = q.split_priced(q.intervals(rows, spend, qq, win), recs)
    cfit = q.fit(clean_iv)[0]
    for ts, _, _, tok, _, ac in unp:
        spend[ac][(int(ts // 60), UNPRICED)] += sum(tok) / 1e6
    ivs = q.intervals(rows, spend, qq, win)
    fit, rms, n, cond = q.fit(ivs, with_cond=True)
    clean = {m: (cfit[m], sum(iv[2].get(m, 0) > 0 for iv in clean_iv)) for m in cfit}
    why = []
    if UNPRICED not in fit or cond is None:
        why.append(t("pu_none"))
    else:
        if cond >= COND_MAX:
            why.append(t("pu_cond", c=cond, m=COND_MAX))
        ok, txt = usable(fit[UNPRICED])
        if not ok:
            why.append(t("pu_band", why=txt))
        why += [t("pu_neg", m=m) for m, v in fit.items() if m != UNPRICED and v[1] <= 0]
        compared = [m for m, (_, k) in clean.items() if k >= MIN_ACCT_INTERVALS and m in fit]
        why += [t("pu_differs", m=m, a=clean[m][0][1], b=clean[m][0][2], c=fit[m][1], d=fit[m][2]) for m in compared if clean[m][0][1] > fit[m][2] or fit[m][1] > clean[m][0][2]]
        if not compared:
            why.append(t("pu_few", n=max((k for _, k in clean.values()), default=0), k=MIN_ACCT_INTERVALS))
    return {"n": len(ivs), "cond": cond, "rms": rms, "fit": fit, "clean": clean, "why": why}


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
                         ((t("sep").join(c["why"]) or t("pu_ok")) if m == UNPRICED else "")])
    if not rows:
        return ""
    used = any(c and not c["why"] for c in d["unp"].values())
    return pooled(f"{p}-unp", f'<h3>{icon(PLATFORM_MARK[p])}{t("h_pu")}</h3><p class="muted">{t("pu_cap", k=MIN_ACCT_INTERVALS, c=COND_MAX, b=EST_BAND_MAX)}</p>' + table(T["th_pu"], rows, "punp")
                  + f'<p class="{"ok" if used else "warn"} puv" data-used="{int(used)}">{t("pu_used" if used else "pu_notused")}</p>')


FREE_COL = "(free MTok)"  # fit column of the free MTok (free_check); never a model name


def priced_recs(recs):
    """Responses that enter the $ columns: priced, and not free (a free response is $0 by its sign-in, not a price)."""
    return [r for r in recs if r[4] is not None and r[1] not in quota_parse_codex.CODEX_FREE]


def free_check(rows, recs, qq, win):
    """Quota cost of the free responses, measured: fit over every interval with the priced $ columns and one more column, the free MTok (unpriced_check's design), 10-90 % bootstrap band (q.fit).
    -> None without free responses, else {n, used, cond, rms, w: (weight, p10, p90) or None, rule}. rule "keep" (the free claim: intervals with free + priced responses fit) only when the band includes 0; else "exclude" (left out, like unpriced)."""
    free = [r for r in recs if r[1] in quota_parse_codex.CODEX_FREE and r[4] is not None]
    if not free:
        return None
    spend = q.spend_buckets(priced_recs(recs))
    for ts, _, _, tok, _, ac in free:
        spend[ac][(int(ts // 60), FREE_COL)] += sum(tok) / 1e6
    ivs = q.intervals(rows, spend, qq, win)
    fit, rms, used, cond = q.fit(ivs, with_cond=True)
    w = fit.get(FREE_COL)
    return {"n": len(ivs), "used": used, "cond": cond, "rms": rms, "w": w, "rule": "keep" if w and w[1] <= 0 <= w[2] else "exclude"}


def pair_rates(rows, recs, qq, maxgap=3600):
    """Readings pairs <= maxgap apart (consecutive, same account and window), exact response times: a pair (t0, t1] takes the responses with t0 <= ts < t1. Class "A": only free responses in it; "O": only other responses (priced or unpriced), no free one.
    -> {"A": [pairs, rise %, MTok], "O": [...]}; rate = rise / MTok of the class. The readings are whole %, so one pair mostly reads 0 or +-1: the rates are a check, not a weight."""
    used, reset = q.QUOTAS[qq]
    rs = [r for r in rows if r.get(used) is not None]
    P = {}
    for c in ("A", "O"):
        v = sorted((ts, sum(tok) / 1e6) for ts, m, _, tok, _, _ in recs if (m in quota_parse_codex.CODEX_FREE) == (c == "A"))
        mt, n = [0.0], [0]
        for _, x in v:
            mt.append(mt[-1] + x)
            n.append(n[-1] + 1)
        P[c] = ([x[0] for x in v], mt, n)

    def take(c, t0, t1):
        ts, mt, n = P[c]
        i, j = bisect.bisect_left(ts, t0), bisect.bisect_left(ts, t1)
        return n[j] - n[i], mt[j] - mt[i]

    out = {"A": [0, 0.0, 0.0], "O": [0, 0.0, 0.0]}
    for a, b in zip(rs, rs[1:]):
        if not (a["acct"] == b["acct"] and q.same_window(a.get(reset), b.get(reset)) and 0 < b["t"] - a["t"] <= maxgap and b[used] >= a[used]):  # a drop = a reset the reset field missed: not a cost
            continue
        na, ma = take("A", a["t"], b["t"])
        no, mo = take("O", a["t"], b["t"])
        c = "A" if na and not no else "O" if no and not na else None
        if c:
            out[c][0] += 1
            out[c][1] += b[used] - a[used]
            out[c][2] += ma if c == "A" else mo
    return out


def free_table(d):
    """Free model per quota window: the measured band (10-90 %) next to the official claim, the rule the fits use (free_check), and the readings-pair rates (pair_rates). Nothing without free responses."""
    p, rows = d["platform"], []
    for qq, c in d["free"].items():
        if c is None:
            continue
        w = c["w"]
        verdict = t("fr_none") if w is None else t("fr_keep") if c["rule"] == "keep" else t("fr_excl")
        rows.append([qq, t("fr_col"), c["n"], "–" if c["cond"] is None else f"{c['cond']:.2f}", band3(*w) if w else "–", verdict])
    if not rows:
        return ""
    prow = [[qq, t("pair_free") if c == "A" else t("pair_other"), n, f"{du:.0f}", f"{mt:.2f}", f"{du / mt:.3f}" if mt else "–"] for qq, pr in d["pairs"].items() for c, (n, du, mt) in pr.items()]
    return pooled(f"{p}-free", f'<h3>{icon(PLATFORM_MARK[p])}{t("h_free")}</h3><p class="muted">{t("fr_claim")}</p>' + table(T["th_free"], rows, "pfree")
                  + table(T["th_pair"], prow, "pfreepair") + f'<p class="muted">{t("pair_note")}</p>')


def tok_fits(rows, recs, accts, win, rule):
    """Per model of a platform: the 5 h intervals the token-type fit may use (no unpriced response where prices exist, and no free one under rule "exclude": there the other model's tokens have a quota cost no column holds) and how many hold the model's tokens. A free model has no $ to fit: not listed."""
    priced = any(r[4] is not None for r in recs)
    out = {}
    for m in sorted({r[1] for r in recs if not priced or (r[4] is not None and r[1] not in quota_parse_codex.CODEX_FREE)}):
        ivs = []
        for ac, v in q.intervals_by_acct(rows, q.token_buckets(recs, m), "5h", win).items():
            ivs += q.split_priced(v, [r for r in recs if r[5] == ac], rule)[0] if priced else v
        ivs.sort(key=lambda iv: iv[0])
        out[m] = {"ivs": ivs, "n": sum(sum(iv[2].values()) > 0 for iv in ivs)}
    return out


def tok_section(d):
    """Token-type fit per model of one platform (tok_block, the claude code): a model below MIN_ACCT_INTERVALS samples says how many it has."""
    p, body = d["platform"], []
    for m, v in d["toks"].items():
        if v["n"] < MIN_ACCT_INTERVALS:
            body.append(f'<p class="ptok" data-model="{esc(m)}" data-n="{v["n"]}" data-fit="0">{model_label(p, m)}{t("colon")}{t("pf_few", n=v["n"], k=MIN_ACCT_INTERVALS)}</p>')
        else:
            price = quota_parse_codex.CODEX_PRICE[m][0] if m in quota_parse_codex.CODEX_PRICE else None
            unit = dict(zip(("input", "output", "cache_read"), price)) if price else {}
            body.append(f'<div class="ptok" data-model="{esc(m)}" data-n="{v["n"]}" data-fit="1">' + tok_block(d["rows"], d["recs"], m, d["fits"]["5h"]["fit"], 0, ivs=v["ivs"], unit=unit, platform=p) + "</div>")
    return pooled(f"{p}-tok", f'<h3>{icon(PLATFORM_MARK[p])}{t("h_tok")}</h3>' + details(t("tok_open"), f'<p class="muted">{t("ptok_cap")}</p>', "reference") + "".join(body))


def platform_section(d, pol, rates, now_t):
    """Section of one non-claude platform: quota over time per account or group; burn and projection; then tokens and spend by hour and model, main / sub-agent, sessions and tasks, fits. $ blocks are drawn only where a price exists (d["priced"])."""
    p, accts = d["platform"], d["accts"]
    head = (f'<h2 id="sec-{p}" data-platform="{p}" data-rows="{len(d["rows"])}" data-accts="{esc("|".join(accts))}">{icon(PLATFORM_MARK[p])}{PLATFORM_NAME[p]}</h2>')
    if not d["rows"]:
        return head + f'<p class="muted">{t("no_samples")}</p>'
    row = chart_row
    grid = col_heads(p, accts, pol) + row(t("prow_used5"), [slot_div("quota-used5", ac, "line", "5h", "used5", p) for ac in accts]) + row(t("prow_used7"), [slot_div("quota-used7", ac, "line", "7d", "used7", p) for ac in accts])
    tod = []
    if d["priced"]:
        for qq in q.QUOTAS:
            n, left = d["hours"][qq]
            grid += row(t("h3_hourly5" if qq == "5h" else "h3_hourly7"), [slot_div(f"over-{qq}", ac, "hourly", qq, qq, p) for ac in accts], t("ph_cap", n=n, left=left, m=MIN_DOLLARS, k=TREND_MIN_PTS))
            tod += row(t("h3_tod", nm=t(NM[qq])), [slot_div(f"tod-{qq}", ac, "tod", "", qq, p) for ac in accts])
    cols = lambda items: f'<div class="cols" style="--n:{len(accts)}">{"".join(items)}</div>'
    left = "" if not d["left"] else " " + t("t3_left", items=t("lsep").join(f"{k} {n}" for k, n in sorted(d["left"].items())))
    note = " " + t("src_price" if d["priced"] else "src_noprice") if p in q.WINDOW_PLATFORMS else ""  # the window platform's price sentence: list price, or no price
    body = head + f'<p class="muted src" data-left="{sum(d["left"].values())}">{t("src_" + p)}{note}{left}</p>{cols(grid)}' + (details(t("det_tod"), cols(tod), "chart") if tod else "")
    body += pooled(f"{p}-fc", f'<h3>{icon(PLATFORM_MARK[p])}{t("det_burn")}</h3>' + forecast_html(d["fcs"], True, rates, now_t, p))
    body += spend_charts(d) + spend_tables(d, now_t) + group_tables(d, now_t)
    return body + fit_table(d) + free_table(d) + unpriced_table(d) + tok_section(d)


# --- which statistic each platform has: computed from the same data the blocks draw, so a cell changes when the data does ---
AVAIL_ROWS = ("line", "hourly", "tod", "fit", "tok", "burn", "kind", "sess", "task", "today", "byhour", "est", "accts", "machines")


def avail_cell(d, key):
    """One cell of a non-claude platform -> (state, text): yes | partly | no. Sample counts come from the platform's own blocks; "n samples, needs k" below the block's threshold."""
    p, recs = d["platform"], d["recs"]
    priced = [r for r in recs if r[4] is not None]
    few = lambda n: t("pf_few", n=n, k=MIN_ACCT_INTERVALS)
    cov = [t("av_t3") if p in q.WINDOW_PLATFORMS else t("av_rollout")]
    if key == "line":
        return ("yes", t("av_line_win")) if p in q.WINDOW_PLATFORMS else ("partly", t("av_line_codex"))
    if key == "burn":
        return "yes", t("av_burn")
    if key in ("accts", "machines"):
        return "no", t(f"av_{key}_" + p)
    if key in ("hourly", "tod", "fit", "est") and not priced:
        return "no", t("av_noprice")
    if key in ("hourly", "tod"):  # per window; a trend needs TREND_MIN_PTS usable hours
        hrs = {qq: d["hours"][qq] for qq in q.QUOTAS}  # (usable, left out) per window
        return "partly", t("sep").join(f"{qq} " + (t("av_hours", n=n, left=left) if n >= TREND_MIN_PTS else t("pf_few", n=n, k=TREND_MIN_PTS)) for qq, (n, left) in hrs.items())
    if key == "fit":
        best = {qq: max(f["samples"].values(), default=0) for qq, f in d["fits"].items()}
        return "partly", t("sep").join(f"{qq} " + (t("av_fit", k=d["fits"][qq]["n_kept"], n=d["fits"][qq]["n_all"]) if n >= MIN_ACCT_INTERVALS else few(n)) for qq, n in best.items())
    if key == "est":  # the weights need MIN_ACCT_INTERVALS samples per window; below that the cell says how many
        best = {qq: max(f["samples"].values(), default=0) for qq, f in d["fits"].items()}
        return "no", t("sep").join(f"{qq} " + (t("av_est") if n >= MIN_ACCT_INTERVALS else few(n)) for qq, n in best.items())
    if key == "tok":
        best = max((v["n"] for v in d["toks"].values()), default=0)
        return "partly", t("av_tok") if best >= MIN_ACCT_INTERVALS else few(best)
    if key == "task" and not any(s["task"] for s in d["sess"].values()):
        return "no", t("av_notask", n=sum(kind(s) != "main" for s in d["sess"].values()))
    if key in ("today", "byhour", "sess", "kind", "task"):
        return "partly", t("sep").join(cov + ([t("av_" + key)] if key in ("kind", "task") else []) + ([t("av_unpriced")] if len(priced) < len(recs) else []))
    raise KeyError(key)


def avail_table(others):
    """Statistics x platforms: the claude column is the report itself (its own blocks), the others avail_cell."""
    rows = []
    for k in AVAIL_ROWS:
        cells = [("yes", t("av_task_claude") if k == "task" else "")] + [avail_cell(d, k) if d["rows"] else ("no", t("no_samples")) for d in others.values()]
        rows.append([t("avr_" + k)] + [Raw(f'<span class="av-{s}">{t("av_" + s)}</span>' + (t("colon") + esc(x) if x else "")) for s, x in cells])
    head = [t("th_avail")] + [Raw(icon(PLATFORM_MARK[p]) + PLATFORM_NAME[p]) for p in (q.DEFAULT_PLATFORM, *others)]
    return pooled("avail", table(head, rows, "avail") + f'<p class="muted">{t("av_cap")}</p>')


def plan_since(a, rows_plan):
    """Start of one plan's page: --since, else its first sample with used5."""
    return q.parse_since(a.since) if a.since else next((r["t"] for r in rows_plan if r.get("used5") is not None), rows_plan[0]["t"])


def build_pages(a):
    """-> {plan_key: page HTML}, one page per plan with a Claude sample since --since: every Claude figure on it (accounts, tiles, pooled fits, estimates, spend) covers that plan's accounts only; the other platforms repeat on each."""
    pol = q.policies()
    plans = {k: v for k, v in q.by_plan(q.load_samples(0), pol).items() if v[-1]["t"] >= plan_since(a, v)}
    return {k: build(a, k, v) for k, v in plans.items()}


def plan_line(plan):
    """Header line of one plan's page: which plan it holds; data-plan = quota_report_check's anchor."""
    return f'<br><span class="plans" data-plan="{esc(plan)}">{t("plan_nav", p=esc(plan))}</span>'


def plan_tabs(pages, pol):
    """[(key, label, tier)] of the top-level tabs: a known plan by its tier text; an account with neither plan nor detected tier (unknown plan) as "unknown plan n", never its account id."""
    out, n = [], 0
    for k in pages:
        if k.startswith("unknown-") and q.plan_of(pol, k[len("unknown-"):]) is None:
            n += 1
            out.append((k, t("tab_unknown", n=n), ""))
        else:
            out.append((k, tier_text(k), tier_text(k)))
    return out


def report_html(pages, pol, icon_dir=None):
    """The one report file: a tab per plan (radios, no-JS safe; #plan=<key> or the last choice picks the first shown), each tab's page whole in an iframe srcdoc (own ids, qdata and script).
    Every pane fills the window below the tab row and scrolls inside: the page's sticky controls and tooltips keep working. #tabcheck (quota_report_check) shows every pane and stamps
    each iframe's rendered state on its pane: data-inner = lang|stamped slots|script error."""
    tabs = plan_tabs(pages, pol)
    claude = PLATFORM_MARK[q.DEFAULT_PLATFORM]
    radios = "".join(f'<input type="radio" name="plan" id="pl-{i}" class="pl-in" value="{esc(k)}"{" checked" if i == 0 else ""}>' for i, (k, _, _) in enumerate(tabs))
    labels = "".join(f'<label for="pl-{i}" data-plan="{esc(k)}">{icon(claude, tier=tier)}{PLATFORM_NAME[q.DEFAULT_PLATFORM]} · {esc(label)}</label>' for i, (k, label, tier) in enumerate(tabs))
    panes = "".join(f'<div class="pane" data-plan="{esc(k)}"><iframe title="{esc(label)}" srcdoc="{html.escape(pages[k], quote=True)}"></iframe></div>' for k, label, _ in tabs)
    css = "".join(f"#pl-{i}:checked~.panes>.pane:nth-child({i + 1}){{display:block}}#pl-{i}:checked~.tabs label[for=pl-{i}]{{color:var(--t1);border-bottom-color:var(--t1)}}" for i in range(len(tabs)))
    now = datetime.now()
    return (REPORT.replace("%LANG%", LANG).replace("%TITLE%", t("title", date=f"{now:%Y-%m-%d}")).replace("%CSS%", css).replace("%ICONS%", icon_defs(icon_dir))
            .replace("%KEYS%", json.dumps([k for k, _, _ in tabs]).replace("</", "<\\/")).replace("%RADIOS%", radios).replace("%NOTE%", t("tabs_note")).replace("%LABELS%", labels).replace("%PANES%", panes))


BADGE_CSS = ".icw{position:relative;display:inline-block;margin-right:.35em}.icw>svg.ic{margin-right:0}.icw::after{content:attr(data-tier);position:absolute;right:-.45em;bottom:-.45em;font-size:9px;line-height:1;font-weight:600;padding:1px 2px;border-radius:3px;background:var(--t1);color:var(--bg);white-space:nowrap}"
REPORT = """<!doctype html><html lang="%LANG%"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>%TITLE%</title>
<style>:root{color-scheme:light;--bg:#fcfcfb;--t1:#0b0b0b;--t2:#52514e;--grid:#e1e0d9}@media (prefers-color-scheme:dark){:root{color-scheme:dark;--bg:#1a1a19;--t1:#f0efec;--t2:#c3c2b7;--grid:#2c2c2a}}
html,body{height:100%;margin:0}body{display:flex;flex-direction:column;background:var(--bg);color:var(--t1);font:14px/1.45 system-ui,sans-serif}
.pl-in{position:absolute;opacity:0;pointer-events:none}.tabs{display:flex;flex-wrap:wrap;align-items:center;gap:4px 6px;padding:6px 24px 0;border-bottom:1px solid var(--grid)}
.tabs label{display:inline-flex;align-items:center;padding:8px 14px;cursor:pointer;color:var(--t2);border-bottom:2px solid transparent;font-size:14px;font-weight:600}.tabs .note{color:var(--t2);font-size:12px;margin-left:auto}
svg.icdefs{position:absolute;width:0;height:0}svg.ic{display:inline-block;width:1.05em;height:1.05em;vertical-align:-.16em;margin-right:.35em;flex:none}svg use{color:var(--t1)}
""" + BADGE_CSS + """
.panes{flex:1;min-height:0}.pane{display:none;height:100%}.pane iframe{display:block;border:0;width:100%;height:100%}:root.tabcheck .pane{display:block;height:900px}
%CSS%</style></head><body>%ICONS%%RADIOS%<nav class="tabs">%LABELS%<span class="note">%NOTE%</span></nav><div class="panes">%PANES%</div>
<script>(function(){var K='qplan',P=%KEYS%,R=document.documentElement,H=new URLSearchParams(location.hash.slice(1));  // plan tab: #plan= wins, else the last choice (localStorage), else the first
function rd(){try{return localStorage.getItem(K)}catch(e){return null}}
function wr(v){try{localStorage.setItem(K,v)}catch(e){}}
var v=P.indexOf(H.get('plan'))>=0?H.get('plan'):rd(),i=P.indexOf(v);if(i>=0)document.getElementById('pl-'+i).checked=true;
[].forEach.call(document.querySelectorAll('.pl-in'),function(r){r.addEventListener('change',function(){wr(r.value);history.replaceState(null,'','#plan='+encodeURIComponent(r.value))})});
if(H.has('tabcheck')){R.classList.add('tabcheck');addEventListener('load',function(){setTimeout(function(){[].forEach.call(document.querySelectorAll('.pane'),function(p){var f=p.querySelector('iframe');
 try{var d=f.contentDocument,e=d.getElementById('jserror');p.dataset.inner=[d.documentElement.lang,d.querySelectorAll('figure.slot[data-stamp]').length,e?e.textContent:''].join('|')}catch(x){p.dataset.inner='blocked|0|'+x.name}})},500)})}
})();</script></body></html>"""


def build(a, plan, rows_plan):
    """One plan's page (one tab of the report). rows_plan = that plan's Claude samples (q.by_plan)."""
    since = plan_since(a, rows_plan)
    rows = [r for r in rows_plan if r["t"] >= since]
    pol = q.policies()
    recs, sess = q.load_usage(since)
    recs = [r for r in recs if q.plan_key(pol, r[5]) == plan]
    spend = q.spend_buckets(recs)
    present = {r[1] for r in recs}
    fams = [f for f in FAM_ORDER if f in present]
    last = rows[-1]
    now = datetime.now()
    midnight = datetime(now.year, now.month, now.day).timestamp()
    today = collections.defaultdict(float)
    for ts, f, _, _, c, _ in recs:  # not `t`: that name is the string-table helper
        if ts >= midnight:
            today[f] += c

    accts = accounts(rows)
    multi = len(accts) > 1
    rates = {"5h": a.rate5, "7d": a.rate7}
    ml = lambda f: model_label(q.DEFAULT_PLATFORM, f)
    apre = lambda ac: t("acct_pre", a=ac) if multi else ""
    # fits: pooled = every account of the plan, its intervals (each paired with its own spend), one weight per model; ac5/ac7 name each pooled interval's account
    fit_spend = q.spend_buckets(q.local_records(recs, sess))
    by5, by7 = q.intervals_by_acct(rows, fit_spend, "5h", a.window5), q.intervals_by_acct(rows, fit_spend, "7d", a.window7)
    pool = lambda by: sorted(((iv, ac) for ac, ivs in by.items() for iv in ivs), key=lambda p: p[0][0])
    p5, p7 = pool(by5), pool(by7)
    ivs5, ac5 = [p[0] for p in p5], [p[1] for p in p5]
    ivs7, ac7 = [p[0] for p in p7], [p[1] for p in p7]
    fit5, rms5, n5, fl5, sig5 = q.fit(ivs5, with_flags=True)
    fit7, rms7, n7, fl7, sig7 = q.fit(ivs7, with_flags=True)
    ls5, ls7 = q.fit(ivs5, robust=False), q.fit(ivs7, robust=False)  # old estimator, shown for comparison
    fab_accounts = []
    fab_d, fab_r = fable_fits(by7, rows, fab_accounts)  # Fable 7 d: direct fit + remainder fit on the same joined intervals
    fable_d, fable_r = q.fit(fab_d, with_flags=True), q.fit(fab_r, with_flags=True)  # (res, rms, n, flags, sigma)
    n7_all = sum(len(v) for v in by7.values())
    fable_top = fable_head(fable_d[0], fable_r[0], len(fab_d), n7_all)
    xn, xb = xcheck(rows)
    # per-account fits, shown only with enough intervals (pooled = one weight set per plan; the per-account rows test that); the estimates use the same rows
    acct_fits = {}  # (window, acct) -> (res, rms, n) from q.fit
    if multi:
        for k, by in (("5h", by5), ("7d", by7)):
            for ac in accts:
                if len(by.get(ac, [])) >= MIN_ACCT_INTERVALS:
                    acct_fits[k, ac] = q.fit(by[ac])  # robust + flag-exclusion, same estimator as the pooled rows
    acct_fit5 = {ac: r[0] for (k, ac), r in acct_fits.items() if k == "5h"}
    acct_fit7 = {ac: r[0] for (k, ac), r in acct_fits.items() if k == "7d"}
    ctx = weight_ctx(fit5, fit7, acct_fit5, acct_fit7)
    excluded = []
    sus_line = {"used5": [], "used7": []}  # flagged intervals per quota window (line_data draws them on the quota-% charts)
    # fit intervals flagged (kinds in q.EXCLUDE dropped from the fits by q.fit; others only down-weighted); listed + marked here
    for nm, ivs, fl, acs in (("5h", ivs5, fl5, ac5), ("7d", ivs7, fl7, ac7)):
        for i, (kd, _, info) in fl.items():
            t0, t1, x, du = ivs[i]
            excluded.append((t0, t1, sum(x.values()), du, apre(acs[i]) + t("r_fit", nm=nm, kind=flag_name(kd), why=flag_why(info)) + ("" if kd in q.EXCLUDE else t("r_kept"))))
            sus_line["used5" if nm == "5h" else "used7"].append((t0, t1, kd, info, acs[i]))
    for i, (kd, _, info) in fable_d[3].items():
        t0, t1, x, du = fab_d[i]
        excluded.append((t0, t1, sum(x.values()), du, apre(fab_accounts[i]) + t("r_fit", nm="Fable 7d", kind=flag_name(kd), why=flag_why(info)) + ("" if kd in q.EXCLUDE else t("r_kept"))))
    # hourly: per account -- an interval's flag compares that account's quota rise with that account's own spend ("other client" per account)
    sus_hr, sers = {}, {}
    for nm, fit_, sig in (("5h", fit5, sig5), ("7d", fit7, sig7)):
        skipped = []
        pre = "" if nm == "5h" else t("r_7d")
        key = "used5" if nm == "5h" else "used7"
        for ac, ivc in q.intervals_by_acct(rows, fit_spend, nm, skipped=skipped, clock=True).items():
            flc = q.flag(ivc, fit_, sig)
            sus_hr[nm, ac] = {ivc[i][0]: kd for i, (kd, *_) in flc.items()}
            for i, (t0, t1, x, du) in enumerate(ivc):
                s = sum(x.values())
                if i in flc:
                    kd, _, info = flc[i]
                    excluded.append((t0, t1, s, du, apre(ac) + t("r_hourly", pre=pre, kind=flag_name(kd), why=flag_why(info))))
                    if not any(abs(e[1] - t1) < 1800 and e[4] == ac for e in sus_line[key]):  # an interval a fit flag already marks is listed once
                        sus_line[key].append((t0, t1, kd, info, ac))
                elif s <= MIN_DOLLARS:
                    if nm == "5h":
                        excluded.append((t0, t1, s, du, apre(ac) + t("r_spend", m=MIN_DOLLARS)))
                elif du < 1:  # $/% undefined; the hour still feeds the trend (its $ and Δ% enter the kernel sums)
                    excluded.append((t0, t1, s, du, apre(ac) + pre + t("r_nostep")))
            sers[nm, ac] = [(t0, s, du) for t0, _, x, du in ivc if (s := sum(x.values())) > MIN_DOLLARS]
        excluded += [(t0, t1, None, None, apre(ac) + pre + reason(why)) for t0, t1, why, ac in skipped]
    excluded.sort(key=lambda e: e[0])

    # sessions
    # estimate inputs: spend by (account, model) per session, per hour, per kind, today, all. quota_report_check re-derives every estimate from the data-spend built on these
    sess_af = collections.defaultdict(lambda: collections.defaultdict(float))
    hour_af = collections.defaultdict(lambda: collections.defaultdict(float))
    tot_af = collections.defaultdict(float)
    today_af = collections.defaultdict(float)
    for ts, fam, sid, _, c, ac in recs:
        sess_af[sid][(ac, fam)] += c
        hour_af[int(ts // 3600) * 3600][(ac, fam)] += c
        tot_af[(ac, fam)] += c
        if ts >= midnight:
            today_af[(ac, fam)] += c
    kind_af = collections.defaultdict(lambda: collections.defaultdict(float))
    for sid, d in sess_af.items():
        for key, c in d.items():
            kind_af[kind(sess[sid])][key] += c
    by_s = collections.defaultdict(lambda: [0.0, 0])
    for _, _, f, tok, c, _ in recs:
        by_s[f][0] += c
        by_s[f][1] += sum(tok)
    tot_c = sum(v[0] for v in by_s.values()) or 1
    tot_t = sum(v[1] for v in by_s.values()) or 1
    ranked = sorted(by_s.items(), key=lambda kv: -kv[1][0])
    top, rest = ranked[:a.top], ranked[a.top:]
    s_items, s_est, s_rows = [], [], []
    for f, (c, tk) in top:
        m = sess[f]
        lab = session_label(m)
        kz = T["kind"][kind(m)]
        cls = {"main": "s1", "subagent": "s2", "delegated": "s3"}[kind(m)]
        tm = sub_terms(sess_af[f])
        s_items.append((lab, c, cls, t("sess_tip", kind=kz, lab=lab, c=c, pc=c / tot_c, pt=tk / tot_t)))
        s_est.append(est_bar(ctx, tm, lab, cls))
        s_rows.append([Raw(icon("claude") + esc(kz)), machine_label(m["machine"]), m["project"], m["title"] or m["prompt"] or "", m["id"], cell(ctx, tm, f"{c:.2f}"), f"{c / tot_c:.1%}", f"{tk / 1e6:.1f}", f"{tk / tot_t:.1%}"])
    if rest:
        c, tk = sum(v[0] for _, v in rest), sum(v[1] for _, v in rest)
        rest_d = collections.defaultdict(float)
        for sid, _ in rest:
            for key, c2 in sess_af[sid].items():
                rest_d[key] += c2
        tm, lab = sub_terms(rest_d), t("sess_other", n=len(rest))
        s_items.append((lab, c, "s4", t("sess_other_tip", c=c)))
        s_est.append(est_bar(ctx, tm, lab, "s4"))
        s_rows.append(["", "", "", lab, "", cell(ctx, tm, f"{c:.2f}"), f"{c / tot_c:.1%}", f"{tk / 1e6:.1f}", f"{tk / tot_t:.1%}"])
    # machines: spend per machine (fits already use the total) + freshness of each remote import vs the newest quota sample
    mach = collections.defaultdict(lambda: [0.0, 0, 0.0])
    for ts, _, f, _, c, _ in recs:
        mm = mach[sess[f]["machine"]]
        mm[0] += c
        mm[1] += 1
        mm[2] = max(mm[2], ts)
    mach_rows, stale = [], []
    for mn in dict.fromkeys([m for m, _ in q.usage_roots()] + sorted(mach)):  # every import dir, even one with no records in the window
        c, n, newest = mach.get(mn, (0.0, 0, 0.0))
        lag = last["t"] - newest if newest else None
        st = "" if mn == q.LOCAL else t("m_empty") if lag is None else t("m_stale", h=lag / 3600) if lag > STALE_IMPORT_S else t("m_fresh")
        if mn != q.LOCAL and (lag is None or lag > STALE_IMPORT_S):
            stale.append(mn)
        mach_rows.append([machine_label(mn), f"{c:.2f}", f"{c / tot_c:.1%}", n, f"{datetime.fromtimestamp(newest):%m-%d %H:%M}" if newest else "–", st])
    split = {k: [0.0, 0] for k in ("main", "subagent", "delegated")}
    for f, (c, tk) in by_s.items():
        k = kind(sess[f])
        split[k][0] += c
        split[k][1] += tk

    # page
    tz_local = datetime.now().astimezone().tzinfo
    now_t = now.timestamp()  # one generation instant for every chart's now marker
    hour_usd = {h: {f: sum(c for _, _, c in sub_terms(d, fam=f)) for f in fams} for h, d in hour_af.items()}
    hour_est = {h: {f: group_est(ctx, "5h", sub_terms(d, fam=f))[0] for f in fams} for h, d in hour_af.items()}
    tzs = page_tzs(tz_local)
    hourly_d, tod_d = chart_data(accts, sers, sus_hr, tzs, tz_local)
    fcs = forecasts(rows, accts, rates)  # one computation: tiles, forecast table rows and the charts' dashed projections
    others = {p: platform_data(p, a, rates, now_t) for p in q.PLATFORMS + q.WINDOW_PLATFORMS if p != q.DEFAULT_PLATFORM}
    hourly_tab = [[f"{datetime.fromtimestamp(h):%m-%d %H}:00"] + [cell(ctx, sub_terms(d, fam=f), f"{hour_usd[h][f]:.2f}") for f in fams] for h, d in sorted(hour_af.items())]
    tiles = []  # per-account used / reset figures are the account header (sec-forecast), not tiles
    hdr_dual = Raw(f'<span class="q-usd">$</span><span class="q-est">{t("qm_th")}</span>')  # column header: $ in $ mode, estimate in quota-estimate mode
    th_sess = [*T["th_sess"][:5], hdr_dual, *T["th_sess"][6:]]
    th_accts = [*T["th_accts"][:3], hdr_dual, *T["th_accts"][4:]]
    th_permodel = [T["th_permodel"][0], hdr_dual, T["th_permodel"][2]]
    tiles += [(t("tile_today"), cell(ctx, sub_terms(today_af), f"${sum(today.values()):.2f}"),
               " &#183; ".join(cell(ctx, sub_terms(today_af, fam=f), f"{f} ${today[f]:.2f}", label=f) for f in fams if today.get(f)) or t("tile_none")),
             (t("tile_split"), f"{split['main'][0] / tot_c:.0%} / {(tot_c - split['main'][0]) / tot_c:.0%}",
              " &#183; ".join(cell(ctx, sub_terms(kind_af[k]), f"{T['kind'][k]} ${split[k][0]:.0f}", label=T["kind"][k]) for k in ("main", "subagent", "delegated")))]
    # one control group per row: display + time zone; 5 h range; 7 d range. A row names the tabs where it changes something: charts and q-usd / q-est cells live on the platform tabs only, so All gets the tab row alone; checker: controls_check
    tabs = ("all", q.DEFAULT_PLATFORM, *others)
    scope = " ".join(tabs[1:])
    controls = (f'<div class="controls"><div class="ctl-row pvpick" id="ctl-pv"><span class="muted">{t("pv_label")}</span>'
                + "".join(f'<label for="pv-{k}">{icon(*(PLATFORM_MARK[p] for p in tabs[1:])) if k == "all" else icon(PLATFORM_MARK[k])}{t("pv_all") if k == "all" else PLATFORM_NAME[k]}</label>' for k in tabs) + '</div>'
                + f'<div class="ctl-row" id="ctl-mode" data-pv="{scope}"><div class="qmode"><span class="muted">{t("ctl_mode")}</span><label for="qm-est">{t("qm_est")}</label><label for="qm-usd">{t("qm_usd")}</label></div>'
                f'<div class="tzpick"><span class="muted">{t("ctl_tz")}</span>' + "".join(f'<button type="button" data-tz="{k}">{t("tz_" + k, tz=tz_local)}</button>' for k in TZ_KEYS) + '</div></div>'
                + f'<div class="ctl-row" id="ctl-range5" data-pv="{scope}">{range_row("5h")}</div><div class="ctl-row" id="ctl-range7" data-pv="{scope}">{range_row("7d")}</div></div>')
    qhead = f'<p class="muted qhead">{esc(weights_head(ctx, ivs5, ivs7))}</p>'
    fc_html = forecast_html(fcs, multi, rates, now_t)
    if "opus" in fit5:  # headline in $/%: what 1 % of the 5h quota buys, and the full window = 100 x that
        dw, dlo, dhi = inv(*fit5["opus"])
        tiles.insert(0, (t("tile_dpp"), f"${dw:.2f}", t("tile_dpp_sub", lo=dlo, hi=fmt_inf(dhi), full=100 * dw)))
    tiles_html = "".join(f'<div class="tile" data-block="tile-{i}" data-scope="pooled" data-place="full"><div class="k">{k}</div><div class="v">{v}</div><div class="s">{s}</div></div>' for i, (k, v, s) in enumerate(tiles))

    # display $/% = 1/w, band (1/p90, 1/p10); fit rows keep %/$ too so the fitted quantity stays visible
    fit_items5 = [(f"5h {f}", f"f-{f}", *inv(*fit5[f])) for f in fams if f in fit5]
    fit_items7 = [(f"7d {f}", f"f-{f}", *inv(*fit7[f])) for f in fams if f in fit7]

    def frow(k, f, w, lo, hi, n, rms):
        dw, dlo, dhi = inv(w, lo, hi)
        return [k, ml(f), f"{dw:.2f}", f"{dlo:.2f}", fmt_inf(dhi), f"{100 * dw:.0f}", f"{w:.3f}", f"{lo:.3f}..{hi:.3f}", n, f"{rms:.2f}"]
    fit_rows = [frow(k, f, w, lo, hi, n, rms) for k, fit, n, rms in (("5h", fit5, n5, rms5), ("7d", fit7, n7, rms7),
                                                                       (t("ls_old", k="5h"), ls5[0], ls5[2], ls5[1]), (t("ls_old", k="7d"), ls7[0], ls7[2], ls7[1]))
                for f, (w, lo, hi) in fit.items()]
    cnt = lambda fl, kd: sum(k == kd for k, *_ in fl.values())
    fit_note = (t("fit_note", c=q.HUBER_C, sd=q.ROUND_SD)
                + t("sep").join(t("fit_note_q", nm=nm, other=cnt(fl, "other"), out=cnt(fl, "outlier"), n=len(ivs), sg=sg or 0) for nm, fl, ivs, sg in (("5h", fl5, ivs5, sig5), ("7d", fl7, ivs7, sig7), ("Fable 7d", fable_d[3], fab_d, fable_d[4])))
                + t("fit_rules", rb=q.ROUND_BOUND, k=q.OUTLIER_K, share=q.OTHER_LOCAL_SHARE, tail=q.OTHER_TAIL_K))
    if q.FABLE in fable_d[0]:  # Fable 7 d rows: not estimate weights; their labels stay outside quota_report_check's 5h/7d weight pattern
        fit_rows.append(frow(t("fable_lab"), q.FABLE, *fable_d[0][q.FABLE], fable_d[2], fable_d[1]))
    fit_rows += [frow(t("fable_rem_lab"), f, *fable_r[0][f], fable_r[2], fable_r[1]) for f in FAM_ORDER if f in fable_r[0]]
    for (k, ac), (fit, rms, n) in acct_fits.items():  # shown after the pooled rows; the estimates use these same rows (acct_fits above)
        fit_rows += [frow(t("acct_row", k=k, a=ac), f, w, lo, hi, n, rms) for f, (w, lo, hi) in fit.items()]
    # spend + quota per account; combined $ only (a combined % has no meaning across separate quotas)
    acct_c = collections.defaultdict(float)
    for *_, c, ac in recs:
        acct_c[ac] += c
    acct_rows = []
    for ac in dict.fromkeys(accts + list(acct_c)):
        lr = next((r for r in reversed(rows) if r.get("acct") == ac), {})
        f5 = acct_fit5.get(ac, {}).get("opus")
        acct_rows.append([ac, (pol.get(ac) or {}).get("cfg", ""), q.policy_of(pol, ac), cell(ctx, sub_terms(tot_af, acct=ac), f"{acct_c[ac]:.2f}"), f"{acct_c[ac] / tot_c:.1%}",
                          f"{lr.get('used5', '–')}", f"{lr.get('used7', '–')}", f"{inv(*f5)[0]:.2f}" if f5 else "–"])
    acct_rows.append([t("acct_total"), "", "", cell(ctx, sub_terms(tot_af), f"{sum(acct_c.values()):.2f}"), "100%", "", "", ""])
    model_c = collections.defaultdict(float)
    for (_, f), c in tot_af.items():
        model_c[f] += c
    model_rows = [[ml(f), cell(ctx, sub_terms(tot_af, fam=f), f"{model_c[f]:.2f}"), f"{model_c[f] / tot_c:.1%}"] for f in fams]
    model_rows.append([t("acct_total"), cell(ctx, sub_terms(tot_af), f"{sum(model_c.values()):.2f}"), "100%"])
    model_est = {w: {f: group_est(ctx, w, sub_terms(tot_af, fam=f))[0] for f in fams} for w in ("5h", "7d")}  # the table's own estimates (same terms): the bars read these
    models_bar = [{"fam": f, "usd": model_c[f], "share": model_c[f] / tot_c, "e5": model_est["5h"][f], "e7": model_est["7d"][f]} for f in fams if model_c[f] > 0]
    conv = all_conv_rows(by_s, sess, sess_af, ctx, multi, others, recs)
    qdata = make_qdata(rows, now_t, since, accts, fams, hourly_d, tod_d, hour_usd, hour_est, fcs, models_bar, sus_line=sus_line, plat={p: d["qdata"] for p, d in others.items()}, conv=conv_qdata(conv, a.top))

    tok_html = "".join(tok_block(rows, recs, fam, fit5, a.window5) for fam in fams)
    tok_html = (f'<div class="tokpick">' + "".join(f'<input type="radio" name="tokm" id="tk-{k}" class="qm-in"{" checked" if k == TOK_DEFAULT else ""}><label for="tk-{k}">{lbl}</label>'
                                                for k, lbl in [("all", esc(t("tok_all")))] + [(f, ml(f)) for f in fams])+ f'{tok_html}</div>')

    price_rows = [[ml(f), i, o, cr, f"{i * q.CACHE_WRITE_5M_MULT:g}", f"{i * q.CACHE_WRITE_1H_MULT:g}"] for f, (i, o, cr) in q.PRICE.items()]
    # page order: headline + forecast, then charts (5h group, 7d group, time of day), then spend tables, then fit/method detail collapsed.
    # section ids (sec-*), slot attributes and the excluded-table class are the checker's anchors; visible text comes only from T
    cols = lambda *items: f'<div class="cols" style="--n:{len(accts)}">' + "".join(items) + "</div>"
    row = chart_row
    claude = icon(PLATFORM_MARK["claude"])
    hc = lambda key: f'{claude}{PLATFORM_NAME["claude"]} · {t(key)}'  # heading of a claude-only section

    # platform tabs: every top-level block names the tabs that show it (data-pv, sec_tabs); All = tiles, today's $ by platform, the mixed conversation list, availability
    pv = lambda tabs, inner: f'<div class="pv" data-pv="{tabs}">{inner}</div>'
    sec = []
    sec.append(f'<h2 id="sec-forecast">{t("h_fc")}</h2><p class="muted">{t("mt_cap")}</p>' + pv("all claude", meter_cards(q.DEFAULT_PLATFORM, accts, fcs, pol, now_t))
               + "".join(pv(f"all {p}", meter_cards(p, d["accts"], d["fcs"], pol, now_t)) for p, d in others.items())
               + pv("claude", f'<h3 class="plath">{hc("h_claude_head")}</h3><div class="tiles">{tiles_html}</div>'))
    sec.append(f'<h2 id="sec-today-all">{t("h_today_all")}</h2>' + today_all((sum(today.values()), sum(sum(r[3]) for r in recs if r[0] >= midnight) / 1e6), others, now_t))
    sec.append(f'<h2 id="sec-conv">{t("h_conv")}</h2>' + conv_table(conv, a.top))
    quota_rows = (col_heads(q.DEFAULT_PLATFORM, accts, pol) + row(t("row_used5"), [slot_div("quota-used5", ac, "line", "5h", "used5") for ac in accts])
                  + row(t("row_used7"), [slot_div("quota-used7", ac, "line", "7d", "used7") for ac in accts])
                  + row(t("h3_hourly5"), [slot_div("over-5h", ac, "hourly", "5h", "5h") for ac in accts], t("cap_hourly")))
    spend = ('<div class="full"><h3 class="rowh">' + t("row_spend") + '</h3><div class="q-usd">' + slot_div("spend-usd", "", "spend", "5h", "usd")
             + '</div><div class="q-est">' + slot_div("spend-est", "", "spend", "5h", "est") + f'<p class="muted sumnote">{t("sum_note")}</p></div>' + legend(fams) + "</div>")  # legend below its charts (each chart: its own legend, marks it draws)
    charts = details(t("det_charts"), cols(*row(t("h3_hourly7"), [slot_div("over-7d", ac, "hourly", "7d", "7d") for ac in accts], t("q7_note")))
                     + cols(*row(t("h3_tod", nm=t("nm5")), [slot_div("tod-5h", ac, "tod", "", "5h") for ac in accts], t("cap_tod")),
                            *row(t("h3_tod", nm=t("nm7")), [slot_div("tod-7d", ac, "tod", "", "7d") for ac in accts])), "chart")
    fc_block = f'<h3>{t("det_fc")}</h3><p class="muted">{t("det_fc_cap")}</p>' + pooled("fc-table", fc_html)
    sec.append(f'<h2 id="sec-quota">{hc("h_qsec")}</h2>' + cols(*quota_rows) + spend + charts + fc_block)
    sec += [platform_section(d, pol, rates, now_t) for d in others.values()]
    sess_bars = pooled("sess-bars", '<div class="q-usd">' + hbar(s_items, t("aria_sess"), "${:.0f}") + '</div><div class="q-est">' + hbar(s_est, t("aria_sess_est"), "{:.2f} %") + (f'<p class="muted sumnote">{t("sum_note")}</p>' if rest and len({k[0] for k in rest_d}) > 1 else "") + '</div>') if s_items else ""  # sumnote: only the "other sessions" bar can hold two accounts
    sec.append(f'<h2 id="sec-permodel">{hc("h_permodel")}</h2>' + bars_block(fams)
               + pooled("permodel-table", table(th_permodel, model_rows, "permodel")) + pooled("permodel-hourly", details(t("tbl_hour", n=len(hourly_tab)), table([t("th_hour")] + [ml(f) for f in fams], hourly_tab, kind="history"), "history"))
               + pooled("accts-table", f'<h3>{t("h_accts")}</h3>{table(th_accts, acct_rows, "accts")}<p class=muted>{t("accts_cap", state=STATE_SHOWN)}</p>'))
    sess_leg = '<div class="legend"><span><i class="s1"></i>{ic}{main}</span><span><i class="s2"></i>{ic}{sub}</span><span><i class="s3"></i>{ic}{dlg}</span><span><i class="f-sonnet"></i>{ic}{oth}</span></div>'.format(ic=claude, main=t("leg_main"), sub=t("leg_subagent"), dlg=t("leg_delegated"), oth=t("leg_other_sess"))
    sec.append(f'<h2 id="sec-sess">{hc("h_sess")}</h2>' + sess_bars + (sess_leg if s_items else "")
               + pooled("sess-table", details(t("tbl", n=len(s_rows)), table(th_sess, s_rows, "wide", kind="history") + f'<p class=muted>{t("sess_foot")}</p>', "history")
                         + '<p class=muted>' + " &#183; ".join(cell(ctx, sub_terms(kind_af[k]), t("split_item", k=T["kind"][k], c=v[0], pc=v[0] / tot_c, pt=v[1] / tot_t), label=T["kind"][k]) for k, v in split.items()) + '</p>'
                         + sess_count("claude", len(by_s), sum(v[0] for v in by_s.values()), sum(v[1] for v in by_s.values()) / 1e6)))
    sec.append(f'<h2 id="sec-machines">{hc("h_machines")}</h2>'
               + (f'<p class="warn machines-stale"><b>&#9888;</b> {t("m_warn", hosts=", ".join(stale), m=STALE_IMPORT_S // 60)}</p>' if stale else "")
               + pooled("machines", table(T["th_machines"], mach_rows) + f'<p class=muted>{t("m_cap", state=STATE_SHOWN)}</p>'))
    sec.append(f'<h2 id="sec-fit">{hc("h_fit")}</h2>'
               + f'<p class="muted fable-head">{esc(fable_top)}</p>'
               + details(t("fit_open"), f'<p class=muted>{t("fit_cap")}{fit_note}</p>', "reference")
               + pooled("fit-5h", dot_whisker(fit_items5, t("aria_fit5"), "$/%") if fit_items5 else f"<p class=muted>{t('no_fit5')}</p>")
               + pooled("fit-7d", dot_whisker(fit_items7, t("aria_fit7"), "$/%") if fit_items7 else f"<p class=muted>{t('no_fit7')}</p>")
               + pooled("fable", fable_block(fable_d[0], fable_r[0], fab_d, n7_all)) + pooled("fit-table", table(T["th_fit"], fit_rows)))
    sec.append(f'<h2 id="sec-tok">{hc("h_tok")}</h2>' + details(t("tok_open"), f'<p class=muted>{t("tok_cap")}</p>', "reference") + tok_html)
    ser_rows = sorted((t0, s, du, ac) for (nm, ac), sr in sers.items() if nm == "5h" for t0, s, du in sr)
    sec.append(f'<h2 id="sec-hourly" data-accts="{esc(",".join(accts))}">{hc("h_hourly")}</h2>'
               + details(t("hourly_open", n=len(ser_rows)), f'<p class=muted>{t("hourly_cap", m=MIN_DOLLARS)}</p>'
                         + pooled("hourly-series", table(T["th_series"], [[ac, f"{datetime.fromtimestamp(t0):%m-%d %H:%M}", f"{datetime.fromtimestamp(t0, q.PACIFIC):%H:%M}", f"{s:.1f}", du, f"{s / du:.2f}" if du >= 1 else "–"] for t0, s, du, ac in ser_rows], kind="history")), "history")
               + details(t("excl_open", n=len(excluded)), f'<p class="muted excl">{t("excl_cap")}</p>'
                         + pooled("excl-table", table(T["th_excl"], [[f"{datetime.fromtimestamp(t0):%m-%d %H:%M}", f"{datetime.fromtimestamp(t1):%m-%d %H:%M}", "" if s is None else f"{s:.1f}", "" if du is None else du, html.unescape(why)] for t0, t1, s, du, why in excluded], "excl", kind="history")), "history"))
    sec.append(f'<h2 id="sec-avail">{t("h_avail")}</h2>' + avail_table(others))
    sec.append(f'<h2 id="sec-methods">{t("h_methods")}</h2>'
               + pooled("methods", details(t("methods_open"), qhead + '<ul>' + "".join(f"<li>{t(k)}</li>" for k in ("m_round", "m_inv", "m_clients", "m_price", "m_jitter", "m_est", "m_range"))
                         + f'<li>{t("m_fable", allow=q.FABLE_ALLOWANCE_PCT, xchk=t("xchk", n=xn, bad=xb))}</li>'
                         + f'<li>{t("m_window", a=datetime.fromtimestamp(since).strftime("%Y-%m-%d %H:%M"), b=datetime.fromtimestamp(last["t"]).strftime("%Y-%m-%d %H:%M"))}</li></ul>'
                         + details(t("samples_tbl", n=len(rows[::10])), table([t("th_time"), "used5", "used7", t("th_fable7")], [[f"{datetime.fromtimestamp(r['t']):%m-%d %H:%M}", r.get("used5", ""), r["used7"], "–" if r.get("fable7") is None else f"{r['fable7']:g}"] for r in rows[::10]], kind="history"), "history"), "reference"))
               + pooled("price-table", f'<h3>{t("h_price")}</h3>' + table(T["th_price"], price_rows)))
    gen = t("gen", when=f"{now:%Y-%m-%d %H:%M}", n=len(rows), calls=len(recs)) + "".join(" &#183; " + t("gen_p", p=PLATFORM_NAME[p], n=len(d["rows"])) for p, d in others.items())
    gen += plan_line(plan)
    return page_html(qdata, t("title", date=f"{now:%Y-%m-%d}") + f" · {esc(plan)}", gen, controls,"".join(f'<section data-pv="{sec_tabs(s, others)}">{s}</section>' for s in sec), tabs)


def sec_tabs(s, others):
    """Tabs that show one top-level section, from its heading id: All's own blocks, a platform's section, else claude. sec-forecast is in every tab (its cards carry their own data-pv)."""
    sid = re.match(r'(?:<div[^>]*>)?<h2 id="sec-([\w-]+)"', s).group(1)
    if sid == "forecast":
        return " ".join(("all", q.DEFAULT_PLATFORM, *others))
    if sid in ("today-all", "conv", "avail"):
        return "all"
    return sid if sid in others else q.DEFAULT_PLATFORM


def make_qdata(rows, now_t, since, accts, fams, hourly_d, tod_d, hour_usd, hour_est, fcs, models=(), sus_line=None, plat=None, conv=None):
    """The page's one data object (qdata): every script-rendered chart reads from it. Top level = the claude block; plat {platform: series_qdata} = the others. Range "first" = the group's first sample with that quota (the "all" preset starts there).
    fcs: forecast() rows (the forecast table's); a group's right edge (page script rEnd) reaches its latest projection end and every account's reset, + RESET_PAD.
    sus_line: {"used5": [...], "used7": [...]} flagged intervals per quota window (line_data flags)."""
    sus_line = sus_line or {}
    out = {"now": now_t, "geom": {"H": H, "PAD_L": PAD_L, "PAD_R": PAD_R, "PAD_T": PAD_T, "PAD_B": PAD_B, "MIN_W": MIN_CHART_W}, "plat": plat or {},
           "rules": {"TREND_MIN_PTS": TREND_MIN_PTS, "QUOTA_MIN_PTS": QUOTA_MIN_PTS, "PCT_HEADROOM": PCT_HEADROOM, "HOURLY_YMAX_Q": HOURLY_YMAX_Q, "RESET_PAD": RESET_PAD, "TOD_DAYS": TOD_DAYS, "TZ_DEFAULT": TZ_DEFAULT, "MIN_ACCT_INTERVALS": MIN_ACCT_INTERVALS, "EST_FLOOR": EST_FLOOR},
           **series_qdata(rows, since, accts, fcs, hourly_d, sus_line), "presets": RANGE_PRESETS, "fams": fams,
           "spend": {"usd": spend_data(hour_usd, fams), "est": spend_data(hour_est, fams)},
           "tod": tod_d, "models": list(models), "T": js_strings(accts)}
    if conv is not None:
        out["conv"] = conv
    return out


def series_qdata(rows, since, accts, fcs, hourly_d, sus_line, platform=q.DEFAULT_PLATFORM):
    """One platform's qdata block (the same keys for every platform): quota lines, forecast rows, hourly $/% (empty without spend data), range starts, marks per account or group."""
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


def js_strings(accts):
    """Strings the page script shows (T subset, constants already formatted in); {n}-style fields are filled by the script."""
    keys = ("no_samples", "no_spend", "nochart_few", "leg_older", "leg_days", "leg_mean", "leg_other", "leg_outlier", "leg_fable7", "flag_other", "flag_outlier", "qm_hour_gap", "now", "leg_fc", "fc_end_out", "fc_end_at", "fc_reset",
            "key_used", "key_fc", "key_run", "key_rst", "key_cap", "key_hour", "key_trend", "leg_now", "leg_band", "leg_off", "lbl_used", "mb_usd", "mb_share", "mb_none", "mb_win5", "mb_win7",
            "h_conv_bars", "aria_conv_bars", "conv_open", "conv_other", "conv_empty", "conv_nonadd", "conv_unp", "conv_free", "conv_band", "leg_other_sess", "qm_none",
            "cd_today", "cd_yesterday", "cd_7d", "cd_30d", "cd_all", "acct_seg", "grp_seg", "conv_few", "conv_few_m", "conv_bar_tip", "conv_other_tip", "sep", "seg_sep")
    out = {k: t(k) for k in keys}
    out.update(nochart_none=t("nochart_none", m=MIN_DOLLARS), nochart_nostep=T["nochart_nostep"], leg_trend=t("leg_trend", h=TREND_SPAN_S // 3600),
               notrend_few=T["notrend_few"].replace("{none}", t("trend_none")).replace("{min}", str(TREND_MIN_PTS)).replace("{span:g}", f"{TREND_SPAN_S / 3600:g}"),
               notrend_nostep=T["notrend_nostep"].replace("{none}", t("trend_none")).replace("{floor:g}", f"{RATIO_MIN_DPCT:g}"),
               notrend_tod=T["notrend_tod"].replace("{none}", t("trend_none")).replace("{min}", str(TREND_MIN_PTS)), leg_tod_trend=T["leg_tod_trend"].replace("{h:g}", f"{TOD_SPAN_H:g}"),
               shown=t("rng_shown"), pt_tip=T["pt_tip"], mean_tip=T["mean_tip_js"], cd_shown=T["cd_shown"].replace("{usd:.2f}", "{usd}"),
               conv_other_tip=T["conv_other_tip"].replace("{c:.2f}", "{c}"), qm_small="<0.01 %")
    return out


def uplot_text(name):
    """vendor/uplot file, script-safe. The version check guards the API the page script uses (focus.dist / focus.alpha, paths.stepped / bars, sync)."""
    text = open(os.path.join(UPLOT_DIR, name), encoding="utf-8").read()
    if name.endswith(".js") and f"v{UPLOT_VER})" not in text[:200]:
        raise SystemExit(f"quota_report: vendor/uplot/{name} is not uPlot {UPLOT_VER}")
    return text.replace("</script", "<\\/script")


def pv_parts(tabs):
    """Platform tab radios (first = default checked, no-JS safe) and their CSS: a checked tab hides every [data-pv] block that does not name it; the tab's label is underlined."""
    inputs = "".join(f'<input type="radio" name="pv" id="pv-{k}" class="qm-in pv-in" value="{k}"{" checked" if i == 0 else ""}>' for i, k in enumerate(tabs))
    css = ",".join(f"#pv-{k}:checked~main [data-pv]:not([data-pv~={k}])" for k in tabs) + "{display:none}" + ",".join(f"#pv-{k}:checked~main .pvpick label[for=pv-{k}]" for k in tabs) + "{color:var(--t1);border-bottom-color:var(--t1)}"
    return inputs, css


def page_html(qdata, title, gen, controls, body, tabs=("all",)):
    """The page: platform tab radios, controls, body, qdata (JSON, '</' escaped so it cannot close the script), the renderer script; uPlot is inlined last so its text is never scanned for placeholders."""
    data = json.dumps(qdata, ensure_ascii=False, separators=(",", ":"), allow_nan=False).replace("</", "<\\/")
    pv_in, pv_css = pv_parts(tabs)
    return (PAGE.replace("%LANG%", LANG).replace("%TITLE%", title).replace("%MODE%", MODE_INPUTS + pv_in).replace("%PVCSS%", pv_css).replace("%PVLIST%", json.dumps(list(tabs))).replace("%GEN%", gen).replace("%CONTROLS%", controls)
            .replace("%ICONS%", icon_defs()).replace("%BADGECSS%", BADGE_CSS).replace("%TOKCSS%", TOK_CSS).replace("%BODY%", body).replace("%DATA%", data).replace("%JS%", PAGE_JS)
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
.tabs>input{position:absolute;opacity:0;pointer-events:none}.tabs>label{display:inline-block;padding:6px 12px;margin-right:4px;cursor:pointer;color:var(--t2);border-bottom:2px solid transparent}.tabs>input:focus-visible+label{outline:2px solid var(--t1)}.tabs>.pane{display:none;padding-top:8px}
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
rect.mag{fill:var(--t2)}table.pspend td:nth-child(n+2),table.pspend th:nth-child(n+2){text-align:right;font-variant-numeric:tabular-nums}.unpriced{color:var(--warn);font-size:12.5px}.av-yes{color:var(--ok);font-weight:600}.av-partly{color:var(--warn);font-weight:600}.av-no{color:var(--t2);font-weight:600}table.avail td{vertical-align:top}table.pkind td:nth-child(n+2),table.pkind th:nth-child(n+2),table.ptask td:nth-child(n+2),table.ptask th:nth-child(n+2),table.psess td:nth-child(n+5),table.psess th:nth-child(n+5){text-align:right;font-variant-numeric:tabular-nums}.ptok{margin:4px 0}.full>figure.slot{min-width:0}
@media (max-width:720px){body{padding:12px}.controls{position:static}.cols{grid-template-columns:minmax(0,1fr)}.cols>figure.slot::before{content:attr(data-acct);display:block;font-size:12px;color:var(--t2);font-weight:600}.rng input,.cdpick input{max-width:150px}.cust{margin-left:0}table{display:block;overflow-x:auto}table.fc td,table.fc th,table.pspend td,table.pfit td,table.pkind td,table.ptask td,table.punp td:not(:last-child){white-space:nowrap}table.punp td:last-child{min-width:260px}table.avail td{min-width:110px}.full{overflow-x:auto}svg.srv{min-width:560px}}
%TOKCSS%
%PVCSS%
.pvpick label{display:inline-flex;align-items:center;padding:6px 12px;cursor:pointer;color:var(--t2);border-bottom:2px solid transparent;font-size:13px}.pv-in:focus-visible{outline:none}.pvpick{gap:4px 6px}
table.conv td:nth-child(n+5),table.conv th:nth-child(n+5),table.todayall td:nth-child(n+3),table.todayall th:nth-child(n+3){text-align:right;font-variant-numeric:tabular-nums}table.conv td:first-child{min-width:150px}.sumnote{margin:2px 0 6px}
@media print{.controls{position:static}.pvpick{display:none}details{display:block}}
</style></head><body>%ICONS%%MODE%<main><h1>%TITLE%</h1><div class="gen">%GEN%</div>%CONTROLS%%BODY%</main><div id="tip"></div>
<script type="application/json" id="qdata">%DATA%</script>
<script>(function(){var K='qplat',P=%PVLIST%,R=document.documentElement;  // platform tab: URL hash #p= wins, else the last choice (localStorage), else the checked default; runs before the chart script so charts draw at their visible width
function rd(){try{return localStorage.getItem(K)}catch(e){return null}}
function wr(v){try{localStorage.setItem(K,v)}catch(e){}}
function vis(){R.dataset.vis=[].slice.call(document.querySelectorAll('main h2[id],main h3.plath,main .ctl-row[id]')).filter(function(e){return e.getClientRects().length>0}).map(function(e){return e.id||e.textContent.trim()}).join(',')}
var h=new URLSearchParams(location.hash.slice(1)).get('p'),v=P.indexOf(h)>=0?h:rd(),e=P.indexOf(v)>=0&&document.getElementById('pv-'+v);if(e)e.checked=true;
[].forEach.call(document.querySelectorAll('.pv-in'),function(r){r.addEventListener('change',function(){wr(r.value);var H=new URLSearchParams(location.hash.slice(1));H.set('p',r.value);history.replaceState(null,'','#'+H.toString());R.dataset.pv=r.value;vis()})});
R.dataset.pv=(document.querySelector('.pv-in:checked')||{}).value;vis()})();</script>
<script>%ULIBJS%</script><script>%JS%</script><script>(function(){var K='qmode',E=document.getElementById('qm-est'),U=document.getElementById('qm-usd');
function rd(){try{return localStorage.getItem(K)}catch(e){return null}}
function wr(v){try{localStorage.setItem(K,v)}catch(e){}}
if(rd()==='usd'){U.checked=true}
E.addEventListener('change',function(){wr('est')});U.addEventListener('change',function(){wr('usd')});})();</script></body></html>"""
TOK_CSS = ".tokpick>input:checked:not(#tk-all)~.tokm{display:none}" + "".join(f".tokpick>#tk-{f}:checked~.tokm[data-fam={f}]{{display:block}}" for f in FAM_ORDER)  # .tokpick> outranks the hide rule: its :not(#tk-all) also counts as an id

# Page script: draws every chart slot from qdata for the group's range and the page time zone. Quota, hourly and spend charts are uPlot (inlined; one instance per slot, x shared by a row, synced crosshair);
# time of day stays SVG in the collapsed detail. Every chart stamps what it drew into data-stamp (quota_report_check reads it back: y max, forecast segment, end label, reset, run-out, now, trend).
# Initial state: DEFAULT_RANGE / TZ_DEFAULT, overridden by the URL hash (#r5=all&r7=7d&tz=utc&theme=dark; custom = r5=<from>-<to> epoch s); #selftest runs the hover check.
PAGE_JS = r"""(function(){
const D=JSON.parse(document.getElementById('qdata').textContent),G=D.geom,R=D.rules,T=D.T;
const SRC=b=>(D.plat&&D.plat[b.dataset.platform])||D;  // a slot's platform block (line, fc, ranges, hourly, icons); the claude block is D itself
const ics=(S,a)=>((S.icons||{})[a]||[]).map(n=>`<svg class="ic" aria-hidden="true"><use href="#ic-${n}"></use></svg>`).join('');  // platform marks of one account or group (quota_report.icon)
const ZONE={local:undefined,utc:'UTC',pt:'America/Los_Angeles'},FC={},st={},MC={opus:'--m1',fable:'--m2',haiku:'--m3',sonnet:'--m4'};
const H=new URLSearchParams(location.hash.slice(1));let tz=R.TZ_DEFAULT;
if(H.get('theme'))document.documentElement.dataset.theme=H.get('theme');
if(ZONE.hasOwnProperty(H.get('tz')))tz=H.get('tz');
for(const g in D.ranges){const v=H.get('r'+g[0]),m=v&&v.match(/^(\d+)-(\d+)$/);st[g]=m?{k:'custom',a:+m[1],b:+m[2]}:{k:D.presets.some(p=>p[0]===v)?v:D.ranges[g].def}}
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
function rng(g,S=D){const s=st[g],first=S.ranges[g].first;if(s.k==='custom'){const a=Math.max(s.a,first);return [a,Math.min(Math.max(s.b,s.a+3600),rEnd(g,a,S))]}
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
 if(!pl.length){box.innerHTML=none(vis.length?fill(T.nochart_nostep,{n:vis.length}):S0===D?T.nochart_none:T.nochart_few);return [0,0]}  // another platform leaves out hours with unpriced responses: "no hour above $" would be untrue there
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
function spendChart(box,key){const S=SRC(box),[a,b]=rng('5h',S),fams=S.fams,col=i=>css(S.cols?S.cols[i]:MC[fams[i]]),hs=S.spend[key].filter(h=>h[0]>=a&&h[0]<b);  // cols: a platform block's own hue per model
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
function modelBars(box,win){const ms=D.models.filter(m=>m.usd>0),k=win==='5h'?'e5':'e7',o=win==='5h'?'e7':'e5',n=ms.length,vals=ms.map(m=>m[k]),shown=vals.filter(v=>v!=null);
 if(!shown.length){box.innerHTML=none(T.mb_none);return [0,0]}
 const X=ms.map((_,i)=>i),ser=[{}],data=[X],ymax=niceMax(Math.max(...shown)*(1+R.PCT_HEADROOM)),wn=w=>T[w==='e5'?'mb_win5':'mb_win7'];
 ms.forEach((m,i)=>{const c=css(MC[m.fam]);ser.push({stroke:c,fill:c,width:0,paths:uPlot.paths.bars({size:[0.5,60],align:0,gap:2}),points:{show:false}});data.push(ms.map((_,j)=>j===i?vals[i]:null))});
 const tipFn=(u,e)=>{const x=u.posToVal(u.cursor.left,'x'),i=Math.round(x);if(i<0||i>=n||Math.abs(x-i)>0.5)return false;const m=ms[i],c=css(MC[m.fam]),pc=(v,lab,dpick)=>({pick:dpick,col:c,pt:1,v,lab});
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
 if(!pl.length)return [0,0,none(d.n_all?fill(T.nochart_nostep,{n:d.n_all}):S===D?T.nochart_none:T.nochart_few)];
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
  else if(w==='none')s.why='none';
  else if(val!=null)s.v+=val}
 const segs=ord.map(ac=>{const s=by.get(ac),pre=multi?fill(seg==='grp'?T.grp_seg:T.acct_seg,{a:ac}):'';
  let txt,dn='',dv='';
  if(!s.why){txt=pctTxtJs(s.v);dv=s.v.toFixed(6)}
  else if(s.why==='none'){txt=T.qm_none}
  else if(s.why==='unp'){txt=T.conv_unp}
  else if(s.why==='free'){txt=T.conv_free}
  else if(s.why==='few'){if(s.few.size){txt=fill(T.conv_few,{items:[...s.few].map(([m,n])=>fill(T.conv_few_m,{m,n,k:R.MIN_ACCT_INTERVALS})).join(T.sep)});dn=String(Math.min(...s.few.values()))}else txt=T.conv_band}
  return {plain:pre+txt,html:'<span class=' + `"cpct" data-acct="${esc(ac)}" data-why="${s.why==='none'?'':s.why}" data-n="${dn}" data-v="${dv}">${esc(pre+txt)}</span>`}});
 return {plain:segs.map(s=>s.plain).join(T.seg_sep),html:segs.map(s=>s.html).join(T.seg_sep)}}
function renderConv(){
 const flt=document.getElementById('conv-filter'),barBox=document.querySelector('[data-block="conv-bars"]'),tblBox=document.querySelector('[data-block="conv"]');
 if(!D.conv||!flt||!barBox||!tblBox)return;
 const [a,b]=cdBounds(),rows=[];let dMin=null,dMax=null;
 for(const r of D.conv.rows){
  if(r.bins){for(const bn of r.bins){const d=ymd(bn[0]);if(!dMin||d<dMin)dMin=d;if(!dMax||d>dMax)dMax=d}}
  if(cdSt.k==='all'&&!r.bins){rows.push({p:r.p,proj:r.proj,name:r.name,models:r.models,usd:r.usd,priced:!!r.priced,mtok:r.mtok,p5:{plain:r.p5,html:'<span class=' + `"cpct" data-acct="" data-why="" data-n="" data-v="">${esc(r.p5)}</span>`},p7:{plain:r.p7,html:'<span class=' + `"cpct" data-acct="" data-why="" data-n="" data-v="">${esc(r.p7)}</span>`}});continue}
  if(!r.bins)continue;
  const bs=a==null?r.bins:r.bins.filter(bn=>{const d=ymd(bn[0]);return d>=a&&d<=b});
  if(!bs.length)continue;
  let usd=0,priced=false,mtok=0;const ms=[];
  for(const bn of bs){usd+=bn[1];if(bn[2])priced=true;mtok+=bn[3];for(const m of bn[4])if(!ms.includes(m))ms.push(m)}
  const nonadd=r.nonadd&&cdSt.k!=='all',na={plain:'–',html:'<span class=' + `"cpct" data-acct="" data-why="nonadd" data-n="" data-v="" title="${esc(T.conv_nonadd)}">–</span>`};
  rows.push({p:r.p,proj:r.proj,name:r.name,models:ms,usd,priced,mtok,p5:nonadd?na:convPctAgg(bs,0,r.multi,r.seg),p7:nonadd?na:convPctAgg(bs,1,r.multi,r.seg)})}
 rows.sort((x,y)=>(y.usd-x.usd)||(y.mtok-x.mtok));
 const totUsd=rows.reduce((s,r)=>s+r.usd,0),totMt=rows.reduce((s,r)=>s+r.mtok,0);
 flt.dataset.cd=cdSt.k;flt.dataset.tz=tz;flt.dataset.from=a||'';flt.dataset.to=b||'';
 for(const btn of flt.querySelectorAll('button[data-cd]'))btn.classList.toggle('on',btn.dataset.cd===cdSt.k);
 const fi=flt.querySelector('.cd-from'),ti=flt.querySelector('.cd-to');
 if(fi){fi.value=a||dMin||'';fi.setAttribute('value',fi.value)}
 if(ti){ti.value=b||dMax||'';ti.setAttribute('value',ti.value)}
 const rngTxt=a==null?T.cd_all:(a===b?a:a+' → '+b),sh=flt.querySelector('.cd-shown');
 if(sh){sh.dataset.n=String(rows.length);sh.dataset.usd=totUsd.toFixed(6);sh.dataset.mtok=totMt.toFixed(6);sh.textContent=fill(T.cd_shown,{rng:rngTxt,n:rows.length,usd:f2(totUsd)})}
 if(!rows.length){barBox.innerHTML=`<h3>${esc(T.h_conv_bars)}</h3><p class="muted nochart">${esc(T.conv_empty)}</p>`}
 else{
  const top=D.conv.top||15,head=rows.slice(0,top),rest=rows.slice(top),items=[],W=960,L=320,RR=300,rh=24;
  for(const r of head){const ut=r.priced?'$'+f2(r.usd):'–',lab=esc(`${ut} · 5h ${r.p5.plain} · 7d ${r.p7.plain}`),tip=fill(T.conv_bar_tip,{p:PNAME[r.p],lab:r.name,models:r.models.join(', '),usd:ut,p5:r.p5.plain,p7:r.p7.plain});
   items.push({name:convBarName(r.name,r.models),v:r.usd,cls:PCLS[r.p]||'mag',tip,lab,ics:[PMARK[r.p]],extra:`data-bar="conv" data-platform="${r.p}" data-usd="${r.usd.toFixed(6)}" data-priced="${r.priced?1:0}" data-models="${esc(r.models.join('|'))}" data-n="1"`})}
  if(rest.length){const rc=rest.reduce((s,r)=>s+r.usd,0);items.push({name:fill(T.conv_other,{n:rest.length}),v:rc,cls:'s4',tip:fill(T.conv_other_tip,{n:rest.length,c:f2(rc)}),lab:esc('$'+f2(rc)),ics:[],extra:`data-bar="other" data-platform="" data-usd="${rc.toFixed(6)}" data-priced="1" data-models="" data-n="${rest.length}"`})}
  const h=G.PAD_T+rh*items.length+G.PAD_B,xmax=niceMax(Math.max(...items.map(it=>it.v))),fmt=xmax>=4?(v=>'$'+v.toFixed(0)):(v=>'$'+f2(v)),out=[];
  for(let i=0;i<5;i++){const x=L+(W-L-RR)*i/4;out.push(`<line class="grid" x1="${f1(x)}" x2="${f1(x)}" y1="${G.PAD_T}" y2="${h-G.PAD_B}"/><text class="ax" x="${f1(x)}" y="${h-G.PAD_B+16}" text-anchor="middle">${fmt(xmax*i/4)}</text>`)}
  items.forEach((it,k)=>{const y=G.PAD_T+rh*k,bw=it.v/xmax*(W-L-RR),short=it.name.length<=46?it.name:it.name.slice(0,45)+'…';
   out.push(svgIcs(it.ics,L-8,y+rh/2-7)+`<text class="lb" x="${L-8-16*it.ics.length}" y="${y+rh/2+4}" text-anchor="end">${esc(short)}</text><rect class="${it.cls}" x="${L}" y="${y+4}" width="${f1(Math.max(bw,1))}" height="${rh-8}" rx="2"/><text class="val" x="${f1(L+bw+6)}" y="${y+rh/2+4}">${it.lab}</text><rect class="hit" x="0" y="${y}" width="${W}" height="${rh}" data-tip="${esc(it.tip)}" ${it.extra}/>`)});
  const plats=[...new Set(head.map(r=>r.p))],lg='<div class="legend">'+plats.map(p=>`<span><i class="${PCLS[p]||'mag'}"></i>${icHtml([PMARK[p]])}${PNAME[p]}</span>`).join('')+(rest.length?`<span><i class="s4"></i>${esc(T.leg_other_sess)}</span>`:'')+'</div>';
  barBox.innerHTML=`<h3>${esc(T.h_conv_bars)}</h3><svg class="srv" viewBox="0 0 ${W} ${h}" role="img" aria-label="${esc(T.aria_conv_bars)}">${out.join('')}</svg>`+lg}
 const sum=tblBox.querySelector('details>summary'),tb=tblBox.querySelector('tbody.conv-body');
 if(sum)sum.textContent=fill(T.conv_open,{n:rows.length});
 if(tb)tb.innerHTML=rows.map(r=>'<tr class=' + `"conv" data-platform="${r.p}" data-usd="${r.usd.toFixed(6)}" data-mtok="${r.mtok.toFixed(6)}" data-models="${esc(r.models.join('|'))}"><td>${r.models.map(m=>icHtml(mIcons(r.p,m))+esc(m)).join(' ')}</td><td>${icHtml([PMARK[r.p]])}${PNAME[r.p]}</td><td>${esc(r.proj)}</td><td>${esc(r.name)}</td><td>${r.priced?f2(r.usd):'–'}</td><td>${f2(r.mtok)}</td><td>${r.p5.html}</td><td>${r.p7.html}</td></tr>`).join('')}
// one pass: every figure.slot renders from qdata; then the time, range and time-zone state
function renderAll(){for(const u of charts)u.destroy();charts=[];
 for(const b of document.querySelectorAll('figure.slot')){b.replaceChildren();delete b.dataset.stamp;const k=b.dataset.kind;let r;
  if(k==='line')r=quotaChart(b,b.dataset.acct,b.dataset.key);
  else if(k==='hourly')r=hourlyChart(b,b.dataset.acct,b.dataset.key,hourlyMax(b.dataset.key,SRC(b)));
  else if(k==='spend')r=spendChart(b,b.dataset.key);
  else{r=todChart(b);b.innerHTML=r[2]}
  b.dataset.n=r[0];b.dataset.trend=r[1];
  if(b.dataset.g){const [x,y]=rng(b.dataset.g,SRC(b));b.dataset.a=x;b.dataset.b=y}}
 for(const b of document.querySelectorAll('.mbox')){b.replaceChildren();delete b.dataset.stamp;modelBars(b,b.dataset.win)}
 document.documentElement.dataset.details=[...document.querySelectorAll('details')].filter(d=>d.open).length+'/'+document.querySelectorAll('details').length;
 for(const t of document.querySelectorAll('time[data-t]'))t.textContent=mdhm(+t.dataset.t);
 for(const r of document.querySelectorAll('.rng')){const g=r.dataset.g,[a,b]=rng(g);for(const btn of r.querySelectorAll('button[data-r]'))btn.classList.toggle('on',btn.dataset.r===st[g].k);
  r.querySelector('.r-shown').textContent=fill(T.shown,{a:mdhm(a),b:mdhm(b)})}
 for(const btn of document.querySelectorAll('.tzpick button'))btn.classList.toggle('on',btn.dataset.tz===tz);
 renderConv()}
const dl=t=>{const x=new Date(t*1000-new Date(t*1000).getTimezoneOffset()*60000);return x.toISOString().slice(0,16)};
for(const r of document.querySelectorAll('.rng')){const g=r.dataset.g,[a,b]=rng(g);r.querySelector('.r-from').value=dl(a);r.querySelector('.r-to').value=dl(b);
 r.addEventListener('click',e=>{const k=e.target.dataset&&e.target.dataset.r;if(!k)return;
  if(k==='custom'){const A=Date.parse(r.querySelector('.r-from').value)/1000,B=Date.parse(r.querySelector('.r-to').value)/1000;if(!(A<B))return;st[g]={k,a:A,b:B}}else st[g]={k};renderAll()})}
const cf=document.getElementById('conv-filter');
if(cf)cf.addEventListener('click',e=>{const k=e.target.dataset&&e.target.dataset.cd;if(!k)return;
 if(k==='custom'){const A=cf.querySelector('.cd-from').value,B=cf.querySelector('.cd-to').value;if(!A||!B||A>B)return;cdSt={k,a:A,b:B}}else cdSt={k};setCdHash();renderConv()});
for(const btn of document.querySelectorAll('.tzpick button'))btn.addEventListener('click',()=>{tz=btn.dataset.tz;renderAll()});
let rt=0;addEventListener('resize',()=>{clearTimeout(rt);rt=setTimeout(renderAll,150)});
for(const d of document.querySelectorAll('details'))d.addEventListener('toggle',()=>{if(d.open)renderAll()});
for(const r of document.querySelectorAll('.qm-in'))r.addEventListener('change',renderAll);  // a chart drawn while hidden has no width: redraw when its mode or section opens
document.addEventListener('toggle',e=>{if(e.target.tagName==='DETAILS'&&e.target.open)renderAll()},true);
matchMedia('(prefers-color-scheme: dark)').addEventListener('change',renderAll);
document.addEventListener('mousemove',e=>{if(e.target.closest&&e.target.closest('.uplot'))return;const h=e.target.closest&&e.target.closest('[data-tip]');if(!h){tip.style.display='none';return}
 tip.innerHTML=h.dataset.tip;tip.style.display='block';tip.style.left=Math.min(e.clientX+12,innerWidth-tip.offsetWidth-8)+'px';tip.style.top=(e.clientY+14)+'px'});
document.addEventListener('mouseleave',()=>{tip.style.display='none'});
renderAll();
// #selftest: synthetic pointer 3 px off a chosen series at a chosen time -> the lead row of the tooltip must be that series (results in <pre id=selftest> for --dump-dom)
if(H.has('selftest'))setTimeout(()=>{const out=[],a=D.accts[0],L=D.line.used7,s=L.ser.find(z=>z.a===a),fab=L.fable.find(z=>z.a===a),[x0,x1]=rng('7d'),cases=[];
 const box=document.querySelector(`figure.slot[data-slot="quota-used7"][data-acct="${a}"]`);let tf=null;
 if(fab)for(let t=x0;t<D.now;t+=3600){const v1=stepAt(s.win,t),v2=stepAt(fab.win,t);if(v1!=null&&v2!=null&&v1-v2>20){tf=t;break}}
 if(tf!=null){cases.push([box,tf,stepAt(fab.win,tf),T.leg_fable7]);cases.push([box,tf,stepAt(s.win,tf),T.key_used])}
 const f=fcOf(D,a,'7d');if(f&&f.et!=null){const t=(f.t+f.et)/2;cases.push([box,t,f.u+(f.eu-f.u)*(t-f.t)/(f.et-f.t),T.key_fc])}
 const hb=document.querySelector(`figure.slot[data-slot="over-5h"][data-acct="${a}"]`),hu=hb&&hb.uplot;
 if(hu){const [X,pv,tv]=hu.data;let bi=-1,bg=-1;for(let i=0;i<X.length;i++){if(pv[i]==null)continue;const g=tv[i]==null?1e9:Math.abs(pv[i]-tv[i]);if(g>bg){bg=g;bi=i}}  // the point farthest from its trend: 3 px off it is nearest to the point
  if(bi>=0)cases.push([hb,X[bi],pv[bi],T.key_hour])}
 for(const [b,t,v,want] of cases){const uu=b.uplot,r=uu.over.getBoundingClientRect();
  uu.over.dispatchEvent(new MouseEvent('mousemove',{clientX:r.left+uu.valToPos(t,'x'),clientY:r.top+uu.valToPos(v,'y')+3,bubbles:true}));
  const lead=tip.querySelector('.r.pick'),txt=lead?lead.textContent:'(none)';out.push((tip.style.display==='block'&&txt.includes(want)?'PASS':'FAIL')+' want '+want+' at '+mdhm(t)+' v='+f2(+v)+' -> lead row: '+txt)}
 const pre=el('pre',null,out.join('\n'));pre.id='selftest';document.body.append(pre)},300);
})();"""


def main():
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--since", help="epoch seconds or ISO local date/time (default: first sample with used5)")
    ap.add_argument("--out", help=f"output HTML path, one file with a tab per Claude plan (default {STATE_SHOWN}/reports/quota-<date>.html)")
    ap.add_argument("--lang", default=None, help=f"page language, BCP-47 (zh* -> Traditional Chinese, anything else or empty -> English; default: reply_language in {STATE_SHOWN}/options.json, else English)")
    ap.add_argument("--open", action="store_true", help="open the report in the default browser")
    ap.add_argument("--fetch-icons", action="store_true", help=f"download the platform marks from Simple Icons {SIMPLE_ICONS_VER} (cdn.jsdelivr.net) into {STATE_SHOWN}/icons/ and exit; the only network access of this tool")
    ap.add_argument("--window5", type=int, default=1800, help="interval seconds for the 5h fits")
    ap.add_argument("--window7", type=int, default=WINDOW7_S, help="interval seconds for the 7d fit (1 %% of 7d ~ 8x 1 %% of 5h, so longer)")
    ap.add_argument("--series-window", type=int, default=3600, help="interval seconds for the time-of-day series")
    ap.add_argument("--top", type=int, default=15, help="conversations shown before folding into 'other'")
    ap.add_argument("--rate5", type=int, default=RATE_S["5h"], help="forecast burn-rate window for the 5h quota, seconds (default %(default)s)")
    ap.add_argument("--rate7", type=int, default=RATE_S["7d"], help="forecast burn-rate window for the 7d quota, seconds (default %(default)s)")
    ap.add_argument("--no-cache", action="store_true", help="ignore the cache (<state>/cache/quota-report/cache.bin): full transcript parse, every fit and band recomputed, then the cache is replaced; output is the same")
    a = ap.parse_args()
    if a.fetch_icons:
        fetch_icons(icons_dir())
        return
    set_lang(_paths.reply_language() if a.lang is None else a.lang)
    if not os.path.isfile(_paths.LOG):
        raise SystemExit(f"quota_report: no usage log at {_paths.LOG}: the sampler has not run yet (tools/schedule.py install starts it)")
    q.configure(rebuild=a.no_cache)
    out = out_path(a)
    os.makedirs(os.path.dirname(os.path.abspath(out)), exist_ok=True)
    pages = build_pages(a)
    if not pages:
        raise SystemExit("quota_report: no Claude sample since --since: nothing written")
    with open(out, "w", encoding="utf-8") as f:
        f.write(report_html(pages, q.policies()))
    print(out)
    if a.open:
        webbrowser.open("file:///" + os.path.abspath(out).replace("\\", "/"))


def out_path(a):
    """--out or the dated default."""
    return a.out or os.path.join(_paths.STATE, "reports", f"quota-{datetime.now():%Y-%m-%d}.html")


if __name__ == "__main__":
    main()
