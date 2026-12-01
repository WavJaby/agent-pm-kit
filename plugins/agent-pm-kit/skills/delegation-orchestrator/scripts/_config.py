"""Per-skill config: shipped <plugin>/skills/<skill>/config.defaults.json ({key: {value, doc}}) + user <state>/<skill>/config.json ({key: value}, changed keys only).

Effective value = user value when the key is in the defaults and the value has the default's type (kind(); a key shipped with "allow_off": true also takes the string "off" as any dict entry); a dict is merged over the default's entries (user entries win, the rest keep their defaults); else the default. A user key the defaults lack or a value of the wrong type is ignored, never fatal:
a hook or the sampler must not die on a hand-edited file; `tools/config.py show` lists them as ignored. lib/config.mjs reads the same files by the same rule (tests/test_parity.py holds them equal).

Default: read-only (library; no CLI)
"""
import json, os

import _paths

SKILLS = os.path.join(_paths.PLUGIN_ROOT, "skills")
DEFAULTS = "config.defaults.json"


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
    """valid() against one defaults entry {value, doc, allow_off?}."""
    return valid(entry["value"], v, entry.get("allow_off", False))


def effective(skill):
    """-> {key: value} with the user's valid overrides applied."""
    d, u = defaults(skill), user(skill)
    return {k: merge(e["value"], u[k]) if k in u and valid_for(e, u[k]) else e["value"] for k, e in d.items()}


def merge(default, v):
    """A dict override replaces only the entries it names (one family's bands, not all); any other value replaces whole."""
    return {**default, **v} if isinstance(default, dict) else v


def for_family(v, fam):
    """Per-family value of a `default` + family-entries key (context.bands_k, worker.caps_k): the family's entry else `default`; a dict entry fills missing sub-keys from `default` (a user `{"haiku": {"impl": 500}}` keeps default's other caps). None = "off" (reminder disabled)."""
    d = v.get("default")
    e = v.get(fam, d) if fam else d
    if e == "off":
        return None
    return {**d, **e} if isinstance(e, dict) and isinstance(d, dict) else e


def get(skill, key):
    return effective(skill)[key]
