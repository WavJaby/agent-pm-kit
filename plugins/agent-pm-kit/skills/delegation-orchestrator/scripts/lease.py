#!/usr/bin/env python
"""Shared-resource lease between PM sessions: one holder per resource at a time.

Resources: a physical device, a build host, a port.

One file per resource: <dir>/<resource>.json = {"resource", "holder", "since", "until", "note"}; times ISO-8601 UTC. A lease past `until` is free.
take = request: the first take links a complete temp file to the name (fails if it exists), so no reader sees it empty; held by another holder and not expired -> exit 1 and prints the holder; the same holder renews.
release = only the holder may (or --force, the manager's call); show = list leases, expired ones marked.
Default dir <state>/leases: per OS user, so every session on this machine reads it. Sessions on two machines -> --dir on a path both read.
Race: two takes of an expired lease can both read it expired; the second os.replace wins and the first's show reveals it. Accepted: leases change at human pace.

Reads: <dir>/*.json
Writes: <dir>/<resource>.json (take, release)
Default: read-only
"""
import argparse, datetime as dt, json, os, re, sys, tempfile
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import _paths  # noqa: E402

NAME_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$")  # a file name on every OS; resource and holder alike
DUR_RE = re.compile(r"^(\d+)([mhd])$")
UNIT_S = {"m": 60, "h": 3600, "d": 86400}


def default_dir():
    return os.path.join(_paths.state_root(), "leases")


def now():
    return dt.datetime.now(dt.timezone.utc).replace(microsecond=0)


def iso(t):
    return t.strftime("%Y-%m-%dT%H:%M:%SZ")


def parse_iso(s):
    return dt.datetime.strptime(s, "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=dt.timezone.utc)


def name(s):
    if not NAME_RE.match(s):
        raise argparse.ArgumentTypeError(f"{s!r}: use letters, digits, . _ - (max 64)")
    return s


def duration(s):
    m = DUR_RE.match(s)
    if not m:
        raise argparse.ArgumentTypeError(f"{s!r}: use N m|h|d, e.g. 90m, 2h, 1d")
    return dt.timedelta(seconds=int(m.group(1)) * UNIT_S[m.group(2)])


def read(path):
    """-> lease dict, or None when absent or unreadable (an unreadable file counts as free: a crashed write must not lock a device forever)."""
    try:
        with open(path, encoding="utf-8") as f:
            d = json.load(f)
        parse_iso(d["until"])
        return d
    except (OSError, ValueError, KeyError, TypeError):
        return None


def expired(d, t):
    return parse_iso(d["until"]) <= t


def take(dirpath, resource, holder, length, note, t=None):
    """-> (ok, lease): ok False -> lease is the other holder's live one."""
    t = t or now()
    os.makedirs(dirpath, exist_ok=True)
    path = os.path.join(dirpath, resource + ".json")
    cur = read(path)
    if cur and cur.get("holder") != holder and not expired(cur, t):
        return False, cur
    lease = {"resource": resource, "holder": holder, "since": cur["since"] if cur and cur.get("holder") == holder and not expired(cur, t) else iso(t),
             "until": iso(t + length), "note": note}
    fd, tmp = tempfile.mkstemp(prefix=resource + ".", suffix=".tmp", dir=dirpath)  # unique per take, also between threads of one process
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        json.dump(lease, f)
    if cur is None and not os.path.exists(path):
        # first take: link appears whole and fails if the name exists -> two first takes cannot both win.
        # ! not O_EXCL + write: the empty file in between reads unreadable = free, and a second taker wins too
        try:
            os.link(tmp, path)
        except FileExistsError:
            os.remove(tmp)
            return take(dirpath, resource, holder, length, note, t)
        os.remove(tmp)
        return True, lease
    _paths.replace(tmp, path)
    return True, lease


def release(dirpath, resource, holder, force=False):
    """-> (ok, lease or None): ok False -> another holder's lease, left in place."""
    path = os.path.join(dirpath, resource + ".json")
    cur = read(path)
    if cur and cur.get("holder") != holder and not force and not expired(cur, now()):
        return False, cur
    try:
        os.remove(path)
    except FileNotFoundError:
        pass
    return True, cur


def show(dirpath, t=None):
    t = t or now()
    try:
        files = sorted(f for f in os.listdir(dirpath) if f.endswith(".json"))
    except FileNotFoundError:
        return []
    out = []
    for f in files:
        d = read(os.path.join(dirpath, f))
        if d:
            out.append(f"{d['resource']}  {d['holder']}  since {d['since']}  until {d['until']}{'  EXPIRED' if expired(d, t) else ''}  {d.get('note') or ''}".rstrip())
    return out


def fmt(d):
    return f"{d['resource']} held by {d['holder']} since {d['since']} until {d['until']}" + (f" ({d['note']})" if d.get("note") else "")


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0], formatter_class=argparse.RawDescriptionHelpFormatter, epilog=__doc__.split("\n\n", 1)[1])
    ap.add_argument("--dir", default=None, help="lease directory (default <state>/leases)")
    sub = ap.add_subparsers(dest="cmd")
    p = sub.add_parser("take", help="request or renew a lease; exit 1 when another holder has it")
    p.add_argument("resource", type=name)
    p.add_argument("--holder", type=name, required=True, help="who holds it: the PM's owner name (`owner:` line of docs/.agent/.project-docs)")
    p.add_argument("--for", dest="length", type=duration, default=duration("2h"), help="lease length, N m|h|d (default 2h); renew with another take")
    p.add_argument("--note", default="", help="what it is used for")
    p = sub.add_parser("release", help="give a lease back; exit 1 when another holder has it")
    p.add_argument("resource", type=name)
    p.add_argument("--holder", type=name, required=True)
    p.add_argument("--force", action="store_true", help="release another holder's lease (manager decides)")
    sub.add_parser("show", help="list leases; expired ones marked EXPIRED")
    a = ap.parse_args(argv)
    if not a.cmd:
        ap.print_help()
        return 0
    d = a.dir or default_dir()
    if a.cmd == "take":
        ok, lease = take(d, a.resource, a.holder, a.length, a.note)
        print(("taken: " if ok else "busy: ") + fmt(lease))
        return 0 if ok else 1
    if a.cmd == "release":
        ok, lease = release(d, a.resource, a.holder, a.force)
        print(("released: " + a.resource) if ok else ("busy: " + fmt(lease)))
        return 0 if ok else 1
    rows = show(d)
    print("\n".join(rows) if rows else "no leases")
    return 0


if __name__ == "__main__":
    sys.exit(main())
