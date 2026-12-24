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
import argparse, json, os, subprocess, sys

ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
sys.path.insert(0, os.path.join(ROOT, "skills", "delegation-orchestrator", "scripts"))
import _paths  # state root, tools.json
import usage_refresh  # candidates() = lib/account.mjs: the one discovery, shared with the sampler

NT = os.name == "nt"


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


def main(argv=None):
    argv = sys.argv[1:] if argv is None else list(argv)
    fwd = []  # everything after the first -- is claude's, not parsed here (argparse rejects -- after an option)
    if "--" in argv:
        i = argv.index("--")
        argv, fwd = argv[:i], argv[i + 1:]
    ap = argparse.ArgumentParser(prog="accounts.py", description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd")
    sub.add_parser("list", help="accounts: NAME, acct, dir")
    r = sub.add_parser("run", usage="accounts.py run NAME [--dry-run] [-- ARGS...]", help="start claude under NAME; ARGS after -- go to claude")
    r.add_argument("name", metavar="NAME")
    r.add_argument("--dry-run", action="store_true", help="print the env change and argv as JSON; start nothing")
    a = ap.parse_args(argv)
    if a.cmd == "list":
        return cmd_list()
    if a.cmd == "run":
        return cmd_run(a.name, fwd, a.dry_run)
    ap.print_usage(sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main())
