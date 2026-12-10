"""benchmarks: shipped file (declarations, mapping, no rows), download rules (declared or opted-in optional sources only, drift refused, no mapping keys, overlay on quality-none kinds, task_cost, merged view valid), logit scales, coverage (with a download), staleness, check CLI. Fixture values, no network.

Reads: skills/delegation-orchestrator/data/benchmarks.json, skills/delegation-orchestrator/scripts/bench_lib.py, tools/bench_refresh.py; temp directories only
Default: read-only (library and CLI tests; writes temp files only, never the real state root)
"""
import copy, datetime, importlib.util, json, math, os, subprocess, sys, tempfile, unittest
from unittest import mock

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, "..", "..", ".."))
SCRIPTS = os.path.join(ROOT, "plugins", "agent-pm-kit", "skills", "delegation-orchestrator", "scripts")
sys.path.insert(0, SCRIPTS)
import bench_lib as bl  # noqa: E402

_spec = importlib.util.spec_from_file_location("bench_refresh", os.path.join(ROOT, "tools", "bench_refresh.py"))
br = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(br)

FETCHED = datetime.date(2026, 12, 2)  # fixture download date (not a real fetch)
SOURCE_DATE = "2026-11-30"  # fixture upstream snapshot date
SOURCES = {"arena-agent-steering", "arena-search", "epoch-eci"}
# kind -> (quality, source id) as decided: routing-plan §3.5 with AA / Vals / SWE Atlas / Terminal-Bench not shipped (D3)
KIND_SHIPPED = {"design": ("poor", "arena-agent-steering"), "plan": ("poor", "arena-agent-steering"), "research": ("poor", "arena-search"),
                "bounded": ("none", None), "unknown": ("none", None), "mechanical": ("none", None), "test": ("none", None), "review": ("none", None)}
# fixture rows: synthetic values, one model per anchor pair (opus high / haiku low on steering, opus / haiku / fable on the others)
ROWS = [
    {"model": "claude-opus-5-5", "effort": "high", "harness": "any", "source": "arena-agent-steering", "source_name": "fixture opus", "score": 0.10, "ci": None, "licence": "CC-BY-4.0"},
    {"model": "claude-haiku-5-5", "effort": "high", "harness": "any", "source": "arena-agent-steering", "source_name": "fixture haiku", "score": 0.02, "ci": None, "licence": "CC-BY-4.0"},
    {"model": "claude-opus-5-5", "effort": "default", "harness": "any", "source": "epoch-eci", "source_name": "fixture opus", "score": 168.0, "ci": None, "licence": "CC-BY-4.0"},
    {"model": "claude-haiku-5-5", "effort": "default", "harness": "any", "source": "epoch-eci", "source_name": "fixture haiku", "score": 160.0, "ci": None, "licence": "CC-BY-4.0"},
    {"model": "claude-fable-5-2", "effort": "default", "harness": "any", "source": "epoch-eci", "source_name": "fixture fable", "score": 173.0, "ci": None, "licence": "CC-BY-4.0"},
    {"model": "claude-opus-5-5", "effort": "medium", "harness": "any", "source": "arena-search", "source_name": "fixture opus", "score": 1200.0, "ci": None, "licence": "CC-BY-4.0"},
    {"model": "claude-haiku-5-5", "effort": "medium", "harness": "any", "source": "arena-search", "source_name": "fixture haiku", "score": 1100.0, "ci": None, "licence": "CC-BY-4.0"},
    {"model": "claude-fable-5-2", "effort": "medium", "harness": "any", "source": "arena-search", "source_name": "fixture fable", "score": 1250.0, "ci": None, "licence": "CC-BY-4.0"},
]
# fixture cost: $ per task per (model, effort) only; route_pick.build_table fuses and applies quota weights
COST = {"licence": "CC-BY-4.0", "attribution": "fixture: Arena, lmarena-ai/leaderboard-dataset, subset agent; CC BY 4.0", "fetched": FETCHED.isoformat(), "source_date": "2026-12-04",
        "basis": "fixture: cost_per_task_p50 = $ per task of the agent config's (model, effort) cell",
        "table": [{"model": "claude-opus-5-5", "effort": "max", "cost_p50_usd": 8.8}, {"model": "gpt-6.1-sol", "effort": "max", "cost_p50_usd": 4.0}]}


def shipped():
    return bl.read_doc(bl.SHIPPED)


def local_doc(rows=None, cost=None):
    """A download as bench_fetch writes it: the shipped declarations + fetch dates, rows, cost; no mapping keys."""
    d = {"v": 1, "sources": [dict(s, fetched=FETCHED.isoformat(), source_date=SOURCE_DATE) for s in shipped()["sources"]],
         "rows": copy.deepcopy(ROWS if rows is None else rows)}
    if cost is not None:
        d["cost"] = copy.deepcopy(cost)
    return d


def merged(rows=None, cost=None):
    return bl.merge(shipped(), local_doc(rows, cost))


class Shipped(unittest.TestCase):
    def test_schema_passes_without_rows(self):
        self.assertEqual(bl.problems(shipped(), shipped=True), [])

    def test_declarations_only_arena_and_epoch(self):
        doc = shipped()
        self.assertEqual({s["id"] for s in doc["sources"]}, SOURCES)
        self.assertEqual({s["licence"] for s in doc["sources"]}, {"CC-BY-4.0"})
        self.assertEqual(doc["rows"], [])
        self.assertEqual({(s["fetched"], s["source_date"]) for s in doc["sources"]}, {(None, None)})
        self.assertNotIn("cost", doc)

    def test_no_forbidden_name_anywhere_in_file(self):
        with open(bl.SHIPPED, encoding="utf-8") as f:
            text = f.read()
        self.assertIsNone(bl.FORBIDDEN.search(text))
        self.assertIsNone(bl.SHIPPED_FORBIDDEN.search(text))
        self.assertNotIn("benchlm", text.lower())

    def test_optional_declarations_refused_in_shipped(self):
        d = shipped()
        d["sources"] += [dict(s) for s in bl.OPTIONAL["benchlm"]["sources"]]
        errs = bl.problems(d, shipped=True)
        self.assertTrue(any("not shippable" in e for e in errs), errs)
        self.assertTrue(any("forbidden source" in e for e in errs), errs)  # terminal-bench

    def test_kind_proxy_as_decided(self):
        kp = shipped()["kind_proxy"]
        self.assertEqual(set(kp), set(bl.KINDS))
        for kind, (quality, src) in KIND_SHIPPED.items():
            self.assertEqual(kp[kind]["quality"], quality, kind)
            self.assertEqual([x["id"] for x in kp[kind]["sources"]], [src] if src else [], kind)


class Rejects(unittest.TestCase):
    def fails_shipped(self, mutate, needle):
        d = shipped()
        mutate(d)
        errs = bl.problems(d, shipped=True)
        self.assertTrue(any(needle in e for e in errs), (needle, errs[:5]))

    def fails_merged(self, mutate, needle):
        d = merged()
        mutate(d)
        errs = bl.problems(d, shipped=False)
        self.assertTrue(any(needle in e for e in errs), (needle, errs[:5]))

    def test_aa_source_rejected(self):
        self.fails_shipped(lambda d: d["sources"].append(dict(d["sources"][0], id="artificial-analysis", url="https://artificialanalysis.ai")), "forbidden source")

    def test_vals_source_rejected(self):
        self.fails_shipped(lambda d: d["sources"][2].update(attribution="Vals.ai leaderboard"), "forbidden source")

    def test_terminal_bench_source_rejected_in_shipped(self):
        self.fails_shipped(lambda d: d["sources"][0].update(id="terminal-bench-41"), "forbidden source")

    def test_shipped_rows_rejected(self):
        self.fails_shipped(lambda d: d.update(rows=[ROWS[0]]), "rows: none shipped")

    def test_shipped_fetch_date_rejected(self):
        self.fails_shipped(lambda d: d["sources"][0].update(fetched="2026-12-02"), "fetched must be null")

    def test_shipped_cost_rejected(self):
        self.fails_shipped(lambda d: d.update(cost=COST), "cost: not shipped")

    def test_weights_must_sum_to_one(self):
        self.fails_shipped(lambda d: d["kind_proxy"]["design"]["sources"][0].update(weight=0.5), "weights sum")

    def test_quality_none_takes_no_sources(self):
        self.fails_shipped(lambda d: d["kind_proxy"]["bounded"].update(sources=[{"id": "arena-search", "weight": 1}]), "quality none")

    def test_quality_needs_sources(self):
        self.fails_shipped(lambda d: d["kind_proxy"]["design"].update(sources=[]), "needs sources")

    def test_unknown_source_reference(self):
        self.fails_shipped(lambda d: d["kind_proxy"]["research"]["sources"][0].update(id="nope"), "known source id")

    def test_missing_kind_on_shipped(self):
        self.fails_shipped(lambda d: d["kind_proxy"].pop("review"), "missing kind 'review'")

    def test_unknown_kind(self):
        self.fails_shipped(lambda d: d["kind_proxy"].update(escalation=d["kind_proxy"]["design"]), "unknown kind 'escalation'")

    def test_missing_fallback_key(self):
        self.fails_shipped(lambda d: d["kind_proxy"]["design"].pop("fallback"), "missing 'fallback'")

    def test_schema_version(self):
        self.fails_shipped(lambda d: d.update(v=2), "v must be 1")

    def test_unknown_top_level_key(self):
        self.fails_shipped(lambda d: d.update(notes="x"), "unknown top-level key 'notes'")

    def test_row_without_licence(self):
        self.fails_merged(lambda d: d["rows"][0].pop("licence"), "licence missing")

    def test_row_licence_differs_from_source(self):
        self.fails_merged(lambda d: d["rows"][0].update(licence="CC-BY-4.0 "), "differs from source")

    def test_unknown_effort(self):
        self.fails_merged(lambda d: d["rows"][0].update(effort="turbo"), "effort 'turbo'")

    def test_reversed_ci(self):
        self.fails_merged(lambda d: d["rows"][0].update(ci=[0.3, 0.1]), "ci must be")

    def test_non_finite_score(self):
        self.fails_merged(lambda d: d["rows"][0].update(score=float("nan")), "score not a finite number")

    def test_duplicate_row(self):
        self.fails_merged(lambda d: d["rows"].append(dict(d["rows"][0])), "duplicate")

    def test_unscored_model_with_rows(self):
        self.fails_merged(lambda d: d["unscored"].update({d["rows"][0]["model"]: "test"}), "also has rows")

    def test_bad_fetched_date(self):
        self.fails_merged(lambda d: d["sources"][0].update(fetched="2026-13-01"), "fetched not YYYY-MM-DD")

    def test_bad_ci_level(self):
        self.fails_merged(lambda d: d["sources"][0].update(ci_level="99"), "ci_level '99'")

    def test_unknown_row_key(self):
        self.fails_merged(lambda d: d["rows"][0].update(extra=1), "unknown key 'extra'")

    def test_cost_row_is_usd_only(self):
        d = merged(cost=COST)
        d["cost"]["table"][1]["pct5h"] = 1.0
        self.assertTrue(any("unknown key 'pct5h'" in e for e in bl.problems(d, shipped=False)))

    def test_cost_usd_must_be_positive(self):
        d = merged(cost=COST)
        d["cost"]["table"][1]["cost_p50_usd"] = 0
        self.assertTrue(any("cost_p50_usd must be a number > 0" in e for e in bl.problems(d, shipped=False)))

    def test_cost_duplicate_entry(self):
        d = merged(cost=COST)
        d["cost"]["table"].append(dict(d["cost"]["table"][1]))
        self.assertTrue(any("duplicate" in e for e in bl.problems(d, shipped=False)))

    def test_cost_has_no_anchor(self):
        d = merged(cost=COST)
        d["cost"]["anchor"] = {"model": "claude-opus-5-5"}
        self.assertTrue(any("cost: unknown key 'anchor'" in e for e in bl.problems(d, shipped=False)))


class Scale(unittest.TestCase):
    """bench_lib.logit_table: the one logit scale (anchor midpoint 0, anchor gap = logit_gap). Expectations by hand."""
    AN = {"high": "hi", "low": "lo", "logit_gap": 1.0, "basis": "test"}

    def doc(self, sources, rows):
        src = [{"id": sid, "scale": sc} for sid, sc in sources]
        return {"anchor": self.AN, "sources": src, "rows": [{"model": m, "effort": "high", "harness": "any", "source": sid, "score": v} for sid, m, v in rows]}

    def table(self, d, sid):
        return {k[0]: round(v, 12) for k, v in bl.logit_table(d, sid).items()}

    def test_download_eci_linear(self):
        # fixture ECI: opus 168.0, haiku 160.0 (anchors): unit 0.94 / 8.0, midpoint 164; fable 173.0 -> 0.94 x 9 / 8; haiku -> -0.47
        t = bl.logit_table(merged(), "epoch-eci")
        self.assertAlmostEqual(t[("claude-fable-5-2", "default", "any")], 0.94 * 9 / 8, places=9)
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
        d = merged()
        d["sources"][0]["scale"] = {"type": "logit"}
        self.assertTrue(any("scale" in e for e in bl.problems(d, shipped=False)))
        d = shipped()
        d.pop("anchor")
        self.assertIn("anchor: missing or not an object", bl.problems(d, shipped=True))
        d = merged()
        d["anchor"]["low"] = "claude-fable-5-2"  # fixture: fable (173.0) scores above opus (168.0) on the linear epoch source
        self.assertTrue(any("<=" in e for e in bl.problems(d, shipped=False)))


class Coverage(unittest.TestCase):
    def test_model_without_row_or_unscored_is_an_error(self):
        self.assertEqual(bl.coverage(merged(), {"gemini-9-ultra"}, set()), ["no row or unscored entry for priced model gemini-9-ultra"])

    def test_family_needs_a_model_id(self):
        self.assertEqual(bl.coverage(merged(), set(), {"mythos"}), ["no model for price family 'mythos'"])

    def test_unscored_satisfies_coverage(self):
        d = merged()
        d["unscored"] = {"claude-sonnet-5-5": "fixture: no row in any board"}
        self.assertEqual(bl.problems(d, shipped=False), [])
        self.assertEqual(bl.coverage(d, {"claude-sonnet-5-5"}, set()), [])

    def test_dropped_rows_break_coverage(self):
        d = merged()
        d["rows"] = [r for r in d["rows"] if r["model"] != "claude-haiku-5-5"]
        self.assertEqual(bl.coverage(d, {"claude-haiku-5-5"}, set()), ["no row or unscored entry for priced model claude-haiku-5-5"])


class Download(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.state = self.tmp.name

    def tearDown(self):
        self.tmp.cleanup()

    def write_local(self, doc):
        os.makedirs(os.path.join(self.state, "routing"))
        with open(bl.local_path(self.state), "w", encoding="utf-8") as f:
            json.dump(doc, f)

    def refused(self, local, needle):
        errs = bl.local_problems(local, shipped())
        self.assertTrue(any(needle in e for e in errs), (needle, errs[:5]))

    def test_fixture_download_is_valid(self):
        self.assertEqual(bl.local_problems(local_doc(cost=COST), shipped()), [])

    def test_absent_download_is_shipped(self):
        doc, lp = bl.load(state=self.state)
        self.assertIsNone(lp)
        self.assertEqual(doc, shipped())

    def test_download_merges_rows_dates_and_cost(self):
        self.write_local(local_doc(cost=COST))
        doc, lp = bl.load(state=self.state)
        self.assertEqual(lp, bl.local_path(self.state))
        self.assertEqual(doc["rows"], ROWS)
        self.assertEqual({s["fetched"] for s in doc["sources"]}, {FETCHED.isoformat()})
        self.assertEqual(doc["cost"], COST)
        self.assertEqual(doc["kind_proxy"], shipped()["kind_proxy"])

    def test_invalid_download_raises(self):
        d = local_doc()
        d["rows"][0]["effort"] = "turbo"
        self.write_local(d)
        with self.assertRaises(ValueError) as cm:
            bl.load(state=self.state)
        self.assertIn("local: rows[0]: effort 'turbo'", str(cm.exception))

    def test_local_only_source_refused(self):
        d = local_doc()
        d["sources"].append(dict(d["sources"][0], id="tb-local", url="https://tbench.ai"))
        self.refused(d, "not declared in data/benchmarks.json")

    def benchlm_local(self):
        d = local_doc()
        d["optional"] = ["benchlm"]
        d["sources"] += [dict(s, fetched=FETCHED.isoformat(), source_date=SOURCE_DATE) for s in bl.OPTIONAL["benchlm"]["sources"]]
        for sid in ("benchlm-frontiercode-2", "benchlm-terminal-bench-4-1"):
            d["rows"] += [{"model": m, "effort": "high", "harness": "any", "source": sid, "source_name": f"fixture {m}", "score": sc, "ci": None, "licence": bl.BENCHLM_LICENCE}
                          for m, sc in (("claude-opus-5-5", 40.0), ("claude-haiku-5-5", 20.0))]
        d["task_cost"] = [{"model": "claude-opus-5-5", "effort": "high", "harness": "any", "source": "benchlm-frontiercode-2", "usd": 2.42, "per": "task"}]
        return d

    def test_optional_family_accepted_with_overlay(self):
        d = self.benchlm_local()
        self.assertEqual(bl.local_problems(d, shipped()), [])
        doc = bl.merge(shipped(), d)
        self.assertEqual(doc["kind_proxy"]["unknown"]["sources"], [{"id": "benchlm-terminal-bench-4-1", "weight": 1}])
        self.assertEqual(doc["task_cost"], d["task_cost"])  # the merged view carries the download's $ rows for route_pick.build_table

    def test_optional_overlay_fills_none_kinds_only(self):
        for k in bl.OPTIONAL["benchlm"]["kind_proxy"]:
            self.assertEqual(KIND_SHIPPED[k][0], "none", k)
        base = shipped()
        base["kind_proxy"]["bounded"] = copy.deepcopy(base["kind_proxy"]["design"])
        errs = bl.local_problems(self.benchlm_local(), base)
        self.assertTrue(any("kind_proxy.bounded would override" in e for e in errs), errs)

    def test_optional_sources_need_the_opt_in(self):
        d = self.benchlm_local()
        d["optional"] = []
        self.refused(d, "not declared in data/benchmarks.json or an opted-in optional family")

    def test_unknown_optional_family_refused(self):
        d = local_doc()
        d["optional"] = ["somewhere"]
        self.refused(d, "optional: must be a list")

    def test_optional_drift_refused(self):
        d = self.benchlm_local()
        d["sources"][-1]["licence"] = "CC-BY-4.0"
        self.refused(d, "declaration differs")

    def test_aa_refused_in_download(self):
        d = self.benchlm_local()
        with mock.patch.dict(bl.OPTIONAL["benchlm"]["sources"][0], attribution="Artificial Analysis index via BenchLM"):
            d["sources"][3]["attribution"] = "Artificial Analysis index via BenchLM"
            self.refused(d, "forbidden source")

    def test_terminal_bench_allowed_in_download(self):
        errs = bl.problems(bl.merge(shipped(), self.benchlm_local()), shipped=False)
        self.assertEqual(errs, [])

    def test_task_cost_checked(self):
        d = self.benchlm_local()
        d["task_cost"][0]["per"] = "question"
        self.refused(d, "per 'question'")
        d = self.benchlm_local()
        d["task_cost"][0]["usd"] = 0
        self.refused(d, "usd must be a number > 0")

    def test_mapping_refused_in_download(self):
        d = local_doc()
        d["kind_proxy"] = {}
        self.refused(d, "unknown top-level key 'kind_proxy'")

    def test_declaration_drift_refused(self):
        d = local_doc()
        d["sources"][0]["url"] = "https://example.invalid/data"
        self.refused(d, "declaration differs")

    def test_partial_download_refused(self):
        d = local_doc()
        d["sources"] = d["sources"][:2]
        self.refused(d, "fetched not YYYY-MM-DD: None")

    def test_merge_leaves_inputs_unchanged(self):
        base = shipped()
        before = copy.deepcopy(base)
        bl.merge(base, local_doc(cost=COST))
        self.assertEqual(base, before)


class Staleness(unittest.TestCase):
    def test_warns_only_past_sixty_days(self):
        doc = merged()
        self.assertEqual(bl.stale(doc, FETCHED + datetime.timedelta(days=60)), [])
        warns = bl.stale(doc, FETCHED + datetime.timedelta(days=61))
        self.assertEqual(len(warns), len(SOURCES))
        self.assertTrue(all("(> 60 d): refresh" in w for w in warns))

    def test_no_download_is_not_dated(self):
        self.assertEqual(bl.stale(shipped(), FETCHED + datetime.timedelta(days=400)), [])


class Cli(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.state = self.tmp.name

    def tearDown(self):
        self.tmp.cleanup()

    def check(self, *args):
        return subprocess.run([sys.executable, "-I", os.path.join(ROOT, "tools", "bench_refresh.py"), "check", "--state", self.state, *args],
                              capture_output=True, text=True, encoding="utf-8")

    def test_no_download_passes_with_note(self):
        r = self.check("--today", FETCHED.isoformat())
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        self.assertIn("verdict: PASS (shipped 3 sources, 0 unscored; local download absent)", r.stdout)
        self.assertIn("note: no download", r.stdout)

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

    def test_broken_download_fails(self):
        os.makedirs(os.path.join(self.state, "routing"))
        with open(bl.local_path(self.state), "w", encoding="utf-8") as f:
            json.dump({"v": 1, "sources": [], "kind_proxy": {}, "unscored": {}, "rows": []}, f)
        r = self.check("--today", FETCHED.isoformat())
        self.assertEqual(r.returncode, 1)
        self.assertIn("unknown top-level key 'kind_proxy'", r.stdout)

    def test_download_coverage_checked_in_process(self):
        os.makedirs(os.path.join(self.state, "routing"))
        with open(bl.local_path(self.state), "w", encoding="utf-8") as f:
            json.dump(local_doc(), f)
        errs, _warns, s = br.run_check(bl.SHIPPED, self.state, FETCHED)
        self.assertEqual(s["local"], len(ROWS))
        self.assertTrue(any(e.startswith("no row or unscored entry for priced model") for e in errs), errs[:5])
        self.assertNotIn("no row or unscored entry for priced model claude-opus-5-5", errs)


if __name__ == "__main__":
    unittest.main()
