# /// script
# requires-python = ">=3.11"
# ///
"""Pick a worker model and account, show the model table, record outcomes and audit.

rank KIND [--providers ...] [--json]: use route_pick's per-kind table and append one pick row; prints PICK, account rows, at most one TRIAL or TRY line and model notes.
board [KIND] [--json]: print every offered model/effort row with P, fused cost, per-plan quota share and state; read-only.
trial [MODEL ANSWER] [--cap EFFORT] [--part KIND[:EFFORT] ...]: list trials or record an answer; yes starts or continues temporary trust.
offer [--refresh]: print the discovered offered model list; --refresh runs `agy models` first.
refresh: the weekly job's body (tools/schedule.py `weekly`): offer --refresh when agy is installed, then bench_fetch refresh when a benchmark download exists (its BenchLM choice kept); a skip is one line, a failure exits 1.
notice: the PM session-note lines (hooks: lib/session-note.ts): each newly offered model once; the routing inputs older than the weekly job's interval while that job is not installed, once per stale period.
record TASK --outcome done|fail|abandoned [--cause model|brief|outside] [--project DIR|'?']: route_log outcome.
audit [--all]: route_log audit.
note TASK... [--project DIR] [--remove]: print each task's state-note path (_paths.state_note_path), which the PM writes into the brief; route_log deletes the file when the task ends (route_log.drop_notes). --remove deletes a leftover `docs_state.py show` lists; refused, nothing deleted, while a named task has an open attempt or a running dispatch.

Reads: <state>/routing/log.jsonl, <state>/routing/trials.json, <state>/usage-log.jsonl, <state>/accounts.json, <state>/routing/fits.json, <state>/cache/quota-sample/fit.log, <state>/workers/models/<key>.md, benchmark files, delegation-orchestrator config (route.*), offered-list sources (offer_lib)
Writes: <state>/routing/log.jsonl (rank pick, record outcome); <state>/routing/trials.json; <state>/delegation-orchestrator/config.json (trial answer); <state>/routing/agy-models.json (offer --refresh, refresh); <state>/routing/notices.json (refresh: new models; notice: shown state)
Default: mutating
"""
import argparse, bisect, collections, datetime, json, math, os, sys, time
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(os.path.realpath(__file__)), "..", "..", "..", "tools")))  # realpath: the skill dir may be a link (~/.agents/skills -> repo); '..' must climb the real tree  # realpath: the skill dir may be a link (~/.agents/skills -> repo); '..' must climb the real tree
import _config  # noqa: E402
import _paths  # noqa: E402
import bench_fetch  # noqa: E402
import bench_lib  # noqa: E402
import config as config_tool  # noqa: E402  the one writer of per-skill config
import offer_lib  # noqa: E402
import schedule as schedule_tool  # noqa: E402  tools/schedule.py: the weekly job's interval, install state, command
import quota_lib as ql  # noqa: E402
import quota_pool as qp  # noqa: E402
import quota_sample  # noqa: E402
import route_log as rl  # noqa: E402
import route_pick as rp  # noqa: E402

TRIAL_PASS_LIMIT = 5  # T2.5: proposal boundary for keep
TRIAL_MISS_LIMIT = 2  # T2.5: model-cause misses end an unscoped trial
TRIAL_DAYS = 14  # T2.5: temporary trust duration
DAY_S = 24 * 60 * 60
TRIAL_S = TRIAL_DAYS * DAY_S
SKILL = "delegation-orchestrator"


def trials_path(state=None):
    """-> <state>/routing/trials.json; state default: ~/.agent-pm-kit."""
    return os.path.join(state or _paths.state_root(), "routing", "trials.json")


def read_trials(state=None):
    """-> model-keyed answers; no file or malformed top-level shape -> empty."""
    models = _paths.read_json(trials_path(state)).get("models")
    return models if isinstance(models, dict) else {}


def _trial_scores(bench, model):
    """All source/effort/harness scores for one canonical model key."""
    out = {}
    for source, table in bench.get("scores", {}).items():
        rows = {f"{effort}@{harness}": score for (key, effort, harness), score in table.items() if rp.model_key(key) == model}
        if rows:
            out[source] = rows
    return out


def _part_kind_effort(part):
    kind, sep, effort = part.partition(":")
    return kind, effort if sep else None


def parse_trial_parts(values):
    """Validate and canonicalize manager-selected kind or kind:effort parts."""
    if not values:
        raise ValueError("--part needs at least one KIND[:EFFORT]")
    parts = []
    for raw in values:
        if not isinstance(raw, str):
            raise ValueError("trial parts must be KIND[:EFFORT] strings")
        kind, sep, effort = raw.partition(":")
        if kind not in rl.KINDS or (sep and effort not in rp.PLATFORM_EFFORTS) or (sep and ":" in effort):
            raise ValueError(f"invalid trial part {raw!r}; use KIND[:{'|'.join(rp.PLATFORM_EFFORTS)}]")
        parts.append(f"{kind}:{effort}" if sep else kind)
    if len(set(parts)) != len(parts):
        raise ValueError("duplicate trial parts")
    whole_kinds = {part for part in parts if ":" not in part}
    overlap = [part for part in parts if ":" in part and _part_kind_effort(part)[0] in whole_kinds]
    if overlap:
        raise ValueError(f"overlapping trial parts: {', '.join(overlap)}")
    return parts


def _trial_counts(attempts, model, started, parts=None):
    """Outcomes since start and current open attempts for one model, across projects."""
    passes = misses = open_count = 0
    by_kind = collections.defaultdict(lambda: [0, 0])
    by_part = collections.defaultdict(lambda: [0, 0])
    selectors = [(_part_kind_effort(part), part) for part in parts or ()]
    for attempt in attempts:
        if rp.model_key(attempt["candidate"]["model"]) != model:
            continue
        part = None
        if parts is not None:
            part = next((name for ((kind, effort), name) in selectors
                         if attempt["kind"] == kind and (effort is None or attempt["candidate"]["effort"] == effort)), None)
            if part is None:
                continue
        if attempt["outcome"] is None:
            open_count += attempt["t_open"] >= started
            continue
        if attempt["t_close"] is None or attempt["t_close"] < started:
            continue
        index = None
        if attempt["outcome"] == "done" and attempt["first"] is True:
            passes += 1
            index = 0
        elif attempt["outcome"] == "fail" and attempt["cause"] in (None, "model"):
            misses += 1
            index = 1
        if index is not None and attempt["kind"]:
            by_kind[attempt["kind"]][index] += 1
            if part is not None:
                by_part[part][index] += 1
    return {"passes": passes, "misses": misses, "open": open_count,
            "by_kind": {kind: tuple(counts) for kind, counts in by_kind.items()},
            "by_part": {part: tuple(counts) for part, counts in by_part.items()}}


def _manual_temp_trust():
    """Changed temporary route.trust entries -> (model key, cap, until), including whole-map overrides."""
    out = []
    permanent = {rp.model_key(model): cap for model, cap in _config.permanent(SKILL)["route.trust"].items()}
    for addr, value, until in _config.temps(SKILL):
        if addr == "route.trust" and isinstance(value, dict):
            for model, cap in value.items():
                key = rp.model_key(model)
                if permanent.get(key) != cap:
                    out.append((key, cap, until))
        elif addr.startswith("route.trust."):
            model = rp.model_key(addr[len("route.trust."):])
            if permanent.get(model) != value:
                out.append((model, value, until))
    return [(model, cap, until) for model, cap, until in out if cap in rp.PLATFORM_EFFORTS]


def trial_miss_text(trial):
    """Miss count text; continued parts have no separate miss limit."""
    misses = trial["misses"]
    return f"{misses} misses" if trial.get("parts") is not None else f"{misses}/{TRIAL_MISS_LIMIT} misses"


def _trial_part_cells(model, parts, cfg, own, bench, fits, offer):
    """Parts -> lowest trusted cell at/above route.bar, or None when closed."""
    tables = {}
    cells = {}
    for part in parts:
        kind, effort = _part_kind_effort(part)
        if kind not in tables:
            tables[kind] = rp.build_table(kind, cfg, own, bench, fits, offer=offer)
        table = tables[kind]
        rows = [row for row in table["rows"] if row["cell"][0] == model and row["trusted"] and not row["off"]
                and (effort is None or row["effort"] == effort) and row["P"] >= table["bar"]]
        cells[part] = min(rows, key=lambda row: rp.PLATFORM_EFFORTS.index(row["effort"]))["cell"] if rows else None
    return cells


def trial_states(rows, bench, now, state=None, cfg=None, own=None, fits=None, offer=None):
    """Recorded and hand-set trials -> state by canonical model key; counts always come from the routing log."""
    attempts = rl.attempts(rows)
    records = read_trials(state)
    has_parts = any(isinstance(record, dict) and record.get("answer") == "yes" and "parts" in record for record in records.values())
    if has_parts:
        cfg = cfg or _config.effective(SKILL, now)
        own = rp.own_counts(rp.log_obs(rows)) if own is None else own
        fits = rp.fits_view(read_fits(state)[0]) if fits is None else fits
        offer = offer_lib.discover(state)[0] if offer is None else offer
    out = {}
    for name, record in records.items():
        if not isinstance(record, dict):
            continue
        model = rp.model_key(name)
        answer = record.get("answer")
        at = record.get("at")
        if answer == "yes":
            started = record.get("started")
            if isinstance(started, bool) or not isinstance(started, (int, float)):
                continue
            parts = record.get("parts")
            if parts is not None:
                try:
                    parts = parse_trial_parts(parts)
                except (TypeError, ValueError):
                    continue
                part_cells = _trial_part_cells(model, parts, cfg, own, bench, fits, offer)
                closed_parts = [part for part in parts if part_cells[part] is None]
            else:
                part_cells, closed_parts = {}, []
            counts = _trial_counts(attempts, model, started, parts)
            until = record.get("until", started + TRIAL_S)
            ended = (counts["passes"] >= TRIAL_PASS_LIMIT or
                     (parts is None and counts["misses"] >= TRIAL_MISS_LIMIT) or
                     (parts is not None and len(closed_parts) == len(parts)) or not _config.live(until, now))
            out[model] = {**record, **counts, "model": model, "state": "ended" if ended else "running", "started": started,
                          "until": until, "ended": ended, "manual": False, "skip_try": True,
                          "part_cells": part_cells, "closed_parts": closed_parts}
        elif answer == "later":
            today = isinstance(at, (int, float)) and not isinstance(at, bool) and datetime.datetime.fromtimestamp(at).date() == datetime.datetime.fromtimestamp(now).date()
            out[model] = {**record, "model": model, "state": "later today" if today else "later elapsed", "skip_try": today}
        elif answer in ("never", "drop"):
            snapshot = record.get("scores")
            changed = isinstance(snapshot, dict) and snapshot != _trial_scores(bench, model)
            out[model] = {**record, "model": model, "state": "scores changed" if changed else answer, "scores_changed": changed, "skip_try": not changed}
        elif answer == "keep":
            out[model] = {**record, "model": model, "state": "kept", "skip_try": False}

    for model, cap, until in _manual_temp_trust():
        if model in out:
            continue
        dispatched = [a["t_open"] for a in attempts if a["dispatch"] is not None and rp.model_key(a["candidate"]["model"]) == model]
        if not dispatched:
            continue
        started = min(dispatched)
        counts = _trial_counts(attempts, model, started)
        ended = counts["passes"] >= TRIAL_PASS_LIMIT or counts["misses"] >= TRIAL_MISS_LIMIT or not _config.live(until, now)
        out[model] = {**counts, "answer": "yes", "model": model, "started": started, "until": until, "cap": cap,
                      "state": "ended" if ended else "running", "ended": ended, "manual": True, "skip_try": True,
                      "part_cells": {}, "closed_parts": []}
    return out


def trial_line(kind, table, states, runnable=None):
    """One ended-trial question, else the oldest runnable trial part for this kind."""
    ended = [s for s in states.values() if s.get("state") == "ended"]
    if ended:
        trial = min(ended, key=lambda s: (s.get("started", s.get("at", 0)), s["model"]))
        if trial.get("parts") is not None:
            by_part = trial.get("by_part", {})
            detail = ", ".join(f"{part} {by_part.get(part, (0, 0))[0]}/{by_part.get(part, (0, 0))[1]}" for part in trial["parts"])
        else:
            by_kind = trial.get("by_kind", {})
            detail = ", ".join(f"{kind} {by_kind[kind][0]}/{by_kind[kind][1]}" for kind in rl.KINDS if kind in by_kind) or "none"
        line = (f"TRIAL {trial['model']} ended: {trial['passes']} passes, {trial['misses']} misses ({detail}): "
                "ask the manager to keep or drop")
        return {"model": trial["model"], "state": "ended", "line": line}

    candidates = []
    for trial in states.values():
        if trial.get("state") != "running" or trial["open"] >= TRIAL_PASS_LIMIT - trial["passes"]:
            continue
        if trial.get("parts") is not None:
            cells = [trial.get("part_cells", {}).get(part) for part in trial["parts"]
                     if _part_kind_effort(part)[0] == kind and trial.get("part_cells", {}).get(part) is not None]
            rows = [table["by_cell"].get(cell) for cell in cells]
            rows = [row for row in rows if row and row["trusted"] and not row["off"] and row["P"] >= table["bar"]]
        else:
            rows = [row for row in table["rows"] if row["cell"][0] == trial["model"] and row["try_path"] and row["trusted"]
                    and not row["off"] and row["P"] >= table["bar"]]
        if runnable is not None:
            rows = [row for row in rows if runnable(row)]
        if trial.get("parts") is None and rows:
            rows = [min(rows, key=lambda item: rp.PLATFORM_EFFORTS.index(item["effort"]))]
        if not rows:
            continue
        rows.sort(key=lambda item: rp.PLATFORM_EFFORTS.index(item["effort"]))
        candidates.append((trial.get("started", 0), trial["model"], rows, trial))
    if not candidates:
        return None
    _, model, rows, trial = min(candidates, key=lambda item: (item[0], item[1]))
    cells = ", ".join(rp.cell_str(row["cell"]) for row in rows)
    line = f"TRIAL {cells}: {trial['passes']}/{TRIAL_PASS_LIMIT} passes, {trial_miss_text(trial)}; use it for this task"
    return {"model": model, "cell": cells, "state": "running", "line": line}


def _stale_min(platform):
    return max(5.0, quota_sample.PLATFORMS.get(platform, {}).get("cadence_s", 60) / 60 + 2)


def read_fits(state=None):
    """-> (fits.json doc, written epoch) from <state>/routing/fits.json; missing -> (None, None)."""
    import quota_fit
    path = quota_fit.fits_path(state)
    if not os.path.exists(path):
        return None, None
    with open(path, encoding="utf-8") as f:
        doc = json.load(f)
    return doc, doc.get("written")


def fit_failure(state, written):
    """-> quota_sample.last_fit_failure of this state root: the sample job's last fit failed and fits.json (written epoch) is no newer; else None."""
    return quota_sample.last_fit_failure(os.path.join(state or _paths.state_root(), "cache", "quota-sample"), written)


def _latest_at(series, t):
    """Last row with row['t'] <= t, or None."""
    if not series:
        return None
    i = bisect.bisect_right(series, t, key=lambda r: r["t"]) - 1
    return series[i] if i >= 0 else None


def _w5_map(fits, plan):
    """fits_view + plan key -> {family: float w5} for live_used; {} when absent."""
    by_fam = ((fits or {}).get("plans") or {}).get(plan) or {}
    return {fam: float(e["w5"]) for fam, e in by_fam.items() if isinstance(e, dict) and e.get("w5") is not None}


def _k_of(fits, plan):
    """fits_view + plan key -> float k75['value'] or None."""
    ent = ((fits or {}).get("k75") or {}).get(plan)
    if not isinstance(ent, dict) or ent.get("value") is None:
        return None
    if ent.get("n") is not None and ent["n"] <= 0:
        return None
    return float(ent["value"])


def _load_spend(meters, since, state=None):
    """Load spend once per platform that has meter rows (Antigravity needs no spend load)."""
    out = {}
    acct_log = os.path.join(state, "session-acct.jsonl") if state else ql.SESSION_ACCT
    for plat in rp.PLATFORM_OF.values():
        if plat in ql.WINDOW_PLATFORMS or not meters.get(plat):
            continue
        if plat == ql.DEFAULT_PLATFORM:
            out[plat] = ql.load_usage(since=since, acct_log=acct_log)[0]
        elif plat == "codex":
            out[plat] = ql.codex_responses(since=since)
    return out


def build_accounts(meters, now, state=None, fits=None, spend=None):
    """Meter rows ({platform: load_meters rows}) + accounts.json -> list of account dicts for route_pick.pick (live used5/used7 + meter5/meter7 + err5/err7)."""
    pol = _paths.read_json(os.path.join(state, "accounts.json")).get("accounts", {}) if state else ql.policies()
    since = now - qp.RATE_S["7d"]
    if spend is None and fits and fits.get("plans"):
        spend = _load_spend(meters, since, state)
    accts = []
    for harness, plat in rp.PLATFORM_OF.items():
        stale_m = _stale_min(plat)
        plat_rows = meters.get(plat, ())
        by_ac = collections.defaultdict(list)
        for r in plat_rows:
            ac = r.get("acct")
            if ac:
                by_ac[ac].append(r)
        if not by_ac:
            continue
        plan_by_ac = {ac: (ac if plat in ql.WINDOW_PLATFORMS else ql.plan_key(pol, ac)) for ac in by_ac}
        plat_spend = None if (plat in ql.WINDOW_PLATFORMS or spend is None) else spend.get(plat, ())
        live = qp.live_rows(plat_rows, plat_spend, lambda ac, pm=plan_by_ac: _w5_map(fits, pm[ac]),
                            lambda ac, pm=plan_by_ac: _k_of(fits, pm[ac]), plat, now, since=since)
        live_by_ac = collections.defaultdict(list)
        for r in live:
            ac = r.get("acct")
            if ac:
                live_by_ac[ac].append(r)
        for ac, raw_rows in sorted(by_ac.items()):
            raw_r7 = next((r for r in reversed(raw_rows) if r.get("used7") is not None), None)
            if raw_r7 is None:
                continue
            l_rows = live_by_ac.get(ac, ())
            r7 = next((r for r in reversed(l_rows) if r.get("used7") is not None), None)
            if r7 is None:
                continue
            r5 = next((r for r in reversed(l_rows) if r.get("used5") is not None), None)
            t7, u7, reset7 = raw_r7["t"], float(r7["used7"]), r7.get("reset")
            sc = (raw_r7.get("scoped") or {}).get(ql.SCOPED_FABLE)
            scoped7 = float(sc) if sc is not None else None
            age_min = (now - t7) / 60.0
            policy = ql.policy_of(pol, ac, now)
            plan = plan_by_ac[ac]
            k_ent = ((fits or {}).get("k75") or {}).get(plan)
            ra, bank = ql.reset_plan(pol, ac, now, raw_rows, qp.k_value(k_ent))
            fc5 = qp.forecast(l_rows, ac, "5h", qp.RATE_S["5h"])
            fc7 = qp.forecast(l_rows, ac, "7d", qp.RATE_S["7d"])
            # r7_24h is in 7d %/h; pace_projection converts it to 5h %/h with k.
            r7_24h = fc7["rate"] if fc7 is not None else None
            acct_dict = {
                "acct": ac, "budget": rl.budget_id(ac), "harness": harness, "platform": plat,
                "plan": plan, "policy": policy, "reset_at": ra, "bank": bank,
                "name": ql.name_of(ac), "t3_provider": (pol.get(ac) or {}).get("t3_provider"),
                "used7": u7, "meter7": r7.get("meter7"), "err7": r7.get("err7"), "reset7": reset7, "scoped7": scoped7,
                "used5": float(r5["used5"]) if r5 else None, "meter5": r5.get("meter5") if r5 else None,
                "err5": r5.get("err5") if r5 else None, "reset5": r5.get("reset5") if r5 else None,
                "age_min": round(age_min, 1), "stale": age_min > stale_m,
            }
            proj = qp.pace_projection(acct_dict, fc5, k_ent, now, r7_24h)
            acct_dict.update(proj)
            acct_dict["r7_24h"] = r7_24h
            accts.append(acct_dict)
    return accts


def build_running(rows, accounts, meters, cfg, own, bench, fits, done, offer, now, trial_states=None, wall=None, spend=None):
    """Open dispatches (< RUN_MAX_H old) -> ({acct: (run7, run5, run7_fable)}, tables used for their costs). run7_fable = the Fable dispatches' part of run7, also in % of the whole week, net of the rise of Fable's own meter."""
    spread = fits.get("spread") or rp.DEFAULT_SPREAD
    by_budget = {a["budget"]: a for a in accounts}
    rep_ids = {r["id"] for r in rows if r["type"] == "report" and r.get("id")}
    closed_pairs = {(a["task"], rl.cand_str(a["candidate"])) for a in rl.attempts(rows) if a["outcome"] in ("done", "fail", "abandoned")}
    open_dispatches = []
    extra_cells = collections.defaultdict(set)
    for r in rows:
        if r.get("type") != "dispatch":
            continue
        t0 = r.get("t", 0)
        if not (t0 < now < t0 + rp.RUN_MAX_H * 3600):
            continue
        if r.get("id") and r["id"] in rep_ids:
            continue
        if (r.get("task"), rl.cand_str(r["candidate"])) in closed_pairs:
            continue
        b = r["candidate"].get("budget")
        a = by_budget.get(b)
        if a is None:
            continue
        cell = rp.cell_of(r["candidate"])
        kind = r.get("kind")
        open_dispatches.append((r, a, t0, cell))
        extra_cells[kind].add(cell)
    tables = {kind: rp.build_table(kind, cfg, own, bench, fits, done, offer, extra_cells=extra_cells[kind],
                                   trial_states=trial_states, wall=wall) for kind in extra_cells}
    open_by_ac = collections.defaultdict(list)
    for r, a, t0, cell in open_dispatches:
        table = tables.get(r.get("kind"))
        cell_row = table["by_cell"].get(cell) if table else None
        if cell_row is None:
            continue
        c = rp.table_cost(cell_row, a.get("plan"))
        if c["pct7d"] is not None and c["pct5h"] is not None:
            open_by_ac[a["acct"]].append((t0, cell[0] == ql.FABLE, (c["pct7d"], c["pct5h"])))
    since = now - qp.RATE_S["7d"]
    out = {}
    for a in accounts:
        ac = a["acct"]
        disps = open_by_ac.get(ac)
        if not disps:
            continue
        t0 = min(d[0] for d in disps)
        plat = a["platform"]
        plan = a.get("plan")
        ac_rows = [r for r in meters.get(plat, ()) if r.get("acct") == ac]
        w5 = _w5_map(fits, plan)
        k = _k_of(fits, plan)
        est_err = 0.0 if plat in ql.WINDOW_PLATFORMS else qp.EST_ERR.get(plat, qp.METER_ERR)
        ac_spend = None if (plat in ql.WINDOW_PLATFORMS or spend is None) else [r for r in spend.get(plat, ()) if r[5] == ac]
        rise = [0.0, 0.0]
        for i, w in enumerate(("7d", "5h")):
            series = [r for r in ac_rows if r["t"] <= now and r.get(ql.QUOTAS[w][0]) is not None]
            x = _latest_at(series, t0)
            if x:
                k_q = k if w == "7d" else 1.0
                est_now, _ = qp.live_used(series, ac_spend, w5, k_q, est_err, now, quota=w, plat=plat, since=since)
                if x["t"] >= ql.last_span(series, w)[0]["t"]:
                    est_t0, _ = qp.live_used(series, ac_spend, w5, k_q, est_err, t0, quota=w, plat=plat, since=since)
                    rise[i] = est_now - est_t0
                else:  # reset or refilled since t0: the rise is what the meter shows now
                    rise[i] = est_now
        run7_fable = 0.0
        fable = [d for d in disps if d[1]]
        if fable:
            series = [r for r in ac_rows if r["t"] <= now and r.get("used7") is not None and ql.fable7(r) is not None]
            x = _latest_at(series, min(d[0] for d in fable))
            in_span = x and x["t"] >= ql.last_span(series, "7d")[0]["t"]
            rise_f = ql.fable7(series[-1]) - (ql.fable7(x) if in_span else 0.0) if x else 0.0
            run7_fable = rp.running_cost([d[2] for d in fable], rise_f, 0.0, spread)[0]
        out[ac] = (*rp.running_cost([d[2] for d in disps], rise[0], rise[1], spread), run7_fable)
    return out, tables


def _acct_label(r):
    return r.get("name") or r.get("budget") or r.get("acct")


def _inputs(state=None, now=None, table_kinds=()):
    """Shared route inputs plus tables needed by this caller; active dispatch kinds are added for running-cost estimates."""
    now = time.time() if now is None else now
    rows, bad = rl.read_rows(state)
    own = rp.own_counts(rp.log_obs(rows))
    doc, bench_local = bench_lib.load(state)
    bench = rp.bench_view(doc)
    fdoc, fwritten = read_fits(state)
    fits = rp.fits_view(fdoc)
    done_attempts = [x for x in rl.current_attempts(rows) if x["outcome"] == "done"]
    done = [(x["task"], x["kind"], rp.cell_of(x["candidate"])) for x in done_attempts]
    wall_samples = collections.defaultdict(list)
    for x in done_attempts:
        if x["kind"] and x["wall"] > 0:
            wall_samples[(rp.cell_of(x["candidate"]), x["kind"])].append(math.log(x["wall"] / 60.0))
    wall_by_pair = {k: (sum(xs), len(xs)) for k, xs in wall_samples.items()}
    wall_prior = rp.fuse(None, 0, (sum(total for total, _ in wall_by_pair.values()), sum(n for _, n in wall_by_pair.values())), log=True)
    wall = (wall_prior, wall_by_pair)
    log = os.path.join(state or _paths.state_root(), "usage-log.jsonl")
    since = now - qp.RATE_S["7d"]
    meters = {plat: ql.load_meters(plat, since=since, log=log) for plat in rp.PLATFORM_OF.values()} if os.path.exists(log) else {}
    spend = _load_spend(meters, since, state) if fits.get("plans") else {}
    accounts = build_accounts(meters, now, state, fits=fits, spend=spend)
    offer, missing = offer_lib.discover(state)
    cfg = _config.effective(SKILL, now)
    trials = trial_states(rows, bench, now, state, cfg=cfg, own=own, fits=fits, offer=offer)
    running, tables = build_running(rows, accounts, meters, cfg, own, bench, fits, done, offer, now, trial_states=trials, wall=wall, spend=spend)
    for kind in table_kinds:
        tables.setdefault(kind, rp.build_table(kind, cfg, own, bench, fits, done, offer, trial_states=trials, wall=wall))
    return {"now": now, "cfg": cfg, "bad": bad, "own": own, "bench": bench, "bench_local": bench_local is not None,
            "fits": fits, "fwritten": fwritten, "done": done, "wall": wall, "accounts": accounts, "running": running, "tables": tables,
            "quota_known": bool(accounts), "offer": offer, "missing": missing, "doc": doc, "trial_states": trials, "own_versions": rl.current_versions(rows)}


def model_note(key, state):
    path = os.path.join(state or _paths.state_root(), "workers", "models", f"{key}.md")
    try:
        with open(path, encoding="utf-8-sig") as f:
            for line in f:
                summary = line.strip()
                if summary and not summary.startswith("#"):
                    return {"model": key, "summary": summary, "path": path}
    except (OSError, UnicodeError):
        pass
    return None


def run_rank(a, now=None):
    i = _inputs(a.state, now, table_kinds=(a.kind,))
    table = i["tables"][a.kind]
    res = rp.pick(a.kind, i["cfg"], table, i["fits"], i["accounts"], i["running"], i["now"], providers=a.providers, offer=i["offer"])
    def runnable(row):
        cell = row["cell"]
        if a.providers is not None and cell[2] not in a.providers:
            return False
        if not i["accounts"]:
            return True
        for account in i["accounts"]:
            if not rp._acct_matches_cell(account, cell):
                continue
            cost = rp.table_cost(row, account.get("plan"))
            run7, run5, run7_fable = i["running"].get(account["acct"], rp.NO_RUN)
            p_info = (row["P"], row["pass_weight"], row["fail_weight"], row["prior"])
            result = rp.eval_cell_on_account(cell, p_info, cost, account, run7, run5, i["fits"].get("spread") or rp.DEFAULT_SPREAD,
                                             i["now"], uncosted=cost["pct7d"] is None or cost["pct5h"] is None, run7_fable=run7_fable)
            if not result["closed"]:
                return True
        return False

    trial = trial_line(a.kind, table, i.get("trial_states", {}), runnable)
    if trial:
        res["try"] = None
    res["trial"] = trial
    models = []
    if res["pick"]:
        models.append(res["pick"]["cell"][0])
    if trial:
        models.append(trial["model"])
    if res.get("try"):
        models.append(res["try"]["cell"][0])
    keys = dict.fromkeys(rp.model_key(model) for model in models)
    res["notes"] = [note for key in keys if (note := model_note(key, a.state))]
    fits_age_h = None if i["fwritten"] is None else (i["now"] - i["fwritten"]) / 3600.0
    return {"res": res, "now": i["now"], "bad": i["bad"], "fits_age_h": fits_age_h, "fit_failure": fit_failure(a.state, i["fwritten"]), "fits_stale": fits_age_h is not None and i["now"] - i["fwritten"] > quota_sample.fit_refresh_s(),
            "bench_local": i["bench_local"], "offer_missing": i["missing"], "bench_stale": bench_lib.stale(i["doc"], datetime.date.today())}


def account_rows(state=None, now=None):
    """quota_status: one route_pick.account_row per account with a 7 d reading (kind-free state; open dispatches counted)."""
    i = _inputs(state, now)
    spread = i["fits"].get("spread") or rp.DEFAULT_SPREAD
    return [rp.account_row(a, *i["running"].get(a["acct"], rp.NO_RUN)[:2], i["now"], spread) for a in i["accounts"]]


def _json_row(r):
    if r is None:
        return None
    return {**r, "cell": None if r["cell"] is None else rp.cell_str(r["cell"])}


def _json_surplus(sp):
    if sp is None:
        return None
    return {**sp, "cheapest_cell": None if sp["cheapest_cell"] is None else rp.cell_str(sp["cheapest_cell"])}


def report(run):
    res = run["res"]
    return {
        "kind": res["kind"], "bar": res["bar"], "fallback_used": res["fallback_used"],
        "fallback": rp.cell_str(res["fallback"]), "pick": _json_row(res["pick"]),
        "accounts": [_json_row(r) for r in res["accounts"]],
        **({"surplus": _json_surplus(res["surplus"])} if res.get("surplus") else {}),
        **({"trial": res["trial"]} if res.get("trial") else {}),
        "try": res.get("try"), "notes": res.get("notes", []), "quota_unknown": res.get("quota_unknown", False),
        "fits_age_h": run["fits_age_h"], "fits_stale": run["fits_stale"], "fit_failure": run.get("fit_failure"), "bench_local": run["bench_local"],
        "offer_missing": run["offer_missing"], "bench_stale": run["bench_stale"], "bad_rows": run["bad"],
        "quota_known": not res.get("quota_unknown", not run.get("quota_known", True)),
    }


HERE = os.path.dirname(os.path.abspath(__file__))


def _run_cmd(path, args):
    # script mode: uv reads the PEP 723 header (numpy); `uv run python <script>` skips it -> ModuleNotFoundError
    return f"uv run --no-project --quiet {path} {args}"


def _cmd(script, args):
    return _run_cmd(os.path.join(HERE, script), args)


def fits_note(age_h, stale, failure):
    """The one line on an unusable fits.json: missing, old, or the scheduled fit's last failure with its reason (quota_status.py prints it too, the pace hook passes it on). None when fine."""
    if age_h is None:
        what = "missing (no cost fit)"
    elif stale or failure:
        what = f"written {age_h:.0f} h ago" + (" (older than fit.refresh_h)" if stale else "")
    else:
        return None
    if failure:
        what += f"; the last scheduled fit failed {datetime.datetime.fromtimestamp(failure['t']):%m-%d %H:%M}: {failure['msg']}"
    return f"fits.json {what}: repair: {_cmd('quota_fit.py', '--write-fits')}"


def failed_fit_note(state=None, now=None):
    """fits_note only when the scheduled fit's last run failed, else None: a host without the sample job gets no line."""
    written = read_fits(state)[1]
    failure = fit_failure(state, written)
    if failure is None:
        return None
    age_s = None if written is None else (time.time() if now is None else now) - written
    return fits_note(None if age_s is None else age_s / 3600.0, age_s is not None and age_s > quota_sample.fit_refresh_s(), failure)


def notes(rep):
    """Inputs missing or stale, each with its repair command (V1.2): the picks above are then uncosted or on the fallback."""
    out = []
    if not rep.get("quota_known", True):
        out.append("no quota readings (quota unknown); repair: /agent-pm-kit:setup step 7")
    if fits := fits_note(rep["fits_age_h"], rep["fits_stale"], rep.get("fit_failure")):
        out.append(fits)
    if not rep["bench_local"]:
        out.append(f"no benchmark download (no prior): repair: {_cmd('bench_fetch.py', 'refresh')}")
    for w in rep["bench_stale"]:
        out.append(f"benchmark {w}; repair: {_cmd('bench_fetch.py', 'refresh')}")
    for m in rep["offer_missing"]:
        fix = _cmd("route.py", "offer --refresh") if m.startswith("antigravity") else "open codex once (writes its models_cache.json)"
        out.append(f"no offered list from {m}; repair: {fix}")
    return out


def _wall_str(row):
    w, n = row.get("wall_min"), row.get("wall_n") or 0
    if w is None:
        return "-"
    if n >= rp.OWN_MIN_N:
        return f"t {w:.0f} m ({n})"
    return f"~t {w:.0f} m ({n or 'prior'})"


def _surplus_line(p, sp):
    lbl = _acct_label(p)
    # This S6 comparison uses added P; at_reset7 now includes used7.
    at_reset = "-" if sp.get("pace_added7") is None else f"{sp['pace_added7']:.0f}"
    left7, cap7 = p.get("left_pct"), p.get("cap7")
    cap_left = None if left7 is None else (min(left7, cap7) if cap7 is not None else left7)
    cap_str = "-" if cap_left is None else f"{cap_left:.0f}"
    now7 = "-" if p.get("now7") is None else f"{p['now7']:.2f}"
    clamp7 = "-" if p.get("clamp7") is None else f"{p['clamp7']:.2f}"
    if sp["basis"] == "no timed cell":
        detail = f"{p['cell']} (no timed cell)"
    else:
        cw = "-" if sp.get("cheapest_wall_min") is None else f"{sp['cheapest_wall_min']:.0f} min"
        n = sp["wall_n"]
        if sp["basis"] == "prior":
            evidence = f"n {n} + prior" if n else "prior"
            timing = f"~{sp['wall_min']:.0f} min ({evidence})"
        else:
            timing = f"{sp['wall_min']:.0f} min (n {n})"
        detail = f"{p['cell']} {timing} vs cheapest {sp['cheapest_cell']} {cw}"
    return f"SURPLUS {lbl}: at reset {at_reset} % of {cap_str} % (now7 {now7} %/h < clamp7 {clamp7} %/h): {detail}"


def print_report(rep):
    for line in notes(rep):
        print(line)
    p = rep["pick"]
    sp = rep.get("surplus")
    if p is None:
        print(f"PICK none ({rep['kind']}): no open account")
    elif p.get("quota_unknown"):
        own_count = f"{p['pass_weight']:.1f}/{p['pass_weight'] + p['fail_weight']:.1f}"
        uncosted = "; uncosted" if p.get("uncosted") else ""
        print(f"PICK {p['cell']} @quota unknown: passes {p['P']:.2f} (own {own_count}, bar {rep['bar']:.2f}); quota unknown{uncosted}")
    else:
        fb = " [fallback]" if rep["fallback_used"] else ""
        if p.get("replaces"):
            fb += f" [{p['replaces']} is off or not trusted: strongest trusted on this account]"
        band = f" ({p['band7'][0]:.2f}-{p['band7'][1]:.2f})" if p.get("band7") else ""
        c5_str = "-" if p["c5_p80"] is None else f"{p['used5']:.0f}+{p['run5']:.0f}+{p['c5_p80']:.0f}"
        how = "fastest there" if sp and sp["basis"] in ("wall", "prior") else "cheapest there"
        cost = "uncosted (no fit)" if p["c7"] is None else f"{how} {p['c7']:.2f}{band} %7d; 5h {c5_str} of 100"
        own_count = f"{p['pass_weight']:.1f}/{p['pass_weight'] + p['fail_weight']:.1f}"
        print(f"PICK {p['cell']} @{_acct_label(p)}{fb}: passes {p['P']:.2f} (own {own_count}, bar {rep['bar']:.2f}); "
              f"most room {p['room']:.2f} ({p['left_pct']:.0f} % left, {p['time_left_pct']:.0f} % of the week left); {cost}")
        if sp:
            print(_surplus_line(p, sp))
    for r in rep["accounts"]:
        lbl = _acct_label(r)
        cell = r["cell"] or "-"
        wall = _wall_str(r)
        if r.get("quota_unknown"):
            print(f"  {r['harness']:<18} {cell:<34} {wall:>14}  quota unknown")
            continue
        room = "-" if r["room"] is None else f"{r['room']:.2f}"
        fit5 = "-" if r["fit5"] is None else f"{r['fit5']:.0f}"
        tag = f"closed: {r['closed']}" if r["closed"] else ("first" if r["first"] else "open")
        print(f"  {lbl:<18} {cell:<34} room {room:>6}  5h {fit5:>4}  {wall:>14}  {tag}")
    if rep.get("trial"):
        print(rep["trial"]["line"])
    if rep.get("try"):
        print(rep["try"]["line"])
    for note in rep.get("notes", []):
        print(f"NOTE {note['model']}: {note['summary']} ({note['path']})")
    if rep["bad_rows"]:
        print(f"{rep['bad_rows']} log line(s) not a v1 routing row, skipped", file=sys.stderr)


def pick_log_row(run):
    res = run["res"]
    p = res["pick"]
    pick = None if p is None else {"model": p["cell"][0], "effort": p["cell"][1], "harness": p["cell"][2], "budget": rl.budget_id(p["budget"])}
    sp = res.get("surplus")
    surplus = None if sp is None else {"basis": sp["basis"], "n": sp["wall_n"]}
    return rl.pick_row(run["now"], res["kind"], rl.caller_project(None), pick, None if p is None else p["P"], None if p is None else p["room"], surplus=surplus)


def _refresh_stale_agy(state):
    """rank / offer: re-read `agy models` when its cached list is older than offer_lib.AGY_CACHE_S; a failed refresh keeps the cache and says so on stderr."""
    try:
        offer_lib.refresh_stale_agy(state)
    except ValueError as e:
        print(f"antigravity refresh failed, cache kept: {e}", file=sys.stderr)


def cmd_rank(a):
    _refresh_stale_agy(a.state)
    run = run_rank(a)
    rep = report(run)
    try:
        rl.append([pick_log_row(run)], a.state)
    except Exception as e:
        print(f"routing log append failed; the PICK output is still available: {e}", file=sys.stderr)
    if a.json:
        print(json.dumps(rep, indent=1))
    else:
        print_report(rep)


def board_state(row):
    """Table state with the model's trial state for the board."""
    trial = row.get("trial_state")
    state = row["state"]
    if not trial:
        return state
    if state.startswith("not open: trial on ") or state.startswith("not open: trial part "):
        return state
    if trial.get("state") == "ended":
        return "not open: trial ended"
    if trial.get("state") == "running":
        scope = f" on {', '.join(trial['parts'])}" if trial.get("parts") is not None else ""
        detail = f"trial running{scope} {trial['passes']}/{TRIAL_PASS_LIMIT} passes, {trial_miss_text(trial)}, {trial['open']} open"
    elif trial.get("answer") in ("never", "drop"):
        detail = f"{trial['answer']}; benchmark scores {'changed' if trial.get('scores_changed') else 'unchanged'}"
    else:
        detail = trial.get("state")
    return f"{state}; {detail}"


def board_report(i, kinds):
    """JSON-ready per-kind board rows, including untrusted offers and fused costs."""
    out = {}
    for kind in kinds:
        table = i["tables"][kind]
        out[kind] = {
            "bar": table["bar"], "fallback": rp.cell_str(table["fallback"]),
            "rows": [{"cell": rp.cell_str(row["cell"]), "model": row["model"], "effort": row["effort"], "harness": row["harness"],
                      "P": row["P"], "pass_weight": row["pass_weight"], "fail_weight": row["fail_weight"],
                      "benchmark_usd": row["benchmark_usd"], "usd": row["usd"], "cost": row["usd_src"] or "cost unknown",
                      "costs": row["costs"], "own_cost_n": row["own_cost_n"], "wall_min": row["wall_min"], "wall_n": row["wall_n"], "wall_src": row["wall_src"],
                      "prior": row["prior"],
                      "source_scores": row["source_scores"], "trusted": row["trusted"], "effort_measured": row["effort_measured"], "state": board_state(row)}
                     for row in table["rows"]],
        }
    return out


def cmd_board(a):
    i = _inputs(a.state, table_kinds=(a.kind,) if a.kind else rl.KINDS)
    kinds = [a.kind] if a.kind else rl.KINDS
    rep = board_report(i, kinds)
    if a.json:
        print(json.dumps(rep, indent=1))
        return
    for kind in kinds:
        table = i["tables"][kind]
        print(f"{kind} (bar {table['bar']:.2f}; fallback {rp.cell_str(table['fallback'])})")
        print(f"  {'MODEL':<28} {'EFFORT':<8} {'HARNESS':<13} {'P':>5} {'OWN P/F':>11} {'BENCH $':>10} {'FUSED $':>11} {'OWN N':>5} {'TIME':>14}  %7D by plan / scores / prior / state")
        for row in table["rows"]:
            usd = "cost unknown" if row["usd"] is None else f"${row['usd']:.4f}"
            bench = "-" if row["benchmark_usd"] is None else f"${row['benchmark_usd']:.4f}"
            own = f"{row['pass_weight']:.1f}/{row['fail_weight']:.1f}"
            wall = _wall_str(row)
            plan_costs = ", ".join(f"{plan} {cost['pct7d']:.2f}" for plan, cost in row["costs"].items() if cost["pct7d"] is not None) or "no plan fit"
            scores = ", ".join(f"{source} {score:.4g}" for source, score in row["source_scores"].items()) or "no benchmark score"
            source = row["prior"]
            effort = "" if row["effort_measured"] else "; effort not measured"
            version = i.get("own_versions", {}).get(rp.model_key(row["model"]))
            version_text = f"; own {'-'.join(map(str, version))}" if version else ""
            print(f"  {row['model']:<28} {row['effort']:<8} {row['harness']:<13} {row['P']:>5.2f} {own:>11} {bench:>10} {usd:>11} {row['own_cost_n']:>5} {wall:>14}  {plan_costs}; {scores}; {source}; {board_state(row)}{effort}{version_text}")


def _write_trial(state, model, record):
    """Atomic model-record update; trial counts remain derived from route_log."""
    path = trials_path(state)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with _paths.locked(path):
        doc = _paths.read_json(path)
        models = doc.get("models")
        if not isinstance(models, dict):
            models = {}
        models[model] = record
        doc["models"] = models
        _paths.write_json(path, doc)


def _trial_context(state, now):
    rows, _bad = rl.read_rows(state)
    doc, _local = bench_lib.load(state)
    bench = rp.bench_view(doc)
    cfg = _config.effective(SKILL, now)
    fdoc, _written = read_fits(state)
    fits = rp.fits_view(fdoc)
    own = rp.own_counts(rp.log_obs(rows))
    offer, _missing = offer_lib.discover(state)
    states = trial_states(rows, bench, now, state, cfg=cfg, own=own, fits=fits, offer=offer)
    return rows, bench, states, cfg, own, fits, offer


def _trial_listing(states, now):
    if not states:
        print("no trials")
        return
    for model in sorted(states):
        trial = states[model]
        answer = trial.get("answer")
        if trial.get("state") == "ended":
            print(trial_line(None, None, {model: trial})["line"])
        elif trial.get("state") == "running":
            end = datetime.datetime.fromtimestamp(trial["until"]).strftime("%Y-%m-%d %H:%M")
            scope = f"; parts {', '.join(trial['parts'])}" if trial.get("parts") is not None else ""
            print(f"TRIAL {model} running: {trial['passes']}/{TRIAL_PASS_LIMIT} passes, {trial_miss_text(trial)}, {trial['open']} open{scope}; until {end}")
        elif answer in ("never", "drop"):
            print(f"TRIAL {model}: {answer}; benchmark scores {'changed' if trial.get('scores_changed') else 'unchanged'}")
        else:
            print(f"TRIAL {model}: {trial.get('state', answer)}")


def cmd_trial(a):
    now = time.time()
    rows, bench, states, cfg, own, fits, offer = _trial_context(a.state, now)
    if a.model is None:
        if a.answer is not None or a.cap is not None or a.parts is not None:
            raise ValueError("trial list takes no answer, --cap, or --part")
        _trial_listing(states, now)
        return
    if a.answer is None:
        raise ValueError("trial MODEL needs an answer")
    if a.parts is not None and a.answer != "yes":
        raise ValueError("--part is only for continuing a trial with yes")
    if a.cap is not None and a.answer != "yes":
        raise ValueError("--cap is only for yes")
    if a.cap is not None and a.parts is not None:
        raise ValueError("--cap cannot change the effort cap when continuing a trial")
    model = rp.model_key(a.model)
    current = states.get(model)
    if a.answer in ("keep", "drop"):
        if not current or current.get("state") != "ended":
            raise ValueError(f"{model}: no ended trial to {a.answer}")
        cap = current.get("cap") or _config.effective(SKILL, now)["route.trust"].get(model)
        try:
            config_tool.cmd_finish_temp_sub(f"route.trust.{model}", cap if a.answer == "keep" else None, SKILL, now)
        except config_tool.UsageError as e:
            raise ValueError(str(e)) from e
        record = {"answer": a.answer, "at": now}
        if a.answer == "drop":
            record["scores"] = _trial_scores(bench, model)
    elif a.answer == "yes":
        continuing = a.parts is not None
        if continuing:
            if not current or current.get("state") != "ended":
                raise ValueError(f"{model}: --part needs an ended trial")
            if current["passes"] >= TRIAL_PASS_LIMIT:
                raise ValueError(f"{model}: trial already has {TRIAL_PASS_LIMIT} passes")
            parts = parse_trial_parts(a.parts)
            cap = current.get("cap") or _config.effective(SKILL, now)["route.trust"].get(model)
            if cap not in rp.PLATFORM_EFFORTS:
                raise ValueError(f"{model}: no trial effort cap to continue")
            scope_cfg = {**cfg, "route.trust": {**cfg["route.trust"], model: cap}}
            part_cells = _trial_part_cells(model, parts, scope_cfg, own, bench, fits, offer)
            closed = [part for part in parts if part_cells[part] is None]
            if closed:
                raise ValueError(f"{model}: trial part under route.bar already: {', '.join(closed)}")
            started = current["started"]
        else:
            if current and current.get("state") in ("running", "ended"):
                raise ValueError(f"{model}: trial is {current['state']}; answer keep or drop first")
            cap = a.cap or "max"
            started = now
        until = now + TRIAL_S
        try:
            config_tool.cmd_set_temp(f"route.trust.{model}", cap, until, SKILL, now)
        except config_tool.UsageError as e:
            raise ValueError(str(e)) from e
        record = {"answer": "yes", "at": now, "started": started, "until": until, "cap": cap}
        if continuing:
            record["parts"] = parts
    elif a.answer == "never":
        if current and current.get("state") in ("running", "ended"):
            raise ValueError(f"{model}: trial is {current['state']}; answer keep or drop first")
        record = {"answer": "never", "at": now, "scores": _trial_scores(bench, model)}
    else:
        if current and current.get("state") in ("running", "ended"):
            raise ValueError(f"{model}: trial is {current['state']}; answer keep or drop first")
        record = {"answer": "later", "at": now}
    _write_trial(a.state, model, record)
    detail = f"; continued on {', '.join(record['parts'])}" if record.get("parts") else ""
    print(f"trial {model}: {a.answer}{detail}")


def cmd_offer(a):
    """Prints the discovered offered list; --refresh first re-reads `agy models`, --cached never runs agy (read-only callers: doctor). A failed refresh keeps the cache and exits 1."""
    failed = None
    if a.refresh:
        try:
            print(f"antigravity: {offer_lib.refresh_agy(a.state)} id(s) cached in {offer_lib.agy_cache(a.state)}")
        except ValueError as e:
            failed = f"antigravity refresh failed, cache unchanged: {e}"
    elif not a.cached:
        _refresh_stale_agy(a.state)
    offer, missing = offer_lib.discover(a.state)
    t = offer_lib.agy_cached(a.state)[1]
    if t:
        print(f"antigravity list fetched {datetime.datetime.fromtimestamp(t).isoformat(sep=' ', timespec='minutes')}")
    for m in missing:
        print(f"no list from {m}")
    for f, ids in sorted(offer.items()):
        print(f"{f}: {' '.join(ids)}")
    if not offer:
        print("discovered: nothing (no filter)")
    if failed:
        print(failed, file=sys.stderr)
        raise SystemExit(1)


WEEKLY = "weekly"  # tools/schedule.py JOBS key: its interval is the reminder's threshold, its install state gates the reminder
REMIND = ("routing inputs stale ({what}) and the weekly refresh job is not installed. Tell the Manager once, in this turn's closing message: "
          "refresh now with `{offer}` and `{bench}`, or install the job with `{sched}` (the Manager decides). Do not run them yourself.")


def cmd_refresh(a):
    """Weekly job body: offer --refresh when agy is installed, then bench_fetch refresh when a download exists (its BenchLM choice kept; no download is made here). -> exit code."""
    rc = 0
    if _paths.agy_path() is None:
        print("offer refresh skipped: agy not found")
    else:
        try:
            print(f"antigravity: {offer_lib.refresh_agy(a.state)} id(s) cached in {offer_lib.agy_cache(a.state)}")
        except ValueError as e:
            print(f"error: antigravity refresh failed, cache unchanged: {e}", file=sys.stderr)
            rc = 1
    if not os.path.exists(bench_lib.local_path(a.state)):
        print("benchmark refresh skipped: no benchmark download")
    else:
        try:
            path, lines = bench_fetch.refresh(a.state, fetch=bench_fetch.http_get)
        except (OSError, ValueError) as e:
            print(f"error: {e}", file=sys.stderr)
            print("verdict: FAIL (nothing written)")
            return 1
        print("\n".join(lines))
        print(f"written {path}")
    return rc


def session_notices(state=None, now=None):
    """-> PM session-note lines and rewrites the notices file (shown state). New models: each once. Routing inputs (agy list, benchmark download) older than the
    weekly job's interval while that job is not installed: one line per stale period, keyed by the stale dates (the key is stored as `reminded`)."""
    now = time.time() if now is None else now
    offer_lib.record_new(state)
    doc = offer_lib.read_notices(state)
    lines = [f"new model offered: {m}; trial with route.py trial" for m in doc["new_models"]]
    doc["new_models"] = []
    days = schedule_tool.JOBS[WEEKLY]["interval_s"] / 86400
    what, key = [], []
    _ids, t = offer_lib.agy_cached(state)
    if t is not None and (now - t) / 86400 > days:
        what.append(f"offered list {datetime.date.fromtimestamp(t).isoformat()}")
        key.append(f"agy:{t}")
    bpath = bench_lib.local_path(state)
    if os.path.exists(bpath):
        try:
            bdoc = bench_lib.read_doc(bpath)
        except (OSError, ValueError):
            bdoc = {}  # unreadable: the refresh job reports it
        if isinstance(bdoc.get("sources"), list) and bench_lib.stale(bdoc, datetime.date.fromtimestamp(now), days):
            oldest = min(s["fetched"] for s in bdoc["sources"] if s.get("fetched"))
            what.append(f"benchmark download {oldest}")
            key.append(f"bench:{oldest}")
    if not what or schedule_tool.probe(schedule_tool.os_kind(), WEEKLY)[0]:
        doc["reminded"] = None  # fresh, or the job runs: the next stale period reminds again
    elif doc["reminded"] != "|".join(key):
        lines.append(REMIND.format(what=", ".join(what), offer=_cmd("route.py", "offer --refresh"), bench=_cmd("bench_fetch.py", "refresh"),
                                   sched=_run_cmd(os.path.join(os.path.dirname(schedule_tool.__file__), "schedule.py"), f"install --job {WEEKLY}")))
        doc["reminded"] = "|".join(key)
    offer_lib.write_notices(doc, state)
    return lines


def cmd_notice(a):
    lines = session_notices(a.state)
    if lines:
        print("\n".join(lines))


def _log_cli(a, args):
    rl.main((["--state", a.state] if a.state else []) + args)


def cmd_record(a):
    args = ["outcome", a.task, "--outcome", a.outcome]
    if a.cause:
        args += ["--cause", a.cause]
    _log_cli(a, args + (["--candidate", a.candidate] if a.candidate else []) + (["--project", a.project] if a.project else []))


def cmd_audit(a):
    _log_cli(a, ["audit"] + (["--all"] if a.all else []) + (["--project", a.project] if a.project else []))


def cmd_note(a):
    root = rl.caller_project(a.project)
    if root == rl.LEGACY:
        raise ValueError("note: --project wants a repo dir")
    paths = [_paths.state_note_path(root, task, a.state) for task in a.task]
    if a.remove:
        live = sorted(set(a.task) & rl.live_tasks(root, rl.read_rows(a.state)[0]))
        if live:
            raise ValueError(f"note --remove: open attempt or running dispatch of {', '.join(live)}; nothing deleted")
        for p in paths:
            if os.path.exists(p):
                os.remove(p)
    print("\n".join(p.replace(os.sep, "/") for p in paths))


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--state", help="state root (default ~/.agent-pm-kit)")
    sub = ap.add_subparsers(dest="cmd", required=True)
    p = sub.add_parser("rank", help="pick model, effort and account for a kind; append the pick row")
    p.add_argument("kind", choices=rl.KINDS)
    p.add_argument("--providers", nargs="+", choices=rl.HARNESSES, help="harnesses this session offers (default all)")
    p.add_argument("--json", action="store_true")
    p.set_defaults(run=cmd_rank)
    b = sub.add_parser("board", help="print the offered model table; read-only")
    b.add_argument("kind", nargs="?", choices=rl.KINDS, help="kind (default all)")
    b.add_argument("--json", action="store_true")
    b.set_defaults(run=cmd_board)
    t = sub.add_parser("trial", help="list trials or record a manager's answer")
    t.add_argument("model", nargs="?", help="model id (Claude ids use their family key)")
    t.add_argument("answer", nargs="?", choices=("yes", "later", "never", "keep", "drop"))
    t.add_argument("--cap", choices=rp.PLATFORM_EFFORTS, help="highest allowed effort for yes (default max)")
    t.add_argument("--part", action="append", dest="parts", metavar="KIND[:EFFORT]", help="continue an ended trial on a kind or one effort cell; repeat for multiple parts")
    t.set_defaults(run=cmd_trial)
    o = sub.add_parser("offer", help="print the offered model list; --refresh re-reads `agy models`")
    o.add_argument("--refresh", action="store_true", help="run `agy models` (network, a few seconds) and cache its ids")
    o.add_argument("--cached", action="store_true", help="read the cached lists only: no `agy models` run even when the cache is stale")
    o.set_defaults(run=cmd_offer)
    f = sub.add_parser("refresh", help="weekly job body: offer --refresh when agy is installed, then bench_fetch refresh when a download exists")
    f.set_defaults(run=cmd_refresh)
    nt = sub.add_parser("notice", help="PM session-note lines: new offered models once; stale routing inputs while the weekly job is not installed")
    nt.set_defaults(run=cmd_notice)
    r = sub.add_parser("record", help="append an outcome row (route_log outcome)")
    r.add_argument("task")
    r.add_argument("--outcome", required=True, choices=rl.OUTCOMES)
    r.add_argument("--cause", choices=rl.CAUSES, help="required for fail: model, brief, or outside")
    r.add_argument("--candidate", help="attempt candidate (default: the task's only open attempt in the project)")
    r.add_argument("--project", help="project dir whose attempt this closes (default: the current dir's project root); '?' = rows without a project")
    r.set_defaults(run=cmd_record)
    u = sub.add_parser("audit", help="the project's open attempts with their worker's last activity (route_log audit)")
    u.add_argument("--project", help="project dir (default: the current dir's project root); '?' = rows without a project")
    u.add_argument("--all", action="store_true", help="every project, '?' included")
    u.set_defaults(run=cmd_audit)
    n = sub.add_parser("note", help="print a task's state-note path; --remove deletes a leftover note")
    n.add_argument("task", nargs="+")
    n.add_argument("--remove", action="store_true", help="delete the notes; refused while a task has an open attempt or a running dispatch")
    n.add_argument("--project", help="project dir (default: the current dir's project root)")
    n.set_defaults(run=cmd_note)
    a = ap.parse_args(argv)
    try:
        code = a.run(a)
    except ValueError as e:
        ap.error(str(e))
    if code:
        raise SystemExit(code)


if __name__ == "__main__":
    main()
