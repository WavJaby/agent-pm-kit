"""Model ids this host can start, from the platforms' own lists. No config key overrides them.

Source per platform: T3's provider cache first (<home>/.t3/caches/<providerInstanceId>.json, refreshed by T3 itself; read at call time, no network).
codex fallback: <codex home>/models_cache.json of every Codex home (_paths.codex_homes), the file codex refreshes; ids with visibility 'hide' left out.
antigravity fallback: the `agy models` cache. `agy models` is a network call of a few seconds, so refresh_agy caches the parsed ids with their fetch time; refresh_stale_agy re-reads them at route.py rank / offer when older than AGY_CACHE_S.
claude: the T3 Claude cache only; without it Claude is unfiltered. Claude ids never come from the codex or agy lists.
Family per id: quota_parse.family(offered=True). Order inside a family = parsed version, newest first (neither list's order is documented).

Reads: T3 caches, <codex home>/models_cache.json, <state>/routing/agy-models.json, <state>/routing/notices.json
Writes: refresh_agy: <state>/routing/agy-models.json, agy's own log to <state>/cache/antigravity/agy-models.log; record_new: <state>/routing/notices.json
Default: read-only (library; no CLI)
"""
import glob, os, re, time

import _paths
import quota_parse
import route_log
from quota_antigravity_sample import AGY_ENV

AGY_TIMEOUT_S = 40  # = the sampler's backstop for one agy call; `models` answers in a few seconds
AGY_CACHE_S = 3600  # a cached agy list older than this is re-read by route.py rank / offer (only without a T3 antigravity cache)
EFFORT_SUFFIX = re.compile(r"-(?:low|medium|high|xhigh|max)$")  # agy lists one id per effort
CODEX_MISSING = "codex (no T3 cache and no readable models_cache.json in a Codex home)"
AGY_MISSING = "antigravity (no T3 cache and no cached list: route.py offer --refresh)"


def agy_cache(state=None):
    return os.path.join(state or _paths.state_root(), "routing", "agy-models.json")


def version(model):
    """Id -> its numeric dash/dot tokens: 'gpt-6.2-sol' -> (6, 2); none -> (), the oldest."""
    return tuple(int(t) for t in re.split(r"[-.]", model) if t.isdigit())


def t3_lists():
    """-> {harness: ids} from T3's provider caches: each <providerInstanceId>.json whose prefix names a route harness (route_log.PROVIDERS), joined per harness; no ids -> absent."""
    out = {}
    for path in sorted(glob.glob(os.path.join(glob.escape(_paths.t3_caches_dir()), "*.json"))):
        name = os.path.basename(path)
        harness = next((h for prefix, h, _ in route_log.PROVIDERS if name.startswith(prefix)), None)
        models = _paths.read_json(path).get("models")
        ids = [m["slug"] for m in models if isinstance(m, dict) and isinstance(m.get("slug"), str)] if isinstance(models, list) else []
        if harness and ids:
            out.setdefault(harness, []).extend(ids)
    return out


def offerable(ids):
    """-> the ids that have a family and are not Claude (Claude comes only from the T3 Claude cache, see discover)."""
    return [i for i in ids if not i.lower().startswith("claude") and quota_parse.family(i, offered=True)]


def newest_first(ids):
    """-> {family: [ids], newest version first}."""
    out = {}
    for i in sorted(set(ids), key=lambda i: (version(i), i), reverse=True):
        out.setdefault(quota_parse.family(i, offered=True), []).append(i)
    return out


def codex_ids():
    """-> listed slugs of every Codex home's models_cache.json; a missing or unreadable file adds none."""
    out = []
    for h in _paths.codex_homes():
        models = _paths.read_json(os.path.join(h, "models_cache.json")).get("models")
        for m in models if isinstance(models, list) else []:
            if isinstance(m, dict) and isinstance(m.get("slug"), str) and m.get("visibility") != "hide":
                out.append(m["slug"])
    return out


def agy_cached(state=None):
    """-> (ids, fetch time epoch s) of the cache; ([], None) when missing or unreadable."""
    doc = _paths.read_json(agy_cache(state))
    ids, t = doc.get("models"), doc.get("fetched")
    if not isinstance(ids, list) or not isinstance(t, int):
        return [], None
    return [i for i in ids if isinstance(i, str)], t


def parse_agy(text):
    """`agy models` stdout ('<id>\\t<label>' lines) -> ids without their effort suffix, each once; lines without a tab are progress text."""
    return list(dict.fromkeys(EFFORT_SUFFIX.sub("", line.split("\t")[0].strip()) for line in text.splitlines() if "\t" in line))


def refresh_agy(state=None, agy=None):
    """Runs `agy models`, caches its ids -> their count. ValueError, cache untouched, when agy is absent, fails or lists no usable id. agy: argv prefix (tests pass a fake)."""
    if agy is None:
        path = _paths.agy_path()
        if path is None:
            raise ValueError("agy not found (tools.json, PATH, installer directory)")
        agy = [path]
    log_dir = os.path.join(state or _paths.state_root(), "cache", "antigravity")
    os.makedirs(log_dir, exist_ok=True)
    # --log-file is agy's own flag, before the subcommand: `agy models` takes none
    argv = [*agy, "--log-file", os.path.join(log_dir, "agy-models.log"), "models"]
    try:
        rc, out, _err = _paths.run_no_pipes(argv, AGY_TIMEOUT_S, cwd=_paths.HOME, env={**os.environ, **AGY_ENV})  # stderr never shown: it may hold account data
    except OSError as e:
        raise ValueError(f"agy not runnable ({type(e).__name__})") from None
    if rc != 0:
        raise ValueError(f"agy did not finish within {AGY_TIMEOUT_S} s" if rc is None else f"agy exit {rc}")
    ids = parse_agy(out)
    if not offerable(ids):
        raise ValueError("agy models listed no usable id")
    _paths.write_json(agy_cache(state), {"fetched": int(time.time()), "models": ids})
    return len(ids)


def refresh_stale_agy(state=None, now=None):
    """-> True when agy was re-read: agy installed, no T3 antigravity cache, cached list and last attempt both older than AGY_CACHE_S (or absent). A failed refresh raises ValueError and keeps the cache.
    Attempt time kept apart from the fetch time: a failing agy (up to AGY_TIMEOUT_S) is retried once per AGY_CACHE_S, not on every rank."""
    if _paths.agy_path() is None or "antigravity" in t3_lists():
        return False
    now = time.time() if now is None else now
    tried = _paths.read_json(agy_tried(state)).get("t")
    times = [t for t in (agy_cached(state)[1], tried) if isinstance(t, (int, float))]
    if times and now - max(times) < AGY_CACHE_S:
        return False
    _paths.write_json(agy_tried(state), {"t": int(now)})
    refresh_agy(state)
    return True


def agy_tried(state=None):
    return os.path.join(state or _paths.state_root(), "routing", "agy-models-tried.json")


def notices_path(state=None):
    return os.path.join(state or _paths.state_root(), "routing", "notices.json")


def read_notices(state=None):
    """-> {"new_models": ids not yet shown to the PM, "reminded": stale-period key last shown or None, "seen": ids recorded so far or None before the first list}; a missing or odd file reads as empty."""
    doc = _paths.read_json(notices_path(state))
    new, rem, seen = doc.get("new_models"), doc.get("reminded"), doc.get("seen")
    return {"new_models": [m for m in new if isinstance(m, str)] if isinstance(new, list) else [],
            "reminded": rem if isinstance(rem, str) else None,
            "seen": [m for m in seen if isinstance(m, str)] if isinstance(seen, list) else None}


def write_notices(doc, state=None):
    _paths.write_json(notices_path(state), doc)


def discover(state=None):
    """-> ({family: [ids], newest first}, [sources without a usable list]); no source -> ({}, both) = no filter. Claude has no missing entry: without its list it is unfiltered."""
    t3 = t3_lists()
    codex = offerable(t3.get("codex") or codex_ids())
    agy = offerable(t3.get("antigravity") or agy_cached(state)[0])
    claude = [i for i in t3.get("claude-code", []) if quota_parse.family(i, offered=True)]
    missing = [name for ids, name in ((codex, CODEX_MISSING), (agy, AGY_MISSING)) if not ids]
    return newest_first(codex + agy + claude), missing


def record_new(state=None):
    """Offered ids not in the seen set -> new_models (route.py notice shows each once). The first list only sets the seen set: no notice. An empty discovery writes nothing."""
    ids = [i for fam in discover(state)[0].values() for i in fam]
    if not ids:
        return
    doc = read_notices(state)
    seen = doc["seen"]
    fresh = [] if seen is None else [i for i in dict.fromkeys(ids) if i not in seen]
    doc["new_models"] = list(dict.fromkeys(doc["new_models"] + fresh))
    doc["seen"] = sorted(set(seen or ()) | set(ids))
    write_notices(doc, state)
