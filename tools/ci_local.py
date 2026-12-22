#!/usr/bin/env python
"""Runs this repo's whole CI locally in one foreground command and prints only verdict lines.

Steps run in parallel (-j, default cpu count); per-step wall times -> <run dir>/times.txt, total in the verdict line.

Steps come from `.github/workflows/ci.yml`. Each runs from the repo root through bash (Git Bash on Windows), with the workflow and job env. The local interpreter and OS stand in for each matrix. Validate uses the installed Claude CLI and is skipped if it is missing.
The Node jobs share one dependency install that runs before their commands, including under --only. If npm is absent, use bunx npm@11 when available. Every run first runs this file's selftest (parser + runner, temp dirs only), stopping on failure.
A step past STEP_TIMEOUT_S is killed with its process tree: its FAIL line ends `(timeout after N s)`. Steps run with PYTHONUNBUFFERED, so a log shows how far a killed step got.
Each step's combined output goes to `.tmp/<task>/ci/<run>/<nn>.log` (<run> = `<yyyymmdd-hhmmss>-<random>`, fresh per run; numbers = position among all steps, stable under --only). Earlier run dirs are deleted first, best-effort: one an orphaned process still holds open stays and gets a `kept: <dir> (in use)` line.
stdout: one `FAIL <nn> <cmd head> -> <log>` per failing step, then notes, then `ci: <pass>/<total> pass`; exit 1 on any failure.
The YAML subset ci.yml uses is parsed by hand (stdlib only): a `run:` that is a block scalar, empty, unclosed-quoted or holds `${{ }}` is an error (exit 2), never a silent skip.
Reads: .github/workflows/ci.yml
Writes: <repo>/.tmp/<task>/ci/<run>/*.log + times.txt; adds /.tmp/ to the git exclude when missing
Default: mutating
"""
import argparse, contextlib, io, os, re, shutil, subprocess, sys, tempfile, time
from concurrent.futures import ThreadPoolExecutor

ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
WORKFLOW = os.path.join(ROOT, ".github", "workflows", "ci.yml")
NODE_JOBS = ("typecheck", "node-test", "built-tree")
JOBS = ("test", "test-linux", "version", *NODE_JOBS)
OPTIONAL_JOB = "validate"
sys.path.insert(0, os.path.join(ROOT, "plugins", "agent-pm-kit", "skills", "delegation-orchestrator", "scripts"))
from _paths import TEST_LOAD_FACTOR, kill_tree  # noqa: E402

STEP_ALONE_S = 132  # slowest step with `-j 1` (2026-12-08, Windows 11, 20 cpus): project-docs selftest.py, 131.6 s
STEP_TIMEOUT_S = STEP_ALONE_S * TEST_LOAD_FACTOR  # ends a hang; no performance gate
SETUP_PREFIX = "npm install -g"  # validate's installer step: skipped, claude is already on PATH
NODE_SETUP = "npm ci --ignore-scripts"


class CiError(Exception):
    pass


def strip_comment(line):
    """Cut ` #...` outside quotes; a whole-line comment -> ''."""
    if line.lstrip().startswith("#"):
        return ""
    q = None
    for i, c in enumerate(line):
        if q:
            if c == q:
                q = None
        elif c in "'\"":
            q = c
        elif c == "#" and i > 0 and line[i - 1] in " \t":
            return line[:i].rstrip()
    return line.rstrip()


def scalar(v, where):
    v = v.strip()
    if v[:1] in "'\"":
        if len(v) < 2 or v[-1] != v[0]:
            raise CiError(f"{where}: unclosed quote in {v!r}")
        v = v[1:-1]
    if "${{" in v:
        raise CiError(f"{where}: expression `${{{{ }}}}` cannot run locally: {v!r}")
    return v


def kv(content, where):
    m = re.match(r"([A-Za-z_][\w-]*):(?:\s+(.*))?$", content)
    if not m:
        raise CiError(f"{where}: not `key: value`: {content!r}")
    return m.group(1), (m.group(2) or "")


def parse(text):
    """-> (workflow env, {job: {"env": {}, "steps": [{"run"?: cmd, ...}]}}), job order kept."""
    lines = []
    for n, raw in enumerate(text.splitlines(), 1):
        s = strip_comment(raw.replace("\t", "    "))
        if s.strip():
            lines.append((n, len(s) - len(s.lstrip()), s.strip()))
    env, jobs = {}, {}
    top = job = sub = None
    step_indent = None
    for n, ind, c in lines:
        where = f"ci.yml:{n}"
        if ind == 0:
            top, job, sub = kv(c, where)[0], None, None
        elif top == "env":
            k, v = kv(c, where)
            env[k] = scalar(v, where)
        elif top == "jobs":
            if ind == 2:
                job = kv(c, where)[0]
                jobs[job] = {"env": {}, "steps": []}
                sub = None
            elif ind == 4:
                sub = kv(c, where)[0]
                step_indent = None
            elif sub == "env":
                k, v = kv(c, where)
                jobs[job]["env"][k] = scalar(v, where)
            elif sub == "steps":
                if step_indent is None:
                    step_indent = ind
                if ind == step_indent:
                    if not c.startswith("- "):
                        raise CiError(f"{where}: step list item expected: {c!r}")
                    k, v = kv(c[2:].strip(), where)
                    jobs[job]["steps"].append({k: v})
                elif ind == step_indent + 2:
                    k, v = kv(c, where)
                    jobs[job]["steps"][-1][k] = v
                # deeper = `with:` children, not run commands
    for j in jobs.values():
        for st in j["steps"]:
            if "run" in st:
                v = st["run"].strip()
                if not v or v[0] in "|>":
                    raise CiError(f"run is a block scalar or empty ({v!r}): not supported, put the command on one line")
                st["run"] = scalar(v, "run")
    return env, jobs


def bash_exe():
    if sys.platform == "win32":  # PATH `bash` may be WSL's System32\bash.exe
        git = shutil.which("git")
        if git:
            p = os.path.join(os.path.dirname(os.path.dirname(git)), "bin", "bash.exe")
            if os.path.isfile(p):
                return p
    return shutil.which("bash")


def plan(text, have_claude):
    """-> (steps [(nn, job, cmd, env)], notes). Raises CiError on unreadable input."""
    env, jobs = parse(text)
    steps, notes = [], []
    node_setup = False
    for name in JOBS:
        if name not in jobs:
            raise CiError(f"job `{name}` not found in ci.yml")
    for name, j in jobs.items():
        if name == OPTIONAL_JOB and not have_claude:
            notes.append("skipped: validate (no claude)")
            continue
        if name not in JOBS and name != OPTIONAL_JOB:
            raise CiError(f"job `{name}` is neither run nor deliberately skipped by ci_local.py")
        for st in j["steps"]:
            cmd = st.get("run")
            if cmd is None or (name == OPTIONAL_JOB and cmd.startswith(SETUP_PREFIX)):
                continue
            if cmd == NODE_SETUP:
                if node_setup:
                    continue
                node_setup = True
            steps.append((name, cmd, {**env, **j["env"]}))
    return [(i, *s) for i, s in enumerate(steps, 1)], notes


def ensure_exclude(root):
    r = subprocess.run(["git", "rev-parse", "--git-common-dir"], cwd=root, capture_output=True, text=True)
    if r.returncode:
        return
    d = os.path.join(root, r.stdout.strip())
    p = os.path.join(d, "info", "exclude")
    old = open(p, encoding="utf-8").read() if os.path.isfile(p) else ""
    if "/.tmp/" not in old.split():
        os.makedirs(os.path.dirname(p), exist_ok=True)
        with open(p, "a", encoding="utf-8") as f:
            f.write(("" if old.endswith("\n") or not old else "\n") + "/.tmp/\n")


def prune_runs(base, root):
    """Delete earlier run dirs under base, best-effort -> notes `kept: <dir> (in use)` for each one still held open.
    An orphan of an earlier run (a step's backgrounded grandchild, or a run ended by Ctrl-C) may hold a log open; Windows then refuses the delete. Never fatal: this run writes a fresh dir."""
    kept = []
    for name in sorted(os.listdir(base)):
        p = os.path.join(base, name)
        try:
            if os.path.isdir(p):
                shutil.rmtree(p)
            else:
                os.remove(p)
        except OSError:
            kept.append(f"kept: {os.path.relpath(p, root)} (in use)")
    return kept


def run_steps(steps, notes, root, task, only=None, jobs=1, timeout=STEP_TIMEOUT_S):
    """Run the plan; print verdict lines; -> exit code. rc None = the step ran past `timeout` seconds."""
    bash = bash_exe()
    if not bash:
        print("ci: no bash found (Git Bash on Windows)")
        return 2
    base = os.path.join(root, ".tmp", task, "ci")
    os.makedirs(base, exist_ok=True)
    notes = [*notes, *prune_runs(base, root)]
    logdir = tempfile.mkdtemp(prefix=time.strftime("%Y%m%d-%H%M%S-"), dir=base)  # unique even beside a kept dir of the same second
    chosen = [st for st in steps if not only or only in st[2]]
    install = next((st for st in steps if st[2] == NODE_SETUP), None)
    if install not in chosen and not any(st[1] in NODE_JOBS for st in chosen):
        install = None
    npm_prefix = "bunx npm@11 " if not shutil.which("npm") and shutil.which("bunx") else "npm "

    def one(st):
        nn, _job, cmd, env = st
        log = os.path.join(logdir, f"{nn:02d}.log")
        t0 = time.monotonic()
        if cmd.startswith("npm "):
            cmd = npm_prefix + cmd.removeprefix("npm ")
        with open(log, "wb") as f:
            p = subprocess.Popen([bash, "-c", cmd], cwd=root, env={**os.environ, "PYTHONUNBUFFERED": "1", **env}, stdin=subprocess.DEVNULL,
                                 stdout=f, stderr=subprocess.STDOUT, start_new_session=os.name != "nt")
            try:
                rc = p.wait(timeout=timeout)
            except subprocess.TimeoutExpired:
                kill_tree(p)
                rc = None
        if rc is None:
            with open(log, "a", encoding="utf-8") as f:
                f.write(f"\nci: timeout after {timeout:g} s, killed: {cmd}\n")
        return rc, time.monotonic() - t0

    t_all = time.monotonic()
    res = []
    if install:
        res.append(one(install))
        chosen = [st for st in chosen if st != install]
        if res[0][0] != 0 and any(st[1] in NODE_JOBS for st in chosen):
            notes = [*notes, "skipped: Node jobs (npm ci failed)"]
            chosen = [st for st in chosen if st[1] not in NODE_JOBS]
    with ThreadPoolExecutor(max_workers=max(1, jobs)) as ex:
        res.extend(ex.map(one, chosen))
    if install:
        chosen.insert(0, install)
    wall = time.monotonic() - t_all
    with open(os.path.join(logdir, "times.txt"), "w", encoding="utf-8") as f:
        for st, (rc, dt) in zip(chosen, res):
            f.write(f"{st[0]:02d} {dt:7.1f}s rc={'timeout' if rc is None else rc} {st[2][:100]}\n")
    ok = 0
    for st, (rc, _) in zip(chosen, res):
        if rc != 0:
            why = f" (timeout after {timeout:g} s)" if rc is None else ""
            print(f"FAIL {st[0]:02d} {st[2][:70]} -> {os.path.relpath(os.path.join(logdir, f'{st[0]:02d}.log'), root)}{why}")
        else:
            ok += 1
    for n in notes:
        print(n)
    print(f"ci: {ok}/{len(chosen)} pass in {fmt_dur(wall)}")
    return 0 if ok == len(chosen) else 1


def fmt_dur(sec):
    m, s = divmod(int(round(sec)), 60)
    return f"{m}m{s:02d}s" if m else f"{s}s"


FIXTURE = """\
name: fx
on:
  push:
env:
  GREETING: "hi there"  # trailing comment
jobs:
  test:
    strategy:
      matrix:
        os: [a, b]
    steps:
      - uses: actions/checkout@v4
        with:
          node-version: 22
      # whole-line comment
      - run: echo "$GREETING # not a comment" && test "$GREETING" = "hi there"  # comment
      - name: named
        run: echo 'x # y'
  test-linux:
    env:
      JOBVAR: j
    steps:
      - run: test "$JOBVAR" = j
      - run: exit 3
  version:
    steps:
      - run: true
  typecheck:
    steps: []
  node-test:
    steps: []
  built-tree:
    steps: []
  validate:
    steps:
      - run: npm install -g thing
      - run: claude --version
"""


def selftest():
    env, jobs = parse(FIXTURE)
    assert env == {"GREETING": "hi there"}, env
    assert [len(jobs[j]["steps"]) for j in ("test", "test-linux", "version", "validate")] == [3, 2, 1, 2], jobs
    assert jobs["test"]["steps"][1]["run"] == 'echo "$GREETING # not a comment" && test "$GREETING" = "hi there"'
    assert jobs["test"]["steps"][2]["run"] == "echo 'x # y'"
    steps, notes = plan(FIXTURE, have_claude=False)  # validate skipped whole, with one note
    assert len(steps) == 5 and notes == ["skipped: validate (no claude)"], (steps, notes)
    steps, notes = plan(FIXTURE, have_claude=True)  # validate: its npm installer dropped, its claude step kept
    assert len(steps) == 6 and steps[-1][2] == "claude --version" and steps[-2][2] == "true" and not notes, steps
    assert not any(st[2].startswith("npm") for st in steps), steps
    for bad, why in (("jobs:\n  test:\n    steps:\n      - run: |\n          x\n", "block scalar"),
                     ("jobs:\n  test:\n    steps:\n      - run: echo ${{ matrix.os }}\n", "expression"),
                     ("jobs:\n  test:\n    steps:\n      - run: 'echo\n", "unclosed quote"),
                     ("jobs:\n  test:\n    steps:\n      - bogus line\n", "not key: value"),
                     ("jobs:\n  test-linux:\n    steps: []\n  version:\n    steps: []\n", "missing job test"),
                     (FIXTURE + "  other:\n    steps: []\n", "unknown job")):
        try:
            plan(bad, have_claude=True)
        except CiError:
            continue
        raise AssertionError(f"no CiError for {why}")
    def runs(t):
        base = os.path.join(t, ".tmp", "st", "ci")
        return [os.path.join(base, d) for d in sorted(os.listdir(base))]

    with tempfile.TemporaryDirectory() as t:
        steps, notes = plan(FIXTURE, have_claude=False)
        with contextlib.redirect_stdout(io.StringIO()) as out:
            rc = run_steps(steps, notes, t, "st", jobs=3)
        assert rc == 1 and "FAIL 04 exit 3" in out.getvalue() and "ci: 4/5 pass in" in out.getvalue(), out.getvalue()  # step 4 (`exit 3`) fails, the rest pass
        (run1,) = runs(t)
        assert f"-> {os.path.relpath(os.path.join(run1, '04.log'), t)}" in out.getvalue(), out.getvalue()
        logs = sorted(x for x in os.listdir(run1) if x.endswith(".log"))
        assert logs == ["01.log", "02.log", "03.log", "04.log", "05.log"], logs
        assert "hi there" in open(os.path.join(run1, "01.log")).read()
        with contextlib.redirect_stdout(io.StringIO()):
            rc = run_steps(steps, notes, t, "st", only="JOBVAR")
        assert rc == 0  # filter keeps numbering, only matching steps run
        (run2,) = runs(t)  # the earlier run dir is pruned
        assert run2 != run1 and sorted(os.listdir(run2)) == ["03.log", "times.txt"]
        # an orphan of the earlier run still holds its log open: the next run must neither fail nor reuse that dir
        holder = subprocess.Popen([sys.executable, "-c", "import sys, time; f = open(sys.argv[1]); print('open', flush=True); time.sleep(60)", os.path.join(run2, "03.log")],
                                  stdout=subprocess.PIPE, text=True)
        try:
            assert holder.stdout.readline().strip() == "open"
            with contextlib.redirect_stdout(io.StringIO()) as out:
                rc = run_steps(steps, notes, t, "st", only="JOBVAR")
            assert rc == 0, out.getvalue()
            left = runs(t)
            assert run2 not in left or f"kept: {os.path.relpath(run2, t)} (in use)" in out.getvalue(), (left, out.getvalue())  # Windows keeps it; POSIX deletes an open file
            (run3,) = [d for d in left if d != run2]
            assert sorted(os.listdir(run3)) == ["03.log", "times.txt"], run3
        finally:
            holder.kill()
            holder.wait()
            holder.stdout.close()
    with tempfile.TemporaryDirectory() as t:  # a hung step: bash -> python that never ends, beating into a file
        with open(os.path.join(t, "beat.py"), "w", encoding="utf-8") as f:
            f.write("import time\nwhile True:\n    open('beat', 'a').write('x')\n    time.sleep(0.1)\n")
        bound = 10  # long enough for bash + python to start on a loaded host
        with contextlib.redirect_stdout(io.StringIO()) as out:
            rc = run_steps([(1, "test", '"$PY" beat.py; true', {"PY": sys.executable})], [], t, "st", timeout=bound)
        assert rc == 1 and f"(timeout after {bound} s)" in out.getvalue(), out.getvalue()
        beat = os.path.join(t, "beat")
        size = os.path.getsize(beat)
        time.sleep(1)
        assert size and os.path.getsize(beat) == size, "the hung step's grandchild outlived the timeout"
        assert "killed: " in open(os.path.join(runs(t)[0], "01.log"), encoding="utf-8").read()
    live, _ = plan(open(WORKFLOW, encoding="utf-8").read(), have_claude=False)
    assert sum(cmd == NODE_SETUP for _, _, cmd, _ in live) == 1, "Node jobs should share one dependency install"
    source_jobs = [job for _, job, cmd, _ in live if cmd == "node tools/test_plugin.mjs" or cmd.startswith("node --test ")]
    assert source_jobs == ["node-test"], "the source Node suite should run once"
    print("selftest: ok")
    return 0


def main():
    ap = argparse.ArgumentParser(description="Run the repo's CI steps (from .github/workflows/ci.yml) locally; verdict lines only.")
    ap.add_argument("--task", default="ci", help="scratch name: logs go to .tmp/<task>/ci/<run>/ (default ci)")
    ap.add_argument("--only", metavar="SUBSTR", help="run only steps whose command contains SUBSTR")
    ap.add_argument("-j", "--jobs", type=int, default=os.cpu_count() or 1, help="steps run in parallel (default cpu count: measured 2026-12-08, 20 cpus, whole CI: -j 5 11m33s, -j 10 8m36s, -j 20 7m21s; throughput-bound, more workers still won); per-step times go to <logdir>/times.txt")
    ap.add_argument("--list", action="store_true", help="print the steps (`<nn> <cmd>`) and exit")
    ap.add_argument("--selftest", action="store_true", help="parser + runner on a fixture workflow, temp dir only; a plain run does this first and stops on failure")
    a = ap.parse_args()
    selftest()  # every run, first: raises on failure, so a broken parser or runner never reports a green local CI
    if a.selftest:
        return 0
    try:
        steps, notes = plan(open(WORKFLOW, encoding="utf-8").read(), shutil.which("claude") is not None)
    except CiError as e:
        print(f"ci: unreadable workflow: {e}")
        return 2
    if a.list:
        for nn, job, cmd, _ in steps:
            print(f"{nn:02d} [{job}] {cmd}")
        for n in notes:
            print(n)
        return 0
    ensure_exclude(ROOT)
    return run_steps(steps, notes, ROOT, a.task, a.only, a.jobs)


if __name__ == "__main__":
    sys.exit(main())
