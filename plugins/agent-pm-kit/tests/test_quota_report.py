# /// script
# requires-python = ">=3.11"
# dependencies = ["numpy"]
# ///
"""Holds the quota report page and its builders to hand-worked values, without a browser (the drawn charts: quota_report_check.py --selftest).

The page is quota_report_check.fixture(); each expected value says how it follows from that construction. Texts are the English strings.

Reads: skills/delegation-orchestrator/scripts; writes only temp dirs
Default: read-only
"""
import base64, contextlib, html, io, json, os, re, struct, sys, tempfile, unittest, urllib.error, zlib
from unittest import mock

SCRIPTS = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "skills", "delegation-orchestrator", "scripts"))
sys.path.insert(0, SCRIPTS)
import quota_report as qr  # noqa: E402
import quota_report_check as qrc  # noqa: E402
from quota_pool import weight_ctx  # noqa: E402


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


CODEX, AG = "codex", "antigravity"
PRICE = {"gemini-3.8-flash": (1000, 2000, 100, 0, 0)}  # $ per MTok in / out / cache read; the other antigravity models stay unpriced


def text(x):
    return html.unescape(re.sub(r"<[^>]+>", "", x))


def table(pane, cls):
    """Cells of the first table of a class, header row dropped."""
    m = re.search(rf'<table class="{cls}"[^>]*>(.*?)</table>', pane, re.S)
    return [[text(c) for c in re.findall(r"<td[^>]*>(.*?)</td>", r, re.S)] for r in re.findall(r"<tr[^>]*>(.*?)</tr>", m.group(1), re.S)][1:] if m else None


def tiles(pane):
    """{(owner, quota): attributes} of the quota tiles."""
    at = [dict(re.findall(r'data-([\w-]+)="([^"]*)"', a)) for a in re.findall(r'<div class="meter" ([^>]*)>', pane)]
    return {(a["acct"], a["quota"]): a for a in at}


def empties(pane):
    """{item: (kind, reason)} of the items shown as an empty state."""
    return {i: (k, w) for i, k, w in re.findall(r'data-item="([\w-]+)"><div class="frame"><div class="empty" data-empty="(\w+)" data-why="(\w+)"', pane)}


class FixturePage(unittest.TestCase):
    """quota_report_check.fixture(): its docstring is the construction every value below is worked out from."""

    @classmethod
    def setUpClass(cls):
        cls.page, cls.pools, cls.end = qrc.fixture({})
        cls.tab = qrc.page_tabs(cls.page)
        cls.priced_page, cls.priced_pools, _ = qrc.fixture(PRICE)
        cls.priced_tab = qrc.page_tabs(cls.priced_page)

    def test_codex_model(self):
        # 24 half hours, 3 hold a free response: 21 kept. 12 hours, 3 hold one: 9 kept
        cx = self.pools[CODEX]
        fits = cx["fits"]
        self.assertAlmostEqual(fits["fit5"]["gpt-6.1-sol"][0], 0.5)  # 2 % per $4
        self.assertAlmostEqual(fits["fit5"]["gpt-6-luna"][0], 2.0)  # 1 % per $0.50
        self.assertEqual((fits["n_kept"]["5h"], fits["n_all"]["5h"], cx["hours"]["5h"]), (21, 24, (9, 3)))
        self.assertEqual(fits["samples"], {"5h": {"gpt-6.1-sol": 21, "gpt-6-luna": 3}, "7d": {"gpt-6.1-sol": 9, "gpt-6-luna": 1}})

    def test_antigravity_model(self):
        ag = self.pools[AG]
        # input = in - cached - created; the duplicate turn once; partial, usage-less and other-instance turns out
        self.assertEqual(sorted((r[1], r[3], r[4], r[5]) for r in ag["recs"]), [("claude-opus-5-5", (10, 5, 0, 0, 0), None, "Claude and GPT models"),
                         ("gemini-3.8-flash", (600, 50, 400, 0, 0), None, "Gemini Models"), ("gemini-4-neon", (1500, 100, 3000, 500, 0), None, "Gemini Models")])
        self.assertEqual(ag["left"], {"partial": 1, "none": 1})
        self.assertEqual(sorted(((s["delegated"], s["task"]) for s in ag["sess"].values()), key=str), sorted([(True, "probe-x"), (False, None), (True, None)], key=str))
        usd = {r[1]: r[4] for r in self.priced_pools[AG]["recs"]}
        self.assertAlmostEqual(usd.pop("gemini-3.8-flash"), 0.74)  # (600 x 1000 + 50 x 2000 + 400 x 100) / 1e6
        self.assertEqual(usd, {"claude-opus-5-5": None, "gemini-4-neon": None})

    def test_spend_by_model(self):
        # sol 24 x $4, luna 3 x $0.50, the free model no $; 9.6 + 3 MTok of output; % = $ x weight: 96 x 0.5, 96 x 0.125, 1.5 x 2
        rows = {r[0]: r[1:] for r in table(self.tab[CODEX], "pspend")}
        self.assertEqual(rows["gpt-6.1-sol"], ["24", "0.00", "0.00", "9.60", "96.00", "98.5%", "96.00", "96.00", "5h 48.00 % · 7d 12.00 %"])
        self.assertEqual(rows["gpt-6-luna"][:8], ["3", "0.00", "0.00", "3.00", "1.50", "1.5%", "1.50", "1.50"])
        self.assertTrue(rows["gpt-6-luna"][8].startswith("5h 3.00 % · 7d "))
        self.assertEqual(rows["codex-auto-review"], ["3", "0.00", "0.00", "0.00", "free", "–", "–", "–", "5h — · 7d —"])
        self.assertEqual(rows["priced total"][:8], ["27", "0.00", "0.00", "12.60", "97.50", "100%", "97.50", "97.50"])
        self.assertNotIn('class="unpriced"', self.tab[CODEX])  # free is not unpriced
        rows = {r[0]: r[1:] for r in table(self.tab[AG], "pspend")}
        self.assertEqual([rows[m][4] for m in ("gemini-4-neon", "gemini-3.8-flash", "claude-opus-5-5", "priced total")], ["unpriced"] * 3 + ["–"])

    def test_fit_table(self):
        # $/% = 1 / weight, 100 % = 100 x that; an hour is 2 half hours: $8 for 1 % of 7 d = 0.125
        rows = {(r[0], r[1]): r[2:] for r in table(self.tab[CODEX], "fit")}
        self.assertEqual(rows["5h", "gpt-6.1-sol"], ["2.00", "2.00", "2.00", "200", "0.500", "0.500..0.500", "21", "0.00", "21"])
        self.assertEqual(rows["5h", "gpt-6-luna"], ["0.50", "0.50", "0.50", "50", "2.000", "2.000..2.000", "21", "0.00", "3"])
        self.assertEqual(rows["7d", "gpt-6.1-sol"], ["8.00", "8.00", "8.00", "800", "0.125", "0.125..0.125", "9", "0.00", "9"])
        self.assertEqual(rows["7d", "gpt-6-luna"][0], "1 samples, 20 needed")

    def test_kinds_and_tasks(self):
        self.assertEqual(table(self.tab[CODEX], "pkind"), [["delegated", "1", "27", "97.50", "0.00", "12.60", "100.0%"], ["guardian", "1", "3", "free", "0.00", "0.00", "0.0%"]])
        self.assertEqual(table(self.tab[CODEX], "ptask"), [["syn-task", "1", "27", "97.50", "0.00", "12.60", "100.0%"]])  # the guardian's quoted Task: line is not its own
        # MTok 5100, 1050 and 15 of 6165
        self.assertEqual([(r[0], r[1], r[-1]) for r in table(self.tab[AG], "pkind")], [("main", "1", "82.7%"), ("delegated", "2", "17.3%")])
        self.assertEqual([(r[0], r[-1]) for r in table(self.tab[AG], "ptask")], [("probe-x", "17.0%")])

    def test_free_model_table(self):
        rows = table(self.tab[CODEX], "pfree")
        self.assertEqual([(r[0], r[2], r[4]) for r in rows], [("5h", "24", "–"), ("7d", "12", "–")])
        self.assertTrue(all(r[5].startswith("Free MTok weight not estimable") for r in rows))

    def test_quota_tiles(self):
        e = self.end
        got = {k: (a["state"], a.get("used"), a.get("left"), a.get("reset"), a.get("read")) for k, a in {**tiles(self.tab[CODEX]), **tiles(self.tab[AG])}.items()}
        self.assertEqual(got, {  # codex: read 1 h before the page; 51 and 12 read right at a step -> the meter's lower edge
            (CODEX, "5h"): ("lasts", "50.5000", "49.5000", str(e + 7200), str(e - 3600)), (CODEX, "7d"): ("out", "11.5000", "88.5000", str(e + 475200), str(e - 3600)),
            ("Gemini Models", "5h"): ("lasts", "22.0000", "78.0000", str(e + 3600), str(e)), ("Gemini Models", "7d"): ("out", "5.0000", "95.0000", str(e + 360000), str(e)),
            ("Claude and GPT models", "5h"): ("unstarted", "0.0000", "100.0000", "", str(e)), ("Claude and GPT models", "7d"): ("unstarted", "0.0000", "100.0000", "", str(e)),
            ("Old Models", "5h"): ("expired", "40.0000", "60.0000", "", str(e - 7200)), ("Old Models", "7d"): ("none", None, None, None, None)})
        old = re.search(r'data-acct="Old Models" data-quota="5h".*?<div class="mv">(.*?)</div>', self.tab[AG], re.S)
        self.assertEqual(old.group(1), "–")  # the reading of a window that is over is not shown as current

    def test_forecast_table(self):
        # 6 %/h from 22 for 1 h = 28; 2 %/h from 5: 100 after 47.5 h, 52.5 h before the reset at 100 h; codex 7 d: 132 h - 92.3 h
        rows = {(r[0], r[1]): (r[3], r[6]) for r in table(self.tab[AG], "fc") + table(self.tab[CODEX], "fc")}
        self.assertEqual(rows["Gemini Models", "5h"], ("6.00 %/h (last 1.0 h)", "lasts to the reset (about 28% then)"))
        self.assertEqual(rows["Gemini Models", "7d"], ("2.00 %/h (last 2.0 h)", "runs out 52.5 h before the reset"))
        self.assertEqual(rows["codex", "5h"][0], "4.00 %/h (last 1.0 h)")
        self.assertEqual(rows["codex", "7d"], ("0.96 %/h (last 12.0 h)", "runs out 39.7 h before the reset"))
        self.assertEqual((rows["Claude and GPT models", "5h"][1], rows["Old Models", "5h"][1]), ("window not started", "window reset, no reading since"))

    def test_sections_and_empty_states(self):
        want = ["meters", "today", "split", "dpp", "conv-filter", "conv-bars", "conv", "quota", "hourly", "tod", "stack-mtok", "stack-usd", "stack-est", "forecast", "model-bars", "model-table", "model-hours", "owners",
                "sess-bars", "sess-table", "tasks", "dispatch", "fit-dots", "fit-table", "free", "unpriced", "tok", "extra", "series", "excluded", "machines", "methods", "prices"]  # the report plan's section table
        self.assertEqual(list(self.tab), ["all", "claude:unknown-A", CODEX, AG])
        for key, pane in self.tab.items():
            with self.subTest(tab=key):
                self.assertEqual(re.findall(r'<div class="item" data-item="([\w-]+)">', pane), [i for i in want if i != "extra" or key != CODEX])  # codex has no extra block
        self.assertEqual(empties(self.tab[CODEX]), {"dispatch": ("cannot", "why_nodispatch"), "machines": ("cannot", "why_local_only")})
        self.assertIn('data-why="why_local_only">Cannot be computed: this platform is read from this machine only (no remote import)</div>', self.tab[CODEX])
        self.assertIn('data-empty="few" data-why="u_records" data-n="3" data-k="20">Not enough data: 3 of 20 responses</div>', qr.item_html("tok", qr.empty("few", "u_records", 3, 20)))
        got = empties(self.tab[AG])
        self.assertEqual({i for i, v in got.items() if v == ("cannot", "why_noprice")}, {"dpp", "hourly", "tod", "stack-usd", "stack-est", "model-bars", "fit-dots", "fit-table", "series", "excluded"})
        fit = re.search(r'data-item="fit-table">(.*?)</section>', self.tab[AG], re.S).group(1)
        self.assertNotRegex(fit, r"\$\d")  # nothing priced: no $ figure

    def test_all_is_the_union(self):
        pane = self.tab["all"]
        self.assertEqual(set(tiles(pane)), {("A", "5h"), ("A", "7d")} | set(tiles(self.tab[CODEX])) | set(tiles(self.tab[AG])))
        qd = json.loads(re.search(r'id="qdata">(.*?)</script>', self.page, re.S).group(1))
        self.assertEqual({k: v["pools"] for k, v in qd["tabs"].items()}, {"all": ["claude:unknown-A", CODEX, AG], "claude:unknown-A": ["claude:unknown-A"], CODEX: [CODEX], AG: [AG]})
        conv = [(k, round(r["usd"], 2), round(r["mtok"], 6)) for k, b in qd["pools"].items() for r in b["conv"]]
        self.assertEqual(sorted(conv), [(AG, 0.0, 0.000015), (AG, 0.0, 0.00105), (AG, 0.0, 0.0051), (CODEX, 0.0, 0.0015), (CODEX, 97.5, 12.6)])
        day = {h: vs for h, vs in qd["all"]["spend"]["mtok"]}  # stacks of All: 24 half hours of codex + the antigravity turns
        self.assertAlmostEqual(sum(sum(vs) for vs in day.values()), 12.6015 + 0.0062, places=3)
        self.assertIn("why_pools", {w for _, w in empties(pane).values()})  # a % of one quota is never summed across pools

    def test_page_shell(self):
        page = self.page
        self.assertEqual(re.findall(r'<label for="tb-\d+" data-tab="([^"]*)">', page), list(self.tab))
        self.assertEqual([" checked" in r for r in re.findall(r'<input type="radio"[^>]*id="tb-\d+"[^>]*>', page)], [True, False, False, False])  # All first, usable without the script
        self.assertEqual([page.count(f'id="{i}"') for i in ("ctl-mode", "ctl-range5", "ctl-range7")], [1, 1, 1])
        self.assertIsNone(re.search(r"<iframe|srcdoc=|<(?:script|img|link|image)[^>]*(?:src|href)=[\"']?(?:https?:)?//", page))  # nothing loaded from outside
        used, defined = set(re.findall(r'<use href="#(ic-\w+)"', page)), re.findall(r'<symbol id="(ic-\w+)"', page)
        self.assertEqual((used - set(defined), len(defined)), (set(), len(set(defined))))
        self.assertIn(".now{pointer-events:none}", page)

    def test_tables_bounded_or_folded(self):
        body = re.sub(r"<script.*?</script>", "", self.page, flags=re.S)
        depth, seen = [], set()
        for m in re.finditer(r"<details([^>]*)>|</details>|<table([^>]*)>", body):
            if m.group(0) == "</details>":
                depth.pop()
            elif m.group(2) is None:
                depth.append((re.search(r'data-class="(\w+)"', m.group(1)).group(1), " open" in m.group(1)))
                self.assertEqual(depth[-1][1], depth[-1][0] == "chart")  # only a chart detail starts open
            else:
                kind = re.search(r'data-class="(\w+)"', m.group(2)).group(1)
                seen.add(kind)
                self.assertEqual(bool(depth) and depth[-1][0] == "growing", kind == "growing", m.group(0))
        self.assertEqual(seen, {"bounded", "growing"})


class Builders(unittest.TestCase):
    def test_estimate_cells(self):
        # opus 5h 0.500, fable 5h 0.200; opus 7d 0.050, fable 7d derived 0.200 x 0.136 = 0.0272. $2 opus + $5 fable: 2.00 % and 0.236 %; B $1 opus: 0.50 % and 0.05 %
        ctx = weight_ctx({"opus": (0.50, 0.48, 0.52), "fable": (0.20, 0.19, 0.21)}, {"opus": (0.05, 0.048, 0.052)}, {}, {}, "opus", {"value": 0.136, "lo": 0.130, "hi": 0.140, "n": 10})
        spend = [("A", "opus", 2.0), ("A", "fable", 5.0)]
        est = lambda terms: re.search(r'<span class="q-est"[^>]*>(.*?)</span>', qr.dual(ctx, terms, "$")).group(1)
        self.assertEqual(est(spend), "5h 2.00 % · 7d 0.24 %")
        self.assertEqual(est(spend + [("A", "sonnet", 1.0)]), "5h — · 7d —")  # no weight for one model
        two = est(spend + [("B", "opus", 1.0)])
        self.assertIn("5h 2.00 % · 7d 0.24 %", two)
        self.assertIn("5h 0.50 % · 7d 0.05 %", two)
        self.assertNotIn("2.50", two)  # never a sum across accounts
        self.assertEqual(text(qr.pct_txt(0.004)), "<0.01 %")

    def test_meter_tick(self):
        # 5 h window with 3 h left: 40 % of it has passed; 7 d window begun 42 h ago: 25 %. Used 55 -> 15 above
        now = 1794682800
        f = lambda **k: {"used": 55, "reset": None, "read_t": now, "rate": None, "status": "short", "acct": "A", "at_reset": None, "out": None, **k}
        tick = lambda qq, **k: re.findall(r'<span class="mtick" style="left:([\d.]+)%" data-linear="[\d.]+" title="([^"]*)"', qr.meter_tile("claude", "A", qq, f(**k), "A", now))
        (left, title), = tick("5h", reset=now + 3 * 3600)
        self.assertEqual((left, "+15.0" in title), ("40.00", True))
        self.assertEqual(tick("7d", reset=now + 126 * 3600)[0][0], "25.00")
        self.assertEqual([tick("5h", used=0), tick("7d", used=20), tick("5h", reset=now - 60)], [[], [], []])  # unstarted, no reset time, expired

    def test_quota_line_data(self):
        # A: 10, 10, 12 in one window, 1 in the next; vertices = changes + each window's last sample. Fable's share only on the 7 d chart, with its cap
        r = lambda t, u, reset, f=None: {"t": t, "acct": "A", "used7": u, "reset": reset, "used5": u, "reset5": reset, "fable7": f}
        rows = [r(0, 10, 9000), r(60, 10, 9000), r(120, 12, 9000, 3.0), r(180, 12, 9000, 4.0), r(9060, 1, 99000)]
        d = qr.line_data(rows, "used7", [(60, 118, "outlier", {"rule": "resid", "du": 2, "pred": 0.5, "sigma": 0.4}, "A")])
        self.assertEqual(d["ser"][0]["win"], [[[0, 10], [120, 12], [180, 12]], [[9060, 1]]])
        self.assertEqual(d["fable"][0]["win"], [[[120, 3.0], [180, 4.0]]])
        self.assertEqual([c[0] for c in d["caps"]], [50.0])
        self.assertEqual([f[:4] for f in d["flags"]], [[118, 12, "outlier", "A"]])  # value of the sample nearest the interval's end
        self.assertEqual((qr.line_data(rows, "used5")["fable"], qr.line_data(rows, "used5")["caps"]), ([], []))

    def test_hourly_points(self):
        # $6 for 3 %: 2.00, rounding band 6 / 4 .. 6 / 2; 1 %: no upper bound; 0 %: no $/%. A gap over the 3 h kernel starts a new run; a flagged hour is drawn, not fitted
        d = qr.hourly_data([(0, 6.0, 3), (3600, 2.0, 1), (7200, 1.0, 0), (36000, 2.0, 1)], 3600, {3600: "other"})
        self.assertEqual(d["pts"], [[0, 6.0, 3, 2.0, 1.5, 3.0, ""], [3600, 2.0, 1, 2.0, 1.0, None, "other"], [7200, 1.0, 0, None, None, None, ""], [36000, 2.0, 1, 2.0, 1.0, None, ""]])
        self.assertEqual([r[0] for r in d["runs"]], [2, 1])

    def test_conversation_rows(self):
        # a: $4 + $2 of opus at 0.5 and 0.05 %/$; b: $5. Sorted by $; hour bins carry the split the date filter adds up
        recs = [(3600, "opus", "a", (1_000_000, 0, 0, 0, 0), 4.0, "A"), (90000, "opus", "a", (500_000, 0, 0, 0, 0), 2.0, "A"), (3600, "opus", "b", (0, 200_000, 0, 0, 0), 5.0, "A")]
        ctx = weight_ctx({"opus": (0.50, 0.48, 0.52)}, {"opus": (0.05, 0.048, 0.052)}, {}, {}, "opus", None)
        rows = qr.conv_rows({"platform": "claude", "accts": ["A"], "recs": recs, "sess": {k: {"project": "P", "title": k, "prompt": "", "id": k} for k in "ab"}, "ctx": ctx})
        self.assertEqual([(r["usd"], round(r["mtok"], 3), text(r["pct"][0]), text(r["pct"][1])) for r in rows], [(6.0, 1.5, "3.00 %", "0.30 %"), (5.0, 0.2, "2.50 %", "0.25 %")])
        bars = qr.conv_bars(rows, 1)
        self.assertEqual(re.findall(r'data-bar="(\w+)"[^>]*data-usd="([\d.]+)"', bars), [("conv", "6.000000"), ("other", "5.000000")])  # past the top 1: folded, its $ kept

    def test_icons(self):
        """Marks: sanitiser keeps shapes and geometry only; a user SVG in the icons dir replaces the letter; --fetch-icons through a fake downloader (no network): saved, 404, unusable."""

        check = lambda name, ok, detail="": self.assertTrue(ok, f"{name} {detail}")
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
        big = b"\x89PNG\r\n\x1a\n" + bytes(48 << 10)  # magic ok; its base64 (64 KB) + the svg wrapper exceed MARK_MAX: the file cap rejects it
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
        out = io.StringIO()
        with contextlib.redirect_stdout(out), mock.patch.object(sys, "argv", ["quota_report.py", "--help"]), self.assertRaises(SystemExit):
            qr.main()
        self.assertIn("--fetch-icons", out.getvalue())


if __name__ == "__main__":
    unittest.main(warnings="ignore")
