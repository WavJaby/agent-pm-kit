"""Model ids this host can start, from the platforms' own lists (codex models cache, `agy models` cache). No config key overrides them.

codex: <home>/models_cache.json of every Codex home (_paths.codex_homes), the file codex itself refreshes; read at call time, no network; ids with visibility 'hide' left out.
antigravity: `agy models` is a network call of a few seconds -> never at rank time; refresh_agy caches the parsed ids with their fetch time, discover reads the cache.
claude: no list command, and its versions share one model key -> never filtered.
Order inside a family = parsed version, newest first (neither list's order is documented).

Reads: <codex home>/models_cache.json, <state>/routing/agy-models.json, <state>/routing/notices.json; refresh_agy runs agy
Writes: refresh_agy: <state>/routing/agy-models.json, agy's own log to <state>/cache/antigravity/agy-models.log, and <state>/routing/notices.json (ids the previous list lacked)
Default: read-only (library; no CLI)
"""
import os, re, time

import _paths
import quota_parse
from quota_antigravity_sample import AGY_ENV

AGY_TIMEOUT_S = 40  # = the sampler's backstop for one agy call; `models` answers in a few seconds
EFFORT_SUFFIX = re.compile(r"-(?:low|medium|high|xhigh|max)$")  # agy lists one id per effort
CODEX_MISSING = "codex (no readable models_cache.json in a Codex home)"
AGY_MISSING = "antigravity (no cached list: route.py offer --refresh)"


def agy_cache(state=None):
    return os.path.join(state or _paths.state_root(), "routing", "agy-models.json")


def version(model):
    """Id -> its numeric dash/dot tokens: 'gpt-6.2-sol' -> (6, 2); none -> (), the oldest."""
    return tuple(int(t) for t in re.split(r"[-.]", model) if t.isdigit())


def offerable(ids):
    """-> the ids the filter can use: those with a GPT tier or Gemini codename family. Claude (PRICE) families are never filtered."""
    return [i for i in ids if quota_parse.family(i, offered=True) not in (None, *quota_parse.PRICE)]


def newest_first(ids):
    """-> {family: [ids], newest version first}."""
    out = {}
    for i in sorted(set(offerable(ids)), key=lambda i: (version(i), i), reverse=True):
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
        raise ValueError("agy models listed no Gemini or GPT id")
    before = agy_cached(state)[0]
    if before:  # a first list adds nothing the PM has seen before: no notice
        fresh = [i for i in offerable(ids) if i not in before]
        if fresh:
            doc = read_notices(state)
            doc["new_models"] = list(dict.fromkeys(doc["new_models"] + fresh))
            write_notices(doc, state)
    _paths.write_json(agy_cache(state), {"fetched": int(time.time()), "models": ids})
    return len(ids)


def notices_path(state=None):
    return os.path.join(state or _paths.state_root(), "routing", "notices.json")


def read_notices(state=None):
    """-> {"new_models": ids not yet shown to the PM, "reminded": stale-period key last shown or None}; a missing or odd file reads as empty."""
    doc = _paths.read_json(notices_path(state))
    new, rem = doc.get("new_models"), doc.get("reminded")
    return {"new_models": [m for m in new if isinstance(m, str)] if isinstance(new, list) else [], "reminded": rem if isinstance(rem, str) else None}


def write_notices(doc, state=None):
    _paths.write_json(notices_path(state), doc)


def discover(state=None):
    """-> ({family: [ids], newest first}, [sources without a usable list]); no source -> ({}, both) = no filter."""
    found = (offerable(codex_ids()), CODEX_MISSING), (offerable(agy_cached(state)[0]), AGY_MISSING)
    return newest_first([i for ids, _ in found for i in ids]), [name for ids, name in found if not ids]
