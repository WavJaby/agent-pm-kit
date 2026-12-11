# SPDX-License-Identifier: MIT
"""0.1.25: retired delegation-orchestrator route.* keys -> route.trust / route.ladder / route.climb_n in <home>/.agent-pm-kit/delegation-orchestrator/config.json.

pending: user config holds any retired route.* key, permanent or under "_temp".
plan: one line per key: its value and where it goes.
  - route.pin / route.pin.* -> dropped, value printed (pin meant first choice; route.fallback means strongest).
  - route.forbid rule with model, no kind -> route.trust.<model> = "off" when the model is on the shipped route.trust list and the rule has no harness
    or its own vendor harness; a rule on another harness is dropped (a ban there is no model-wide off). Rules with kind or without model -> dropped.
  - route.trial.off.<model> = "off" -> route.trust.<model> = "off" when on the shipped list, else dropped; whole-key route.trial.off = {model: "off"} likewise.
  - route.trial.ladder -> route.ladder when route.ladder accepts it (no design / plan); route.trial.min_n -> route.climb_n (when user-set and new key not already set).
  - route.offer, route.separate, route.sigma_p_logit, route.project_min_n, route.seed_weight_n, route.trial.margin_p -> dropped, value printed.
  - mode.* (the six quota_status mode thresholds; the mode table is gone, room replaces it) -> dropped, value printed.
  - temporary (_temp) values convert the same way, keeping their end time (route.trust.<model> entries under _temp).
apply: backs up to config.json.pre-0.1.25 (the first backup is kept), atomic write, verifies no retired key remains; any failure restores original bytes.
"""
import os, shutil, sys, time

VERSION = "0.1.25"
SCOPE = "global"
SUMMARY = "delegation-orchestrator config: migrate retired route.* keys to route.trust / route.ladder / route.climb_n; drop route.pin and other retired keys."
WHILE_PENDING = "the retired route.* keys are ignored (unknown keys): route.py uses the shipped defaults."

SCRIPTS = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "skills", "delegation-orchestrator", "scripts")
TEMP = "_temp"
RETIRED = frozenset({
    "route.pin", "route.forbid", "route.offer", "route.separate",
    "route.sigma_p_logit", "route.project_min_n", "route.seed_weight_n",
    "route.trial.ladder", "route.trial.min_n", "route.trial.margin_p", "route.trial.off",
    "mode",  # prefix: every mode.<key> (req:317 S3)
})
SIMPLE_DROP = frozenset({
    "route.offer", "route.separate", "route.sigma_p_logit",
    "route.project_min_n", "route.seed_weight_n", "route.trial.margin_p",
})


def _lib():
    if SCRIPTS not in sys.path:
        sys.path.insert(0, SCRIPTS)
    import _config, _paths, route_pick
    return _config, _paths, route_pick


def _file(root):
    return os.path.join(root, "." + _lib()[1].NAME, "delegation-orchestrator", "config.json")


def _is_retired(addr):
    return addr in RETIRED or any(addr.startswith(k + ".") for k in RETIRED)


def _held(u):
    temps = u.get(TEMP) if isinstance(u.get(TEMP), dict) else {}
    return [k for k in u if _is_retired(k)] + [k for k in temps if _is_retired(k)]


MIGRATED_OFF_LADDER = ("design", "plan")  # retired trial ladders named them; route_pick no longer refuses them (A1: on no rung)


def _ladder_ok(v):
    """True when route.ladder accepts the string v (route_pick.ladder_of: no unknown kind, no repeat) and it names no design / plan."""
    if not isinstance(v, str):
        return False
    try:
        rungs = _lib()[2].ladder_of(v)
    except ValueError:
        return False
    return not {k for r in rungs for k in r} & set(MIGRATED_OFF_LADDER)


def convert(u, now):
    """User config dict -> (new dict, plan lines). Pure: no I/O."""
    C, _, rp = _lib()
    d = C.defaults("delegation-orchestrator")
    ship_trust = d["route.trust"]["value"]
    out = {k: v for k, v in u.items() if not _is_retired(k) and k != TEMP}
    user_trust = dict(u.get("route.trust")) if isinstance(u.get("route.trust"), dict) else {}
    temps = u.get(TEMP) if isinstance(u.get(TEMP), dict) else None
    new_temps, lines = {}, []

    def trust_off(mod, harness):
        """-> (route.trust key to set 'off', None) or (None, why dropped). A ban on another harness is no model-wide off."""
        mk = rp.model_key(mod)
        if mk not in ship_trust:
            return None, f"dropped ({mk!r} not on shipped route.trust)"
        own = rp.HARNESS_OF.get(rp.vendor(mk))
        if harness is not None and harness != own:
            return None, f"dropped (harness {harness!r} is not {mk!r}'s own harness {own!r}: a ban there is no model-wide off)"
        return mk, None

    def off_permanent(mod, harness, src):
        mk, why = trust_off(mod, harness)
        if mk is None:
            return why
        if mk in user_trust:
            return f"dropped (route.trust.{mk} = {user_trust[mk]!r} already set)"
        user_trust[mk] = "off"
        return f"dropped; route.trust.{mk} = 'off' ({src})"

    def off_temp(mod, harness, until):
        mk, why = trust_off(mod, harness)
        if mk is None:
            return why
        new_temps[f"route.trust.{mk}"] = {"value": "off", "until": until}
        return f"dropped; temporary route.trust.{mk} = 'off' until {until}"

    # Permanent keys
    for k, v in u.items():
        if not _is_retired(k):
            continue
        if k == "route.pin":
            lines.append(f"route.pin = {v!r}: dropped (pin meant first choice; route.fallback means strongest)")
        elif k == "route.forbid":
            if not isinstance(v, dict):
                lines.append(f"route.forbid = {v!r}: dropped")
            else:
                for name, rule in v.items():
                    if rule == "off" or not isinstance(rule, dict):
                        lines.append(f"route.forbid.{name} = {rule!r}: dropped")
                    elif "model" in rule and "kind" not in rule:
                        note = off_permanent(rule["model"], rule.get("harness"), f"from route.forbid.{name}")
                        lines.append(f"route.forbid.{name} = {rule!r}: {note}")
                    elif "model" in rule and "kind" in rule:
                        lines.append(f"route.forbid.{name} = {rule!r}: dropped (no per-kind ban)")
                    else:
                        lines.append(f"route.forbid.{name} = {rule!r}: dropped (covered by route.ladder)")
        elif k == "route.trial.off":
            if not isinstance(v, dict):
                lines.append(f"route.trial.off = {v!r}: dropped")
            else:
                for mod, val in v.items():
                    if val == "off":
                        note = off_permanent(mod, None, "from route.trial.off")
                        lines.append(f"route.trial.off.{mod} = {val!r}: {note}")
                    else:
                        lines.append(f"route.trial.off.{mod} = {val!r}: dropped")
        elif k == "route.trial.ladder":
            if "route.ladder" in out:
                lines.append(f"route.trial.ladder = {v!r}: dropped (route.ladder already set)")
            elif _ladder_ok(v) and v != d["route.ladder"]["value"]:
                out["route.ladder"] = v
                lines.append(f"route.trial.ladder = {v!r} -> route.ladder")
            else:
                lines.append(f"route.trial.ladder = {v!r}: dropped (not a route.ladder: design and plan are on no rung)")
        elif k == "route.trial.min_n":
            if "route.climb_n" in out:
                lines.append(f"route.trial.min_n = {v!r}: dropped (route.climb_n already set)")
            elif isinstance(v, (int, float)) and not isinstance(v, bool) and v >= 1 and v != d["route.climb_n"]["value"]:
                out["route.climb_n"] = v
                lines.append(f"route.trial.min_n = {v!r} -> route.climb_n")
            else:
                lines.append(f"route.trial.min_n = {v!r}: dropped")
        else:
            lines.append(f"{k} = {v!r}: dropped")

    # Temporary keys
    if temps is not None:
        for addr, r in temps.items():
            if not _is_retired(addr):
                new_temps[addr] = r
                continue
            val = r.get("value") if isinstance(r, dict) else r
            until = r.get("until") if isinstance(r, dict) else None
            if not C.live(until, now):
                lines.append(f"temporary {addr} = {val!r}: dropped (expired)")
                continue
            if addr == "route.trial.ladder" and _ladder_ok(val):
                new_temps["route.ladder"] = {"value": val, "until": until}
                lines.append(f"temporary {addr} = {val!r} -> temporary route.ladder")
            elif addr == "route.trial.min_n" and isinstance(val, (int, float)) and not isinstance(val, bool) and val >= 1:
                new_temps["route.climb_n"] = {"value": val, "until": until}
                lines.append(f"temporary {addr} = {val!r} -> temporary route.climb_n")
            elif addr == "route.trial.off" and isinstance(val, dict):
                for mod, mval in val.items():
                    if mval == "off":
                        lines.append(f"temporary route.trial.off.{mod} = {mval!r}: {off_temp(mod, None, until)}")
                    else:
                        lines.append(f"temporary route.trial.off.{mod} = {mval!r}: dropped")
            elif addr.startswith("route.trial.off.") and val == "off":
                mod = addr[len("route.trial.off."):]
                lines.append(f"temporary {addr} = {val!r}: {off_temp(mod, None, until)}")
            elif addr.startswith("route.forbid.") and isinstance(val, dict) and "model" in val and "kind" not in val:
                lines.append(f"temporary {addr} = {val!r}: {off_temp(val['model'], val.get('harness'), until)}")
            else:
                lines.append(f"temporary {addr} = {val!r}: dropped")

    if user_trust:
        out["route.trust"] = user_trust
    if new_temps:
        out[TEMP] = new_temps
    return out, lines


def pending(root):
    return bool(_held(_lib()[1].read_json(_file(root))))


def plan(root):
    path = _file(root)
    u = _lib()[1].read_json(path)
    if not _held(u):
        return []
    return [f"{path}: back up to {path}.pre-{VERSION} (kept if present), then:"] + convert(u, time.time())[1]


def apply(root):
    _, P, _ = _lib()
    path = _file(root)
    u = P.read_json(path)
    if not _held(u):
        return
    new, _ = convert(u, time.time())
    with open(path, "rb") as f:
        orig = f.read()
    bak = f"{path}.pre-{VERSION}"
    if not os.path.exists(bak):  # the first backup is the pre-migration config; a later run never overwrites it
        shutil.copy2(path, bak)
    try:
        P.write_json(path, new)
        back = P.read_json(path)
        if _held(back) or back != new:
            raise RuntimeError(f"{path}: verify failed (retired route.* left or new keys did not read back)")
    except Exception as e:
        with open(path, "wb") as f:
            f.write(orig)
        raise RuntimeError(f"{e}; {path} put back") from e
