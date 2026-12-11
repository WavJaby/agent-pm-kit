"""Per-skill config: shipped <plugin>/skills/<skill>/config.defaults.json ({key: {value, doc}}) + user <state>/<skill>/config.json ({key: value}, changed keys only).

Effective value = user value when the key is in the defaults and the value has the default's type (kind(); a key shipped with "allow_off": true also takes the string "off" as any dict entry; one shipped with "choices" takes only those values); a dict is merged over the default's entries (user entries win, the rest keep their defaults); else the default. A user key the defaults lack or a value of the wrong type is ignored, never fatal:
a hook or the sampler must not die on a hand-edited file; `tools/config.py show` lists them as ignored. lib/config.mjs reads the same files by the same rule (tests/test_parity.py holds them equal).
Temporary overrides: user key "_temp" = {ADDR: {value, until}} (ADDR = KEY or KEY.SUB, until = epoch s), applied over the permanent value while live(until); readers never rewrite the file, so at expiry the permanent value returns by itself.

Default: read-only (library; no CLI)
"""
import json, os, time

import _paths

SKILLS = os.path.join(_paths.PLUGIN_ROOT, "skills")
DEFAULTS = "config.defaults.json"
TEMP = "_temp"  # user-file key holding temporary overrides


def live(until, now=None):
    """An override end still ahead: a number (not bool) after now. Anything else reads expired, so a bad end never keeps an override alive (also the account policy_until rule, quota_lib.policy_expired)."""
    return not isinstance(until, bool) and isinstance(until, (int, float)) and until > (time.time() if now is None else now)


def skills():
    """-> names of the skills that ship a config, sorted."""
    return sorted(n for n in os.listdir(SKILLS) if os.path.isfile(os.path.join(SKILLS, n, DEFAULTS)))


def defaults(skill):
    """-> {key: {value, doc}} as shipped; FileNotFoundError for a skill without config."""
    with open(os.path.join(SKILLS, skill, DEFAULTS), encoding="utf-8") as f:
        return json.load(f)


def user_file(skill):
    return os.path.join(_paths.state_root(), skill, "config.json")


def user(skill):
    """-> the user's overrides as written ({} when missing or unreadable)."""
    return _paths.read_json(user_file(skill))


def kind(v):
    """Type class a value must keep: number (int or float, not bool), bool, str, a list of [kind of each element], or a dict whose values share one kind (["dict", that kind]; keys free); None for anything else."""
    if isinstance(v, bool):
        return "bool"
    if isinstance(v, (int, float)):
        return "number"
    if isinstance(v, str):
        return "str"
    if isinstance(v, list):
        return ["list", *[kind(x) for x in v]]
    if isinstance(v, dict):
        ks = []
        for x in v.values():
            if kind(x) not in ks:
                ks.append(kind(x))
        return ["dict", *ks] if len(ks) <= 1 else None
    return None


def valid(default, v, allow_off=False):
    """v keeps default's kind. allow_off (defaults entry "allow_off"): v is a dict whose every entry is "off" or has the kind of default's entries."""
    if allow_off and isinstance(v, dict) and isinstance(default, dict):
        return all(x == "off" or (kind(x) is not None and ["dict", kind(x)] == kind(default)) for x in v.values())
    return kind(v) is not None and kind(v) == kind(default)


def valid_for(entry, v):
    """Validate one defaults entry {value, doc, allow_off?, choices?}; choices apply to each list element (any length), each dict value or the scalar."""
    ch = entry.get("choices")
    if isinstance(entry["value"], list) and isinstance(ch, list):
        return isinstance(v, list) and all(x in ch for x in v)
    if not valid(entry["value"], v, entry.get("allow_off", False)):
        return False
    return ch is None or all(x in ch for x in (v.values() if isinstance(v, dict) else [v]))


def address(d, addr):
    """ADDR -> (key, sub): KEY itself, or KEY.SUB = one entry of a dict-valued key; None when the defaults d hold neither."""
    if addr in d:
        return addr, None
    parents = [key for key, entry in d.items() if addr.startswith(key + ".") and isinstance(entry["value"], dict)]
    if not parents:
        return None
    key = max(parents, key=len)
    sub = addr[len(key) + 1:]
    return (key, sub) if sub else None


def temps(skill):
    """-> [(addr, value, until)] as stored under TEMP (malformed rows skipped)."""
    t = user(skill).get(TEMP)
    return [(a, r.get("value"), r.get("until")) for a, r in t.items() if isinstance(r, dict) and "value" in r] if isinstance(t, dict) else []


def apply_temp(d, eff, addr, value):
    """eff with one temporary override applied -> (key, new value), or None when addr is unknown or the result loses the key's type."""
    ks = address(d, addr)
    if ks is None:
        return None
    key, sub = ks
    cand = merge(eff[key], value) if sub is None else {**eff[key], sub: value}
    return (key, cand) if valid_for(d[key], cand) else None


def permanent(skill):
    """-> {key: value} with the user's valid permanent overrides applied (no temporary ones)."""
    d, u = defaults(skill), user(skill)
    return {k: merge(e["value"], u[k]) if k in u and valid_for(e, u[k]) else e["value"] for k, e in d.items()}


def effective(skill, now=None):
    """-> {key: value}: permanent(), then the live temporary overrides in file order."""
    d, eff = defaults(skill), permanent(skill)
    for addr, value, until in temps(skill):
        r = apply_temp(d, eff, addr, value) if live(until, now) else None
        if r:
            eff[r[0]] = r[1]
    return eff


def merge(default, v):
    """A dict override replaces only the entries it names (one family's bands, not all); any other value replaces whole."""
    return {**default, **v} if isinstance(default, dict) else v


def for_family(v, fam, runtime=None):
    """Per-family value of a `default` + family-entries key (context.bands_k, worker.caps_k): the family's entry else `default`; a dict entry fills missing sub-keys from `default` (a user `{"haiku": {"impl": 500}}` keeps default's other caps). None = "off" (reminder disabled).
    runtime (e.g. "native"): an entry `<fam>:<runtime>` goes first, its missing sub-keys from the family's value. Flat entry names, not a nested object: a dict key's values share one kind (kind())."""
    d = v.get("default")
    e = v.get(fam, d) if fam else d
    r = v.get(f"{fam}:{runtime}") if fam and runtime else None
    if r == "off" or (r is None and e == "off"):
        return None
    base = {**d, **e} if isinstance(e, dict) and isinstance(d, dict) else e
    if r is None:
        return base
    return {**(base if isinstance(base, dict) else d), **r} if isinstance(r, dict) and isinstance(d, dict) else r


def get(skill, key):
    return effective(skill)[key]
