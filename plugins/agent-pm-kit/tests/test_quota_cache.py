# /// script
# requires-python = ">=3.11"
# dependencies = ["numpy"]
# ///
"""Checks the cache of the quota tools (references/quota-report-cache.md): cached = cache-free results after every kind of file change, append-only writes, key scope, Codex rollouts.

The reference of an equality check is the cache-free run itself; counts and sizes are worked out from the construction.

Reads: skills/delegation-orchestrator/scripts; writes only temp dirs
Default: read-only
"""
import ast, json, os, sys, tempfile, unittest

SCRIPTS = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "skills", "delegation-orchestrator", "scripts"))
sys.path.insert(0, SCRIPTS)
import quota_lib as q  # noqa: E402
import quota_numeric as qn  # noqa: E402
import quota_parse_codex as qc  # noqa: E402
import quota_report as qr  # noqa: E402


class Cache(unittest.TestCase):
    def tearDown(self):
        q.configure(enabled=False)

    def test_equals_cold(self):
        """Cache = cold: records, sessions and fit/band results equal a cache-free run after a fresh file, a warm hit, an appended line, a shrunk file, a same-size rewrite, an older mtime and a corrupt cache file (temp files only).
        The reference is the cache-free run itself, so the check is equality, not a hand-derived number."""
        usage = {"input_tokens": 1000, "output_tokens": 500, "cache_read_input_tokens": 300}
        row = lambda mid, rid: json.dumps({"type": "assistant", "timestamp": "2026-11-15T01:00:00Z", "requestId": rid, "message": {"id": mid, "model": "claude-opus-5-5", "usage": usage}})
        prompt = json.dumps({"type": "user", "message": {"role": "user", "content": "Act as the worker sub-agent for this task.\n\nsummarize"}})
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
                ref, got = load(False), load(True)
                ok = got == ref and len(ref[0]) > 0
                self.assertTrue(ok, f"cache {label}: {len(ref[0])} records, {len(ref[1])} sessions")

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
            self.assertTrue(ok, f"cache memo: fit, boot_band and ratio_band equal cache-free results, second call from the memo")
            q.configure(enabled=False)
            # replaced = the memo entries above are gone; not an mtime compare: Windows file times tick coarsely, two saves within one tick keep st_mtime_ns equal
            had_memo = bool(q._load(cache)["memo"])
            q.configure(rebuild=True, path=cache)  # CLI --no-cache: reads nothing, replaces the file
            got = q.load_usage(0, roots=roots, resolve=lambda sid, t: "A", acct_log=log)
            q.configure(enabled=False)
            after = q._load(cache)
            ok = got == load(False) and had_memo and set(after["files"]) == {s1, c1} and not after["memo"]
            self.assertTrue(ok, f"cache rebuild (--no-cache): equal to cache-free, file replaced with only this run's entries")
            q.configure(enabled=False)  # saves the temp store while its directory still exists; the real cache stays untouched by later selftests

    def test_append_log(self):
        """The cache log writes what changed: a run with no change writes nothing; an appended line, a memo miss and a torn tail each write a small part of the file (under 1 % of its size).
        Equality with the cache-free run holds after each step, after a bad base frame and after a forced compaction (temp files only)."""
        usage = {"input_tokens": 1000, "output_tokens": 500, "cache_read_input_tokens": 300}
        row = lambda mid, rid: json.dumps({"type": "assistant", "timestamp": "2026-11-15T01:00:00Z", "requestId": rid, "message": {"id": mid, "model": "claude-opus-5-5", "usage": usage}})
        ivs = [(i * 1800.0, i * 1800.0 + 1800.0, {"opus": 1.0 + (i % 5) * 0.3, "sonnet": 0.5 + (i % 3) * 0.2}, int(2 + i % 7)) for i in range(40)]
        with tempfile.TemporaryDirectory() as d:
            proj = os.path.join(d, "projects", "projA")
            os.makedirs(proj)
            log = os.path.join(d, "session-acct.jsonl")
            open(log, "w").write("")
            big, small, cache = os.path.join(proj, "big.jsonl"), os.path.join(proj, "small.jsonl"), os.path.join(d, "cache.bin")
            roots = [(q.LOCAL, os.path.join(d, "projects"))]
            open(big, "w").write("".join(row(f"m{i}", f"r{i}") + "\n" for i in range(20000)))  # a snapshot of ~2 MB: 1 % of it is a real bound
            open(small, "w").write(row("s0", "rs0") + "\n")

            check = lambda label, ok: self.assertTrue(ok, label)

            def ref_load():
                q.configure(enabled=False)
                return q.load_usage(0, roots=roots, resolve=lambda sid, t: "A", acct_log=log)

            def warm(fit=None):
                q.configure(enabled=True, path=cache)
                got = q.load_usage(0, roots=roots, resolve=lambda sid, t: "A", acct_log=log)
                res = q.fit(fit, with_flags=True) if fit is not None else None
                q._save_open()
                return got, res

            def data():
                return open(cache, "rb").read()

            def clean():  # the file is a valid log with no bytes after its last frame
                st = q._read(cache)
                return st[3] is None and st[1] == len(data())

            ref = ref_load()
            q.configure(enabled=False)
            ref_fit = q.fit(ivs, with_flags=True)
            got, _ = warm()
            check("cold build equals the cache-free run", got == ref)
            before = data()
            got, _ = warm()
            check("warm, nothing changed: equal, no bytes written", got == ref and data() == before)
            open(big, "a").write(row("m20000", "r20000") + "\n")
            ref = ref_load()
            got, _ = warm()
            grown = len(data()) - len(before)
            check(f"one line appended: equal, file kept as a prefix, {grown} B written of {len(before)} B", got == ref and data().startswith(before) and 0 < grown * 100 < len(before))
            before = data()
            open(small, "a").write(row("s1", "rs1") + "\n")
            ref = ref_load()
            got, res = warm(ivs)
            grown = len(data()) - len(before)
            check(f"memo miss with one more line: equal fit, {grown} B written of {len(before)} B", got == ref and res == ref_fit and 0 < grown * 100 < len(before))
            before = data()
            delegate = json.dumps({"type": "assistant", "timestamp": "2026-11-15T01:00:01Z", "message": {"id": "md1", "role": "assistant", "content": [{"type": "tool_use", "id": "tu1", "name": "mcp__t3-code__delegate_task", "input": {"task": "Task: probe\nwrite it"}}]}})
            open(small, "a").write(delegate + "\n")
            ref = ref_load()
            got, _ = warm()
            check(f"delegate_task line appended: equal, its brief kept ({len(data()) - len(before)} B written)", got == ref and q._load(cache)["files"][small]["uses"] == {"tu1": "Task: probe\nwrite it"})
            before = data()
            with open(cache, "ab") as f:
                f.write(b"\x07\x00\x00\x00torn")
            got, _ = warm()
            check("torn tail dropped: equal, file clean after the save", got == ref and clean())
            with open(cache, "ab") as f:
                f.write(q._frame(("ext", "files", small, (0, 0, "x"), {}, {}, [])))  # base that the entry does not have: dropped, parsed again
            got, _ = warm()
            check("bad base frame: equal (entry parsed again)", got == ref_load())
            saved = q.COMPACT_MIN, q.COMPACT_FACTOR
            q.COMPACT_MIN, q.COMPACT_FACTOR = 0, 0
            try:
                open(big, "a").write(row("m20001", "r20001") + "\n")
                got, _ = warm()
                check("forced compaction: equal, the file is one snapshot", got == ref_load() and clean() and q._read(cache)[2] == len(data()))
            finally:
                q.COMPACT_MIN, q.COMPACT_FACTOR = saved
            q.configure(enabled=False)  # saves the temp store while its directory still exists

    def test_key_scope(self):
        """Cache keys: quota_parse.py and quota_numeric.py import only the standard library and numpy. Their sha256 is the whole key of what they compute,
        so a project import would let code outside the hashed file change a result (the cache would then be stale without a key change)."""
        here = os.path.dirname(os.path.abspath(q.__file__))
        bad = []
        for f in ("quota_parse.py", "quota_numeric.py"):
            for node in ast.walk(ast.parse(open(os.path.join(here, f), encoding="utf-8").read())):
                mods = [a.name for a in node.names] if isinstance(node, ast.Import) else [node.module or "."] if isinstance(node, ast.ImportFrom) else []
                bad += [f"{f}: {m}" for m in mods if m.split(".")[0] not in sys.stdlib_module_names and m.split(".")[0] != "numpy"]
        self.assertEqual(bad, [])

    def test_codex_rollouts(self):
        """Codex rollout cache on a temp store: warm = cold; a grown file is re-parsed; another parser version drops the section; a window name outside WINDOW_QUOTAS raises."""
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
        self.assertTrue(ok, f"rollout cache: warm equals cold {cold == warm} with {n_warm} parses, grown file {len(grown)} responses after {n_grown} parse, other parser version -> {n_ver - n_grown} parse, unknown window raises {raised}")


if __name__ == "__main__":
    unittest.main(warnings="ignore")
