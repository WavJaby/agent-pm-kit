"""bench_fetch: Arena / Epoch parsing, paging, cost ratios, atomic write, refusal rules, CLI. Fixture replies, no network (the fake fetch fails on any other URL).

Reads: tests/fixtures/bench/*, skills/delegation-orchestrator/scripts/bench_fetch.py, bench_lib.py, route_model.py (AST); temp directories only
Default: read-only (writes temp files only, never the real state root)
"""
import contextlib, copy, datetime, io, json, math, os, sys, tempfile, unittest, urllib.parse
from unittest import mock

HERE = os.path.dirname(os.path.abspath(__file__))
SCRIPTS = os.path.join(HERE, "..", "skills", "delegation-orchestrator", "scripts")
FIX = os.path.join(HERE, "fixtures", "bench")
sys.path.insert(0, SCRIPTS)
import bench_fetch as bf  # noqa: E402
import bench_lib as bl  # noqa: E402

TODAY = datetime.date(2026, 12, 9)
OPUS_PCT5H = 2.20  # route_model COST_PRIOR["opus"]; test_prior_is_route_models_opus pins it
OPUS_COST_MAX = 8.0248455  # hf_agent.json: Opus (Max) cost_per_task_p50
FABLE_COST_MAX = 21.6598132
HF_PAGE_TEST = 2  # smaller than every fixture config (5 rows): ceil(5 / 2) = 3 requests
HF_ROWS_PER_CONFIG = 5
REL = 1e-9
FIXTURE_ROWS = 3 + 4 + 4  # steering + search + epoch kept
HF_FILES = {"agent_steerability": "hf_agent_steerability.json", "search": "hf_search.json", "agent": "hf_agent.json"}


def load(name):
    with open(os.path.join(FIX, name), "rb") as f:
        return f.read()


def fake_fetch(files=None, calls=None):
    """-> fetch(url) serving the rows API by config (offset / length honoured) and the Epoch csv; any other URL fails the test."""
    files = dict(HF_FILES, epoch="epoch_eci.csv") if files is None else files

    def fetch(url):
        if calls is not None:
            calls.append(url)
        if url == bf.EPOCH_CSV:
            return load(files["epoch"])
        u = urllib.parse.urlparse(url)
        assert f"{u.scheme}://{u.netloc}{u.path}" == bf.HF_ROWS, f"unexpected URL {url}"
        q = {k: v[0] for k, v in urllib.parse.parse_qs(u.query).items()}
        assert q["dataset"] == bf.HF_DATASET and q["split"] == bf.HF_SPLIT, url
        doc = json.loads(load(files[q["config"]]))
        off, n = int(q["offset"]), int(q["length"])
        doc["rows"] = doc["rows"][off:off + n]
        return json.dumps(doc).encode()
    return fetch


def hf(name):
    return json.loads(load(name))["rows"]


def rows_of(name):
    return [r["row"] for r in hf(name)]


class Names(unittest.TestCase):
    def test_arena_id(self):
        self.assertEqual(bf.arena_id("Claude Opus 5.5 (High)"), ("claude-opus-5-5", "high"))
        self.assertEqual(bf.arena_id("GPT-6.1 Sol (Max)"), ("gpt-6.1-sol", "max"))
        self.assertEqual(bf.arena_id("Gemini 3.8 Flash (XHigh)"), ("gemini-3.8-flash", "xhigh"))

    def test_unmapped_names(self):
        for name in ("MiniMax-M4", "Claude Opus 4.6 (Search)", "Claude Opus 5.5", "Claude Opus 5.5 (Turbo)", "Unknown 1 (High)", "", None, 7):
            self.assertIsNone(bf.arena_id(name), name)

    def test_ids_are_distinct(self):
        self.assertEqual(len(set(bf.ARENA_IDS.values())), len(bf.ARENA_IDS))


class Arena(unittest.TestCase):
    def steering(self):
        sid, cols = bf.HF_SOURCES["agent_steerability"]
        return bf.arena_source("agent_steerability", sid, cols, rows_of(HF_FILES["agent_steerability"]))

    def search(self):
        sid, cols = bf.HF_SOURCES["search"]
        return bf.arena_source("search", sid, cols, rows_of(HF_FILES["search"]))

    def test_counts_and_dates(self):
        rows, skipped, date = self.steering()
        self.assertEqual((len(rows), skipped, date), (3, 2, "2026-12-03"))
        rows, skipped, date = self.search()
        self.assertEqual((len(rows), skipped, date), (4, 1, "2026-12-02"))

    def test_repeat_keeps_first(self):
        rows = self.steering()[0]
        opus = [r for r in rows if r["model"] == "claude-opus-5-5"]
        self.assertEqual([(r["effort"], r["score"], r["ci"]) for r in opus], [("high", 0.31, [0.29, 0.33])])

    def test_row_shape(self):
        r = self.steering()[0][0]
        self.assertEqual(tuple(r), bl.ROW)
        self.assertEqual((r["source"], r["source_name"], r["harness"], r["licence"]), ("arena-agent-steering", "Claude Fable 5.2 (Max)", "any", "CC-BY-4.0"))

    def test_inverted_ci_is_null(self):
        r = next(r for r in self.search()[0] if r["model"] == "gpt-6.2-sol")
        self.assertIsNone(r["ci"])

    def test_other_category_skipped(self):
        data = rows_of(HF_FILES["agent_steerability"])
        data[0] = dict(data[0], category="coding")
        sid, cols = bf.HF_SOURCES["agent_steerability"]
        rows, skipped, _ = bf.arena_source("agent_steerability", sid, cols, data)
        self.assertEqual((len(rows), skipped), (2, 3))

    def test_non_finite_score_skipped(self):
        data = rows_of(HF_FILES["agent_steerability"])
        data[0] = dict(data[0], score=None)
        data[1] = dict(data[1], score=float("nan"))
        sid, cols = bf.HF_SOURCES["agent_steerability"]
        rows, skipped, _ = bf.arena_source("agent_steerability", sid, cols, data)
        self.assertEqual([(r["model"], r["score"]) for r in rows], [("claude-opus-5-5", 0.30), ("claude-haiku-5-5", 0.0097)])  # a non-finite first row does not shadow the repeat
        self.assertEqual(skipped, 3)

    def test_missing_column_named(self):
        sid, cols = bf.HF_SOURCES["agent_steerability"]
        for col in (bf.HF_MODEL, bf.HF_DATE, bf.HF_CATEGORY, "score_ci_lower"):
            data = [{k: v for k, v in r.items() if k != col} for r in rows_of(HF_FILES["agent_steerability"])]
            with self.assertRaises(ValueError) as cm:
                bf.arena_source("agent_steerability", sid, cols, data)
            self.assertIn(col, str(cm.exception))


class Epoch(unittest.TestCase):
    def test_rows(self):
        rows, skipped = bf.epoch_source(load("epoch_eci.csv").decode())
        self.assertEqual((len(rows), skipped), (4, 2))
        self.assertEqual({r["effort"] for r in rows}, {"default"})
        opus = next(r for r in rows if r["model"] == "claude-opus-5-5")
        self.assertEqual((opus["score"], opus["ci"], opus["source_name"], opus["source"]), (168.51, [165.72, 171.64], "Claude Opus 5.5", "epoch-eci"))

    def test_missing_column_named(self):
        text = load("epoch_eci.csv").decode().replace("eci_ci_high", "ci_high")
        with self.assertRaises(ValueError) as cm:
            bf.epoch_source(text)
        self.assertIn("eci_ci_high", str(cm.exception))

    def test_bom_stripped_by_build(self):
        with_bom = b"\xef\xbb\xbf" + load("epoch_eci.csv")
        base = bl.read_doc(bl.SHIPPED)
        files = dict(HF_FILES, epoch="epoch_eci.csv")
        fetch = fake_fetch(files)
        inner = fetch
        fetch = lambda url: with_bom if url == bf.EPOCH_CSV else inner(url)  # noqa: E731
        doc, _ = bf.build(base, TODAY, fetch, OPUS_PCT5H)
        self.assertEqual(sum(1 for r in doc["rows"] if r["source"] == "epoch-eci"), 4)


class Cost(unittest.TestCase):
    def block(self):
        return bf.cost_block(rows_of(HF_FILES["agent"]), TODAY.isoformat(), OPUS_PCT5H)

    def test_table(self):
        block, skipped = self.block()
        self.assertEqual(len(block["table"]), 4)
        self.assertEqual(skipped, 1)  # Haiku (Low): no Opus anchor at Low
        self.assertEqual(tuple(block), bl.COST)
        self.assertEqual(block["source_date"], "2026-12-05")
        self.assertEqual(block["anchor"], {"model": "claude-opus-5-5", "pct5h": OPUS_PCT5H})
        self.assertEqual(bl._cost_problems(block), [])

    def test_formula(self):
        table = {(r["model"], r["effort"]): r for r in self.block()[0]["table"]}
        self.assertEqual(table[("claude-opus-5-5", "max")]["pct5h"], OPUS_PCT5H)
        fable = table[("claude-fable-5-2", "max")]
        self.assertTrue(math.isclose(fable["pct5h"], FABLE_COST_MAX / OPUS_COST_MAX * OPUS_PCT5H, rel_tol=REL))
        self.assertEqual(fable["cost_p50_usd"], FABLE_COST_MAX)
        self.assertNotIn(("claude-haiku-5-5", "low"), table)

    def test_bad_costs_skipped(self):
        data = rows_of(HF_FILES["agent"])
        data[0] = dict(data[0], **{bf.HF_COST: None})
        data[3] = dict(data[3], **{bf.HF_COST: -1.0})
        block, _ = bf.cost_block(data, TODAY.isoformat(), OPUS_PCT5H)
        self.assertEqual({(r["model"], r["effort"]) for r in block["table"]}, {("claude-opus-5-5", "max"), ("claude-opus-5-5", "high")})

    def test_prior_is_route_models_opus(self):
        self.assertEqual(bf.cost_prior("opus"), OPUS_PCT5H)
        with self.assertRaises(ValueError):
            bf.cost_prior("no-such-family")


class Paging(unittest.TestCase):
    def test_pages(self):
        calls = []
        with mock.patch.object(bf, "HF_PAGE", HF_PAGE_TEST):
            data = bf.hf_rows("agent", fake_fetch(calls=calls))
        self.assertEqual(len(data), HF_ROWS_PER_CONFIG)
        self.assertEqual(len(calls), -(-HF_ROWS_PER_CONFIG // HF_PAGE_TEST))
        self.assertEqual([r[bf.HF_MODEL] for r in data], [r[bf.HF_MODEL] for r in rows_of(HF_FILES["agent"])])

    def test_short_page_refused(self):
        def fetch(url):
            doc = json.loads(fake_fetch()(url))
            doc["rows"] = doc["rows"][:-1]
            doc["num_rows_total"] += 1
            return json.dumps(doc).encode()
        with self.assertRaises(ValueError) as cm:
            bf.hf_rows("agent", fetch)
        self.assertIn("rows", str(cm.exception))

    def test_malformed_reply(self):
        with self.assertRaises(ValueError):
            bf.hf_rows("agent", lambda url: b'{"error": "rate limited"}')
        with self.assertRaises(ValueError):
            bf.hf_rows("agent", lambda url: b"<html>")


class Write(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)

    def test_unserializable_leaves_nothing(self):
        path = os.path.join(self.tmp.name, "routing", "benchmarks.local.json")
        with self.assertRaises(TypeError):
            bf.write_atomic(path, {"v": 1, "bad": {1, 2}})
        self.assertEqual(os.listdir(os.path.dirname(path)), [])

    def test_failure_keeps_the_old_file(self):
        path = os.path.join(self.tmp.name, "routing", "benchmarks.local.json")
        bf.write_atomic(path, {"v": 1})
        with self.assertRaises(TypeError):
            bf.write_atomic(path, {"bad": {1}})
        self.assertEqual(bl.read_doc(path), {"v": 1})
        self.assertEqual(os.listdir(os.path.dirname(path)), ["benchmarks.local.json"])


class Refresh(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.state = self.tmp.name
        self.dir = os.path.join(self.state, "routing")

    def test_round_trip(self):
        path, lines = bf.refresh(self.state, TODAY, fake_fetch())
        self.assertEqual(path, bl.local_path(self.state))
        self.assertEqual(os.listdir(self.dir), ["benchmarks.local.json"])
        self.assertEqual(len(lines), 4)
        doc, lp = bl.load(state=self.state)
        self.assertEqual((len(doc["rows"]), lp), (FIXTURE_ROWS, path))
        dates = {s["id"]: (s["fetched"], s["source_date"]) for s in doc["sources"]}
        self.assertEqual(dates, {"arena-agent-steering": ("2026-12-09", "2026-12-03"), "arena-search": ("2026-12-09", "2026-12-02"), "epoch-eci": ("2026-12-09", "2026-12-09")})
        self.assertEqual(doc["cost"]["source_date"], "2026-12-05")
        self.assertEqual(len(doc["cost"]["table"]), 4)

    def test_second_refresh_replaces(self):
        bf.refresh(self.state, TODAY, fake_fetch())
        bf.refresh(self.state, TODAY + datetime.timedelta(days=1), fake_fetch())
        doc, _ = bl.load(state=self.state)
        self.assertEqual(len(doc["rows"]), FIXTURE_ROWS)
        self.assertEqual({s["fetched"] for s in doc["sources"]}, {"2026-12-10"})

    def test_missing_haiku_refused(self):
        text = "".join(ln for ln in load("epoch_eci.csv").decode().splitlines(True) if "Haiku" not in ln)
        fetch = fake_fetch()
        with self.assertRaises(ValueError) as cm:
            bf.refresh(self.state, TODAY, lambda url: text.encode() if url == bf.EPOCH_CSV else fetch(url))
        self.assertIn("download refused, nothing written", str(cm.exception))
        self.assertFalse(os.path.exists(self.dir))

    def test_missing_column_writes_nothing(self):
        def fetch(url):
            doc = json.loads(fake_fetch()(url))
            if "agent_steerability" in url:
                for r in doc["rows"]:
                    del r["row"]["score_ci_lower"]
            return json.dumps(doc).encode()
        with self.assertRaises(ValueError) as cm:
            bf.refresh(self.state, TODAY, fetch)
        self.assertIn("score_ci_lower", str(cm.exception))
        self.assertFalse(os.path.exists(self.dir))

    def test_network_error_writes_nothing(self):
        def fetch(url):
            raise OSError("offline")
        with self.assertRaises(OSError):
            bf.refresh(self.state, TODAY, fetch)
        self.assertFalse(os.path.exists(self.dir))

    def test_declaration_drift_refused(self):
        base = bl.read_doc(bl.SHIPPED)
        doc, _ = bf.build(base, TODAY, fake_fetch(), OPUS_PCT5H)
        drifted = copy.deepcopy(doc)
        drifted["sources"][0]["unit"] = "something else"
        self.assertTrue(bl.local_problems(drifted, base))
        self.assertEqual(bl.local_problems(doc, base), [])


class Cli(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)

    def run_main(self, fetch):
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            rc = bf.main(["refresh", "--state", self.tmp.name], fetch=fetch)
        return rc, out.getvalue(), err.getvalue()

    def test_pass(self):
        rc, out, _ = self.run_main(fake_fetch())
        self.assertEqual(rc, 0)
        self.assertTrue(out.rstrip().endswith("verdict: PASS"))
        self.assertTrue(os.path.exists(bl.local_path(self.tmp.name)))

    def test_refusal(self):
        def fetch(url):
            raise OSError("offline")
        rc, out, err = self.run_main(fetch)
        self.assertEqual(rc, 1)
        self.assertIn("verdict: FAIL (nothing written)", out)
        self.assertIn("offline", err)
        self.assertFalse(os.path.exists(os.path.join(self.tmp.name, "routing")))

    def test_import_chain_has_no_numpy(self):
        self.assertNotIn("numpy", sys.modules)


if __name__ == "__main__":
    unittest.main()
