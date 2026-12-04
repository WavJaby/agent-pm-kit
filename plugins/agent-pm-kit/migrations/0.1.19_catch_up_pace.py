# SPDX-License-Identifier: MIT
"""0.1.19: the retired account policy catch-up is rewritten to pace in <home>/.agent-pm-kit/accounts.json; the read-time shim that read it is gone.

pending: an accounts.json entry holds policy "catch-up" (a file that does not parse is not pending, so never rewritten).
plan: the accounts it changes. apply: under accounts.json.lock (the lock config.py and the sampler take), one atomic write that changes only those policy values; other fields and keys stay.
"""
import os, sys

VERSION = "0.1.19"
SCOPE = "global"  # root = the home directory
SUMMARY = "accounts.json: retired account policy catch-up -> pace; every other field kept."
WHILE_PENDING = "a stored catch-up is an unknown policy: the table row (as pace), printed as `policy catch-up`."

SCRIPTS = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "skills", "delegation-orchestrator", "scripts")
OLD, NEW = "catch-up", "pace"


def _lib():
    if SCRIPTS not in sys.path:
        sys.path.insert(0, SCRIPTS)
    import _paths
    return _paths


def _file(root):
    """-> <root>/.agent-pm-kit/accounts.json: _paths.state_root() for root = home, the runner's global root."""
    return os.path.join(root, "." + _lib().NAME, "accounts.json")


def _stored(rec):
    """-> accounts whose stored policy is catch-up."""
    accounts = rec.get("accounts") if isinstance(rec.get("accounts"), dict) else {}
    return [a for a, e in accounts.items() if isinstance(e, dict) and e.get("policy") == OLD]


def pending(root):
    return bool(_stored(_lib().read_json(_file(root))))


def plan(root):
    accts = _stored(_lib().read_json(_file(root)))
    return [f"{_file(root)}: policy {OLD} -> {NEW} for {', '.join(accts)}"] if accts else []


def apply(root):
    P, path = _lib(), _file(root)
    with P.locked(path):
        rec = P.read_json(path)  # re-read under the lock: config.py or the sampler may have written since pending
        accts = _stored(rec)
        for a in accts:
            rec["accounts"][a]["policy"] = NEW
        if accts:
            P.write_json(path, rec)  # temp + replace: a failure leaves the file as it was
