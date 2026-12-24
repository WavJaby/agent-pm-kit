#!/usr/bin/env python
"""Shows and changes per-skill config and per-budget quota overrides.

Skill config: shipped skills/<skill>/config.defaults.json ({key: {value, doc}}) + user <state>/<skill>/config.json (changed keys only). Tools read the effective value; skill and rule text name keys only.
  show [--skill S] [--doc]  every key: effective value, `default` or `user (default X)`; temporary overrides with their end (`until 17:30`, or `expired at`); user keys that are ignored (unknown key, wrong type) are listed with the reason.
  get KEY [--skill S]       effective value as JSON.
  set KEY VALUE [--skill S] VALUE as JSON, else as a plain string (`set route.fallback.design opus high`); must keep the default's type. Lists keep the default's length and element types unless the key specifies choices for each element.
                            KEY.SUB addresses one entry of a dict-valued key (`set context.bands_k.opus [250, 300, 330]`); `unset KEY.SUB` drops it (a shipped entry returns to its default).
                            A value equal to the default removes the key from the user file. Unknown key or wrong type: exit 2, file unchanged.
  set KEY VALUE --until WHEN | --for DURATION
                            temporary override (KEY or KEY.SUB; WHEN / DURATION as for accounts below): stored under "_temp" in the user file, applied over the permanent value until its end, then the permanent value returns by itself.
                            A plain set or unset of KEY drops the temporary overrides on KEY and its entries; the next write drops expired ones.
  unset KEY [--skill S]     back to the default.
  --skill is needed only when two skills ship the same key.
Budget policy: <state>/accounts.json "accounts" {budget_key: {plan, policy, policy_until, policy_end, reset_at, reset_ref, t3_provider, ends}}; keys are Claude account ids, "codex", or Antigravity group names.
  accounts                  logged-in Claude accounts plus Codex and both Antigravity groups: NAME, budget key, policy in force (unlisted = pace), override end (`until` or `expired`), plan, t3_provider, subscription end.
  accounts NAME [--policy pace|burn|unlimited|stop] [--until WHEN | --for DURATION] [--reset-at WHEN] [--plan LABEL] [--provider ID]
                            NAME is a Claude account name, "codex", or an Antigravity group; empty values remove fields. A Claude account without a login on record: exit 2.
                            --plan and --provider apply only to Claude accounts.
                            --policy alone is permanent, except burn, unlimited and stop: burn and unlimited end at the budget's next 7 d reset (latest usage-log reading while still ahead; none -> now + 7 d), stored as policy_until + policy_end "7d_reset".
                            stop alone ends at its even rate (7 d used at or under its linear share, ahead <= 0) or at that reset, stored as policy_until + policy_end "even". Set while already at or under its even rate, it ends at the next sampling; use --until / --for to hold it while behind.
                            Keep burn across a reset: set it again after the reset, or --until "" for a permanent one. With --until or --for it is an override: the account reads pace once its end has passed.
                            WHEN: HH:MM (local; today, or tomorrow once that time has passed) or an ISO-8601 datetime still in the future (else exit 2). DURATION: 30m, 3h or 2d from now.
                            --until "" or --for "" removes the end (permanent). --until or --for without --policy: exit 2.
                            --reset-at WHEN: override of the early 7 d reset the kit derives from the budget's banked resets (quota_lib.reset_plan, read-time, never stored; listed as "reset-at <when> (bank)"): the manager will reset the 7 d window early at WHEN; quota_status paces the week toward it (need, ratio, linear, ahead). Stored as reset_at + reset_ref (resets_at of the latest reading while still ahead;
                            none -> the sampler fills it from the next reading); it ends when WHEN passes or the window resets, then the derived one applies again. WHEN after the provider's own 7 d reset of the latest reading: exit 2. "" removes it. Independent of --policy.
  accounts NAME ends DATE   records the subscription's last day (YYYY-MM-DD, today or later; any budget) as "ends"; "" removes it. A note only: the listing and the session start show it (`ends`, then `ended`), nothing is stopped or switched at that date. To stop using the account: --policy stop --until "".
                            Readers apply the time rule only and never rewrite the file. The sampler (quota_sample.py --write) writes the end at a 7 d window reset (and stop's even-rate end) within a minute of the reading; the next config.py write drops every expired override, its policy included, and every passed reset_at. Both write under <state>/accounts.json.lock.
Hooks deliver the result: the PM's session start names every non-default value and each budget's policy; the pace hook adds a CHANGE line when either file changes, and one line when an override ends.

Reads: skills/*/config.defaults.json, <state>/<skill>/config.json, <state>/accounts.json, <state>/usage-log.jsonl (7 d reset of a burn), lib/account.mjs candidates
Writes: <state>/<skill>/config.json (set, unset), <state>/accounts.json (accounts with a field flag)
Default: mutating
"""
import argparse, json, os, re, sys, time
from datetime import datetime, timedelta

ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
sys.path.insert(0, os.path.join(ROOT, "skills", "delegation-orchestrator", "scripts"))
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import _config  # noqa: E402
import _paths  # noqa: E402
import quota_lib as q  # noqa: E402  the one reader of an account's policy in force (policy_of, policy_expired) and the policy names (POLICIES)

PLAN_FIELDS = {"plan": "plan", "provider": "t3_provider"}  # flag -> accounts.json key
END_AT_RESET = {"burn": "7d_reset", "unlimited": "7d_reset", "stop": "even"}  # set without an end -> policy_until = the budget's next 7 d reset; policy_end = how the sampler ends it early. A spend-everything week must not roll into the next one unasked
UNIT_S = {"m": 60, "h": 3600, "d": 86400}  # --for units, seconds


class UsageError(Exception):
    pass


def plain(v):
    """Whole-number floats as ints: lib/config-tool.ts has one number type, and both write and print the same text."""
    if isinstance(v, float) and v.is_integer():
        return int(v)
    if isinstance(v, dict):
        return {k: plain(x) for k, x in v.items()}
    return [plain(x) for x in v] if isinstance(v, list) else v


def dumps(v):
    return json.dumps(plain(v))


def write(path, obj):
    _paths.write_json(path, plain(obj))


def finite(text):
    v = float(text)  # NaN, Infinity, 1e999: no JSON value -> the text stays a string
    if v - v != 0:
        raise ValueError(text)
    return v


def skill_of(key, skill):
    """-> the skill that ships KEY (checked against --skill when given)."""
    have = [s for s in ([skill] if skill else _config.skills()) if key in _config.defaults(s)]
    if len(have) == 1:
        return have[0]
    if not have:
        raise UsageError(f"unknown key {key!r}" + (f" in {skill}" if skill else "") + "; `config.mjs show` lists the keys")
    raise UsageError(f"{key!r} is shipped by {', '.join(have)}: pass --skill")


def resolve(key, skill):
    """-> (skill, key, sub): sub = the entry name when KEY.SUB addresses one entry of a dict-valued key, else None."""
    try:
        return skill_of(key, skill), key, None
    except UsageError:
        skills = [skill] if skill else _config.skills()
        for s in skills:
            address = _config.address(_config.defaults(s), key)
            if address is not None and address[1] is not None:
                parent, sub = address
                return skill_of(parent, skill), parent, sub
        raise


def parse_value(text):
    try:
        return json.loads(text, parse_float=finite, parse_constant=finite)
    except ValueError:
        return text


def why_ignored(d, key, v):
    if key == _config.TEMP:
        return None
    if key not in d:
        return "unknown key"
    if not _config.valid_for(d[key], v):
        return f"wrong type: {dumps(v)}, default {dumps(d[key]['value'])}" + (f", values one of {', '.join(d[key]['choices'])}" if d[key].get("choices") else "")
    return None


def cmd_show(skill, doc, now):
    for s in [skill] if skill else _config.skills():
        d, u, eff = _config.defaults(s), _config.user(s), _config.effective(s, now)
        print(f"[{s}] user file {_config.user_file(s)}")
        for k, e in d.items():
            src = "default" if eff[k] == e["value"] else f"user (default {dumps(e['value'])})"
            print(f"  {k} = {dumps(eff[k])}  {src}")
            if doc:
                print(f"      {e['doc']}")
        perm = _config.permanent(s)
        for addr, v, until in _config.temps(s):
            when = local_when(until, now)
            if not _config.live(until, now):
                print(f"  temporary {addr} = {dumps(v)}  expired at {when}")
            elif _config.apply_temp(d, perm, addr, v) is None:
                print(f"  ignored temporary {addr} = {dumps(v)}: unknown key or wrong type")
            else:
                print(f"  temporary {addr} = {dumps(v)}  until {when}")
        for k, v in u.items():
            why = why_ignored(d, k, v)
            if why:
                print(f"  ignored {k}: {why}")
    return 0


def drop_temps(u, key, now):
    """Write-time cleanup of the user file's _temp: expired rows, and with key given every row on key or one of its entries."""
    t = u.get(_config.TEMP)
    if not isinstance(t, dict):
        u.pop(_config.TEMP, None)
        return
    for addr in list(t):
        r = t[addr]
        if not isinstance(r, dict) or not _config.live(r.get("until"), now) or (key and (addr == key or addr.startswith(key + "."))):
            t.pop(addr)
    if not t:
        u.pop(_config.TEMP)


def cmd_set_temp(addr, value, until, skill, now):
    """Temporary override of KEY or KEY.SUB until epoch s; validated over the permanent value."""
    s, key, sub = resolve(addr, skill)
    addr = key if sub is None else f"{key}.{sub}"
    d = _config.defaults(s)
    if _config.apply_temp(d, _config.effective(s, now), addr, value) is None:
        raise UsageError(f"{addr}: {dumps(value)} does not match the default's type ({dumps(d[key]['value'])})")
    with _paths.locked(_config.user_file(s)):
        u = _config.user(s)
        drop_temps(u, None, now)
        u.setdefault(_config.TEMP, {})[addr] = {"value": value, "until": until}
        write(_config.user_file(s), u)
    print(f"{addr} = {dumps(value)} until {local_when(until, now)}; then {dumps(_config.effective(s, until)[key] if sub is None else _config.effective(s, until)[key].get(sub))}")
    return 0


def cmd_finish_temp_sub(addr, keep_value, skill, now):
    """Finish one temporary KEY.SUB; keep_value promotes it, None drops it, sibling overrides survive."""
    s, key, sub = resolve(addr, skill)
    if sub is None:
        raise UsageError(f"{addr}: expected KEY.SUB")
    d = _config.defaults(s)
    if keep_value is not None and _config.apply_temp(d, _config.effective(s, now), addr, keep_value) is None:
        raise UsageError(f"{addr}: {dumps(keep_value)} does not match the default's type ({dumps(d[key]['value'])})")
    with _paths.locked(_config.user_file(s)):
        u = _config.user(s)
        drop_temps(u, None, now)
        if keep_value is not None:
            whole = dict(_config.permanent(s)[key])
            whole[sub] = keep_value
            if whole == d[key]["value"]:
                u.pop(key, None)
            else:
                u[key] = whole
        temps = u.get(_config.TEMP)
        if isinstance(temps, dict):
            for temp_addr in list(temps):
                if temp_addr == addr:
                    temps.pop(temp_addr)
                elif temp_addr == key and isinstance(temps[temp_addr], dict) and isinstance(temps[temp_addr].get("value"), dict):
                    values = dict(temps[temp_addr]["value"])
                    if sub in values:
                        values.pop(sub)
                        if values:
                            temps[temp_addr]["value"] = values
                        else:
                            temps.pop(temp_addr)
            if not temps:
                u.pop(_config.TEMP, None)
        write(_config.user_file(s), u)
    current = _config.effective(s, now)[key].get(sub)
    action = f"kept as {dumps(current)}" if keep_value is not None else f"temporary entry removed; now {dumps(current)}"
    print(f"{addr}: {action}")
    return 0


def cmd_set(key, value, skill):
    s, key, sub = resolve(key, skill)
    d = _config.defaults(s)
    with _paths.locked(_config.user_file(s)):  # KEY.SUB is built from the file too: read, check and write under one lock
        if sub is not None:  # one entry of a dict: the other entries keep their effective values
            whole, dv = dict(_config.permanent(s)[key]), d[key]["value"]
            if value is not None:
                whole[sub] = value
            elif sub in dv:
                whole[sub] = dv[sub]
            else:
                whole.pop(sub, None)
            value = whole
        if value is not None and not _config.valid_for(d[key], value):
            raise UsageError(f"{key}: {dumps(value)} does not match the default's type ({dumps(d[key]['value'])})" + (f" or is not one of {', '.join(d[key]['choices'])}" if d[key].get("choices") else ""))
        u = _config.user(s)
        drop_temps(u, key, time.time())
        if value is None or value == d[key]["value"]:
            u.pop(key, None)
        else:
            u[key] = value
        write(_config.user_file(s), u)
    print(f"{key} = {dumps(_config.effective(s)[key])}  ({'default' if key not in u else 'user'})")
    return 0


def local_when(ts, now):
    """Epoch s -> local HH:MM, with the date when it is not today (a multi-day override names its day). Not a number: shown as-is."""
    if isinstance(ts, bool) or not isinstance(ts, (int, float)):
        return str(ts)
    t, n = datetime.fromtimestamp(ts), datetime.fromtimestamp(now)
    return t.strftime("%H:%M") if t.date() == n.date() else t.strftime("%Y-%m-%d %H:%M")


def parse_when(text, now):
    """--until WHEN -> epoch s. HH:MM: local today, or tomorrow once that moment has passed (equal = passed). Else ISO-8601 (naive = local), which must lie after now."""
    m = re.fullmatch(r"(\d{1,2}):(\d{2})", text)
    if m:
        h, mi = int(m[1]), int(m[2])
        if h > 23 or mi > 59:
            raise UsageError(f"--until {text!r}: hour 0-23, minute 0-59")
        at = datetime.fromtimestamp(now).replace(hour=h, minute=mi, second=0, microsecond=0)
        if at.timestamp() <= now:
            at += timedelta(days=1)
        return int(at.timestamp())
    try:
        at = datetime.fromisoformat(text).timestamp()
    except ValueError:
        raise UsageError(f"--until {text!r}: HH:MM or an ISO-8601 datetime")
    if at <= now:
        raise UsageError(f"--until {text!r} is not in the future")
    return int(at)


def parse_for(text, now):
    """--for DURATION -> epoch s: now + count x unit (m, h, d); count >= 1."""
    m = re.fullmatch(r"([1-9]\d*)([mhd])", text)
    if not m:
        raise UsageError(f"--for {text!r}: a count and m, h or d (30m, 3h, 2d)")
    return int(now + int(m[1]) * UNIT_S[m[2]])


def expiry_of(a, now):
    """--until / --for -> None (flag absent), "" (remove the end) or epoch s."""
    if a.until is not None:
        return "" if a.until == "" else parse_when(a.until, now)
    if a.duration is not None:
        return "" if a.duration == "" else parse_for(a.duration, now)
    return None


def parse_ends(text, now):
    """`ends DATE` -> the date as given: a calendar day, today or later."""
    try:
        ok = re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", text) and datetime.fromisoformat(text)
    except ValueError:
        ok = None
    if not ok:
        raise UsageError(f"ends {text!r}: a date as YYYY-MM-DD")
    today = datetime.fromtimestamp(now).strftime("%Y-%m-%d")
    if text < today:
        raise UsageError(f"ends {text!r} is before today ({today})")
    return text


def ends_text(ends, now):
    return f"{'ended' if isinstance(ends, str) and ends < datetime.fromtimestamp(now).strftime('%Y-%m-%d') else 'ends'} {ends}"


def latest_reset(budget, platform):
    """Budget key's newest 7 d reset from its platform's usage-log rows; None without one."""
    return (q.latest_7d([budget], platform=platform).get(budget) or {}).get("reset")


def expire_stale(entries, now):
    """Write-time cleanup by the time rule: an expired override goes whole, policy included -- keeping the policy would revive it once policy_until is gone; a passed reset_at goes too.
    The end at a 7 d window reset or stop's even rate is the sampler's (quota_lib.end_at_window_reset, end_at_even_rate), written within a minute of the reading."""
    for budget in list(entries):
        e = entries[budget]
        if "reset_at" in e and q.reset_at_of(entries, budget, now) is None:
            e.pop("reset_at")
            e.pop("reset_ref", None)
        if q.policy_expired(e, now):
            entries[budget].pop("policy", None)
            entries[budget].pop("policy_until", None)
            entries[budget].pop("policy_end", None)
        if not entries[budget]:
            entries.pop(budget)


def policy_text(entries, acct, now):
    """Listing text: `policy burn`, `policy burn until 17:30`, `policy pace (burn expired at 17:30)`."""
    e = entries.get(acct) or {}
    if e.get("policy_until") is None:
        return f"policy {q.policy_of(entries, acct, now)}"
    when = local_when(e["policy_until"], now)
    if q.policy_expired(e, now):
        return f"policy {q.policy_of(entries, acct, now)} ({e.get('policy') or 'pace'} expired at {when})"
    return f"policy {q.policy_of(entries, acct, now)} until {when}" + {"7d_reset": " (7d reset)", "even": " (even rate or 7d reset)"}.get(e.get("policy_end"), "")


def cmd_accounts(name, fields, expiry, now, reset_at=None):
    """fields: policy, plan, provider, ends -> None (not given), "" (remove) or the value. expiry, reset_at: None, "" (remove) or epoch s."""
    pol = _paths.read_json(_paths.ACCOUNTS)
    entries = pol.setdefault("accounts", {})
    targets = q.budget_targets()
    if name is None:
        for target in targets:
            budget = target["acct"]
            if budget:
                e = entries.get(budget, {})
                row = (q.latest_7d([budget], platform=target["platform"]).get(budget) or {}).get("row")
                ra, bank = q.reset_plan(entries, budget, now, q.bank_rows(row))  # k unknown here: a Claude bank expiring after the 7 d reset is not counted
                print(f"{target['name']:<12} {budget} " + policy_text(entries, budget, now) + (f" reset-at {local_when(ra, now)}" + (" (bank)" if bank else "") if ra else "") + "".join(f" {f} {e[k]}" for f, k in PLAN_FIELDS.items() if e.get(k)) + (f" {ends_text(e['ends'], now)}" if e.get("ends") else ""))
        return 0
    matches = [target for target in targets if target["name"] == name]
    if len(matches) > 1:
        raise UsageError(f"{name!r} names {len(matches)} budgets")
    if not matches:
        known = ", ".join(target["name"] for target in targets if target["name"])
        raise UsageError(f"no budget named {name!r}; known: {known or 'none'}")
    target = matches[0]
    if not target["acct"]:
        raise UsageError(f"{name!r} has no login on record ({target['dir']}): log in once, then set its policy")
    budget = target["acct"]
    if target["platform"] != q.DEFAULT_PLATFORM and any(fields[k] is not None for k in PLAN_FIELDS):
        raise UsageError("--plan and --provider apply only to Claude accounts")
    if any(v is not None for v in (*fields.values(), expiry, reset_at)):
        if fields["policy"] and fields["policy"] not in q.POLICIES:
            raise UsageError(f"policy {fields['policy']!r}: one of {', '.join(q.POLICIES)}")
        if expiry not in (None, "") and not fields["policy"]:
            raise UsageError("--until/--for needs --policy: the override names the policy it holds")
        # provider's 7 d reset of the newest reading, while still ahead; a passed one names an old window -> None (the sampler fills reset_ref from the next reading)
        ref = latest_reset(budget, target["platform"]) if reset_at or fields["policy"] in END_AT_RESET else None
        ref = ref if ref is not None and ref > now else None
        if reset_at and ref is not None and reset_at > ref:
            raise UsageError(f"--reset-at {local_when(reset_at, now)} is after the provider's own 7 d reset at {local_when(ref, now)}: the window resets there first; give an earlier time")
        with _paths.locked(_paths.ACCOUNTS):
            pol = _paths.read_json(_paths.ACCOUNTS)  # re-read under the lock: the sampler may have written since
            entries = pol.setdefault("accounts", {})
            update_entry(entries, budget, fields, expiry, reset_at, ref, now)
            write(_paths.ACCOUNTS, pol)
    print(f"{name} {budget} " + dumps(entries.get(budget, {})))
    return 0


def update_entry(entries, acct, fields, expiry, reset_at, ref, now):
    """The write of cmd_accounts on entries (changed in place): expired overrides dropped first, then the given fields. ref = the budget's 7 d reset still ahead, or None."""
    expire_stale(entries, now)
    e = entries.setdefault(acct, {})
    if fields["policy"] is not None:
        if fields["policy"]:
            e["policy"] = fields["policy"]
        else:
            e.pop("policy", None)
        e.pop("policy_until", None)  # a plain set or a removal replaces any override
        e.pop("policy_end", None)
        if fields["policy"] in END_AT_RESET and expiry is None:  # ends at the provider's 7 d reset; none known -> now + 7 d, the latest a reset can be
            e["policy_until"] = int(ref) if ref is not None else int(now + q.WINDOW_S["7d"])
            if ref is not None or fields["policy"] == "stop":  # stop's even end needs no reset reading; burn / unlimited mark the reset only when it is known
                e["policy_end"] = END_AT_RESET[fields["policy"]]
    for f, k in PLAN_FIELDS.items():
        if fields[f] == "":
            e.pop(k, None)
        elif fields[f] is not None:
            e[k] = fields[f]
    if fields["ends"] == "":
        e.pop("ends", None)
    elif fields["ends"] is not None:
        e["ends"] = fields["ends"]
    if expiry == "":
        e.pop("policy_until", None)
    elif expiry is not None:
        e["policy_until"] = expiry
    if expiry is not None:
        e.pop("policy_end", None)  # an explicit end is the manager's, not the reset's
    if reset_at == "":
        e.pop("reset_at", None)
        e.pop("reset_ref", None)
    elif reset_at is not None:
        e["reset_at"] = reset_at
        e.pop("reset_ref", None)
        if ref is not None:
            e["reset_ref"] = ref
    if not e:
        entries.pop(acct)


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
    end = p.add_mutually_exclusive_group()
    end.add_argument("--until", metavar="WHEN", help="temporary: ends at WHEN, HH:MM (local; today, or tomorrow once passed) or an ISO-8601 datetime in the future")
    end.add_argument("--for", dest="duration", metavar="DURATION", help="temporary: ends DURATION from now, count + m, h or d (30m, 3h, 2d)")
    p = sub.add_parser("unset", help="back to the default")
    p.add_argument("key", metavar="KEY")
    p.add_argument("--skill")
    p = sub.add_parser("accounts", help="list or set quota overrides by Claude, Codex, or Antigravity budget NAME")
    p.add_argument("name", metavar="NAME", nargs="?")
    p.add_argument("field", metavar="ends", nargs="?", choices=["ends"], help="followed by DATE: record the subscription's last day")
    p.add_argument("date", metavar="DATE", nargs="?", help="YYYY-MM-DD, today or later; empty removes it")
    p.add_argument("--policy", help=f"one of {', '.join(q.POLICIES)}; empty removes; alone it is permanent")
    end = p.add_mutually_exclusive_group()
    end.add_argument("--until", metavar="WHEN", help="the override ends at WHEN: HH:MM (local; today, or tomorrow once passed) or an ISO-8601 datetime in the future; empty removes the end")
    end.add_argument("--for", dest="duration", metavar="DURATION", help="the override ends DURATION from now: count + m, h or d (30m, 3h, 2d); empty removes the end")
    p.add_argument("--reset-at", dest="reset_at", metavar="WHEN", help="override of the bank-derived early reset: the manager resets the 7 d window early at WHEN (as --until); quota_status paces toward it until it passes or the window resets; empty removes")
    p.add_argument("--plan", help="plan label (pooling key, e.g. max5x); empty removes")
    p.add_argument("--provider", help="T3 provider instance id; empty removes")
    a = ap.parse_args(argv)
    try:
        if getattr(a, "skill", None) and a.skill not in _config.skills():
            raise UsageError(f"no config in skill {a.skill!r}; skills with config: {', '.join(_config.skills())}")
        if a.cmd == "show":
            return cmd_show(a.skill, a.doc, time.time())
        if a.cmd == "get":
            s, k, sub = resolve(a.key, a.skill)
            v = _config.effective(s)[k]
            if sub is not None and sub not in v:
                raise UsageError(f"{k} has no entry {sub!r}")
            print(dumps(v if sub is None else v[sub]))
            return 0
        if a.cmd == "set":
            now = time.time()
            until = expiry_of(a, now)
            if until == "":
                raise UsageError("--until/--for needs a value on set")
            if until is not None:
                return cmd_set_temp(a.key, parse_value(" ".join(a.value)), until, a.skill, now)
            return cmd_set(a.key, parse_value(" ".join(a.value)), a.skill)
        if a.cmd == "unset":
            return cmd_set(a.key, None, a.skill)
        if a.cmd == "accounts":
            if a.field and a.date is None:
                raise UsageError("ends needs a date (YYYY-MM-DD), or \"\" to remove it")
            now = time.time()
            fields = {"policy": a.policy, "plan": a.plan, "provider": a.provider, "ends": parse_ends(a.date, now) if a.date else a.date}
            if a.name is None and any(v is not None for v in (*fields.values(), a.until, a.duration, a.reset_at)):
                raise UsageError("a field flag needs NAME")
            reset_at = None if a.reset_at is None else "" if a.reset_at == "" else parse_when(a.reset_at, now)
            return cmd_accounts(a.name, fields, expiry_of(a, now), now, reset_at)
    except UsageError as e:
        print(f"config: {e}", file=sys.stderr)
        return 2
    return 2


if __name__ == "__main__":
    sys.exit(main())
