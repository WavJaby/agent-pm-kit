#!/usr/bin/env python
"""Lists the CLI accounts, or starts claude under one of them.

Accounts are the candidates of lib/account.mjs, the list usage_refresh.py polls: ~/.claude, each ~/.claude-* dir holding a .claude.json, the dirs in <state>/accounts.json.
NAME is `default` for ~/.claude, else the dir name without `.claude-` (~/.claude-work -> work). An unknown or ambiguous NAME exits 2.
`list` prints NAME, acct (12 hex of the account UUID, `-` without a login on record) and dir; read-only.
`run NAME -- ARGS` starts claude with CLAUDE_CONFIG_DIR = the dir (removed for default) and ARGS; the session writes its transcripts into that dir.
POSIX: exec replaces this process. Windows: child process, its exit code is returned.
`run NAME --dry-run -- ARGS` prints {"name", "env": {"CLAUDE_CONFIG_DIR": dir, or null = removed}, "argv"} as JSON and starts nothing.
CLI accounts only: Claude Desktop profiles are not started.
Reads: lib/account.mjs candidates (config dirs and their .claude.json), <state>/accounts.json, <state>/tools.json (claude path)
Default: mutating
"""
import argparse, hashlib, json, os, subprocess, sys, tempfile

ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
sys.path.insert(0, os.path.join(ROOT, "skills", "delegation-orchestrator", "scripts"))
import _paths  # state root, tools.json
import usage_refresh  # candidates() = lib/account.mjs: the one discovery, shared with the sampler

NT = os.name == "nt"
# fake claude for --selftest: records its env and argv, nothing else
FAKE = """import json, os, sys
with open(os.environ["ACCT_OUT"], "w", encoding="utf-8") as f:
    json.dump({"cfg": os.environ.get("CLAUDE_CONFIG_DIR"), "argv": sys.argv[1:]}, f)
"""


def name_of(c):
    """account.mjs entry -> NAME (account.mjs nameOf: default, or the dir name without .claude-)."""
    return c["name"]


def find(name):
    """-> the one candidate called NAME; LookupError names the reason."""
    cands = usage_refresh.candidates()
    hit = [c for c in cands if name_of(c) == name]
    if len(hit) == 1:
        return hit[0]
    if hit:
        raise LookupError(f"{name!r} names {len(hit)} dirs: " + ", ".join(c["dir"] for c in hit))
    raise LookupError(f"no account named {name!r}; known: " + (", ".join(name_of(c) for c in cands) or "none"))


def start(argv, env):
    """POSIX: execve, so claude owns the tty, signals and exit status. Windows: child process; Ctrl+C reaches claude too, so the wait ignores KeyboardInterrupt (subprocess.call would kill it)."""
    try:
        if not NT:
            os.execve(argv[0], argv, env)  # returns only on failure
        p = subprocess.Popen(argv, env=env)
    except OSError as e:
        print(f"accounts: cannot start {argv[0]}: {e}", file=sys.stderr)
        return 1
    while True:
        try:
            return p.wait()
        except KeyboardInterrupt:
            pass


def cmd_list():
    cands = usage_refresh.candidates()
    for c in cands:
        print(f"{name_of(c):<12} {c['acct'] or '-':<12} {c['dir']}")
    if not cands:
        print("accounts: no config dir found", file=sys.stderr)
    return 0 if cands else 1


def cmd_run(name, args, dry):
    try:
        c = find(name)
    except LookupError as e:
        print(f"accounts: {e}", file=sys.stderr)
        return 2
    claude = _paths.tool("claude")
    if not claude:
        print("accounts: claude not found: install Claude Code, or store its path under claude in <state>/tools.json", file=sys.stderr)
        return 1
    cfg = None if c["isDefault"] else c["dir"]
    argv = [claude, *args]
    if dry:
        print(json.dumps({"name": name, "env": {"CLAUDE_CONFIG_DIR": cfg}, "argv": argv}, indent=2))
        return 0
    env = dict(os.environ)
    if cfg is None:
        env.pop("CLAUDE_CONFIG_DIR", None)
    else:
        env["CLAUDE_CONFIG_DIR"] = cfg
    return start(argv, env)


def selftest():
    """Temp HOME: this file as a child, a fake claude through a shim (.cmd / sh) as an npm install has; the account hash is computed here, not by the tool."""
    fails = []

    def verdict(name, ok):
        print(f"{'PASS' if ok else 'FAIL'} {name}")
        if not ok:
            fails.append(name)

    def acct(uuid):
        return hashlib.sha256(uuid.encode()).hexdigest()[:12]

    def login(path, uuid):
        with open(path, "w", encoding="utf-8") as f:
            json.dump({"oauthAccount": {"accountUuid": uuid}}, f)

    def js(r):
        try:
            return json.loads(r.stdout)
        except ValueError:
            return None

    def canon(p):  # node prints backslashes; a Python build on Windows may print forward slashes
        return None if p is None else p.replace("\\", "/")

    me = os.path.abspath(__file__)
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as d:
        d = os.path.realpath(d)
        fake, shim, out = os.path.join(d, "fake_claude.py"), os.path.join(d, "claude.cmd" if NT else "claude"), os.path.join(d, "calls.json")
        dirs = {"default": os.path.join(d, ".claude"), "work": os.path.join(d, ".claude-work"), "alt": os.path.join(d, "alt")}
        with open(fake, "w", encoding="utf-8") as f:
            f.write(FAKE)
        with open(shim, "w", newline="") as f:
            f.write(f'@"{sys.executable}" -I "{fake}" %*\r\n' if NT else f'#!/bin/sh\n"{sys.executable}" -I "{fake}" "$@"\n')
        os.chmod(shim, 0o755)
        for p in dirs.values():
            os.makedirs(p)
        login(os.path.join(dirs["work"], ".claude.json"), "uuid-work")  # a ~/.claude-* sibling counts only with its .claude.json
        login(os.path.join(d, ".claude.json"), "uuid-default")
        login(os.path.join(dirs["work"], ".claude.json"), "uuid-work")
        login(os.path.join(dirs["alt"], ".claude.json"), "uuid-alt")
        os.makedirs(os.path.join(d, ".agent-pm-kit"))
        with open(os.path.join(d, ".agent-pm-kit", "accounts.json"), "w", encoding="utf-8") as f:
            json.dump({"dirs": [dirs["alt"]]}, f)
        with open(os.path.join(d, ".agent-pm-kit", "tools.json"), "w", encoding="utf-8") as f:
            json.dump({"claude": shim}, f)

        def run(*args, cfg=None):
            e = dict(os.environ, HOME=d, USERPROFILE=d, ACCT_OUT=out)
            e.pop("CLAUDE_CONFIG_DIR", None)
            if cfg is not None:
                e["CLAUDE_CONFIG_DIR"] = cfg
            return subprocess.run([sys.executable, me, *args], env=e, capture_output=True, text=True, encoding="utf-8", timeout=120)

        def calls():
            if not os.path.exists(out):
                return None
            with open(out, encoding="utf-8") as f:
                return json.load(f)

        r = run("list")
        rows = [line.split(None, 2) for line in r.stdout.splitlines()]
        verdict("list: names and acct hashes, default first", r.returncode == 0 and [row[:2] for row in rows] == [["default", acct("uuid-default")], ["work", acct("uuid-work")], ["alt", acct("uuid-alt")]])
        j = js(run("run", "work", "--dry-run")) or {}
        verdict("dry-run work: env + argv", j.get("name") == "work" and canon(j.get("env", {}).get("CLAUDE_CONFIG_DIR")) == canon(dirs["work"]) and j.get("argv") == [shim])
        verdict("dry-run default: variable removed, ARGS forwarded", js(run("run", "default", "--dry-run", "--", "-p", "hi")) == {"name": "default", "env": {"CLAUDE_CONFIG_DIR": None}, "argv": [shim, "-p", "hi"]})
        r = run("run", "default", "--", "a", "b", cfg="/bogus")
        verdict("run default: child env without CLAUDE_CONFIG_DIR, exit code kept", r.returncode == 0 and calls() == {"cfg": None, "argv": ["a", "b"]})
        r = run("run", "work", "--", "--resume", cfg="/bogus")
        c = calls() or {}
        verdict("run work: child env CLAUDE_CONFIG_DIR = work dir", r.returncode == 0 and canon(c.get("cfg")) == canon(dirs["work"]) and c.get("argv") == ["--resume"])
        r = run("run", "nosuch")
        verdict("unknown NAME: exit 2, known names listed", r.returncode == 2 and "no account named" in r.stderr)
        os.makedirs(os.path.join(d, ".claude-default"))
        login(os.path.join(d, ".claude-default", ".claude.json"), "uuid-dd")
        r = run("run", "default", "--dry-run")
        verdict("ambiguous NAME: exit 2, both dirs listed", r.returncode == 2 and "names 2 dirs" in r.stderr)
    return 1 if fails else 0


def main(argv=None):
    argv = sys.argv[1:] if argv is None else list(argv)
    fwd = []  # everything after the first -- is claude's, not parsed here (argparse rejects -- after an option)
    if "--" in argv:
        i = argv.index("--")
        argv, fwd = argv[:i], argv[i + 1:]
    ap = argparse.ArgumentParser(prog="accounts.py", description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--selftest", action="store_true", help="synthetic checks (temp HOME, fake claude through a shim)")
    sub = ap.add_subparsers(dest="cmd")
    sub.add_parser("list", help="accounts: NAME, acct, dir")
    r = sub.add_parser("run", usage="accounts.py run NAME [--dry-run] [-- ARGS...]", help="start claude under NAME; ARGS after -- go to claude")
    r.add_argument("name", metavar="NAME")
    r.add_argument("--dry-run", action="store_true", help="print the env change and argv as JSON; start nothing")
    a = ap.parse_args(argv)
    if a.selftest:
        return selftest()
    if a.cmd == "list":
        return cmd_list()
    if a.cmd == "run":
        return cmd_run(a.name, fwd, a.dry_run)
    ap.print_usage(sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main())
