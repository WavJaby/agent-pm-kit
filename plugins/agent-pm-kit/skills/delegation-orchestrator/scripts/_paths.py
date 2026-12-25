"""Paths and host programs of the Python tools. NAME, STATE and codex_homes exist a second time in lib/paths.ts; tests/test_parity.py holds them equal.

Default: read-only (library; no CLI)
"""
import contextlib, functools, glob, json, os, re, shutil, signal, subprocess, sys, tempfile, time


def utf8_stdio():
    """stdout/stderr -> UTF-8, unencodable -> '?'. Windows pipes default to the ANSI code page (cp1252 / cp950), which cannot encode the tools' arrows, dots and dashes or the user's text."""
    for s in (sys.stdout, sys.stderr):
        if hasattr(s, "reconfigure"):  # a replaced stream (StringIO in a selftest) has none
            s.reconfigure(encoding="utf-8", errors="replace")


utf8_stdio()  # at import: every tool's entry imports this module (directly or via quota_lib), so none can print before it ran

NAME = "agent-pm-kit"
HOME = os.path.expanduser("~")


def state_root():
    """-> <home>/.agent-pm-kit at call time: tools/schedule.py and tools/setup.py import this; STATE is the import-time copy."""
    return os.path.join(os.path.expanduser("~"), "." + NAME)


def personal_index():
    """-> <state>/personal/index/INDEX.md at call time: the personal store's generated index (lib/personal-tool.ts writes it, setup.py codex_override reads it)."""
    return os.path.join(state_root(), "personal", "index", "INDEX.md")


def dir_key(root):
    """One dir name per project: every char but [A-Za-z0-9] of the absolute root -> "-" (Claude Code's <config>/projects/ naming; = lib/paths.ts projectKey). Very long paths get a hash suffix upstream: not handled."""
    return re.sub(r"[^A-Za-z0-9]", "-", os.path.abspath(root))


def state_notes_dir(state=None):
    """-> <state>/state-notes: worker state notes, outside every checkout so none reaches git."""
    return os.path.join(state or state_root(), "state-notes")


def state_note_path(root, task, state=None):
    """-> <state>/state-notes/<dir_key(root)>/<task>.md, the one place the note's path is built. root = the project root (linked worktree = its main checkout). ValueError: task is no file name."""
    if task in ("", ".", "..") or re.search(r'[\s\\/<>:"|?*]', task):
        raise ValueError(f"task {task!r}: want one token usable as a file name")
    return os.path.join(state_notes_dir(state), dir_key(root), f"{task}.md")


def codex_homes():
    """-> Codex homes of this OS user: CODEX_HOME, ~/.codex, each ~/.codex-* dir holding config.toml or auth.json; existing dirs only, deduplicated."""
    home = os.path.expanduser("~")
    cands = [os.environ.get("CODEX_HOME") or "", os.path.join(home, ".codex")]
    cands += sorted(d for d in glob.glob(os.path.join(glob.escape(home), ".codex-*")) if any(os.path.isfile(os.path.join(d, f)) for f in ("config.toml", "auth.json")))
    out, seen = [], set()
    for d in cands:
        key = os.path.normcase(os.path.realpath(d))
        if d and os.path.isdir(d) and key not in seen:
            seen.add(key)
            out.append(d)
    return out


def t3_caches_dir():
    """-> ~/.t3/caches at call time: T3's provider model lists (<providerInstanceId>.json), refreshed by T3 itself; tests point HOME at a temp dir."""
    return os.path.join(os.path.expanduser("~"), ".t3", "caches")


STATE = state_root()  # per OS user, shared by every config dir
LOG = os.path.join(STATE, "usage-log.jsonl")
SESSION_ACCT = os.path.join(STATE, "session-acct.jsonl")
ACCOUNTS = os.path.join(STATE, "accounts.json")  # {"accounts": {acct: {plan, policy, policy_until, policy_end, t3_provider, cfg}}, "dirs": [abs dir]}
REMOTE = os.path.join(STATE, "quota-remote")
CACHE = os.path.join(STATE, "cache")
TOOLS = os.path.join(STATE, "tools.json")  # {"claude", "node", "uv": abs path}, stored by tools/schedule.mjs install: launchd / systemd start with a minimal PATH
OPTIONS = os.path.join(STATE, "options.json")  # {"reply_language"}: written by setup (tools/setup.py language); the one source of every hook and tool
BCP47 = re.compile(r"^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{1,8})*$")  # = lib/options.ts BCP47; tests/test_parity.py holds them equal
PLUGIN_ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.realpath(__file__)), "..", "..", ".."))  # realpath: link-independent, see route.py


def read_json(path):
    """-> the file's object; {} when missing, unreadable or not an object."""
    try:
        with open(path, encoding="utf-8-sig") as f:
            v = json.load(f)
    except (OSError, ValueError):
        return {}
    return v if isinstance(v, dict) else {}


def write_json(path, obj):
    """Temp + replace: a hook or the sampler reading mid-write sees the old or the new file, never half."""
    os.makedirs(os.path.dirname(path), exist_ok=True)
    fd, tmp = tempfile.mkstemp(prefix=os.path.basename(path) + ".", suffix=".tmp", dir=os.path.dirname(path))
    with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as f:
        json.dump(obj, f, indent=2, ensure_ascii=False)
        f.write("\n")
    replace(tmp, path)


def replace(tmp, path, *, drop_tmp=True):
    """os.replace(tmp, path), the one atomic-replace of every Python writer. Windows refuses to replace a file another process holds open (access denied 5 / sharing violation 32),
    and hooks read these files without a lock: measured 2026-12-08, 26 of 2000 writes failed against a node reader polling every 20 ms. A read lasts ms -> retry; LOCK_WAIT_S ends a real denial.
    Then raises; tmp is removed unless drop_tmp=False (a rename of a live file, not a temp). Other errors raise at once."""
    end = time.monotonic() + LOCK_WAIT_S
    while True:
        try:
            return os.replace(tmp, path)
        except PermissionError as e:
            if getattr(e, "winerror", None) not in (5, 32) or time.monotonic() >= end:
                if drop_tmp:
                    with contextlib.suppress(OSError):
                        os.unlink(tmp)
                raise
        time.sleep(LOCK_POLL_S)


LOCK_WAIT_S = 10  # a holder does one read + one write (ms); 10 s rides out a stalled disk, then the caller fails loudly instead of overwriting
LOCK_STALE_S = 60  # a lock file this old outlived any update (ms): its holder died mid-update -> taken over. Two takers of one stale lock can both win: accepted, only after a crash


LOCK_MODE = 0o600  # = lib/lockfile.ts LOCK_MODE; test_parity holds them equal
LOCK_POLL_S = 0.05  # = LOCK_POLL_MS


@contextlib.contextmanager
def locked(path, *, lock=None, wait=LOCK_WAIT_S):
    """Exclusive read-modify-write of path between processes (tools/config.py and the sampler on accounts.json, every ledger writer via _project.ledger_lock): holds `lock` (default <path>.lock), created exclusively, removed on exit. TimeoutError after `wait` s. The node half is lib/lockfile.ts."""
    lock, end = lock or path + ".lock", time.monotonic() + wait
    os.makedirs(os.path.dirname(path), exist_ok=True)
    while True:
        try:
            os.close(os.open(lock, os.O_CREAT | os.O_EXCL | os.O_WRONLY, LOCK_MODE))
            break
        except PermissionError:
            # Windows: a lock another process just removed is delete-pending until its last handle closes; exclusive create then fails EACCES (os.open sets no winerror), not exists.
            # Measured 2026-12-08: 4 of 8 processes x 300 takes failed. = held -> poll; past `wait` a real denial raises as itself.
            if os.name != "nt" or time.monotonic() > end:
                raise
            time.sleep(LOCK_POLL_S)
        except FileExistsError:
            try:
                if time.time() - os.path.getmtime(lock) > LOCK_STALE_S:
                    os.remove(lock)
                    continue
            except FileNotFoundError:
                continue  # released meanwhile
            if time.monotonic() > end:
                raise TimeoutError(f"{lock} held for over {wait} s; remove it if no tool or hook that takes it runs")
            time.sleep(LOCK_POLL_S)
    try:
        yield
    finally:
        os.remove(lock)


def reply_language():
    """-> options.json reply_language as a BCP-47 tag; "" when unset, missing or malformed. Default of every tool's --lang."""
    v = read_json(os.path.join(state_root(), "options.json")).get("reply_language")
    return v.strip() if isinstance(v, str) and BCP47.match(v.strip()) else ""


def tool(name):
    """-> absolute path of a host program: the stored one while it exists, else PATH; None when neither has it."""
    stored = read_json(TOOLS).get(name)
    return stored if isinstance(stored, str) and os.path.isfile(stored) else shutil.which(name)


def agy_installed():
    """-> where Antigravity's installer puts agy (antigravity.google/docs/getting-started, CLI tab): Windows %LOCALAPPDATA%\\agy\\bin, else ~/.local/bin."""
    if os.name == "nt":
        return os.path.join(os.environ.get("LOCALAPPDATA") or os.path.join(os.path.expanduser("~"), "AppData", "Local"), "agy", "bin", "agy.exe")
    return os.path.join(os.path.expanduser("~"), ".local", "bin", "agy")


def agy_path():
    """-> the Antigravity CLI: tools.json / PATH (tool), else the installer's directory (often off PATH); None when absent."""
    p = tool("agy")
    return p if p else (agy_installed() if os.path.isfile(agy_installed()) else None)


def antigravity_on():
    """True only when setup recorded the user's yes to the Antigravity sampler (setup.json "antigravity": true)."""
    return read_json(os.path.join(state_root(), "setup.json")).get("antigravity") is True


def codex_on():
    """True when the codex CLI is found (tools.json or PATH): the codex sampler runs only then, so a Claude-only host gets no rc 1 every 5 min."""
    return tool("codex") is not None


CREATE_NO_WINDOW = 0x08000000  # Windows: a node child of a console-less sampler would open a window


# Time bounds of the repo's test runners (tests/harness.mjs loadedMs, tools/ci_local.ts) = slowest time measured alone x this.
# Loaded / alone measured 2026-12-08 (20 cpus; load = other builds at --jobs 20): a whole test suite run serially 5.6x, one test of it 10.8x (185 s / 17 s).
# 15 = that worst ratio with headroom: a false timeout costs a CI rerun, a late one only minutes.
TEST_LOAD_FACTOR = 15


def kill_tree(p):
    """Kills p and its live descendants; a parent-pid walk on both OS, so an orphan whose parent is gone is out of reach. Windows: taskkill /T.
    POSIX: p's group (start_new_session) + the group of every descendant: a child that is itself a run_no_pipes caller starts its own children in new groups."""
    try:
        if os.name == "nt":
            subprocess.run(["taskkill", "/T", "/F", "/PID", str(p.pid)], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                           creationflags=CREATE_NO_WINDOW, timeout=20)
        else:
            for group in _groups(p.pid):  # listed before the first kill: a dead parent's children are re-parented
                with contextlib.suppress(ProcessLookupError):
                    os.killpg(group, signal.SIGKILL)
    except (OSError, subprocess.TimeoutExpired):
        pass  # already gone, or taskkill failed: p.kill() below still ends the direct child
    p.kill()  # no-op once exited
    p.wait()


def _groups(root):
    """POSIX -> process groups of root and its descendants, never the caller's own."""
    rows = subprocess.run(["ps", "-A", "-o", "pid=", "-o", "ppid=", "-o", "pgid="], capture_output=True, text=True, timeout=20).stdout.split()
    table = [tuple(map(int, rows[i:i + 3])) for i in range(0, len(rows) - 2, 3)]
    family = {root}
    while True:
        more = {pid for pid, ppid, _ in table if ppid in family} - family
        if not more:
            return ({root} | {group for pid, _, group in table if pid in family}) - {os.getpgrp()}
        family |= more


def run_no_pipes(argv, timeout, stdin_data=None, encoding="utf-8", **kw):
    """-> (rc, stdout text, stderr text); rc None when the timeout fired (tree killed, output so far kept). OSError when argv does not start.
    Output goes to temp files, never pipes: a grandchild that holds a pipe makes communicate() wait for it after the child is killed.
    stdin_data (bytes) is written then closed; the child exiting before it reads is not an error."""
    with tempfile.TemporaryFile() as out, tempfile.TemporaryFile() as err:
        p = subprocess.Popen(argv, stdin=subprocess.PIPE if stdin_data is not None else subprocess.DEVNULL, stdout=out, stderr=err,
                             creationflags=CREATE_NO_WINDOW if os.name == "nt" else 0, start_new_session=os.name != "nt", **kw)
        if stdin_data is not None:
            try:
                p.stdin.write(stdin_data)
                p.stdin.close()
            except OSError:
                pass  # child exited before reading; its output still counts
        try:
            rc = p.wait(timeout=timeout)
        except subprocess.TimeoutExpired:
            kill_tree(p)
            rc = None
        return rc, _text(out, encoding), _text(err, encoding)


def _text(f, encoding):
    f.seek(0)
    return f.read().decode(encoding, "replace")


def _node(script, *args, home=None):
    """-> CompletedProcess of a plugin Node entry (path below the plugin root). home: HOME for node (it resolves ~ from its env), else inherited."""
    node = tool("node")
    if not node:
        raise SystemExit(f"{NAME}: node not found on PATH or in tools.json ({script}; node 22+: https://nodejs.org)")
    env = dict(os.environ, HOME=home, USERPROFILE=home) if home else None
    return subprocess.run([node, os.path.join(PLUGIN_ROOT, *script.split("/")), *args], stdin=subprocess.DEVNULL, capture_output=True, text=True, encoding="utf-8",
                          errors="replace", timeout=60, env=env, creationflags=CREATE_NO_WINDOW if os.name == "nt" else 0)


def account_mjs(command, home=None):
    """-> JSON of lib/account.mjs current | candidates: the one route from Python to the account discovery. home: see _node."""
    r = _node("lib/account.mjs", command, home=home)
    if r.returncode:
        raise SystemExit(f"{NAME}: account.mjs {command}: {r.stderr.strip()[-300:]}")
    return json.loads(r.stdout)


def old_layout(scope, project=None):
    """-> the refusal text (lib/legacy-state.ts) while an old layout of scope global | project is owed, "" when none. A writer refuses with it before its first write. project: any dir in it."""
    r = _node("tools/migrate.mjs", "check", "--scope", scope, *(["--project", str(project)] if project else []))
    if r.returncode not in (0, 1) or (r.returncode == 1 and not r.stdout.strip()):
        raise SystemExit(f"{NAME}: migrate.mjs check: rc {r.returncode}: {r.stderr.strip()[-300:]}")
    return r.stdout.strip() if r.returncode else ""


@functools.lru_cache(maxsize=None)  # one node spawn per process: usage_roots, account_map and the report's tier badges all ask
def _account_candidates(home):
    """-> candidates JSON text for HOME = home (text: the cache must not hand out a shared mutable list)."""
    return json.dumps(account_mjs("candidates", home))


def account_entries(home=HOME):
    """-> lib/account.mjs candidates entries {dir, cfg, isDefault, stateFile, acct, tier}; a fresh list per call."""
    return json.loads(_account_candidates(home))


def config_dirs(home=HOME):
    """-> config dir of every account: ~/.claude, each ~/.claude-* dir holding a .claude.json, accounts.json "dirs" (lib/account.mjs candidates, the one discovery). A fresh list per call."""
    return [c["dir"] for c in account_entries(home)]
