# SPDX-License-Identifier: MIT
"""0.1.25: retired delegation-orchestrator route.* keys -> route.trust / route.ladder / route.climb_n in <home>/.agent-pm-kit/delegation-orchestrator/config.json.

pending: user config holds any retired route.* key, permanent or under "_temp".
plan: one line per key: its value and where it goes.
  - route.pin / route.pin.* -> dropped, value printed (pin meant first choice; route.fallback means strongest).
  - route.forbid -> rules with model (no kind): dropped; if model is on the shipped route.trust list, also sets route.trust.<model> = "off". Rules with kind or without model -> dropped, printed.
  - route.trial.off -> model on shipped route.trust -> route.trust.<model> = "off", else dropped.
  - route.trial.ladder -> route.ladder; route.trial.min_n -> route.climb_n (when user-set and new key not already set).
  - route.offer, route.separate, route.sigma_p_logit, route.project_min_n, route.seed_weight_n, route.trial.margin_p -> dropped, value printed.
apply: backs up to config.json.pre-0.1.25, atomic write, verifies no retired key remains; any failure restores original bytes.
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


def convert(u, now):
    """User config dict -> (new dict, plan lines). Pure: no I/O."""
    C, _, rp = _lib()
    d = C.defaults("delegation-orchestrator")
    ship_trust = d["route.trust"]["value"]
    out = {k: v for k, v in u.items() if not _is_retired(k) and k != TEMP}
    user_trust = dict(u.get("route.trust")) if isinstance(u.get("route.trust"), dict) else {}
    temps = u.get(TEMP) if isinstance(u.get(TEMP), dict) else None
    new_temps, lines = {}, []

    def off_trust(mod, src_desc):
        mk = rp.model_key(mod)
        if mk not in ship_trust:
            return f"dropped ({mk!r} not on shipped route.trust)"
        if mk in user_trust:
            return f"dropped (route.trust.{mk} = {user_trust[mk]!r} already set)"
        user_trust[mk] = "off"
        return f"dropped; route.trust.{mk} = 'off' ({src_desc})"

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
                        note = off_trust(rule["model"], f"from route.forbid.{name}")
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
                        note = off_trust(mod, "from route.trial.off")
                        lines.append(f"route.trial.off.{mod} = {val!r}: {note}")
                    else:
                        lines.append(f"route.trial.off.{mod} = {val!r}: dropped")
        elif k == "route.trial.ladder":
            if "route.ladder" in out:
                lines.append(f"route.trial.ladder = {v!r}: dropped (route.ladder already set)")
            elif isinstance(v, str) and v != d["route.ladder"]["value"]:
                out["route.ladder"] = v
                lines.append(f"route.trial.ladder = {v!r} -> route.ladder")
            else:
                lines.append(f"route.trial.ladder = {v!r}: dropped")
        elif k == "route.trial.min_n":
            if "route.climb_n" in out:
                lines.append(f"route.trial.min_n = {v!r}: dropped (route.climb_n already set)")
            elif isinstance(v, (int, float)) and not isinstance(v, bool) and v != d["route.climb_n"]["value"]:
                out["route.climb_n"] = v
                lines.append(f"route.trial.min_n = {v!r} -> route.climb_n")
            else:
                lines.append(f"route.trial.min_n = {v!r}: dropped")
        elif k in SIMPLE_DROP:
            lines.append(f"{k} = {v!r}: dropped")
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
            if addr == "route.trial.ladder" and isinstance(val, str):
                new_temps["route.ladder"] = {"value": val, "until": until}
                lines.append(f"temporary {addr} = {val!r} -> temporary route.ladder")
            elif addr == "route.trial.min_n" and isinstance(val, (int, float)) and not isinstance(val, bool):
                new_temps["route.climb_n"] = {"value": val, "until": until}
                lines.append(f"temporary {addr} = {val!r} -> temporary route.climb_n")
            elif addr.startswith("route.trial.off.") and val == "off":
                mod = rp.model_key(addr[len("route.trial.off."):])
                if mod in ship_trust:
                    new_temps[f"route.trust.{mod}"] = {"value": "off", "until": until}
                    lines.append(f"temporary {addr} = {val!r} -> temporary route.trust.{mod}")
                else:
                    lines.append(f"temporary {addr} = {val!r}: dropped ({mod!r} not on shipped route.trust)")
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
    return [f"{path}: back up to {path}.pre-{VERSION}, then:"] + convert(u, time.time())[1]


def apply(root):
    _, P, _ = _lib()
    path = _file(root)
    u = P.read_json(path)
    if not _held(u):
        return
    new, _ = convert(u, time.time())
    with open(path, "rb") as f:
        orig = f.read()
    shutil.copy2(path, f"{path}.pre-{VERSION}")
    try:
        P.write_json(path, new)
        back = P.read_json(path)
        if _held(back) or back != new:
            raise RuntimeError(f"{path}: verify failed (retired route.* left or new keys did not read back)")
    except Exception as e:
        with open(path, "wb") as f:
            f.write(orig)
        raise RuntimeError(f"{e}; {path} put back") from e
