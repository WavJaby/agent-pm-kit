#!/usr/bin/env python
"""Runs every platform's quota sampler that is due: one scheduled task for all platforms.

Samples only; the verdict is quota_status.py. Claude: usage_refresh.py --all-accounts; Codex: quota_codex_sample.py, only with `codex` installed.
Rows -> <state>/usage-log.jsonl: t, used7, reset, used5, reset5, acct (12 hex of SHA-256 of the account uuid); codex rows add platform.
Codex: one login only, its home $CODEX_HOME else ~/.codex, under acct `codex`; a second login would be routed and paced on that reading.
Runs only while the user is logged on: Windows Task Scheduler InteractiveToken; Linux stops at logout unless linger is on (tools/schedule.py, setup step 7).

Due: now - max(newest row of that platform in the usage log, last attempt in the state file) >= cadence - DUE_SLACK_S. The log term survives restarts and a lost state file;
the attempt term keeps a failing sampler at its own cadence (a broken codex is retried every 5 min, not every minute).
Due samplers run in parallel, each with its own timeout; one failure never stops the others. Exit 1 if any due sampler failed, else 0.
Children start with CREATE_NO_WINDOW; their output goes to temp files, not pipes (_paths.run_no_pipes), and is not echoed (stdout carries account keys); only platform, rc and last stderr line print. A timeout kills the child's tree.
Overlap guard: a lock file holding the pid; a run that finds a live holder exits 0; a lock whose pid is gone, or older than LOCK_STALE_S, is taken over.
Overrun trace: a taken-over lock = a run killed at the task limit or crashed -> one row in <state dir>/overruns.jsonl (pid, start, due platforms) + a printed line.
Opt-in platforms (enabled callable false) are skipped and print 'off'.
Scheduled every minute by tools/schedule.py: `node <state>/launch.mjs sample --write`, which runs this file through `uv run --no-project --quiet`; 3 min limit.
Fit job: `quota_fit.py --write-fits` (fits.json, read by route.py) is due every fit.refresh_h. It starts detached: the run does not wait for it and its result never sets the exit code. One at a time under fit.lock (a separate lock, so a fit never blocks the samplers), own timeout FIT_TIMEOUT_S, its result in fit.log (last_fit_failure reads it for route.py rank and quota_status.py). --fit-job is its internal entry.
The fit runs through uv (_paths.tool: tools.json, then PATH): this job's own interpreter has no numpy, quota_fit.py's PEP 723 header brings it.

Reads: the usage log (tail first, whole file only for a platform the tail lacks), the state file, accounts.json
Window-reset end: after any quota sampling, accounts.json is rewritten when a stored override ended at a budget's 7 d reset (quota_lib.end_at_window_reset) or stop's even rate (quota_lib.end_at_even_rate); one writer per rule, readers apply the time rule only.

Writes: with --write, runs the samplers (they append rows to the log), stamps attempts (and the fit start) in the state file, appends overruns.jsonl on a stale lock, writes accounts.json on a window-reset end, and starts the detached fit child (fit.lock, fit.log, fits.json); default dry-run prints what is due and writes nothing
Default: dry-run
"""
import argparse, json, os, signal, subprocess, sys, tempfile, threading, time
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import _config
import _paths
import quota_fit
import quota_lib as q

HERE = os.path.dirname(os.path.abspath(__file__))

# The only place platform names live. cadence_s + basis; timeout_s = the sampler's own backstop + start-up; argv(log) -> child command.
PLATFORMS = {
    "claude": dict(cadence_s=60, timeout_s=50, basis="per-minute readings to fit quota use against token counts; 50 s = 40 s poll bound (accounts run in parallel) + start-up",
                   argv=lambda log: [sys.executable, "-I", os.path.join(HERE, "usage_refresh.py"), "--force", "--log-every", "50", "--all-accounts"] + (["--log", log] if log else [])),
    "codex": dict(cadence_s=300, timeout_s=30, enabled=_paths.codex_on, basis="active account/rateLimits/read via codex app-server (no model call); 300 s = waybar-quota POLL_SECS (its 429 note is for Claude's endpoint below ~5 min; the claude entry above polls every 60 s and succeeds, 60 rows/h per account); Codex's limit unknown; 30 s = 20 s exchange bound + start-up",
                  argv=lambda log: [sys.executable, "-I", os.path.join(HERE, "quota_codex_sample.py"), "--write"] + (["--log", log] if log else [])),
    "antigravity": dict(cadence_s=300, timeout_s=50, enabled=_paths.antigravity_on,
                        basis="official agy `/usage` (slash command, 0 tokens, ~2 s); opt-in (setup.json antigravity). 300 s: windows are 5 h / weekly -> 60 readings per 5 h window suffice for the forecast fit, a fifth of the agy spawns of 60 s; cost: a reset or jump shows up to 5 min late. 50 s = the sampler's 40 s backstop + start-up",
                        argv=lambda log: [sys.executable, "-I", os.path.join(HERE, "quota_antigravity_sample.py"), "--write"] + (["--log", log] if log else [])),
}  # enabled: callable; False -> the platform is skipped (opt-in samplers). Absent = always on
DUE_SLACK_S = 15  # minute-trigger jitter: a row written 50-59 s ago at a 60 s cadence is due (usage_refresh writes at >= --log-every 50)
STATE_DIR = os.path.join(_paths.CACHE, "quota-sample")
LOCK_STALE_S = 600  # > the 3 min schedule limit: a lock this old belongs to a killed run even if its pid was reused
OVERRUNS = "overruns.jsonl"  # in the state dir: one row per run that left its lock behind; the only trace, stdout of a scheduled run is seen by no one
OVERRUN_KEEP = 100  # ~100 B a row; a run killed every minute fills it in 100 min, the newest rows hold the current streak
FIT_KEY = "fit"  # state key: epoch s of the last fit start; fits.json's "written" is the other term of the fit clock
FIT_LOCK = "fit.lock"  # held by the detached fit child (its pid); not the samplers' lock, so a fit never blocks a sampling
FIT_LOG = "fit.log"  # the last fit run's result, one JSON object {t: start epoch s, rc, msg}, overwritten per run
FIT_REASON_CHARS = 200  # msg bound: it lands in a one-line note in the PM's context
FIT_TIMEOUT_S = 480  # 300 = 2 x the cold quota_fit run (138 s, measured 2026-12-09; warm ~8 s) + 180 = uv's first numpy download (largest 2.5.5 wheel 17.1 MB = 137 s at 1 Mbit/s): a timeout a first run hits never writes fits.json. ! below LOCK_STALE_S, else a live fit loses its lock


def newest_rows(log, platforms):
    """-> {platform: newest row t} for the platforms; reads the log tail, then the whole log only if a platform is missing."""
    found = {}

    def scan(lines):
        for line in lines:
            try:
                r = json.loads(line)
            except Exception:
                continue
            p = q.row_platform(r)
            if p in platforms and isinstance(r.get("t"), (int, float)):
                found[p] = max(found.get(p, 0), r["t"])

    try:
        size = os.path.getsize(log)
    except OSError:
        return found
    with open(log, "rb") as f:
        f.seek(max(0, size - q.TAIL_BYTES))
        tail = f.read().decode("utf-8", "ignore").splitlines()
    scan(tail[1:] if size > q.TAIL_BYTES else tail)  # first tail line may be cut
    if size > q.TAIL_BYTES and set(platforms) - set(found):
        with open(log, encoding="utf-8-sig", errors="ignore") as f:
            scan(f)
    return found


def due_list(now, newest, attempts, platforms):
    """-> [(platform, age_s or None, due)]; age = now - max(newest row, last attempt); None = never sampled -> due."""
    out = []
    for p in platforms:
        last = max(newest.get(p, 0), attempts.get(p, 0))
        age = now - last if last else None
        out.append((p, age, age is None or age >= PLATFORMS[p]["cadence_s"] - DUE_SLACK_S))
    return out


def pid_alive(pid):
    if pid <= 0:
        return False
    if os.name == "nt":
        import ctypes
        h = ctypes.windll.kernel32.OpenProcess(0x1000, False, pid)  # PROCESS_QUERY_LIMITED_INFORMATION
        if not h:
            return False
        code = ctypes.c_ulong()
        ctypes.windll.kernel32.GetExitCodeProcess(h, ctypes.byref(code))
        ctypes.windll.kernel32.CloseHandle(h)
        return code.value == 259  # STILL_ACTIVE
    try:
        os.kill(pid, 0)
        return True
    except OSError:
        return False


def take_lock(path, now, due=()):
    """-> (held, prev): held = this process now holds the lock; prev = the record of a stale lock it replaced (dead pid or older than LOCK_STALE_S), else None.
    A stale lock = a run that never reached its finally: killed at the task limit or crashed. due = the platforms this run samples, kept in the record."""
    prev = None
    for _ in range(2):
        try:
            fd = os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
            os.write(fd, json.dumps({"pid": os.getpid(), "t": int(now), "due": list(due)}).encode())
            os.close(fd)
            return True, prev
        except FileExistsError:
            try:
                with open(path) as f:
                    held = json.load(f)
                pid, t = int(held.get("pid", 0)), float(held.get("t", 0))
            except (OSError, ValueError, AttributeError):
                held, pid, t = {}, 0, 0  # unreadable = half-written by a killed run
            if pid_alive(pid) and now - t < LOCK_STALE_S:
                return False, None
            prev = held if isinstance(held, dict) else {}
            try:
                os.remove(path)
            except FileNotFoundError:
                pass
    return False, prev


def record_overrun(state_dir, prev, now):
    """Appends the stale lock's run to <state_dir>/overruns.jsonl (newest OVERRUN_KEEP rows) -> the one-line message. Best effort: the trace never fails a sampling."""
    started = prev.get("t") if isinstance(prev.get("t"), (int, float)) else None
    row = {"t": int(now), "pid": prev.get("pid"), "started": started, "due": prev.get("due")}
    msg = (f"previous run did not finish (pid {row['pid']}, started {f'{now - started:.0f} s ago' if started else 'unknown'}, due {row['due']}): "
           "killed at the task time limit or crashed")
    path = os.path.join(state_dir, OVERRUNS)
    try:
        try:
            with open(path, encoding="utf-8") as f:
                rows = f.read().splitlines()[-(OVERRUN_KEEP - 1):]
        except FileNotFoundError:
            rows = []
        with open(path, "w", encoding="utf-8") as f:
            f.write("".join(r + "\n" for r in rows + [json.dumps(row)]))
    except OSError as e:
        msg += f"; {OVERRUNS} not written: {e}"
    return msg


def run_one(p, log, results):
    spec = PLATFORMS[p]
    try:
        rc, _, err = _paths.run_no_pipes(spec["argv"](log), spec["timeout_s"])
        tail = (err.strip().splitlines() or [""])[-1]
        if rc is None:
            results[p] = (1, f"timeout after {spec['timeout_s']} s" + (f": {tail}" if tail else ""))
        else:
            results[p] = (rc, tail)
    except OSError as e:
        results[p] = (1, f"start failed: {e}")


def run_due(names, log, state_path, now):
    """Runs the samplers in parallel, stamps each attempt; -> {platform: (rc, last stderr line)}."""
    state = load_state(state_path)
    for p in names:
        state[p] = int(now)
    _paths.write_json(state_path, state)  # stamp before running: a run the task kills still counts as an attempt
    results = {}
    threads = [threading.Thread(target=run_one, args=(p, log, results)) for p in names]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    return results


def load_state(path):
    try:
        with open(path) as f:
            s = json.load(f)
        return {k: v for k, v in s.items() if (k in PLATFORMS or k == FIT_KEY) and isinstance(v, (int, float))}
    except (OSError, ValueError, AttributeError):
        return {}


def end_window_overrides(accounts, log, now):
    """accounts.json: quota_lib.end_at_window_reset and end_at_even_rate with each window-bound budget's newest reading, under the file's lock. -> True when it rewrote the file.
    The log is read outside the lock: the readings do not depend on the file, and the lock holds only the read-modify-write."""
    entries = _paths.read_json(accounts).get("accounts")
    pending = [a for a, e in entries.items() if q.window_bound(e)] if isinstance(entries, dict) else []
    if not pending:
        return False
    latest = q.latest_7d(pending, log, platform=None)
    if not latest:
        return False
    bank = {a: q.bank_rows(latest[a]["row"], log) for a in pending if q.stop_even(entries, a) and a in latest}  # a bank-derived reset_at moves the even share
    with _paths.locked(accounts):
        obj = _paths.read_json(accounts)
        if not isinstance(obj.get("accounts"), dict):
            return False
        ended = [q.end_at_window_reset(obj["accounts"], latest), q.end_at_even_rate(obj["accounts"], latest, now, bank)]  # both run: each rule ends its own overrides
        if not any(ended):
            return False
        _paths.write_json(accounts, obj)
    return True


def fit_refresh_s():
    """fit.refresh_h (config) in seconds."""
    return float(_config.get("delegation-orchestrator", "fit.refresh_h")) * 3600


def fit_due(now, state, fits_file, refresh_s):
    """-> (age_s or None, due): last = the newer of the state's fit start and fits.json's "written"; never run -> due."""
    written = _paths.read_json(fits_file).get("written")
    last = max(state.get(FIT_KEY, 0), written if isinstance(written, (int, float)) else 0)
    age = now - last if last else None
    return age, age is None or age >= refresh_s - DUE_SLACK_S


def spawn_fit(state_dir):
    """Starts this file's --fit-job detached: no console, own session, output discarded (fit.log carries the result)."""
    subprocess.Popen([sys.executable, "-I", os.path.abspath(__file__), "--fit-job", "--state-dir", state_dir], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                     creationflags=_paths.CREATE_NO_WINDOW if os.name == "nt" else 0, start_new_session=os.name != "nt")


def start_fit(state_dir, state_path, now, out):
    """Stamps the fit start in the state file, then spawns the detached child. Returns at once; any failure is printed, never raised: the samplers do not depend on the fit."""
    try:
        state = load_state(state_path)
        state[FIT_KEY] = int(now)
        _paths.write_json(state_path, state)
        spawn_fit(state_dir)
    except OSError as e:
        out(f"fit: start failed: {e}")
        return
    out("fit: started (detached)")


def fit_argv():
    """quota_fit --write-fits the way every tool with a PEP 723 header starts (= lib/run-tool.mjs toolArgv). FileNotFoundError without uv: no second way, sys.executable lacks numpy."""
    uv = _paths.tool("uv")
    if not uv:
        raise FileNotFoundError("uv not found (tools.json, PATH)")
    return [uv, "run", "--no-project", "--quiet", os.path.join(HERE, "quota_fit.py"), "--write-fits"]


def last_fit_failure(state_dir, written):
    """-> {t, msg} of the last fit run when it failed and no fits.json was written since (written = its epoch or None); None otherwise, also without a fit.log (sample job never ran a fit)."""
    row = _paths.read_json(os.path.join(state_dir, FIT_LOG))
    t, rc = row.get("t"), row.get("rc")
    if not isinstance(t, (int, float)) or not rc or (written is not None and written >= t):
        return None
    return {"t": t, "msg": str(row.get("msg", ""))}


def fit_job(state_dir, now=None):
    """Detached child of start_fit: one quota_fit --write-fits under FIT_TIMEOUT_S, under fit.lock (a live holder -> exit 0, nothing run); its result -> fit.log. -> exit code."""
    now = time.time() if now is None else now
    os.makedirs(state_dir, exist_ok=True)
    lock = os.path.join(state_dir, FIT_LOCK)
    held, prev = take_lock(lock, now, ["fit"])
    if not held:
        return 0
    msgs = [record_overrun(state_dir, prev, now)] if prev is not None else []
    rc = 1
    try:
        code, _, err = _paths.run_no_pipes(fit_argv(), FIT_TIMEOUT_S)
        rc = 1 if code is None else code  # None = timeout, the tree is killed
        msgs.append(f"timeout after {FIT_TIMEOUT_S} s" if code is None else f"rc {code}")
        tail = (err.strip().splitlines() or [""])[-1]
        if rc and tail:
            msgs.append(tail)
    except OSError as e:
        msgs.append(f"start failed: {e}")
    finally:
        os.remove(lock)
    _paths.write_json(os.path.join(state_dir, FIT_LOG), {"t": int(now), "rc": rc, "msg": "; ".join(msgs)[:FIT_REASON_CHARS]})
    return rc


def sample(platforms, log, state_dir, write, now=None, out=print, accounts=_paths.ACCOUNTS, fits_file=None):
    """One pass -> exit code. log None = default log, passed to children only when given. accounts = the policy file the window-reset end is written into after any platform sampling.
    fits_file = the fits.json the fit clock reads (default quota_fit.fits_path()). The fit is not in the exit code."""
    now = time.time() if now is None else now
    os.makedirs(state_dir, exist_ok=True)
    state_path = os.path.join(state_dir, "state.json")
    off = [p for p in platforms if not PLATFORMS[p].get("enabled", lambda: True)()]
    for p in off:
        out(f"{p}: off (opt-in, not recorded by setup)")
    platforms = [p for p in platforms if p not in off]
    rows = due_list(now, newest_rows(log or q.LOG, platforms), load_state(state_path), platforms)
    for p, age, due in rows:
        out(f"{p}: {'due' if due else 'not due'} (age {'never' if age is None else f'{age:.0f} s'}, cadence {PLATFORMS[p]['cadence_s']} s)")
    refresh_s = fit_refresh_s()
    fit_age, fit_is_due = fit_due(now, load_state(state_path), fits_file or quota_fit.fits_path(), refresh_s)
    out(f"fit: {'due' if fit_is_due else 'not due'} (age {'never' if fit_age is None else f'{fit_age:.0f} s'}, refresh {refresh_s / 3600:g} h)")
    names = [p for p, _, due in rows if due]
    if not write:
        out("dry-run: nothing run (add --write)")
        return 0
    if fit_is_due and os.path.exists(log or q.LOG):  # a new host's first pass: no log yet, quota_fit would fail; the next pass starts it
        start_fit(state_dir, state_path, now, out)
    if not names:
        return 0
    lock = os.path.join(state_dir, "lock")
    held, prev = take_lock(lock, now, names)
    if prev is not None:
        out(record_overrun(state_dir, prev, now))
    if not held:
        out("another run holds the lock: exit 0")
        return 0
    try:
        results = run_due(names, log, state_path, now)
    finally:
        os.remove(lock)
    rc = 0
    for p in names:
        code, err = results.get(p, (1, "no result"))
        out(f"{p}: rc {code}" + (f" ({err})" if code and err else ""))
        rc |= code != 0
    try:
        if end_window_overrides(accounts, log or q.LOG, now):
            out("accounts: 7d window reset -> ended overrides / reset-at written")
    except (OSError, TimeoutError) as e:
        out(f"accounts: window-reset end not written: {e}")
        rc = 1
    return int(rc)


def selftest():
    fails = []

    def verdict(name, ok):
        print(f"{'PASS' if ok else 'FAIL'} {name}")
        if not ok:
            fails.append(name)

    global PLATFORMS, spawn_fit
    real, real_spawn = PLATFORMS, spawn_fit
    spawn_fit = lambda state_dir: None  # the selftest never starts a real fit (it would write the real fits.json)
    with tempfile.TemporaryDirectory() as d:
        log, sd = os.path.join(d, "log.jsonl"), os.path.join(d, "state")
        now = 2_000_000_000
        with open(log, "w") as f:
            f.write(json.dumps({"t": now - 55, "used7": 1}) + "\n")  # claude row (no platform field), 55 s old -> due with slack
            f.write(json.dumps({"t": now - 200, "platform": "codex"}) + "\n")  # 200 s: due at the old 60 s cadence; not due at 300 s (due from 300 - DUE_SLACK_S = 285 s)
        ages = {p: (a, due) for p, a, due in due_list(now, newest_rows(log, list(real)), {}, list(real))}
        verdict("due: claude 55 s at 60 s cadence is due", ages["claude"] == (55, True))
        verdict("due: codex 200 s not due at 300 s cadence", ages["codex"][1] is False)
        verdict("due: codex 290 s due at 300 s cadence", due_list(now, {"codex": now - 290}, {}, ["codex"])[0][2] is True)
        verdict("codex cadence is 300 s", PLATFORMS["codex"]["cadence_s"] == 300)
        verdict("codex timeout above the 20 s exchange bound", PLATFORMS["codex"]["timeout_s"] > 20)
        verdict("due: failed attempt 100 s ago keeps codex not due", due_list(now, {}, {"codex": now - 100}, ["codex"])[0][2] is False)
        verdict("due: never sampled is due", due_list(now, {}, {}, ["codex"])[0][2] is True)

        # fake samplers: ok appends a row, bad exits 1; one failing must not stop the other
        ok = [sys.executable, "-c", "import sys,json,time;open(sys.argv[1],'a').write(json.dumps({'t':int(time.time()),'platform':'okp'})+'\\n')"]
        bad = [sys.executable, "-c", "import sys;print('boom',file=sys.stderr);sys.exit(1)"]
        # orphan: child exits 0 leaving a grandchild on its stdio; hang: child outlives its timeout with a grandchild attached and 'waiting' on stderr
        orphan_py = ("import subprocess,sys;p=subprocess.Popen([sys.executable,'-c','import time;time.sleep(60)']);"
                     "f=open(sys.argv[1],'w');f.write(str(p.pid));f.close()")
        hang_py = ("import subprocess,sys,time;p=subprocess.Popen([sys.executable,'-c','import time;time.sleep(60)']);"
                   "f=open(sys.argv[1],'w');f.write(str(p.pid));f.close();sys.stderr.write('waiting\\n');sys.stderr.flush();time.sleep(60)")
        gp_orphan, gp_hang = os.path.join(d, "gpid-orphan"), os.path.join(d, "gpid-hang")
        PLATFORMS = {"okp": dict(cadence_s=60, timeout_s=20, basis="t", argv=lambda lg: ok + [lg]),
                     "badp": dict(cadence_s=60, timeout_s=20, basis="t", argv=lambda lg: bad),
                     "orphan": dict(cadence_s=60, timeout_s=20, basis="t", argv=lambda lg: [sys.executable, "-c", orphan_py, gp_orphan]),
                     "hang": dict(cadence_s=60, timeout_s=8, basis="t", argv=lambda lg: [sys.executable, "-c", hang_py, gp_hang])}
        try:
            log2 = os.path.join(d, "log2.jsonl")
            open(log2, "w").close()
            msgs = []
            rc = sample(["okp", "badp"], log2, sd, write=False, out=msgs.append)
            verdict("dry-run: rc 0, no row written", rc == 0 and os.path.getsize(log2) == 0 and not os.path.exists(os.path.join(sd, "state.json")))
            msgs = []
            rc = sample(["okp", "badp"], log2, sd, write=True, out=msgs.append)
            verdict("one failing: rc 1, other still wrote its row", rc == 1 and '"okp"' in open(log2).read() and any("badp: rc 1 (boom)" in m for m in msgs))
            verdict("lock released after run", not os.path.exists(os.path.join(sd, "lock")))
            lock = os.path.join(sd, "lock")
            with open(lock, "w") as f:
                json.dump({"pid": os.getpid(), "t": int(time.time())}, f)  # live holder (this process)
            verdict("lock live: second run exits 0 and runs nothing", take_lock(lock, time.time()) == (False, None))
            n0, msgs = os.path.getsize(log2), []
            rc = sample(["okp"], log2, sd, write=True, now=time.time() + 120, out=msgs.append)  # +120 s: okp due again
            verdict("lock live: sample() exits 0, runs nothing", rc == 0 and os.path.getsize(log2) == n0 and any("holds the lock" in m for m in msgs))
            PLATFORMS = {**PLATFORMS, "offp": dict(cadence_s=60, timeout_s=20, basis="t", enabled=lambda: False, argv=lambda lg: ok + [lg])}
            n0, msgs = os.path.getsize(log2), []
            rc = sample(["offp"], log2, os.path.join(d, "st-off"), write=True, out=msgs.append)
            verdict("opt-in off: not run, rc 0, nothing written", rc == 0 and os.path.getsize(log2) == n0 and any("offp: off" in m for m in msgs))
            verdict("antigravity is opt-in (enabled = setup record)", real["antigravity"].get("enabled") is _paths.antigravity_on)
            verdict("codex runs only with the codex CLI (enabled = _paths.codex_on)", real["codex"].get("enabled") is _paths.codex_on)
            tool0 = _paths.tool
            try:
                _paths.tool = lambda n: None
                off = _paths.codex_on()
                _paths.tool = lambda n: "x"
                on = _paths.codex_on()
            finally:
                _paths.tool = tool0
            verdict("codex_on: no codex CLI -> False, found -> True", off is False and on is True)
            # window-reset end: a fake "claude" sampler appends one reading per account; R = the provider reset when the overrides were set, R2 = the next window's (an early reset happened)
            R, R2 = now + 3 * 86400, now + 7 * 86400
            accts, wlog, ws = os.path.join(d, "accounts.json"), os.path.join(d, "wlog.jsonl"), os.path.join(d, "st-window")
            stored = {"burn": {"policy": "burn", "policy_until": R, "policy_end": "7d_reset", "plan": "max5x"},
                      "early": {"reset_at": now + 3600},  # set before any reading: no reset_ref
                      "perm": {"policy": "burn"}}
            _paths.write_json(accts, {"accounts": stored, "dirs": ["x"]})
            rows = os.path.join(d, "rows.json")
            fake = [sys.executable, "-c", "import sys,json;open(sys.argv[1],'a').write(''.join(json.dumps(r)+'\\n' for r in json.load(open(sys.argv[2]))))"]
            fakes = PLATFORMS
            PLATFORMS = {"claude": dict(cadence_s=60, timeout_s=20, basis="t", argv=lambda lg: fake + [lg, rows])}
            def pass_with(resets, t, used=1):
                with open(rows, "w") as f:
                    json.dump([{"t": t, "acct": a, "used7": used, "reset": r} for a, r in resets.items()], f)
                msgs = []
                return sample(["claude"], wlog, ws, write=True, now=t, out=msgs.append, accounts=accts), msgs, _paths.read_json(accts)
            rc, msgs, got = pass_with({"burn": R + q.RESET_JITTER_S, "early": R, "perm": R}, now)  # same window (jitter): only the missing reset_ref is filled
            verdict("window end: same window keeps the override, fills a missing reset_ref", rc == 0 and got["accounts"] == {**stored, "early": {"reset_at": now + 3600, "reset_ref": R}} and got["dirs"] == ["x"])
            rc, msgs, got = pass_with({"burn": R2, "early": R2, "perm": R2}, now + 120)
            verdict("window end: a reset ends the 7d_reset override and the reset-at, keeps the rest", rc == 0 and got["accounts"] == {"burn": {"plan": "max5x"}, "perm": {"policy": "burn"}} and any("7d window reset" in m for m in msgs))
            verdict("window end: lock released", not os.path.exists(accts + ".lock"))
            before = open(accts, encoding="utf-8").read()
            rc, msgs, got = pass_with({"burn": R2 + 7 * 86400}, now + 240)  # nothing window-bound left
            verdict("window end: nothing window-bound -> file untouched", rc == 0 and open(accts, encoding="utf-8").read() == before)
            # stop's even end: 4 of 7 d elapsed = even share 57.1 %; used7 90 is ahead (kept), used7 40 is behind (dropped with its policy_until / policy_end)
            stop = {"policy": "stop", "policy_until": R, "policy_end": "even"}
            _paths.write_json(accts, {"accounts": {"stopper": dict(stop)}, "dirs": ["x"]})
            rc, msgs, got = pass_with({"stopper": R}, now + 360, used=90)
            verdict("stop even end: ahead +33 keeps the stop", rc == 0 and got["accounts"] == {"stopper": stop})
            rc, msgs, got = pass_with({"stopper": R}, now + 480, used=40)
            verdict("stop even end: ahead -17 drops it, and the empty entry with it", rc == 0 and "stopper" not in got["accounts"])
            PLATFORMS = fakes
            r = subprocess.run([sys.executable, os.path.abspath(__file__), "--platform", "nosuch"], capture_output=True, text=True)
            verdict("unknown platform refused (rc 2)", r.returncode == 2 and "unknown platform nosuch" in r.stderr)
            dead = subprocess.Popen([sys.executable, "-c", "pass"]); dead.wait()
            with open(lock, "w") as f:
                json.dump({"pid": dead.pid, "t": int(time.time())}, f)
            verdict("lock stale (dead pid): taken over", take_lock(lock, time.time())[0] is True)
            with open(lock, "w") as f:
                json.dump({"pid": os.getpid(), "t": int(time.time()) - LOCK_STALE_S - 1}, f)
            verdict("lock stale (too old, pid alive): taken over", take_lock(lock, time.time())[0] is True)
            os.remove(lock)
            # overrun trace: a run killed at the task limit leaves its lock; the next run records it and still samples
            ks, T = os.path.join(d, "st-killed"), time.time() + 240  # +240 s: okp due again
            os.makedirs(ks)
            with open(os.path.join(ks, "lock"), "w") as f:
                json.dump({"pid": dead.pid, "t": int(T) - 185, "due": ["okp"]}, f)
            n0, msgs = os.path.getsize(log2), []
            rc = sample(["okp"], log2, ks, write=True, now=int(T), out=msgs.append)
            try:
                with open(os.path.join(ks, OVERRUNS)) as f:
                    trace = [json.loads(x) for x in f]
            except OSError:
                trace = []
            verdict("overrun: killed run's lock -> one overruns.jsonl row with its pid and due", [(r["pid"], r["due"]) for r in trace] == [(dead.pid, ["okp"])])
            verdict("overrun: message printed, this run still samples", rc == 0 and os.path.getsize(log2) > n0 and any("previous run did not finish" in m and "185 s ago" in m for m in msgs))
            for i in range(OVERRUN_KEEP + 5):
                record_overrun(ks, {"pid": i}, time.time())
            with open(os.path.join(ks, OVERRUNS)) as f:
                rows = f.read().splitlines()
            verdict("overrun: log trimmed to the newest OVERRUN_KEEP rows", len(rows) == OVERRUN_KEEP and json.loads(rows[-1])["pid"] == OVERRUN_KEEP + 4)
            # orphan: child exit returns at once though a grandchild keeps stdio; hang: returns at the timeout and kills the grandchild too
            t0, msgs = time.monotonic(), []
            rc = sample(["orphan"], log2, os.path.join(d, "st-orphan"), write=True, out=msgs.append)
            verdict("orphan grandchild on stdio: child exit returns at once", rc == 0 and time.monotonic() - t0 < 10)
            t0, msgs, hs = time.monotonic(), [], os.path.join(d, "st-hang")
            rc = sample(["hang"], log2, hs, write=True, out=msgs.append)
            verdict("timeout with grandchild attached: returns at the timeout", rc == 1 and time.monotonic() - t0 < 30)
            verdict("timeout: last stderr line kept", any("hang: rc 1 (timeout after 8 s: waiting)" in m for m in msgs))
            verdict("timeout: lock released", not os.path.exists(os.path.join(hs, "lock")))
            pids = []
            for g in (gp_orphan, gp_hang):
                with open(g) as f:
                    pids.append(int(f.read()))
            gone = False
            for _ in range(50):  # taskkill returns before the process is reaped: poll up to 5 s
                if not pid_alive(pids[1]):
                    gone = True
                    break
                time.sleep(0.1)
            verdict("timeout: grandchild killed with the tree", gone)
            for pid in pids:  # cleanup: orphan still sleeping
                try:
                    os.kill(pid, signal.SIGTERM)  # Windows: TerminateProcess
                except OSError:
                    pass
        finally:
            PLATFORMS = real
            spawn_fit = real_spawn
    print("selftest:", "FAIL " + ", ".join(fails) if fails else "PASS")
    return 1 if fails else 0


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--write", action="store_true", help="run the due samplers (default: print what is due, run nothing)")
    ap.add_argument("--platform", action="append", help=f"only this platform (repeatable); one of: {', '.join(PLATFORMS)}")
    ap.add_argument("--log", help="usage log the samplers append to and due is read from (default: <state>/usage-log.jsonl); tests point it at a copy")
    ap.add_argument("--state-dir", default=STATE_DIR, help="lock + attempt state directory (default: <state>/cache/quota-sample); tests use their own")
    ap.add_argument("--selftest", action="store_true", help="synthetic checks (temp files, fake samplers only)")
    ap.add_argument("--fit-job", action="store_true", help="internal: the detached fit child start_fit spawns (quota_fit --write-fits, timeout, fit.lock); --state-dir applies")
    a = ap.parse_args()
    if a.selftest:
        sys.exit(selftest())
    if a.fit_job:
        sys.exit(fit_job(a.state_dir))
    names = a.platform or list(PLATFORMS)
    unknown = [p for p in names if p not in PLATFORMS]
    if unknown:
        ap.error(f"unknown platform {', '.join(unknown)}; known: {', '.join(PLATFORMS)}")
    sys.exit(sample(names, a.log, a.state_dir, a.write))


if __name__ == "__main__":
    main()
