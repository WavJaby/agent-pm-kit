# SPDX-License-Identifier: MIT
"""0.1.19: the retired delegation-orchestrator keys routing.<class> -> route.pin.<kind> in <home>/.agent-pm-kit/delegation-orchestrator/config.json.

pending: the user config holds a routing.* key, permanent or under "_temp" (a file that does not parse is not pending, so never rewritten).
plan: one line per key: its value and where it goes. Classes mechanical, bounded, unknown, design, research -> the route.pin entry of the kind of the same name;
  escalation and sprint have no kind (escalation = the next step of route.py's chain; Sprint routes by kind like Normal) -> dropped.
  A route.pin entry the user already set wins (it is the newer setting) -> the routing value is dropped; a value equal to the shipped pin is dropped (the file keeps changed keys only); an expired temporary one is dropped.
apply: copies the file to config.json.pre-0.1.19 (undo: copy it back), one atomic write, verifies no routing.* key is left and every converted pin reads back; any failure -> the original bytes written back, raise.
"""
import os, shutil, sys, time

VERSION = "0.1.19"
SCOPE = "global"  # root = the home directory
SUMMARY = "delegation-orchestrator config: routing.<class> values -> route.pin.<kind>; routing.escalation and routing.sprint dropped."
WHILE_PENDING = "the routing.* values are ignored (unknown keys): route.py uses the shipped route.pin defaults."

SCRIPTS = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "skills", "delegation-orchestrator", "scripts")
OLD, NEW = "routing.", "route.pin"
CLASSES = ("mechanical", "bounded", "unknown", "design", "research")  # class name = kind name
DROPPED = {"escalation": "escalation = the next step of the route.py chain", "sprint": "Sprint routes by kind like Normal"}
TEMP = "_temp"


def _lib():
    if SCRIPTS not in sys.path:
        sys.path.insert(0, SCRIPTS)
    import _config, _paths
    return _config, _paths


def _file(root):
    """-> <root>/.agent-pm-kit/delegation-orchestrator/config.json: _config.user_file for root = home, the runner's global root."""
    return os.path.join(root, "." + _lib()[1].NAME, "delegation-orchestrator", "config.json")


SHIPPED_0119 = {"mechanical": "haiku high", "bounded": "haiku max", "unknown": "opus low", "design": "opus medium", "research": "haiku xhigh", "review": "opus medium", "test": "haiku high", "plan": "opus medium"}


def _shipped():
    return (_lib()[0].defaults("delegation-orchestrator").get(NEW) or {}).get("value", SHIPPED_0119)


def convert(u, now):
    """User config dict -> (new dict, plan lines). Pure: no I/O."""
    out = {k: v for k, v in u.items() if not k.startswith(OLD) and k != TEMP}
    ship = _shipped()
    user_pin = u.get(NEW) if isinstance(u.get(NEW), dict) else {}
    temps = u.get(TEMP) if isinstance(u.get(TEMP), dict) else None
    pin, lines, new_temps = dict(user_pin), [], {}

    def one(addr, value, temp):
        cls = addr[len(OLD):]
        say = f"{'temporary ' if temp else ''}{addr} = {value!r}"
        if cls in DROPPED:
            return lines.append(f"{say}: dropped ({DROPPED[cls]})")
        if cls not in CLASSES or not isinstance(value, str):
            return lines.append(f"{say}: dropped (no such class or not a 'model effort' string)")
        if temp:
            if not _lib()[0].live(temp.get("until"), now):
                return lines.append(f"{say}: dropped (expired)")
            new_temps[f"{NEW}.{cls}"] = {"value": value, "until": temp["until"]}
            return lines.append(f"{say} -> temporary {NEW}.{cls}")
        if cls in user_pin:
            return lines.append(f"{say}: dropped ({NEW}.{cls} = {user_pin[cls]!r} already set)")
        if value == ship.get(cls):
            return lines.append(f"{say}: dropped (same as the shipped {NEW}.{cls})")
        pin[cls] = value
        lines.append(f"{say} -> {NEW}.{cls}")

    for k, v in u.items():
        if k.startswith(OLD):
            one(k, v, None)
    if temps is not None:
        for addr, r in temps.items():
            if addr.startswith(OLD):
                one(addr, r.get("value") if isinstance(r, dict) else r, r if isinstance(r, dict) else {"until": None})
            else:
                new_temps[addr] = r
    if pin:
        out[NEW] = pin
    if new_temps:
        out[TEMP] = new_temps
    return out, lines


def _held(u):
    """-> the routing.* addresses the user config holds, permanent or temporary."""
    temps = u.get(TEMP) if isinstance(u.get(TEMP), dict) else {}
    return [k for k in u if k.startswith(OLD)] + [k for k in temps if k.startswith(OLD)]


def pending(root):
    return bool(_held(_lib()[1].read_json(_file(root))))


def plan(root):
    path = _file(root)
    u = _lib()[1].read_json(path)
    if not _held(u):
        return []
    return [f"{path}: back up to {path}.pre-{VERSION}, then:"] + convert(u, time.time())[1]


def apply(root):
    _, P = _lib()
    path = _file(root)
    u = P.read_json(path)
    if not _held(u):
        return
    new, _ = convert(u, time.time())
    with open(path, "rb") as f:
        orig = f.read()
    shutil.copy2(path, f"{path}.pre-{VERSION}")
    try:
        P.write_json(path, new)  # temp + replace
        back = P.read_json(path)
        if _held(back) or back != new:
            raise RuntimeError(f"{path}: verify failed (routing.* left or the pins did not read back)")
    except Exception as e:
        with open(path, "wb") as f:
            f.write(orig)
        raise RuntimeError(f"{e}; {path} put back") from e
