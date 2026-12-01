#!/usr/bin/env python
"""Shows and changes the per-skill config and the per-account policy.

Skill config: shipped skills/<skill>/config.defaults.json ({key: {value, doc}}) + user <state>/<skill>/config.json (changed keys only). Tools read the effective value; skill and rule text name keys only.
  show [--skill S] [--doc]  every key: effective value, `default` or `user (default X)`; user keys that are ignored (unknown key, wrong type) are listed with the reason.
  get KEY [--skill S]       effective value as JSON.
  set KEY VALUE [--skill S] VALUE as JSON, else as a plain string (`set routing.design opus high`); must keep the default's type (number, bool, string, list of the same element types, dict keeping the default's keys).
                            KEY.SUB addresses one entry of a dict-valued key (`set context.bands_k.opus [250, 300, 330]`); `unset KEY.SUB` drops it (a shipped entry returns to its default).
                            A value equal to the default removes the key from the user file. Unknown key or wrong type: exit 2, file unchanged.
  unset KEY [--skill S]     back to the default.
  --skill is needed only when two skills ship the same key.
Account policy: <state>/accounts.json "accounts" {acct: {plan, policy, t3_provider}}; NAME as tools/accounts.py list prints it.
  accounts                  every logged-in account: NAME, acct, policy (unlisted = pace), plan, t3_provider.
  accounts NAME [--policy pace|catch-up|burn] [--plan LABEL] [--provider ID]  set fields; an empty value removes the field. An account without a login on record: exit 2.
Hooks deliver the result: the PM's session start names every non-default value and each account's policy; the pace hook adds a CHANGE line when either file changes.

Reads: skills/*/config.defaults.json, <state>/<skill>/config.json, <state>/accounts.json, lib/account.mjs candidates
Writes: <state>/<skill>/config.json (set, unset), <state>/accounts.json (accounts with a field flag)
Default: mutating
"""
import argparse, json, os, sys

ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
sys.path.insert(0, os.path.join(ROOT, "skills", "delegation-orchestrator", "scripts"))
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import _config  # noqa: E402
import _paths  # noqa: E402
import accounts as acc  # noqa: E402  NAME -> account, the one discovery

POLICIES = ("pace", "catch-up", "burn")  # delegation-orchestrator SKILL §2.1; unlisted account = pace
FIELDS = {"policy": "policy", "plan": "plan", "provider": "t3_provider"}


class UsageError(Exception):
    pass


def write_json(path, obj):
    """Temp + replace: a hook or the sampler reading mid-write sees the old or the new file, never half."""
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = f"{path}.{os.getpid()}.tmp"
    with open(tmp, "w", encoding="utf-8", newline="\n") as f:
        json.dump(obj, f, indent=2, ensure_ascii=False)
        f.write("\n")
    os.replace(tmp, path)


def skill_of(key, skill):
    """-> the skill that ships KEY (checked against --skill when given)."""
    have = [s for s in ([skill] if skill else _config.skills()) if key in _config.defaults(s)]
    if len(have) == 1:
        return have[0]
    if not have:
        raise UsageError(f"unknown key {key!r}" + (f" in {skill}" if skill else "") + "; `config.py show` lists the keys")
    raise UsageError(f"{key!r} is shipped by {', '.join(have)}: pass --skill")


def resolve(key, skill):
    """-> (skill, key, sub): sub = the entry name when KEY.SUB addresses one entry of a dict-valued key, else None."""
    try:
        return skill_of(key, skill), key, None
    except UsageError:
        parent, _, sub = key.rpartition(".")
        if parent:
            try:
                s = skill_of(parent, skill)
            except UsageError:
                s = None
            if s and isinstance(_config.defaults(s)[parent]["value"], dict):
                return s, parent, sub
        raise


def parse_value(text):
    try:
        return json.loads(text)
    except ValueError:
        return text


def why_ignored(d, key, v):
    if key not in d:
        return "unknown key"
    return f"wrong type: {json.dumps(v)}, default {json.dumps(d[key]['value'])}" if not _config.valid(d[key]["value"], v) else None


def cmd_show(skill, doc):
    for s in [skill] if skill else _config.skills():
        d, u, eff = _config.defaults(s), _config.user(s), _config.effective(s)
        print(f"[{s}] user file {_config.user_file(s)}")
        for k, e in d.items():
            src = "default" if eff[k] == e["value"] else f"user (default {json.dumps(e['value'])})"
            print(f"  {k} = {json.dumps(eff[k])}  {src}")
            if doc:
                print(f"      {e['doc']}")
        for k, v in u.items():
            why = why_ignored(d, k, v)
            if why:
                print(f"  ignored {k}: {why}")
    return 0


def cmd_set(key, value, skill):
    s, key, sub = resolve(key, skill)
    d = _config.defaults(s)
    if sub is not None:  # one entry of a dict: the other entries keep their effective values
        whole, dv = dict(_config.effective(s)[key]), d[key]["value"]
        if value is not None:
            whole[sub] = value
        elif sub in dv:
            whole[sub] = dv[sub]
        else:
            whole.pop(sub, None)
        value = whole
    if value is not None and not _config.valid(d[key]["value"], value):
        raise UsageError(f"{key}: {json.dumps(value)} does not match the default's type ({json.dumps(d[key]['value'])})")
    u = _config.user(s)
    if value is None or value == d[key]["value"]:
        u.pop(key, None)
    else:
        u[key] = value
    write_json(_config.user_file(s), u)
    print(f"{key} = {json.dumps(_config.effective(s)[key])}  ({'default' if key not in u else 'user'})")
    return 0


def cmd_accounts(name, fields):
    pol = _paths.read_json(_paths.ACCOUNTS)
    entries = pol.setdefault("accounts", {})
    if name is None:
        for c in acc.usage_refresh.candidates():
            if c["acct"]:
                e = entries.get(c["acct"], {})
                print(f"{c['name']:<12} {c['acct']} policy {e.get('policy', 'pace')}" + "".join(f" {f} {e[k]}" for f, k in FIELDS.items() if k != "policy" and e.get(k)))
        return 0
    try:
        c = acc.find(name)
    except LookupError as e:
        raise UsageError(str(e))
    if not c["acct"]:
        raise UsageError(f"{name!r} has no login on record ({c['dir']}): log in once, then set its policy")
    e = entries.setdefault(c["acct"], {})
    if any(v is not None for v in fields.values()):
        if fields["policy"] and fields["policy"] not in POLICIES:
            raise UsageError(f"policy {fields['policy']!r}: one of {', '.join(POLICIES)}")
        for f, v in fields.items():
            if v is None:
                continue
            if v == "":
                e.pop(FIELDS[f], None)
            else:
                e[FIELDS[f]] = v
        if not e:
            entries.pop(c["acct"])
        write_json(_paths.ACCOUNTS, pol)
    print(f"{name} {c['acct']} " + json.dumps(entries.get(c["acct"], {})))
    return 0


def main(argv=None):
    ap = argparse.ArgumentParser(prog="config.py", description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    p = sub.add_parser("show", help="effective values, marked default or user")
    p.add_argument("--skill")
    p.add_argument("--doc", action="store_true", help="add each key's description")
    p = sub.add_parser("get", help="one effective value as JSON")
    p.add_argument("key", metavar="KEY")
    p.add_argument("--skill")
    p = sub.add_parser("set", help="set a user value (validated against the defaults)")
    p.add_argument("key", metavar="KEY")
    p.add_argument("value", metavar="VALUE", nargs="+", help="JSON, else the words joined by spaces as a string")
    p.add_argument("--skill")
    p = sub.add_parser("unset", help="back to the default")
    p.add_argument("key", metavar="KEY")
    p.add_argument("--skill")
    p = sub.add_parser("accounts", help="list or set account policy, plan, t3_provider by NAME")
    p.add_argument("name", metavar="NAME", nargs="?")
    p.add_argument("--policy", help=f"one of {', '.join(POLICIES)}; empty removes")
    p.add_argument("--plan", help="plan label (pooling key, e.g. max5x); empty removes")
    p.add_argument("--provider", help="T3 provider instance id; empty removes")
    a = ap.parse_args(argv)
    try:
        if a.cmd == "show":
            if a.skill and a.skill not in _config.skills():
                raise UsageError(f"no config in skill {a.skill!r}; skills with config: {', '.join(_config.skills())}")
            return cmd_show(a.skill, a.doc)
        if a.cmd == "get":
            s, k, sub = resolve(a.key, a.skill)
            v = _config.effective(s)[k]
            if sub is not None and sub not in v:
                raise UsageError(f"{k} has no entry {sub!r}")
            print(json.dumps(v if sub is None else v[sub]))
            return 0
        if a.cmd == "set":
            return cmd_set(a.key, parse_value(" ".join(a.value)), a.skill)
        if a.cmd == "unset":
            return cmd_set(a.key, None, a.skill)
        if a.cmd == "accounts":
            if a.name is None and any(v is not None for v in (a.policy, a.plan, a.provider)):
                raise UsageError("a field flag needs NAME")
            return cmd_accounts(a.name, {"policy": a.policy, "plan": a.plan, "provider": a.provider})
    except UsageError as e:
        print(f"config: {e}", file=sys.stderr)
        return 2
    return 2


if __name__ == "__main__":
    sys.exit(main())
