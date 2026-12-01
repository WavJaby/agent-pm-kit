"""benchmarks: shipped file rules (licence, D3 exclusion, weights, price coverage, values), logit scales (linear, percent, map), local override merge, staleness, check CLI on temp files.

Reads: skills/delegation-orchestrator/data/benchmarks.json, skills/delegation-orchestrator/scripts/bench_lib.py, tools/bench_refresh.py; temp directories only
Default: read-only (library and CLI tests; writes temp files only, never the real state root)
"""
import copy, datetime, importlib.util, json, math, os, subprocess, sys, tempfile, unittest

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, "..", "..", ".."))
SCRIPTS = os.path.join(ROOT, "plugins", "agent-pm-kit", "skills", "delegation-orchestrator", "scripts")
sys.path.insert(0, SCRIPTS)
import bench_lib as bl  # noqa: E402

_spec = importlib.util.spec_from_file_location("bench_refresh", os.path.join(ROOT, "tools", "bench_refresh.py"))
br = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(br)

FETCHED = datetime.date(2026, 12, 2)  # fetched date of the shipped rows (one-off fill, routing-plan §5 R1)
SOURCES = {"arena-agent-steering", "arena-search", "epoch-eci"}
# source values, written from the fetched Arena / Epoch files (not from the code under test)
SPOT = {
    ("claude-fable-5-2", "max", "arena-agent-steering"): 0.2416,
    ("gpt-6.1-sol", "max", "arena-search"): 1229.64,
    ("claude-opus-5-5", "default", "epoch-eci"): 168.51,
    ("gemini-4-neon", "default", "epoch-eci"): 171.79,
}
# kind -> (quality, source id) as decided: routing-plan §3.5 with AA / Vals / SWE Atlas / Terminal-Bench not shipped (D3)
KIND_SHIPPED = {"design": ("poor", "arena-agent-steering"), "plan": ("poor", "arena-agent-steering"), "research": ("poor", "arena-search"),
                "bounded": ("none", None), "unknown": ("none", None), "mechanical": ("none", None), "test": ("none", None), "review": ("none", None)}


def shipped():
    return bl.read_doc(bl.SHIPPED)


class Shipped(unittest.TestCase):
    def setUp(self):
        self.doc = shipped()

    def test_schema_and_licence_pass(self):
        self.assertEqual(bl.problems(self.doc, shipped=True), [])

    def test_only_arena_and_epoch_sources(self):
        self.assertEqual({s["id"] for s in self.doc["sources"]}, SOURCES)
        self.assertEqual({s["licence"] for s in self.doc["sources"]}, {"CC-BY-4.0"})
        self.assertEqual({r["licence"] for r in self.doc["rows"]}, {"CC-BY-4.0"})

    def test_no_forbidden_name_anywhere_in_file(self):
        with open(bl.SHIPPED, encoding="utf-8") as f:
            self.assertIsNone(bl.FORBIDDEN.search(f.read()))

    def test_attribution_and_fetched_on_every_source(self):
        for s in self.doc["sources"]:
            self.assertTrue(s["attribution"].endswith("CC BY 4.0"), s["id"])
            self.assertEqual(s["fetched"], FETCHED.isoformat())

    def test_price_tables_covered(self):
        models, families = br.price_models()
        self.assertEqual(bl.coverage(self.doc, models, families), [])

    def test_price_reader_finds_known_keys(self):
        models, families = br.price_models()
        self.assertLessEqual({"gemini-4-neon", "gemini-4-hydrogen", "gemini-3.8-flash", "gpt-6.1-sol", "gpt-6.2-sol", "gpt-6.1-terra", "gpt-6-luna"}, models)
        self.assertEqual(families, {"fable", "opus", "sonnet", "haiku"})

    def test_spot_values_match_source(self):
        by = {(r["model"], r["effort"], r["source"]): r for r in self.doc["rows"]}
        for key, value in SPOT.items():
            self.assertEqual(by[key]["score"], value, key)

    def test_kind_proxy_as_decided(self):
        kp = self.doc["kind_proxy"]
        self.assertEqual(set(kp), set(bl.KINDS))
        for kind, (quality, src) in KIND_SHIPPED.items():
            self.assertEqual(kp[kind]["quality"], quality, kind)
            self.assertEqual([x["id"] for x in kp[kind]["sources"]], [src] if src else [], kind)

    def test_every_row_names_its_source_name(self):
        for r in self.doc["rows"]:
            self.assertTrue(r["source_name"], r)


class Rejects(unittest.TestCase):
    def fails(self, mutate, needle):
        d = copy.deepcopy(shipped())
        mutate(d)
        errs = bl.problems(d, shipped=True)
        self.assertTrue(any(needle in e for e in errs), (needle, errs[:5]))

    def test_aa_source_rejected(self):
        def m(d):
            d["sources"].append(dict(d["sources"][0], id="artificial-analysis", url="https://artificialanalysis.ai"))
        self.fails(m, "forbidden source")

    def test_vals_source_rejected(self):
        def m(d):
            d["sources"][2]["attribution"] = "Vals.ai leaderboard"
        self.fails(m, "forbidden source")

    def test_terminal_bench_source_rejected_in_shipped(self):
        def m(d):
            d["sources"][0]["id"] = "terminal-bench-41"
            for r in d["rows"]:
                if r["source"] == "arena-agent-steering":
                    r["source"] = "terminal-bench-41"
        self.fails(m, "forbidden source")

    def test_row_without_licence(self):
        self.fails(lambda d: d["rows"][0].pop("licence"), "licence missing")

    def test_row_licence_not_shippable(self):
        def m(d):
            d["rows"][0]["licence"] = "local-only"
        self.fails(m, "not shippable")

    def test_row_licence_differs_from_source(self):
        def m(d):
            d["sources"][0]["licence"] = "CC-BY-4.0"
            d["rows"][0]["licence"] = "CC-BY-4.0 "
        self.fails(m, "differs from source")

    def test_weights_must_sum_to_one(self):
        self.fails(lambda d: d["kind_proxy"]["design"]["sources"][0].update(weight=0.5), "weights sum")

    def test_quality_none_takes_no_sources(self):
        self.fails(lambda d: d["kind_proxy"]["bounded"].update(sources=[{"id": "arena-search", "weight": 1}]), "quality none")

    def test_quality_needs_sources(self):
        self.fails(lambda d: d["kind_proxy"]["design"].update(sources=[]), "needs sources")

    def test_unknown_source_reference(self):
        self.fails(lambda d: d["kind_proxy"]["research"]["sources"][0].update(id="nope"), "known source id")

    def test_missing_kind_on_shipped(self):
        self.fails(lambda d: d["kind_proxy"].pop("review"), "missing kind 'review'")

    def test_unknown_kind(self):
        self.fails(lambda d: d["kind_proxy"].update(escalation=d["kind_proxy"]["design"]), "unknown kind 'escalation'")

    def test_missing_fallback_key(self):
        self.fails(lambda d: d["kind_proxy"]["design"].pop("fallback"), "missing 'fallback'")

    def test_unknown_effort(self):
        self.fails(lambda d: d["rows"][0].update(effort="turbo"), "effort 'turbo'")

    def test_reversed_ci(self):
        self.fails(lambda d: d["rows"][0].update(ci=[0.3, 0.1]), "ci must be")

    def test_non_finite_score(self):
        self.fails(lambda d: d["rows"][0].update(score=float("nan")), "score not a finite number")

    def test_duplicate_row(self):
        self.fails(lambda d: d["rows"].append(dict(d["rows"][0])), "duplicate")

    def test_unscored_model_with_rows(self):
        self.fails(lambda d: d["unscored"].update({d["rows"][0]["model"]: "test"}), "also has rows")

    def test_bad_fetched_date(self):
        self.fails(lambda d: d["sources"][0].update(fetched="2026-13-01"), "fetched not YYYY-MM-DD")

    def test_bad_ci_level(self):
        self.fails(lambda d: d["sources"][0].update(ci_level="99"), "ci_level '99'")

    def test_schema_version(self):
        self.fails(lambda d: d.update(v=2), "v must be 1")

    def test_unknown_top_level_key(self):
        self.fails(lambda d: d.update(notes="x"), "unknown top-level key 'notes'")

    def test_unknown_row_key(self):
        self.fails(lambda d: d["rows"][0].update(extra=1), "unknown key 'extra'")


class Scale(unittest.TestCase):
    """bench_lib.logit_table: the one logit scale (anchor midpoint 0, anchor gap = logit_gap). Expectations by hand."""
    AN = {"high": "hi", "low": "lo", "logit_gap": 1.0, "basis": "test"}

    def doc(self, sources, rows):
        src = [{"id": sid, "scale": sc} for sid, sc in sources]
        return {"anchor": self.AN, "sources": src, "rows": [{"model": m, "effort": "high", "harness": "any", "source": sid, "score": v} for sid, m, v in rows]}

    def table(self, d, sid):
        return {k[0]: round(v, 12) for k, v in bl.logit_table(d, sid).items()}

    def test_shipped_eci_linear(self):
        # ECI opus 168.51, haiku 160.19: unit 0.94 / 8.32 per point, midpoint 164.35; fable 173.16 -> 0.94 x 8.81 / 8.32
        t = bl.logit_table(shipped(), "epoch-eci")
        self.assertAlmostEqual(t[("claude-fable-5-2", "default", "any")], 0.94 * 8.81 / 8.32, places=9)
        self.assertAlmostEqual(t[("claude-haiku-5-5", "default", "any")], -0.47, places=9)

    def test_percent_centres_on_anchor_midpoint(self):
        # hi 75 % (ln 3), lo 50 % (0): midpoint ln3 / 2; x 50 % -> -ln3 / 2. Unit unchanged (already a logit)
        d = self.doc([("p", {"type": "percent"})], [("p", "hi", 75.0), ("p", "lo", 50.0), ("p", "x", 50.0)])
        self.assertEqual(self.table(d, "p"), {"hi": round(math.log(3) / 2, 12), "lo": round(-math.log(3) / 2, 12), "x": round(-math.log(3) / 2, 12)})

    def test_map_least_squares_onto_linear(self):
        # E linear: hi 10, lo 0 -> unit 0.1, midpoint 5: hi 0.5, lo -0.5, a 20 -> 1.5. M: hi 2, lo 1, a 3 -> E = M - 1.5 exactly; c 5 -> 3.5
        d = self.doc([("e", {"type": "linear"}), ("m", {"type": "map", "onto": "e"})],
                     [("e", "hi", 10.0), ("e", "lo", 0.0), ("e", "a", 20.0), ("m", "hi", 2.0), ("m", "lo", 1.0), ("m", "a", 3.0), ("m", "c", 5.0)])
        self.assertEqual(self.table(d, "e"), {"hi": 0.5, "lo": -0.5, "a": 1.5})
        self.assertEqual(self.table(d, "m"), {"hi": 0.5, "lo": -0.5, "a": 1.5, "c": 3.5})

    def test_unusable_scales_raise(self):
        cases = [([("e", {"type": "linear"})], [("e", "hi", 1.0)], "both anchors"),
                 ([("e", {"type": "linear"})], [("e", "hi", 1.0), ("e", "lo", 2.0)], "<="),
                 ([("e", {"type": "linear"}), ("m", {"type": "map", "onto": "e"})], [("e", "hi", 1.0), ("e", "lo", 0.0), ("m", "hi", 1.0), ("m", "lo", 0.0)], "common models"),
                 ([("m", {"type": "map", "onto": "m"})], [("m", "hi", 1.0)], "another source")]
        for sources, rows, needle in cases:
            with self.assertRaises(ValueError) as cm:
                bl.logit_table(self.doc(sources, rows), sources[-1][0])
            self.assertIn(needle, str(cm.exception))

    def test_problems_report_scale_and_anchor(self):
        d = copy.deepcopy(shipped())
        d["sources"][0]["scale"] = {"type": "logit"}
        self.assertTrue(any("scale" in e for e in bl.problems(d, shipped=True)))
        d = copy.deepcopy(shipped())
        d.pop("anchor")
        self.assertIn("anchor: missing or not an object", bl.problems(d, shipped=True))
        d = copy.deepcopy(shipped())
        d["anchor"]["high"] = "claude-sonnet-5-5"  # arena-search has no sonnet row -> its map still works; steering: sonnet mean 0.1248 > haiku: valid
        d["anchor"]["low"] = "gpt-6-luna"  # luna in every source: still valid
        self.assertEqual(bl.problems(d, shipped=True), [])
        d["anchor"]["low"] = "claude-fable-5-2"  # fable scores above sonnet on the linear sources
        self.assertTrue(any("<=" in e for e in bl.problems(d, shipped=True)))


class Coverage(unittest.TestCase):
    def test_model_without_row_or_unscored_is_an_error(self):
        errs = bl.coverage(shipped(), {"gemini-9-ultra"}, set())
        self.assertEqual(errs, ["no row or unscored entry for priced model gemini-9-ultra"])

    def test_family_needs_a_model_id(self):
        errs = bl.coverage(shipped(), set(), {"mythos"})
        self.assertEqual(errs, ["no model for price family 'mythos'"])

    def test_unscored_satisfies_coverage(self):
        d = shipped()
        d["rows"] = [r for r in d["rows"] if r["model"] != "gpt-6.2-sol"]
        d["unscored"] = {"gpt-6.2-sol": "no row in any shipped board"}
        self.assertEqual(bl.problems(d, shipped=True), [])
        self.assertEqual(bl.coverage(d, {"gpt-6.2-sol"}, set()), [])

    def test_dropped_rows_break_coverage(self):
        d = shipped()
        d["rows"] = [r for r in d["rows"] if r["model"] != "gpt-6.2-sol"]
        self.assertEqual(bl.coverage(d, {"gpt-6.2-sol"}, set()), ["no row or unscored entry for priced model gpt-6.2-sol"])


class Local(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.state = self.tmp.name

    def tearDown(self):
        self.tmp.cleanup()

    def write_local(self, doc):
        os.makedirs(os.path.join(self.state, "routing"))
        with open(bl.local_path(self.state), "w", encoding="utf-8") as f:
            json.dump(doc, f)

    def local_doc(self):
        # synthetic fixture values: not Terminal-Bench numbers
        tb = {"id": "tb-local", "url": "https://tbench.ai", "subset": "fixture result rows", "licence": "local-only", "attribution": "fixture, never shipped",
              "fetched": "2026-12-01", "source_date": "2026-11-17", "unit": "resolution %", "ci_level": "95", "scaffold": "vendor CLI per row",
              "scale": {"type": "percent"}}
        return {"v": 1, "sources": [tb], "kind_proxy": {"bounded": {"quality": "fair", "sources": [{"id": "tb-local", "weight": 1}], "fallback": []}},
                "unscored": {}, "rows": [{"model": "claude-opus-5-5", "effort": "max", "harness": "claude-code", "source": "tb-local",
                                          "source_name": "fixture", "score": 0.5, "ci": None, "licence": "local-only"}]}

    def test_absent_local_leaves_shipped_unchanged(self):
        doc, lp = bl.load(state=self.state)
        self.assertIsNone(lp)
        self.assertEqual(doc, shipped())

    def test_local_layers_on_shipped(self):
        self.write_local(self.local_doc())
        doc, lp = bl.load(state=self.state)
        self.assertEqual(lp, bl.local_path(self.state))
        self.assertEqual(len(doc["rows"]), len(shipped()["rows"]) + 1)
        self.assertEqual([x["id"] for x in doc["kind_proxy"]["bounded"]["sources"]], ["tb-local"])
        self.assertEqual(doc["kind_proxy"]["design"], shipped()["kind_proxy"]["design"])
        self.assertEqual(set(doc["kind_proxy"]), set(bl.KINDS))

    def test_local_may_carry_terminal_bench_source(self):
        self.assertEqual(bl.problems(self.local_doc(), shipped=False), [])

    def test_merge_leaves_inputs_unchanged(self):
        base = shipped()
        before = copy.deepcopy(base)
        bl.merge(base, self.local_doc())
        self.assertEqual(base, before)

    def test_invalid_local_raises(self):
        d = self.local_doc()
        d["rows"][0]["effort"] = "turbo"
        self.write_local(d)
        with self.assertRaises(ValueError) as cm:
            bl.load(state=self.state)
        self.assertIn("local: rows[0]: effort 'turbo'", str(cm.exception))

    def test_local_duplicate_of_shipped_row_raises(self):
        d = self.local_doc()
        base = shipped()
        d["sources"].insert(0, base["sources"][0])  # same source id: local copy, so the duplicate is caught in the merged view
        d["rows"].append(base["rows"][0])
        self.write_local(d)
        with self.assertRaises(ValueError) as cm:
            bl.load(state=self.state)
        self.assertIn("duplicate", str(cm.exception))


class Staleness(unittest.TestCase):
    def test_warns_only_past_sixty_days(self):
        doc = shipped()
        self.assertEqual(bl.stale(doc, FETCHED + datetime.timedelta(days=60)), [])
        warns = bl.stale(doc, FETCHED + datetime.timedelta(days=61))
        self.assertEqual(len(warns), len(SOURCES))
        self.assertTrue(all("(> 60 d): refresh" in w for w in warns))


class Cli(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.state = self.tmp.name

    def tearDown(self):
        self.tmp.cleanup()

    def check(self, *args):
        return subprocess.run([sys.executable, "-I", os.path.join(ROOT, "tools", "bench_refresh.py"), "check", "--state", self.state, *args],
                              capture_output=True, text=True, encoding="utf-8")

    def test_shipped_passes(self):
        r = self.check("--today", FETCHED.isoformat())
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        self.assertIn("verdict: PASS (shipped 3 sources, 43 rows, 0 unscored; local override absent)", r.stdout)

    def test_stale_warns_and_still_passes(self):
        r = self.check("--today", "2027-03-01")
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        self.assertEqual(r.stdout.count("warn:"), len(SOURCES))

    def test_broken_shipped_file_fails(self):
        d = shipped()
        d["sources"][0]["id"] = "vals-index"
        path = os.path.join(self.state, "broken.json")
        with open(path, "w", encoding="utf-8") as f:
            json.dump(d, f)
        r = self.check("--file", path, "--today", FETCHED.isoformat())
        self.assertEqual(r.returncode, 1)
        self.assertIn("error: sources[0]: forbidden source", r.stdout)
        self.assertIn("verdict: FAIL", r.stdout)

    def test_broken_local_file_fails(self):
        os.makedirs(os.path.join(self.state, "routing"))
        with open(bl.local_path(self.state), "w", encoding="utf-8") as f:
            json.dump({"v": 1, "sources": [], "kind_proxy": {"bounded": {"quality": "bad", "sources": [], "fallback": []}}, "unscored": {}, "rows": []}, f)
        r = self.check("--today", FETCHED.isoformat())
        self.assertEqual(r.returncode, 1)
        self.assertIn("quality 'bad'", r.stdout)

    def test_uncovered_model_fails_in_process(self):
        d = shipped()
        d["rows"] = [r for r in d["rows"] if r["model"] != "gemini-3.8-flash"]
        path = os.path.join(self.state, "uncovered.json")
        with open(path, "w", encoding="utf-8") as f:
            json.dump(d, f)
        errs, warns, s = br.run_check(path, self.state, FETCHED)
        self.assertEqual(errs, ["no row or unscored entry for priced model gemini-3.8-flash"])
        self.assertEqual(warns, [])


if __name__ == "__main__":
    unittest.main()
