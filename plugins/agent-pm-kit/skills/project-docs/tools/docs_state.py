#!/usr/bin/env python
# /// script
# requires-python = ">=3.11"
# dependencies = ["tree-sitter>=0.23,<0.26", "tree-sitter-java>=0.23", "tree-sitter-rust==0.24.*", "tree-sitter-c==0.24.*", "tree-sitter-javascript>=0.23", "tree-sitter-typescript>=0.23"]
# ///
# Deps = docs_graph.py's (it builds the graph through docs_links, whose citation states parse cited symbols through the same `_lang` backends).
"""Record and show project state: manager requests, item state, commits (docs ledger).

`Default: mutating` is the tool's weakest guarantee: `init` and `rec` write (ledger, docs; init also the info/exclude line, the docs/.agent repo, the pre-commit gate); `show` is read-only: its `--clean` / `--json` / `--filter` / `--plan` / `--max-chars` only change what is printed.

The ledger (docs/.agent/.ledger.jsonl, append-only JSONL, tracked by the docs/.agent repo) is the only home of project state: manager requests, item state, `! AWAY` decisions and item commits. A doc holds content only. Rows: `msg` {t, key, session, ts, reqs: [req ids] | null, records?: {req id: decision line}} (a key's links = union of its rows' `reqs`; a later row adds links); `req` {t, id: "req:<n>", ts, session, msg, text, at? (an id'd section)}; `commit` {t, node, sha, ts, session}; `state` {t, node, value: str | null, ts, session} (latest per node wins); `away` {t, node, date, text: str | null, ts, session} (null clears the node's markers); `close` {t, node: "req:<n>", reason, ts, session, into?: "req:<m>" (a fold) | ["req:<a>", ...] (a split)}; a `req` row with an existing id rewords it (last text wins), `from?` = the request a split part came from; `dispatch` {t, ts, session, tool, id, task?, role?, nodes?, ...} and `report` {t, id, status, reason?} (lib/dispatch-log.ts; `rec close` also writes `report` status `closed`); `resolve` {t, id: dispatch id, reason, ts, session}; `consult` {t, ts, session, id, thread, answers, resumed?} (lib/dispatch-log.ts); `optin` {t, ts, session} (fresh `init` and migration 0.1.22_optin_row). A row with `session: null` was written by `init` (`optin`) or by a 0.1.x migration (a migrated `close` reason starts `migrated:`); `adopt` is a retired row type and old rows are ignored.
A report whose status is in ENDED (`cancelled`: T3 task_cancel, `killed`: native TaskStop, `closed`: `rec close`) ends the dispatch without a hand-back: not running, never in review, no missing-commit anomaly. Node ids in rows are graph ids (`.agent/plan/x.md#S1`); the input accepts any form `docs_graph.mjs around` accepts. Every `rec` row's `session` = the writer's full session id (`CLAUDE_CODE_SESSION_ID`, `CODEX_THREAD_ID`, or `ANTIGRAVITY_CONVERSATION_ID`); all unset: the message keys' 8-char prefix and one `seat: unknown` line on stderr.

The opt-in fact is the marker docs/.agent/.project-docs (`rec` refuses without it) and the `optin` row that gives its instant: `rec` and the Stop gate check manager messages from that instant; `ledger_anomalies` judges dispatches from it (`_project.opted_in_at`). A marker rewrite moves nothing. No row = an old layout: `rec` refuses, `show` judges no dispatch. An `adopt` row in an old ledger is ignored.

init [--gate] [--layout off]: the one entry into project state, from no docs/ at all or from a docs/.agent that never opted in; run only after the manager's yes. In order: refuse (nothing written)
  on --gate with --layout off, on an old 0.1.x layout (lib/legacy-state.ts; not with --layout off on a project that never opted in: its docs/ is the user's) or a private-only entry in public docs/ (full only), with --gate on a pre-commit the gate cannot
  join (no git repo, a non-shell hook), and with --layout off on a full project whose docs/.agent holds Markdown outside archive/ (the corpus would be orphaned);
  mkdir docs/.agent; opt-in marker docs/.agent/.project-docs (empty: full; `layout: off`: dispatch-only), on a fresh opt-in (marker created) the `optin` ledger row with the instant; in a git work tree `/docs/.agent/` in
  `$(git rev-parse --git-common-dir)/info/exclude` unless git already ignores it (never .gitignore: no tracked write), verified; docs/.agent's own repo
  (`_project.init_private_repo`: its .gitignore, init or commit); --gate: the install of `git_hooks.mjs --init`.
  Switching: plain init on a dispatch-only project removes `layout: off` and adds `docs` to .external-roots (the user's docs stay own docs); --layout off on a full one adds the line.
  Ledger, requests and item state carry over. Any failure restores what this run changed (a docs/ or docs/.agent it created is removed). Run again: changes nothing it finds done.

rec: ONE call per turn, before the reply text, JSON on stdin, every key optional:
  {"msgs":    {"<session8>.<record8>": null | [<item>, ...]},
   "state":   {"<doc>#<section id>" | "req:<n>": "<state value> | null"},
   "away":    {"<doc>" | "<doc>#<section id>" | "req:<n>": "<what -- why -- evidence> | null"},
   "commits": {"<doc>#<section id>" | "req:<n>": "<sha or unique prefix>"},
   "close":   {"<dispatch id or unique suffix>" | "<doc>#<section id>" | "req:<n>": "<reason or outcome, one line>"},
   "resolve": {"<dispatch id or unique suffix>": "<reason, one line>"}}
  <item> = {"text": "<request, one line>", "at"?: "<section>", "record"?: "<decision line>", "new"?: "<why no listed request covers it>", "also": ["<key>"]}   a new request: one `req` row (id = max in the ledger + 1); it stays open. Refused (exit 2, nothing written) when it has `record` or scores >= SIMILAR_REFUSE against an earlier request (closed ones too), unless `new` is given; the refusal names that request
         | {"ref": "req:<n>", "text"?: "<new wording>", "at"?: "<section>", "record"?: "<decision line>", "also": ["<key>"]}   an existing request: no new request; `text` rewords it (a later `req` row, last text wins); `record` decides it
         | {"text": "<part, one line>", "from": "req:<k>", "at"?, "record"?, "also"?}   a split part: a new request taking k's messages; k closes with `into` = its parts (at least two per k per call); refused unless k is open and this call does not also close, fold or reword k
         A `ref` item without `record` is a question about the request: it links the key and decides nothing (a question about no request: `null`).
  msgs: null = a message that opens and decides nothing ("got it", "thanks", a pure question answered in this turn), recorded as such; a reply that approves or picks (an AskUserQuestion answer included) is a `ref` item with `record`. Every new key must resolve to one local session transcript and a `sticky.managerMessages` record; when an `optin` row exists, the record must be at or after its timestamp. Missing or ambiguous transcripts are refused. `at` without `record` is refused: an open request has no `at`.
    `ref`: the key's `msg` row names that request, open or closed (it never reopens one); an unknown one is refused.
    `also`: earlier keys that belong to the item's request too (the question a confirmation answers), each recorded already or in this call's `msgs`; the one way to link a recorded key: it gets a further `msg` row.
      {"msgs": {"a1b2c3d4.0000000b": [{"text": "fix the parser follow-ups", "also": ["a1b2c3d4.0000000a"]}, {"ref": "req:12"}]}}
    `at` (an id'd section) + `record`: appends `- <date> [user] <record> (on req:<n>)` as the last line of that section, `<n>` = the request the item is about (new or `ref`). A citation, not a closure: the request stays open.
    `record` without `at`: the decision is stored on the item's `msg` row (`records: {"req:<n>": <record>}`) and shows in `docs_graph.mjs around req:<n>`.
    `at` naming a request is refused: `use {"ref": "req:<m>", "record": ...}`.
    `fold` {"req:<k>": "req:<m>"}: request k duplicates m. Writes one `close` row `{node: req:<k>, into: req:<m>}`: k closes (also when already closed), its messages and decisions move to m. Refused unless both are requests, differ, and neither is folded already.
    The `msg` row keeps the key only, never the text: `docs_graph.mjs around req:<n>` reads the words from the local transcript at query time.
    A `msgs` key recorded before is refused (checked under the lock).
  state: the item's state, a `state` row (STATE_VALUES grammar: queued, held <blocker>, ask <question>, manager <action>, dropped <date> <why>); null = none (landed, or no longer tracked).
    A value equal to the current one writes nothing.
  away: a manager-away decision pending the manager's review (delegation-orchestrator §8), an `away` row dated today; null = reviewed: clears every marker of the node.
  commits: the sha resolves in the code root and is stored full; the latest row per node wins. `commit_pairs(rows)` -> {node: sha} feeds `docs_graph.git_state`. A landed commit closes only the sole handed-back, non-running, one-dispatch implementer attempt on that item as a first-time pass; still-running attempts are skipped silently, and ambiguous (several open tasks or attempts) or multi-dispatch attempts stay open with record instructions (landing_routes). A review hand-back closes none.
  close: ends a running dispatch no completion or cancel will end (a worker lost: thread stopped, session gone): a `report` row status `closed` with the reason. Key = the id `show` prints
    on its `running` line, a unique suffix of a dispatch id (several: refused, candidates named), or the item (every running dispatch of it). A cancel through T3 task_cancel or TaskStop needs no close: the hook or the notification records it.
    `req:<n>`: closes an open request with the outcome (answered research, dropped work: no doc, no landing): a `close` row, and every running dispatch of it ends as above. Reasons containing `landed`, `merged`, `released` or `done` need a landed commit row for that request or a live doc reference edge;
    an unknown or already closed request is refused. Landing closes a request only when none of its dispatches is running.
  resolve: clears one dispatch's anomaly line in `show` (`ledger_anomalies` no longer judges it) and its implementer hand-back reason in `show --clean` (`clean_reasons` skips it): key = dispatch id or unique suffix (several: refused), reason one line. For a dispatch at or after opt-in, the reason must name a manager request as `manager, req:<n>`;
    Clears nothing else: a `commit` row clears a missing commit as before; open routing attempts and unrecorded manager messages are never cleared by a resolve. Resolving an already resolved dispatch writes nothing.
All input is validated first: any error -> exit 2, nothing written. Then, under the lock file docs/.agent/.ledger.lock (_project.ledger_lock): ids are allocated, all ledger rows
are appended in one write, then each changed doc is replaced via temp file + os.replace. Ledger first on purpose: a crash in between leaves an open request, never a citation of an unknown id.
Output, one line per change: `+ req:<n> <key> "<text>" open @<at> [from req:<k>]`, `? req:<n> near req:<c> <score|doc|recent> <open|closed> "<text>"` (up to SHOW_MAX per new request, best first; not on a split part or a `ref`), `~ req:<n> text: "<old>" -> "<new>"` (a reword), `x req:<k> split into req:<a>,req:<b>`, `+ req:<m> decided: <record>` (a `record`, on the request it names), `= req:<m> stays open: close {req:<m>} if answered, state queued if work follows` (a prompt, once per request decided by this call that ends it open with no item state), `+ <key> -> req:<n>[,...]` (linked by `ref` / `also`; `=` = was already), `= <key> null`, `~ <node> state: <old> -> <new>`, `- <node> state: <old>`, `= <node> state: <value>`,
`+ <node> away <date> <text>`, `- <node> away: <n> cleared`, `> <node> <sha7> landed | review <branches> | gone`, `x <dispatch id> | req:<n> closed: <reason> | req:<k> folded into req:<m>`, `x <task> routing closed: done <candidate>` and `! <task> routing: ...` (a landed commit's handed-back implementer attempts; still-running skipped), `+ <dispatch id> resolved: <reason>` (`= <dispatch id> resolved`: already),
then `owed <req>: <section> landed <sha7>` per open request a section landed by this call cites (`owed_lines`), `open requests: N`, a `!` line per anomaly of the touched nodes, and `owed: N (docs_state.py show --filter owed)` when N > 0 (all `owed` group lines). All writes are ledger rows except the decision line `record` appends to a section.
Every successful rec also finishes an incremental migration: `migration: incremental` with no legacy doc left and no module open (drain next none) -> the line is removed from docs/.agent/.project-docs (the rest byte for byte)
and `migration incremental done: ...` printed; a rerun finds no line and prints nothing for it.

show [--filter GROUP]... [--plan DOC] [--max-chars N] [--json] | --clean --session ID: the project state, derived from the graph (docs, request nodes), git and the ledger (item state, away).
  One line per item `<group> <node> <detail>` (`! <text>` for an anomaly), groups in this order, nothing stored:
  `!` anomaly   contradictions: a landed commit under an open item state (queued, held, ask, manager) not rewritten since the landing, a `state` / `away` row naming no item or a state value outside the grammar, a recorded commit git cannot resolve, an implementer report with no commit, a dispatch with no `Nodes:` line (dispatch problems: one line per dispatch, cleared by `rec` `resolve`), naming an item no doc defines or a context id that names nothing (judged by kind: doc id / request in the graph, code path + symbol in the code root), a cited unknown `req:<n>`, a queued section in a live doc that is not a live plan (no group would list it)
  migration     `migration: incremental` in docs/.agent/.project-docs (L11): one line, the count of legacy docs left (`docs_drift.legacy_docs`, derived, never stored);
                `--filter migration` adds a line per doc with its reason. None left -> one line saying so; the next `rec` removes the `migration:` line. Not with `--plan`.
                While it is on (not with `--plan`), an item of a legacy doc reads `<group> <id> legacy ...` in every group (the same list).
                `migration-drain: on` (req:111) with `migration: incremental` adds `drain next: <module> (<n> legacy doc(s), <c> commits 30 d)`: the module an idle slot drains next (docs_graph.drain_next); `none` when every module is migrated. Any other value is an anomaly.
  running       dispatch rows with no report row yet (a cancel or `rec close` is one): `<item> <role> <id> <task> [model]`
  routing       one line: this project's open routing attempts (<state>/routing/log.jsonl dispatch rows of the cwd's project root with no outcome; route_log.open_attempts): the count, the 3 oldest task names and `route.mjs audit`. Not with `--plan`.
                A second line lists this project's leftover state notes (route_log.leftover_notes: the note's task has no running dispatch and no open attempt), each with its last routing outcome (`fail`: a continuation still reads the note), and the command that removes them.
  review        an item or request whose recorded commit is on an unmerged branch (merge owed): `<node> <sha7> <branches>`
  owed          what a landing leaves owed (uncapped): `owed <req:n>: <section> landed <sha7>` for each open request a landed section cites (`cites` edge from the section) with no ledger row on the request since that landing's `commit` row (any state / close / dispatch row on the request clears it, a manager message row does not; `owed_lines`); `archive? <doc>: docs_move.mjs --archive <doc>` for each live plan where neither the doc nor any descendant (graph `parent` descendants, and for a README every live doc in its directory subtree) has an open / review item (`plan_items`), an open request anchored at it (`at`), or a running dispatch on one of its nodes: a candidate, the PM reads the doc and archives it or records its open work as a row (`plan_candidates`; also drift `plan-closed`)
  request       open manager requests with no item state (a request in review is listed there only): `req:<n>` citations (bare or parenthesized) add graph edges only and never close a request; only ledger rows (`close`, fold, split, or a landed commit) or an archived `at` doc close one. One with a decision on a message of it reads `request req:<n> decided <date> [@<at>] "<record>"` in place of `open ... "<text>"`: the latest by row ts; a `record` given with `at` lives in that section, not on a message, so it does not count
  held / ask / manager   items (sections, open requests) in state `held|ask|manager <text>` (`held` with a recorded unmerged commit also names it)
  away          away markers: `<node> <date> <what -- why -- evidence>`
  next          queued items: sections of live plans (kind plan, status live), plan order = `relations: {type: after}`, then of live reports, R<n> ascending; document order within a doc; then open requests, ledger order; not running, in review or already landed: `<node> <heading text after the id | request text>`.
  report        live docs under report/ (kind derived from the path) whose `## R<n>` section has no item state, or an open one no other group shows (`held` / `ask` / `manager` / `next` list it there; closed = `dropped`; done = moved to archive/report/), newest R<n> first, `[<state>]` when set
  git           git runner fallback, merge / rebase / cherry-pick in progress, linked worktree sets and their private members, unlanded private branches, branches ahead of their upstream. `in use` = recorded by a running dispatch, or born after a running worktree-isolated dispatch that recorded none began and recorded by no dispatch. `removable` = outer and members clean and merged into their respective default branches.
  Landed is judged per item from git, on the ledger's `commit` rows only (`rec commits`): that commit on the default branch = landed, on other branches only = review. No row, no judgement: an implementer hand-back without one is an anomaly.
  Caps (the plan, Q2): anomaly, running, review, owed, request, held, ask, manager, away uncapped (each line is an action owed); next 3 per plan and 8 in all; report 5 newest; git 8. A capped group ends in
  `(+N: docs_state.py show --filter <group>)`. `--filter` shows only the named groups, uncapped. `--max-chars` (default 6000; 0 = none) drops lines from the tail, last group first, into the same `(+N: ...)` lines.
  `--plan DOC`: only the items of that doc (no git / report group). `--json`: {groups: {group: [line]}, hidden: {group: N}, git_runner: "wsl:<distro>" | "host"}.
  `--clean --session ID` (ID = the calling PM's full session id, named in the SessionStart injection): prints `clean` and exits 0, or the reasons and exits 1; without ID exit 2. Reasons:
  a merge / rebase / cherry-pick in progress in the code root; that session's own open routing attempts whose worker has ended (route log dispatch rows with `session` = ID, and a ledger `report` row for the same id, any status; a running worker does not block) and its implementer hand-backs with no commit row (ledger dispatch rows with `session` = ID; a hand-back with a `resolve` row is skipped) -- neither blocks while a later-started dispatch of the same task name is still running in this project (`running_dispatches`, e.g. a capped-worker continuation);
  its manager messages since opt-in with no ledger `msg` row, by key (an AskUserQuestion answer included), read from the session's local transcript by the Stop hook's classifier (`_transcripts.session_keys`).
  A check that could not be made is a reason too (`... not checked: <why>`: no transcript of ID on this host, a failed node or git run, no `optin` row). Other sessions' and session-less rows never block; older anomalies stay visible in plain `show` (`!` lines, the `routing` line).

Reads: docs/.agent/.ledger.jsonl, docs/.agent/.project-docs, docs/ (the graph), git of the code root; show also ~/.agent-pm-kit/routing/log.jsonl and the names in ~/.agent-pm-kit/state-notes/<project key>/; rec and show --clean the local session transcripts
Writes: rec: ledger, a decision line in a section (`record` with a section `at`), the removal of a finished `migration:` line in .project-docs; init: docs/.agent (marker, .external-roots, .gitignore, its repo), the ledger's `optin` row, the git info/exclude, with --gate the pre-commit hook; show: nothing
Default: mutating
"""

from __future__ import annotations

import argparse
import difflib
import json
import math
import os
import posixpath
import re
import shutil
import sys
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path

from _project import (ARCHIVE, EVIDENCE_DIR, EXTERNAL_ROOTS, INCREMENTAL, LAYOUT_LINE, LEDGER, MSG_KEY, OPT_IN, PLAN, PRIVATE, REQ_ID, clear_migration, code_root, dispatch_nodes, git, git_batch, init_private_repo, is_archived,
                      drain_mode, layout_on, ledger_lock, ledger_path, migration_mode, now_iso, opted_in_at, state_on, misplaced_private, read_doc, read_ledger, real_path, same_repo, state_problem, write_doc, own_session, running_dispatches, SEAT_UNKNOWN)
from docs_graph import (ITEM_MARK_TYPES, UNKNOWN_REQUEST, DRAIN_DAYS, Graph, _sections, _worktrees, build, close_by_landing, drain_next, git_state, landed_at, lookup,
                        short)
from docs_links import DOCS, ROOT, Symbols
from git_hooks import GateError, corpus_ignored, exclude_file, ignore_corpus, install as install_gate, plan as gate_plan
import _paths
import _transcripts
from _transcripts import ROUTE_SCRIPTS

INPUT_KEYS = ("msgs", "state", "away", "commits", "close", "resolve", "fold")
REQUEST_KEYS = ("text", "at", "record", "new")  # a new request; `also` goes on it and on a `ref` item alike; `new` = why no earlier request covers it (`_near`)
SPLIT_KEYS = ("text", "from", "at", "record")  # a part of the open request `from`: a new request that inherits its messages
REF_KEYS = ("ref", "text", "at", "record")  # an existing request: `text` rewords it, `record` decides it, `at` puts the decision in a section
SIMILAR_SHOW = 0.30  # lexical floor for listing a candidate: a shared-word pair this strong is worth the PM's look; measured on the 2026-12-10 ledger
SIMILAR_REFUSE = 0.35  # a new request scoring this against an earlier one is refused unless `new`: 2 of 114 plain requests reached it on the 2026-12-10 ledger, both duplicates; re-measure after a month of rows
RECENT_K = 5  # recency candidates: the last 5 requests this session's rows touched; on the 2026-12-10 ledger they held the parent of 37 of 49 decision rows (a mean of 5 per request)
SHOW_MAX = 3  # `?` lines per new request, best first
NEAR_SHORT = 60  # a candidate's text in a `?` line or a refusal, clipped here
STOPWORDS = frozenset("a an and are as at be by for from has have in is it of on or that the this to was were with".split())
LATIN_TOKEN = re.compile(r"[a-z0-9_.\-/]+")
CJK_RUN = re.compile(r"[㐀-鿿]+")


def _tokens(text: str) -> list[str]:
    """Latin runs: stopwords and tokens under 3 chars dropped, first 6 chars kept (a crude stem); CJK runs: overlapping bigrams, a single char as itself."""
    s = text.lower()
    out = [t[:6] for t in LATIN_TOKEN.findall(s) if len(t) >= 3 and t not in STOPWORDS]
    for run in CJK_RUN.findall(s):
        out += [run] if len(run) == 1 else [run[i:i + 2] for i in range(len(run) - 1)]
    return out


def lexical_scores(texts: dict[str, str], probe: str) -> dict[str, float]:
    """Cosine of `probe` to each text (key -> score): tf-idf with idf over `texts` (the ledger's request texts), L2-normalised. The one lexical scorer (`_near`)."""
    df = Counter(tok for t in texts.values() for tok in set(_tokens(t)))
    n = len(texts)

    def vec(text: str) -> dict[str, float]:
        w = {t: (1 + math.log(tf)) * math.log((n + 1) / (df[t] + 1)) for t, tf in Counter(_tokens(text)).items()}
        norm = math.sqrt(sum(v * v for v in w.values()))
        return {t: v / norm for t, v in w.items()} if norm else {}

    p = vec(probe)
    out: dict[str, float] = {}
    for k, t in texts.items():
        q = vec(t)
        out[k] = sum(v * q.get(tok, 0.0) for tok, v in p.items())
    return out


def _recent(rows: list[dict], session: str | None) -> list[str]:
    """The last RECENT_K distinct requests this session's rows touched (req ids in id, node, reqs, nodes, into, records), newest first."""
    out: list[str] = []
    if session is None:
        return out
    for r in reversed(rows):
        if r.get("session") != session:
            continue
        blob = json.dumps({k: r.get(k) for k in ("id", "node", "reqs", "nodes", "into", "records")}, ensure_ascii=False)
        out += [m.group(0) for m in REQ_ID.finditer(blob) if m.group(0) not in out]
        if len(out) >= RECENT_K:
            break
    return out[:RECENT_K]


def _near(text: str, node: str | None, g: Graph, rows: list[dict], session: str | None) -> dict:
    """Earlier requests near a new request `text` (its section `node`, or None) -> {"cands": [{id, kind, score, state, text}], at most SHOW_MAX, best first; "top": the best lexical one at >= SIMILAR_SHOW or None}.
    Folded requests are skipped, closed ones compared with their state. Kinds: lexical (>= SIMILAR_SHOW, top 3), doc (the requests `node`'s doc holds or cites, newest 3), recent (`_recent`)."""
    reqs = {rid: n for rid, n in g.nodes.items() if n.get("type") == "request" and n.get("closed_by") != "fold"}
    scores = lexical_scores({rid: n.get("text") or "" for rid, n in reqs.items()}, text)
    doc = g.nodes.get(node, {}).get("doc") if node else None
    cited = {e["to"] for e in g.edges if e["type"] == "cites" and g.nodes.get(e["from"], {}).get("doc", e["from"]) == doc} if doc else set()
    in_doc = [rid for rid, n in reqs.items() if doc and (rid in cited or g.nodes.get(n.get("at") or "", {}).get("doc") == doc)]
    lexical = sorted((rid for rid in scores if rid in reqs and scores[rid] >= SIMILAR_SHOW), key=lambda rid: -scores[rid])
    order = [(rid, "lexical") for rid in lexical[:3]] + [(rid, "doc") for rid in in_doc[::-1][:3]] + [(rid, "recent") for rid in _recent(rows, session) if rid in reqs]
    cands, seen = [], set()
    for rid, kind in order:
        if rid not in seen:
            seen.add(rid)
            cands.append({"id": rid, "kind": kind, "score": scores.get(rid, 0.0), "state": reqs[rid]["state"], "text": reqs[rid].get("text") or ""})
    top = next((c for c in cands if c["kind"] == "lexical"), None)
    return {"cands": cands[:SHOW_MAX], "top": top}


def _refusal(where: str, text: str, near: dict, decision: bool) -> str:
    """The refusal line of a new request: the request it is near, its score, the two ways on (`ref` to that request, or `new` with a reason)."""
    top = near["top"]
    why = "`record` makes it a decision" if decision else f"lexical score >= {SIMILAR_REFUSE}"
    named = f'near {top["id"]} ({top["state"]}, lexical {top["score"]:.2f}) {json.dumps(_clip(top["text"], NEAR_SHORT), ensure_ascii=False)}' if top else "no earlier request near it"
    ref = f'{{"ref": "{top["id"]}"}} if it is that request (with `record`: its decision)' if top else '{"ref": "req:<n>"} on the request it decides (with `record`)'
    return f'{where}: {why}; {named}: {ref}, or "new": "<why no request covers it>" on the item'


SHA = re.compile(r"[0-9a-fA-F]{4,40}")


class RecError(Exception):
    """Input or ledger state `rec` refuses: exit 2, nothing written."""


ENDED = ("cancelled", "killed", "closed")  # report statuses that end a dispatch without a hand-back (module docstring); any other status (completed, failed, interrupted) is a hand-back


def hand_backs(rows: list[dict]) -> set:
    """Dispatch ids with a `report` row that hands work back (status not in ENDED): judged for review and for a missing commit. A row after the PM's `closed` is none: the close was final."""
    out, closed = set(), set()
    for r in rows:
        if r.get("t") != "report":
            continue
        if r.get("status") == "closed":
            closed.add(r.get("id"))
        elif r.get("status") not in ENDED and r.get("id") not in closed:
            out.add(r.get("id"))
    return out


def dispatch_hits(key: str, ids: list[str]) -> list[str]:
    """Dispatch ids a `rec` key names: the exact id alone, else each id the key is a suffix of (0 or several: `_validate` refuses)."""
    if key in ids:
        return [key]
    return [i for i in ids if key and i.endswith(key)]


def commit_pairs(rows: list[dict]) -> dict[str, str]:
    """node -> sha from the ledger's `commit` rows, the latest row per node winning: the `commits` argument of `docs_graph.git_state`."""
    return {r["node"]: r["sha"] for r in rows if r.get("t") == "commit" and isinstance(r.get("node"), str) and isinstance(r.get("sha"), str)}


OPEN_STATES = ("queued", "held", "ask", "manager")  # State keywords that say the work has not landed: each waits on a start, a blocker, a question or a decision


def state_anomalies(g: Graph, gs: dict) -> list[str]:
    """Join of `git_state` and the graph: an item whose state is open (OPEN_STATES) while its commit is on the default branch and the state was not
    rewritten after the landing (`landed_at` vs the `state` row's ts, attr `item_state_at`) -- the work landed, the state still says it waits. A stale `manager`
    state once had a PM report "blocked on a decision" for work merged a week earlier. A state written after the landing is a revisited state (a manager action
    that follows a landing: verify, release) and passes; either time unknown (sha not on the default branch any more) -> flagged."""
    kw = lambda node: (g.nodes.get(node, {}).get("item_state") or "").split(" ")[0]  # noqa: E731
    flagged = {node: r["sha"] for node, r in gs["nodes"].items() if r["state"] == "landed" and kw(node) in OPEN_STATES}
    times = landed_at(Path(gs["code"]), list(flagged.values()), gs["default"])
    out = []
    for node, sha in flagged.items():
        landed, written = times[sha], _epoch(g.nodes.get(node, {}).get("item_state_at"))
        if landed is not None and written is not None and written > landed:
            continue
        out.append(f"{node}: state `{kw(node)}` but commit {sha} is on {gs['default']}")
    return out


def _section_near(g: Graph, name: str) -> str:
    """`doc#Section` whose doc is a graph node but whose section is not: did-you-mean the doc's section ids that are close, '' when none."""
    head, _, frag = name.partition("#")
    doc = lookup(g, head)
    if doc is None:
        return ""
    ids = [n.partition("#")[2] for n in g.nodes if n.startswith(doc + "#") and g.nodes[n]["type"] == "section"]
    close = difflib.get_close_matches(frag, ids, n=3)
    return f"; did you mean {', '.join(f'{head}#{c}' for c in close)}" if close else ""  # as typed: the brief's own doc name resolves (lookup)


def _context_problem(g: Graph, name: str, code: Path, symbols: Symbols) -> str | None:
    """A dispatch context id judged by its kind -> why it names nothing, or None. `doc.md#id` / `req:<n>` -> id'd section or request of the graph;
    other path-shaped (`/` or `.` in it) -> a doc node, or a file of the code root / project (`path#Symbol`: the symbol resolved where a `_lang` backend exists);
    anything else (a word) -> not judged. Both layouts: a code path is never a graph node unless some doc cites it."""
    head, _, symbol = name.partition("#")
    if REQ_ID.fullmatch(name) or (symbol and head.endswith(".md")):
        node = lookup(g, name)
        if node is not None and g.nodes[node]["type"] in ("section", "request"):
            return None
        return "names no id'd section or request" + (_section_near(g, name) if symbol else "")
    if "/" not in head and "." not in head:
        return None
    if not symbol and lookup(g, head) is not None:
        return None
    if not (code / head).exists() and not (ROOT / head).exists():
        return "names no file of the code root"
    why = symbols.lookup(head, symbol) if symbol and (code / head).is_file() else None
    return why


def resolved_dispatches(rows: list[dict]) -> set[str]:
    """Dispatch ids with a `resolve` row: `ledger_anomalies` and `clean_reasons` do not judge them (the only reader of resolve rows)."""
    return {r.get("id") for r in rows if r.get("t") == "resolve"}


def ledger_anomalies(g: Graph, rows: list[dict]) -> list[str]:
    """Contradictions of the ledger itself, one line per dispatch: `{head}: dispatch {sid} {problems} (clear: rec {"resolve": ...})`. head = its first node as the graph
    names it (`-`: the brief has no `Nodes:` line), sid = the id's last 12 chars (a unique suffix `rec` resolve accepts). Problems: no `Nodes:` line; the first node not an
    id'd section or request of the graph; a context node judged by its kind (`_context_problem`: doc id / request against the graph, code path against the code root,
    symbol through `_lang`) -- only while the dispatch has no `report` row (a handed-back or ENDED dispatch's context is not re-judged); an implementer (dispatch row `role`) whose hand-back `report` row (`hand_backs`) exists but whose item has no `commit` row: the hand-back
    was never recorded. Other roles hand back no commit. A dispatch with a `resolve` row is not judged. The `node: ` head keeps `record()` from printing the line
    unless it touched that node (a line matching no 'node: ' form is always printed).
    A dispatch to an item no doc defines is how a decision taken outside the plan shows up: the item is worked on, no item state can ever say so.
    Dispatches whose `ts` is before the opt-in instant (`opted_in_at`: the ledger's `optin` row) are not judged, and none is judged without that row: they predate the brief and recording rules, and an append-only ledger could never clear them.
    Item marks (`state` / `away` rows, any position): the current state or a live away marker of a node the graph lacks (a section renamed by hand, not by
    docs_move / docs_split, which rewrite the rows), and a current state value outside STATE_VALUES (a migrated `State:` line keeps its text as written).
    """
    committed = {lookup(g, node) or node for node in commit_pairs(rows)}
    reported = hand_backs(rows)
    finished = {r.get("id") for r in rows if r.get("t") == "report"}  # any status: handed back or ENDED
    resolved = resolved_dispatches(rows)
    since = opted_in_at(rows)  # None: no optin row (a 0.1.x layout), so no dispatch is judged
    code, symbols = code_root(ROOT, None), None
    out = []
    for r in rows:
        if r.get("t") != "dispatch" or r.get("id") in resolved or since is None or (r.get("ts") and str(r["ts"]) < since):
            continue
        nodes = dispatch_nodes(r)
        head = (lookup(g, nodes[0]) or nodes[0]) if nodes else "-"
        problems = [] if nodes else ["brief has no `Nodes:` line"]
        for i, name in enumerate(nodes):
            if i == 0:
                node = lookup(g, name)
                if node is None or g.nodes[node]["type"] not in ("section", "request"):
                    problems.append("names no id'd section or request")  # the head carries the name
                continue
            if r.get("id") in finished:
                continue  # context was valid at dispatch time; a later rename is drift (docs_links check), not this dispatch's anomaly
            symbols = symbols or Symbols(code)
            if why := _context_problem(g, name, code, symbols):
                problems.append(f"{name}: {why}")
        if nodes and r.get("role") == "implementer" and r.get("id") in reported and head not in committed:
            problems.append("implementer report has no recorded commit")
        if problems:
            sid = str(r.get("id"))[-12:]
            clear = f'(clear: rec {{"resolve": {{"{sid}": "<reason>"}}}})'
            out.append(f"{head}: dispatch {sid} {'; '.join(problems)} {clear}")
    current: dict[tuple[str, str], object] = {}
    for r in rows:
        if r.get("t") in ITEM_MARK_TYPES and isinstance(r.get("node"), str):
            key = (r["t"], r["node"])
            if r["t"] == "state" or r.get("text") is None:
                current[key] = r.get("value") if r["t"] == "state" else None
            elif current.get(key) is None:
                current[key] = r.get("text")
    for (kind, name), value in current.items():
        if value is None:
            continue
        node = lookup(g, name)
        if node is None or g.nodes[node]["type"] not in ITEM_MARK_TYPES[kind]:
            out.append(f"{name}: {kind} row names no {' or '.join(ITEM_MARK_TYPES[kind])} of the graph")
        elif kind == "state" and (why := state_problem(str(value))):
            out.append(f"{name}: state `{value}`: {why}")
    return list(dict.fromkeys(out))


def _manager_messages(keys: list[str], since: str | None) -> dict[str, list[dict]]:
    """Resolve every new key through sticky.managerMessages in its one local session transcript -> key -> records (_transcripts.scan; its errors are rec refusals)."""
    try:
        return _transcripts.scan(keys, since)[0]
    except _transcripts.TranscriptError as e:
        raise RecError(str(e)) from e


def _validate(payload: object, g: Graph, code: Path, rows: list[dict]) -> dict:
    """Input -> plan {msgs: {key: None | [{ref, text, from, at, record, also, new, near}]} (text None for a ref item without a reword, from None unless a split part; near = `_near` candidates of a new request),state: {node: value | None}, away: {node: text | None}, commits: {node: full sha}, close: {dispatch id: reason}, resolve: {dispatch id: reason}, requests: {req id: outcome}, fold: {req id: req id}}, nodes canonical;
    every problem listed, then RecError. `rows` = the ledger: `close` keys resolve against its running dispatches, `resolve` keys against all its dispatch rows (both accept a unique suffix of the id), `also` keys against its `msg` rows."""
    errors: list[str] = []
    if not isinstance(payload, dict) or not set(payload) <= set(INPUT_KEYS):
        raise RecError(f"input must be a JSON object with keys from {', '.join(INPUT_KEYS)}")
    plan: dict = {"msgs": {}, "state": {},"away": {}, "commits": {}, "close": {}, "resolve": {}, "requests": {}, "fold": {}}
    for part in INPUT_KEYS:
        if not isinstance(payload.get(part, {}), dict):
            errors.append(f"{part}: must be an object")
            payload = {**payload, part: {}}

    known = {r.get("key") for r in rows if r.get("t") == "msg"} | set(payload.get("msgs", {}))
    recorded = {r.get("key") for r in rows if r.get("t") == "msg"}
    new_keys = [key for key in payload.get("msgs", {}) if isinstance(key, str) and MSG_KEY.fullmatch(key) and key not in recorded]
    if new_keys:
        manager_messages = _manager_messages(new_keys, opted_in_at(rows))
        cutoff = opted_in_at(rows)
        for key in new_keys:
            hits = manager_messages.get(key, [])
            if len(hits) != 1 or (cutoff and (not isinstance(hits[0].get("ts"), str) or hits[0]["ts"] < cutoff)):
                errors.append(f"msgs {key}: no unique manager message at or after opt-in in the local transcript")
    session = own_session()  # recency candidates (`_recent`)
    for key, reqs in payload.get("msgs", {}).items():
        if not MSG_KEY.fullmatch(key):
            errors.append(f"msgs {key!r}: key must be <session id first 8>.<message id first 8 hex>")
        if reqs is None:
            plan["msgs"][key] = None
            continue
        if not isinstance(reqs, list) or not reqs:
            errors.append(f"msgs {key}: null (opens and decides nothing) or a non-empty list of items")
            continue
        planned = []
        for i, req in enumerate(reqs):
            where = f"msgs {key}[{i}]"
            if isinstance(req, dict) and "ref" in req and "from" in req:
                errors.append(f"{where}: `ref` and `from` in one item: `from` names the request a split part comes from; `ref` + `text` rewords")
                continue
            allowed = REF_KEYS if isinstance(req, dict) and "ref" in req else SPLIT_KEYS if isinstance(req, dict) and "from" in req else REQUEST_KEYS
            if not isinstance(req, dict) or not set(req) <= {*allowed, "also"}:
                errors.append(f"{where}: an object with keys from {', '.join(allowed)}, also")
                continue
            also = req.get("also", [])
            if not isinstance(also, list) or not all(isinstance(k, str) and k in known for k in also):
                errors.append(f"{where}: `also` must list message keys recorded already or in this call's `msgs`, got {also!r}")
                also = []
            text, rid, src = req.get("text"), None, None
            if "ref" in req:
                rid = req["ref"]
                if not (isinstance(rid, str) and REQ_ID.fullmatch(rid)) or g.nodes.get(rid, {}).get("type") != "request":
                    errors.append(f"{where}: `ref` {rid!r}: no such request in the ledger")
                    rid = None
                elif "text" in req and (not isinstance(text, str) or not text.strip() or "\n" in text):
                    errors.append(f"{where}: `text` (a reword) must be one non-empty line")
                elif "text" in req and text.strip() == (g.nodes[rid].get("text") or "").strip():
                    errors.append(f"{where}: `text` is the current text of {rid}: nothing to reword")
            else:
                if not isinstance(text, str) or not text.strip() or "\n" in text:
                    errors.append(f"{where}: `text` must be one non-empty line")
                if "from" in req:
                    src = req["from"]
                    if not (isinstance(src, str) and REQ_ID.fullmatch(src)) or g.nodes.get(src, {}).get("type") != "request":
                        errors.append(f"{where}: `from` {src!r}: no such request in the ledger")
                        src = None
                    elif g.nodes[src]["state"] != "open":
                        errors.append(f"{where}: `from` {src}: already closed (by {g.nodes[src].get('closed_by')}): a split takes an open request")
                        src = None
            record, at = req.get("record"), req.get("at")
            if record is not None and (not isinstance(record, str) or not record.strip() or "\n" in record):
                errors.append(f"{where}: `record` must be one non-empty line")
            if req.get("new") is not None and (not isinstance(req["new"], str) or not req["new"].strip() or "\n" in req["new"]):
                errors.append(f"{where}: `new` must be one non-empty line: why no listed request covers it")
            if at is not None and record is None:
                errors.append(f"{where}: `at` without `record`: add `record` (the decision line) or drop `at` (an open request)")
            node = None
            if at is not None:
                node = lookup(g, at) if isinstance(at, str) else None
                if node is None:
                    errors.append(f"{where}: `at` {at!r} is not a node of the graph")
                elif g.nodes[node]["type"] == "request":
                    errors.append(f"{where}: `at` {at!r} is a request: use {{\"ref\": \"req:<m>\", \"record\": ...}}")
                elif g.nodes[node]["type"] != "section":
                    errors.append(f"{where}: `at` {at!r} is not an id'd section")
                elif is_archived(g.nodes[node].get("doc", node)):
                    errors.append(f"{where}: `at` {at!r} is in an archived doc")
            near = None
            if "ref" not in req and "from" not in req and isinstance(text, str) and text.strip() and "\n" not in text:  # a new request: compared with the earlier ones
                near = _near(text.strip(), node, g, rows, session)
                lexical = bool(near["top"] and near["top"]["score"] >= SIMILAR_REFUSE)
                if req.get("new") is None and (record is not None or lexical):
                    errors.append(_refusal(where, text, near, decision=not lexical))
            planned.append({"ref": rid, "text": text, "from": src, "at": node, "record": record, "also": also, "new": req.get("new"),
                            "near": near["cands"] if near else []})
        plan["msgs"][key] = planned

    for node_in, value in payload.get("state", {}).items():
        node = lookup(g, node_in)
        if node is None or g.nodes[node]["type"] not in ITEM_MARK_TYPES["state"]:
            errors.append(f"state {node_in!r}: not an id'd section or request of the graph")
        elif node in plan["state"]:
            errors.append(f"state {node_in!r}: node given twice")
        elif value is None:
            plan["state"][node] = None
        elif not isinstance(value, str) or (why := state_problem(value)):
            errors.append(f"state {node_in!r}: {why if isinstance(value, str) else 'value must be a string or null'}")
        else:
            plan["state"][node] = value

    for node_in, text in payload.get("away", {}).items():
        node = lookup(g, node_in)
        if node is None or g.nodes[node]["type"] not in ITEM_MARK_TYPES["away"]:
            errors.append(f"away {node_in!r}: not a doc, id'd section or request of the graph")
        elif node in plan["away"]:
            errors.append(f"away {node_in!r}: node given twice")
        elif text is not None and (not isinstance(text, str) or not text.strip() or "\n" in text):
            errors.append(f"away {node_in!r}: one non-empty line (what -- why -- evidence) or null")
        else:
            plan["away"][node] = text.strip() if text is not None else None

    for node_in, sha in payload.get("commits", {}).items():
        node = lookup(g, node_in)
        if node is None or g.nodes[node]["type"] not in ("section", "request"):
            errors.append(f"commits {node_in!r}: not an id'd section or request of the graph")
        elif node in plan["commits"]:
            errors.append(f"commits {node_in!r}: node given twice")
        elif not isinstance(sha, str) or not SHA.fullmatch(sha):
            errors.append(f"commits {node_in!r}: {sha!r} is not a hex sha or prefix of 4-40 digits")
        else:
            full = git(code, "rev-parse", "--verify", "-q", f"{sha}^{{commit}}")
            if full is None:
                errors.append(f"commits {node_in!r}: {sha} is not a commit of the code root (or the prefix is ambiguous)")
            else:
                plan["commits"][node] = full.strip()

    folded = {r.get("node") for r in rows if r.get("t") == "close" and r.get("into")}
    for dup, into in payload.get("fold", {}).items():
        if not all(isinstance(x, str) and REQ_ID.fullmatch(x) and g.nodes.get(x, {}).get("type") == "request" for x in (dup, into)):
            errors.append(f"fold {dup!r} -> {into!r}: both must be requests of the ledger (req:<n>)")
        elif dup == into:
            errors.append(f"fold {dup!r}: a request folds into another one")
        elif dup in folded or into in folded:
            errors.append(f"fold {dup!r} -> {into!r}: a folded or split request cannot be a duplicate or a target")
        else:
            plan["fold"][dup] = into
    for dup, into in plan["fold"].items():
        if into in plan["fold"]:
            errors.append(f"fold {dup!r} -> {into!r}: the target is folded in this call too")

    running = running_dispatches(rows)
    dispatch_ids = list(dict.fromkeys(r["id"] for r in rows if r.get("t") == "dispatch" and isinstance(r.get("id"), str)))
    for key, reason in payload.get("close", {}).items():
        if not isinstance(reason, str) or not reason.strip() or "\n" in reason:
            errors.append(f"close {key!r}: the reason must be one non-empty line")
            continue
        node = None if key in running else lookup(g, key)
        if REQ_ID.fullmatch(key):
            if node is None or g.nodes[node]["type"] != "request":
                errors.append(f"close {key!r}: no such request in the ledger")
                continue
            if g.nodes[node]["state"] != "open":
                errors.append(f"close {key!r}: already closed (by {g.nodes[node].get('closed_by')})")
                continue
            if re.search(r"\b(landed|merged|released|done)\b", reason, re.IGNORECASE):
                commits = {**commit_pairs(rows), **plan["commits"]}
                gs = git_state(code, commits)
                landed = gs["nodes"].get(node, {}).get("state") == "landed"
                doc_of = lambda x: g.nodes.get(x, {}).get("doc", x)  # noqa: E731  # a cite edge starts at a section or a doc
                referenced = any(e.get("to") == node and e.get("type") == "cites" and not is_archived(doc_of(e.get("from", ""))) and g.nodes.get(doc_of(e["from"]), {}).get("type") == "doc"
                                 and g.nodes[doc_of(e["from"])].get("status") != "superseded" for e in g.edges)
                if not landed and not referenced:
                    errors.append(f"close {key!r}: a landed/done outcome needs a landed request commit or a live doc reference")
                    continue
            plan["requests"][node] = reason.strip()  # closes the request itself, running dispatches or not
        if key in running:
            ids = [key]
        elif node is None:  # a dispatch id's unique suffix; not running -> the refusal below
            hits = dispatch_hits(key, dispatch_ids)
            if len(hits) > 1:
                errors.append(f"close {key!r}: several dispatches end with it, give the full id: {', '.join(hits)}")
                continue
            ids = [i for i in hits if i in running]
        else:
            ids = [i for i, r in running.items() if (nodes := dispatch_nodes(r)) and (lookup(g, nodes[0]) or nodes[0]) == node]
        if not ids and node not in plan["requests"]:
            errors.append(f"close {key!r}: no running dispatch has this id or item (docs_state.py show --filter running)")
        for i in ids:
            plan["close"][i] = reason.strip()
    rewords: dict[str, int] = {}
    splits: dict[str, int] = {}
    for items in plan["msgs"].values():
        for it in items or []:
            if it["ref"] and it["text"] is not None:
                rewords[it["ref"]] = rewords.get(it["ref"], 0) + 1
            if it["from"]:
                splits[it["from"]] = splits.get(it["from"], 0) + 1
    busy = set(plan["requests"]) | set(plan["fold"]) | set(plan["fold"].values()) | set(rewords)  # a request split here keeps no other change in this call
    errors += [f"reword {rid}: given twice in this call" for rid, n in rewords.items() if n > 1]
    for src, n in splits.items():
        if n < 2:
            errors.append(f"split of {src}: one part is no split: at least two parts in one call (a rename is `ref` + `text`)")
        if src in busy:
            errors.append(f"split of {src}: the request is also closed, folded or reworded in this call")
    for key, reason in payload.get("resolve", {}).items():
        if not isinstance(reason, str) or not reason.strip() or "\n" in reason:
            errors.append(f"resolve {key!r}: the reason must be one non-empty line")
            continue
        hits = dispatch_hits(key, dispatch_ids)
        if len(hits) != 1:
            errors.append(f"resolve {key!r}: " + (f"several dispatches end with it, give the full id: {', '.join(hits)}" if hits else "no dispatch of the ledger has this id or suffix"))
        elif hits[0] in plan["resolve"]:
            errors.append(f"resolve {key!r}: dispatch {hits[0]} is given twice")
        else:
            dispatch = next((r for r in reversed(rows) if r.get("t") == "dispatch" and r.get("id") == hits[0]), {})
            opted = _epoch(opted_in_at(rows))
            dispatched = _epoch(dispatch.get("ts"))
            if opted is not None and dispatched is not None and dispatched >= opted:
                request = re.search(r"\bmanager,\s*(req:\d+)\b", reason, re.IGNORECASE)
                if not request or g.nodes.get(request.group(1), {}).get("type") != "request":
                    errors.append(f"resolve {key!r}: post-opt-in reasons must name a manager request as `manager, req:<n>`")
                    continue
            plan["resolve"][hits[0]] = reason.strip()
    if errors:
        raise RecError("\n".join(errors))
    return plan


def _append_records(text: str, doc: str, ops: list[tuple[str, str]]) -> str:
    """Append each (sid, line) as the last non-blank line of section sid of one doc's text -> new text."""
    for sid, line in ops:
        lines = text.split("\n")
        secs: dict[str, tuple[int, int]] = {}
        for s_id, _level, first, end in _sections(lines):
            secs.setdefault(s_id, (first, end))  # a duplicate id: the first is the anchor, as in the graph
        if sid not in secs:
            raise RecError(f"{doc}#{sid}: section no longer in the doc")
        first, end = secs[sid]
        last = max(no for no in range(first, min(end, len(lines)) + 1) if lines[no - 1].strip())  # the heading itself is non-blank: always found
        lines.insert(last, line)
        text = "\n".join(lines)
    return text


def refuse_old() -> None:
    """Before a write: RecError while this project holds an old 0.1.x layout. `show` stays readable on one: rows this version does not read are missing from it."""
    if text := _paths.old_layout("project", ROOT):
        raise RecError(text)


def record(payload: object, now: datetime | None = None) -> list[str]:
    """`rec`: validate, then ledger rows + doc edits under the lock (module docstring) -> the output lines. Raises RecError before anything is written."""
    now = now or datetime.now(timezone.utc)
    ledger = ledger_path(DOCS)
    if not state_on(DOCS):
        raise RecError(f"project not opted in: no docs/{OPT_IN}; run `docs_state.py init` (after the manager's yes)")
    refuse_old()
    g = build(states=False)
    code = code_root(ROOT, None)
    plan = _validate(payload, g, code, read_ledger(ledger))
    ts = now_iso(now)
    today = now.astimezone().date().isoformat()
    own = own_session()  # the writer's full session id: every row carries it
    prefixes = {k.partition(".")[0] for k in plan["msgs"]}
    session = own or (prefixes.pop() if len(prefixes) == 1 else None)  # no env: the 8-char prefix the message keys carry

    with ledger_lock(DOCS):
        rows = read_ledger(ledger)
        taken = {r.get("key") for r in rows if r.get("t") == "msg"}
        if taken & set(plan["msgs"]):
            raise RecError(f"msgs {sorted(taken & set(plan['msgs']))}: already recorded (to link it: `also` on an item of a new message)")
        next_id = max((int(m.group(1)) for r in rows if r.get("t") == "req" for m in [REQ_ID.fullmatch(str(r.get("id")))] if m), default=0) + 1
        out: list[str] = []
        new_rows: list[dict] = []
        ops: dict[str, list[tuple[str, str]]] = {}
        touched: list[str] = []
        links: dict[str, list[str]] = {key: [] for key in plan["msgs"]}  # key -> request ids this call links it to
        created: set[tuple[str, str]] = set()  # (key, id) already shown on the request's own `+` line
        decisions: dict[str, dict[str, str]] = {}  # msg key -> {req id: record}: a decision with no `at` (kept on the key's `msg` row)
        parts: dict[str, list[str]] = {}  # split source -> its new part ids, in call order
        decided: dict[str, None] = {}  # request ids this call records a decision on, in call order
        for key, reqs in plan["msgs"].items():
            for req in reqs or []:
                rid = req["ref"] or f"req:{next_id}"
                for k in (key, *req["also"]):
                    links.setdefault(k, []).append(rid)
                if req["ref"]:
                    touched.append(rid)
                    if req["text"] is not None:  # a reword: a later `req` row with the same id; the last text wins (docs_graph)
                        new_rows.append({"t": "req", "id": rid, "ts": ts, "session": own or key.partition(".")[0], "text": req["text"]})
                        out.append(f"~ {rid} text: {json.dumps(_clip(g.nodes[rid].get('text')), ensure_ascii=False)} -> {json.dumps(req['text'], ensure_ascii=False)}")
                else:
                    next_id += 1
                    created.add((key, rid))
                    new_rows.append({"t": "req", "id": rid, "ts": ts, "session": own or key.partition(".")[0], "msg": key, "text": req["text"],
                                     **({"at": req["at"]} if req["at"] is not None else {}), **({"from": req["from"]} if req["from"] else {}),
                                     **({"new": req["new"]} if req["new"] is not None else {})})
                    if req["from"]:
                        parts.setdefault(req["from"], []).append(rid)
                    where = short(g, req["at"]) if req["at"] else None
                    tail = [f"@{where}" if where else "", f"from {req['from']}" if req["from"] else ""]
                    out.append(f"+ {rid} {key} {json.dumps(req['text'], ensure_ascii=False)} " + " ".join(x for x in ["open", *tail] if x))
                    for c in req["near"]:
                        label = f"{c['score']:.2f}" if c["kind"] == "lexical" else c["kind"]
                        out.append(f"? {rid} near {c['id']} {label} {c['state']} {json.dumps(_clip(c['text'], NEAR_SHORT), ensure_ascii=False)}")
                    touched.append(rid)
                if req["record"] is None:
                    continue
                if req["at"]:  # a section line citing the request (docs_graph: a `cites` edge, never a closure)
                    ops.setdefault(g.nodes[req["at"]]["doc"], []).append((req["at"].partition("#")[2], f"- {today} [user] {req['record']} (on {rid})"))
                    touched.append(req["at"])
                else:
                    decisions.setdefault(key, {})[rid] = req["record"]
                out.append(f"+ {rid} decided: {_clip(req['record'])}")
                decided[rid] = None
        for key, ids in links.items():  # after every `req` row: a request exists before a `msg` row names it
            have = {i for r in rows if r.get("t") == "msg" and r.get("key") == key for i in r.get("reqs") or []}
            ids = list(dict.fromkeys(ids))
            add = [i for i in ids if i not in have]
            if key in plan["msgs"] or add:
                new_rows.append({"t": "msg", "key": key, "session": own or key.partition(".")[0], "ts": ts, "reqs": add or None,
                                 **({"records": decisions[key]} if key in decisions else {})})
            if not ids:
                out.append(f"= {key} null")
            elif not add:
                out.append(f"= {key} -> {','.join(ids)}")
            elif linked := [i for i in add if (key, i) not in created]:
                out.append(f"+ {key} -> {','.join(linked)}")
        for node, value in plan["state"].items():
            old = g.nodes.get(node, {}).get("item_state")
            touched.append(node)
            if old == value:
                out.append(f"= {short(g, node)} state: {value if value is not None else '(none)'}")
                continue
            new_rows.append({"t": "state", "node": node, "value": value, "ts": ts, "session": session})
            out.append(f"- {short(g, node)} state: {old}" if value is None else f"~ {short(g, node)} state: {old if old is not None else '(none)'} -> {value}")
        for node, text in plan["away"].items():
            touched.append(node)
            if text is None:
                n_old = len(g.nodes.get(node, {}).get("away") or [])
                if n_old:
                    new_rows.append({"t": "away", "node": node, "date": today, "text": None, "ts": ts, "session": session})
                out.append(f"- {short(g, node)} away: {n_old} cleared")
            else:
                new_rows.append({"t": "away", "node": node, "date": today, "text": text, "ts": ts, "session": session})
                out.append(f"+ {short(g, node)} away {today} {_clip(text)}")
        for node, sha in plan["commits"].items():
            new_rows.append({"t": "commit", "node": node, "sha": sha, "ts": ts, "session": session})
            touched.append(node)
        closed = {r.get("node") for r in rows if r.get("t") == "close"}  # a concurrent close since validation wins: one row per request
        for rid, outcome in plan["requests"].items():
            if rid not in closed:
                new_rows.append({"t": "close", "node": rid, "reason": outcome, "ts": ts, "session": session})
                out.append(f"x {rid} closed: {outcome}")
            touched.append(rid)
        folded_now = {r.get("node") for r in rows if r.get("t") == "close" and r.get("into")}  # read under the lock: a fold since validation wins
        for dup, into in plan["fold"].items():
            if dup not in folded_now:
                new_rows.append({"t": "close", "node": dup, "into": into, "reason": f"folded into {into}", "ts": ts, "session": session})
                out.append(f"x {dup} folded into {into}")
                touched += [dup, into]
        for src, part_ids in parts.items():  # one close row, `into` = the parts (a list: a split, not a fold)
            if src in closed or src in folded_now:
                raise RecError(f"split of {src}: closed or folded since validation, nothing written: give the call again")
            reason = f"split into {','.join(part_ids)}"
            new_rows.append({"t": "close", "node": src, "into": part_ids, "reason": reason, "ts": ts, "session": session})
            out.append(f"x {src} {reason}")
            touched += [src, *part_ids]
        ended = {r.get("id") for r in rows if r.get("t") == "report"}  # a completion that landed since validation wins: nothing to close
        for did, reason in plan["close"].items():
            if did not in ended:
                new_rows.append({"t": "report", "id": did, "status": "closed", "reason": reason, "ts": ts, "session": session})
                out.append(f"x {did} closed: {reason}")
        resolved = resolved_dispatches(rows)  # read under the lock: one resolve row per dispatch
        for did, reason in plan["resolve"].items():
            if did in resolved:
                out.append(f"= {did} resolved")
                continue
            new_rows.append({"t": "resolve", "id": did, "reason": reason, "ts": ts, "session": session})
            out.append(f"+ {did} resolved: {reason}")

        edited: dict[str, tuple[str, str]] = {}
        for doc, doc_ops in ops.items():  # all computed before the first write: a vanished section refuses the whole call
            text, nl = read_doc(DOCS / doc)
            new = _append_records(text, doc, doc_ops)
            if new != text:
                edited[doc] = (new, nl)
        ledger.parent.mkdir(parents=True, exist_ok=True)
        if new_rows:
            with open(ledger, "ab") as f:
                f.write("".join(f"{json.dumps(r, ensure_ascii=False)}\n" for r in new_rows).encode("utf-8"))  # one write: the request exists before anything cites it
                f.flush()
                os.fsync(f.fileno())
        for doc, (new, nl) in edited.items():
            write_doc(DOCS / doc, new, nl)

    g2, gs, after = load_state(code)
    for node, sha in plan["commits"].items():
        r = gs["nodes"].get(node)
        out.append(f"> {short(g, node)} {sha[:7]} " + (f"{r['state']}{' ' + ','.join(r['branches']) if r['state'] == 'review' and r['branches'] else ''}" if r else "(no default branch: landing not judged)"))
    out.extend(landing_routes(g2, gs, after, plan["commits"]))
    out.extend(owed_lines(g2, gs, after, sections=set(plan["commits"])))  # open requests the sections just landed cite: act on each this turn
    out.extend(f"= {rid} stays open: close {{{rid}}} if answered, state queued if work follows" for rid in decided
               if g2.nodes[rid]["state"] == "open" and not g2.nodes[rid].get("item_state"))  # judged after the write: this call's close / state / landing count
    out.append(f"open requests: {sum(1 for n in g2.nodes.values() if n['type'] == 'request' and n['state'] == 'open')} (docs_state.py show --filter request)")
    mine = tuple(f"{n}:" for n in dict.fromkeys(touched))
    for a in [*gs["anomalies"], *state_anomalies(g2, gs), *ledger_anomalies(g2, after)]:
        if a.startswith(mine) or not re.match(r"\S+: ", a):
            out.append(f"! {a}")
    owed = len(owed_lines(g2, gs, after)) + len(plan_candidates(g2, gs, after))
    if owed:
        out.append(f"owed: {owed} (docs_state.py show --filter owed)")
    return out


LAYOUT_OFF = "layout: off"  # the marker line _project.layout_on reads (dispatch-only)


def live_corpus(priv: Path) -> list[str]:
    """Markdown under docs/.agent outside archive/: the corpus a switch to dispatch-only would orphan (I7). Dot-dirs (.git, notes state) skipped."""
    arch = priv.parent / ARCHIVE
    return sorted(p.relative_to(priv).as_posix() for p in priv.rglob("*.md")
                  if arch not in p.parents and not any(part.startswith(".") for part in p.relative_to(priv).parts))


def init(gate: bool, layout_off: bool = False) -> list[str]:
    """`init [--gate] [--layout off]` (module docstring) -> one line per step. Refusals raise RecError before any write; a later failure restores and re-raises."""
    priv = DOCS / PRIVATE
    marker = DOCS / OPT_IN
    if layout_off and gate:
        raise RecError("--layout off refuses --gate: the gate guards the docs corpus and hidden notes, which dispatch-only does not run")
    if marker.exists() or not layout_off:
        refuse_old()
    old = misplaced_private(DOCS)
    if old and not layout_off:
        raise RecError(f"docs/{old[0]}: a private-only name in public docs/: move it under docs/{PRIVATE}/, or declare it the project's own documentation in docs/{EXTERNAL_ROOTS}")
    if priv.exists() and not priv.is_dir():
        raise RecError(f"docs/{PRIVATE} exists and is not a directory")
    if layout_off and layout_on(DOCS):
        live = live_corpus(priv)
        if live:
            raise RecError(f"--layout off: docs/{PRIVATE} holds a live corpus ({', '.join(live[:5])}{' ...' if len(live) > 5 else ''}) the switch would orphan; "
                           "archive it (docs_move.mjs --archive) or keep full mode")
    to_full = not layout_off and state_on(DOCS) and not layout_on(DOCS)
    repo = (git(ROOT, "rev-parse", "--is-inside-work-tree") or "").strip() == "true"
    if gate:
        if not repo:
            raise RecError(f"--gate: {ROOT} is not a git work tree, no pre-commit to install into; run without --gate")
        refused = [line for line in gate_plan(ROOT) if line.startswith("refused:")]
        if refused:
            raise RecError(f"--gate {refused[0]}; run without --gate, or fix the hook first")
    # What a failure restores: paths this run creates, bytes of files it edits.
    created = [p for p in (DOCS, priv, priv / ".git") if not p.exists()]
    touched = [priv / ".gitignore", marker, DOCS / EXTERNAL_ROOTS, ledger_path(DOCS)] + ([exclude_file(ROOT)] if repo else [])
    edited = {f: f.read_bytes() for f in touched if f.is_file()}
    out = []
    try:
        priv.mkdir(parents=True, exist_ok=True)
        if not marker.exists():
            marker.write_bytes(f"{LAYOUT_OFF}\n".encode() if layout_off else b"")
            out.append(f"docs/{OPT_IN}: created ({'dispatch-only' if layout_off else 'opted in'})")
            optin = {"t": "optin", "ts": now_iso(datetime.now(timezone.utc)), "session": None}
            with ledger_lock(DOCS), open(ledger_path(DOCS), "ab") as f:
                f.write(f"{json.dumps(optin)}\n".encode("utf-8"))
            out.append(f"docs/{LEDGER}: `optin` row {optin['ts']} (the opt-in instant)")
        elif layout_off and layout_on(DOCS):
            text = marker.read_bytes().decode("utf-8")
            marker.write_bytes(f"{text}{'' if not text or text.endswith(chr(10)) else chr(10)}{LAYOUT_OFF}\n".encode())
            out.append(f"docs/{OPT_IN}: `{LAYOUT_OFF}` added (full -> dispatch-only)")
        elif to_full:
            lines = marker.read_bytes().decode("utf-8").splitlines(keepends=True)
            marker.write_bytes("".join(l for l in lines if not ((m := LAYOUT_LINE.match(l.split("#", 1)[0].strip())) and m.group(1).lower() == "off")).encode())
            out.append(f"docs/{OPT_IN}: `{LAYOUT_OFF}` removed (dispatch-only -> full)")
            roots = DOCS / EXTERNAL_ROOTS
            have = roots.read_text(encoding="utf-8") if roots.is_file() else ""
            if "docs" not in [l.strip() for l in have.splitlines()]:
                roots.write_text(f"{have}{'' if not have or have.endswith(chr(10)) else chr(10)}docs\n", encoding="utf-8")
                out.append(f"docs/{EXTERNAL_ROOTS}: `docs` added: your docs stay own docs (read-only to every tool); drop the line to let layout migrations act on them")
        else:
            out.append(f"docs/{OPT_IN}: present, kept")
        if repo:
            out.append(ignore_corpus(ROOT) or f"docs/{PRIVATE}/ already git-ignored")
            if not corpus_ignored(ROOT):
                raise RecError(f"verify failed: git does not ignore docs/{PRIVATE}/ after the info/exclude step")
        else:
            out.append(f"{ROOT} is not a git work tree: no ignore step")
        out.append(init_private_repo(priv, "docs: start the private store (docs_state.py init)"))
        if gate:
            out += install_gate(ROOT)
        elif not layout_off:
            out.append("pre-commit gate: not installed (`git_hooks.mjs --init` installs it)")
    except BaseException as e:
        for p in reversed(created):
            if p.exists():
                _rmtree(p)
        for f, b in edited.items():
            if f.parent.exists():
                f.write_bytes(b)
        for f in touched:
            if f not in edited and f.is_file() and not any(c in f.parents for c in created):
                f.unlink()
        if isinstance(e, (GateError, RuntimeError, OSError)):
            raise RecError(f"{type(e).__name__}: {e}; restored, nothing changed") from e
        raise
    return out


def _rmtree(path: Path) -> None:
    """rmtree that also removes read-only files (git writes its objects read-only; Windows refuses to delete those)."""
    for f in path.rglob("*"):
        os.chmod(f, 0o700)
    shutil.rmtree(path)


def running_items(g: Graph, rows: list[dict]) -> set[str]:
    """Items (first dispatch node) with a dispatch still running: `close_by_landing` holds these open."""
    return {lookup(g, nodes[0]) or nodes[0] for r in running_dispatches(rows).values() if (nodes := dispatch_nodes(r))}


def load_state(code: Path, graph: Graph | None = None, nodes_only: bool = False) -> tuple[Graph, dict, list[dict]]:
    """(graph with request nodes closed by landing, `git_state` of the code root, ledger rows): the one derivation `rec` and `show` both read.
    Commits judged = the ledger's `commit` rows. A request with a running dispatch is not closed by landing.
    `graph` = a build of this corpus the caller already holds: reused as it is (not closed, no worktrees; the callers reading it want plan items,
    which read section nodes and `gs` nodes only). Saves a second build of every doc in one process (`around` -> legacy marks).
    `nodes_only` = `git_state`'s: for a caller that reads no worktree, unpushed or in-progress state; always so with `graph`."""
    rows = read_ledger(ledger_path(DOCS))
    if graph is not None:
        return graph, git_state(code, commit_pairs(rows), nodes_only=True), rows
    g = build(states=False)
    gs = git_state(code, commit_pairs(rows), nodes_only=nodes_only)
    close_by_landing(g, gs, running_items(g, rows))
    return g, gs, rows


# --- show ---------------------------------------------------------------------------------

GROUPS = ("anomaly", "migration", "running", "routing", "review", "owed", "request", "held", "ask", "manager", "away", "next", "report", "git")  # print order = priority: a char-bound cut takes the tail first
NEXT_PER_PLAN = 3  # caps below: the plan's Q2 -- every uncapped group's line is an action owed, so those are never cut by count; these three are the groups that grow without an action behind them
CAPS = {"next": 8, "report": 5, "git": 8}  # next: in all (NEXT_PER_PLAN per plan); report: newest; git: lines
DEFAULT_MAX_CHARS = 6000  # plan Q2: state output + context_usage --state stay under the 10,000-char hook-injection limit
TEXT_MAX = 100  # request text / task / title clipped here: the line is a pointer, the node holds the full text
PLAN_KIND, REPORT_KIND = "plan", "unscheduled-finding"
DEAD_STATUS = ("superseded",)  # a doc with this status, or one under archive/, is history: its items are not state
CLOSED_STATES = ("dropped",)  # a report whose State keyword is one of these is closed; it belongs in archive/report/
SECTION_GROUPS = ("held", "ask", "manager")  # State keywords that list their section in that group (derive); a report under one is listed there only
QUEUED = "queued"  # the `next` keyword: a queued report is listed in `next` only -- under the report cap, queued reports older than the 5 newest were listed nowhere


def _clip(text: object, n: int = TEXT_MAX) -> str:
    s = " ".join(str(text).split())
    return s if len(s) <= n else s[: n - 3] + "..."


def _live(g: Graph, doc: str) -> bool:
    n = g.nodes.get(doc, {})
    return not is_archived(doc) and n.get("status") not in DEAD_STATUS


def _report_state(g: Graph, doc: str) -> str | None:
    """Item state of the report's own `## R<n>` section (id = file stem); None = none yet."""
    return g.nodes.get(f"{doc}#{doc.rsplit('/', 1)[-1].removesuffix('.md')}", {}).get("item_state")


def _report_no(doc: str) -> int:
    return int(m.group(1)) if (m := re.search(r"R(\d+)\.md$", doc)) else 0


def _heading_rest(n: dict, nid: str) -> str:
    """A section's heading text after its id (the line already names the node): `## R10: Fix the cap` -> `Fix the cap`."""
    sid, title = nid.rpartition("#")[2], n.get("title") or ""
    rest = title.lstrip("*_`~ ")
    return rest[len(sid):].lstrip("*_`~ :.-") if rest.startswith(sid) else title


def _plan_order(g: Graph, plans: set[str]) -> list[str]:
    """Live plans, each after the plans its `relations: {type: after, to: X}` names (depth first), otherwise by doc id; a cycle falls back to doc id order for the rest."""
    after: dict[str, list[str]] = {}
    for e in g.edges:
        if e["type"] == "relation" and e.get("rel") == "after":
            after.setdefault(e["from"], []).append(e["to"].partition("#")[0])
    out: list[str] = []
    seen: set[str] = set()

    def visit(doc: str) -> None:
        if doc in seen:
            return
        seen.add(doc)
        for target in after.get(doc, []):
            if target in plans:
                visit(target)
        out.append(doc)

    for doc in sorted(plans):
        visit(doc)
    return out


def plan_candidates(g: Graph, gs: dict, rows: list[dict]) -> list[str]:
    """Archive candidates, the one derivation (`show` group owed, drift plan-closed): live plan docs (kind plan, status live, under the plan root, not evidence) where neither
    the doc nor any descendant (graph `parent` descendants, and for a README every live doc in its directory subtree) has an item `open` / `review` by `plan_items`, an open
    request anchored at it (`at`), or a running dispatch naming one of its nodes. Itemless plans qualify: not derivable whether unstarted work is left, so the PM reads each."""
    from docs_drift import plan_items  # deferred like derive's legacy_tag import

    def doc_of(name: str) -> str:
        node = lookup(g, name) or name
        if node in g.nodes:
            return g.nodes[node].get("doc", node)
        base = name.split("#", 1)[0]
        return lookup(g, base) or base

    live_docs = {d for d, n in g.nodes.items() if n["type"] == "doc" and _live(g, d)}
    busy = {doc_of(name) for r in running_dispatches(rows).values() for name in dispatch_nodes(r)}
    busy |= {doc_of(n["at"]) for n in g.nodes.values() if n["type"] == "request" and n["state"] == "open" and n.get("at")}
    item_docs = {n["doc"] for nid, n in g.nodes.items() if n["type"] == "section" and n.get("doc") in live_docs
                 and (n.get("item_state") is not None or (gs["nodes"].get(nid) or {}).get("state") is not None)}
    busy |= {d for d in item_docs if any(v not in ("landed", "dropped") for v in plan_items(g, gs, d).values())}
    busy &= live_docs

    parents: dict[str, set[str]] = {}
    for e in g.edges:
        if e["type"] == "parent" and g.nodes.get(e["from"], {}).get("type") == "doc" and g.nodes.get(e["to"], {}).get("type") == "doc":
            parents.setdefault(e["from"], set()).add(e["to"])
    stack = list(busy)
    while stack:
        cur = stack.pop()
        up = set(parents.get(cur, ()))
        if cur in live_docs:
            folder = posixpath.dirname(cur)
            while folder and folder != PRIVATE:
                readme = f"{folder}/README.md"
                if readme != cur and readme in g.nodes:
                    up.add(readme)
                if "/" not in folder:
                    break
                folder = posixpath.dirname(folder)
        for p in up:
            if p not in busy:
                busy.add(p)
                stack.append(p)
    return [d for d, n in sorted(g.nodes.items())
            if n["type"] == "doc" and n.get("kind") == PLAN_KIND and n.get("status") in (None, "live") and not is_archived(d) and d.startswith(PLAN + "/")
            and EVIDENCE_DIR not in d.split("/")[:-1] and d not in busy]


def owed_lines(g: Graph, gs: dict, rows: list[dict], sections: set[str] | None = None, doc: str | None = None) -> list[str]:
    """`owed <req>: <section> landed <sha7>` per open request a landed section cites (`cites` edge from the section, `build`), until a ledger row names the request at or
    after the landing's latest `commit` row (a state, close, away, commit or dispatch row: the PM acted; a message row mentioning the request is not action; derived, nothing stored). `sections` / `doc`: only those landed sections / that doc's."""
    names: dict[str, str] = {}

    def node_of(name: str) -> str:  # each distinct name looked up once: a ledger repeats few names over thousands of rows
        if name not in names:
            names[name] = lookup(g, name) or name
        return names[name]

    cites = []
    for e in g.edges:
        src, section = e["from"], g.nodes.get(e["from"], {})
        target = g.nodes.get(e["to"], {})
        if e["type"] != "cites" or section.get("type") != "section" or gs["nodes"].get(src, {}).get("state") != "landed" or target.get("type") != "request":
            continue
        if (sections is not None and src not in sections) or (doc is not None and section["doc"] != doc) or target["state"] != "open" or (target.get("item_state") or "").startswith("dropped"):
            continue
        cites.append((src, e["to"]))
    if not cites:
        return []
    stamp = {node_of(r["node"]): _epoch(r.get("ts")) for r in rows if r.get("t") == "commit" and isinstance(r.get("node"), str)}  # latest row wins
    wanted, acted = {rid for _, rid in cites}, {}  # request -> time of the latest row naming it
    for r in rows:
        named = {r["node"]} if isinstance(r.get("node"), str) else set()
        if r.get("t") == "dispatch":
            named |= {node_of(n) for n in dispatch_nodes(r)}
        if (hit := named & wanted) and (t := _epoch(r.get("ts"))) is not None:
            acted.update({rid: max(t, acted.get(rid, t)) for rid in hit})
    out = [f"owed {rid}: {short(g, src)} landed {gs['nodes'][src]['sha'][:7]}" for src, rid in cites
           if (at := stamp.get(src)) is None or rid not in acted or acted[rid] < at]
    return list(dict.fromkeys(out))


def _canon(path: str) -> str:
    """Comparable worktree path: `worktree list` prints git's resolved path, a dispatch row the path as given -- realpath, not normpath, or a symlinked
    (macOS /var -> /private/var) or 8.3 short (Windows RUNNER~1) spelling of the same dir never matched, and its worktree never read `in use`."""
    return os.path.normcase(real_path(path))


def _epoch(iso: object) -> float | None:
    """ISO-8601 (`...Z`) -> epoch seconds; None when absent or malformed."""
    try:
        return datetime.fromisoformat(iso.replace("Z", "+00:00")).timestamp() if isinstance(iso, str) else None
    except ValueError:
        return None


def _private_worktrees(trees: list[dict]) -> tuple[dict[str, list[dict]], dict[str, list[str]]]:
    """Private members by outer path + unlanded branches by repo. Twin of worktree-set.ts discovery via the docs tools' Git runner (native or WSL)."""
    members: dict[str, list[dict]] = {}
    unlanded: dict[str, list[str]] = {}
    if not trees:
        return members, unlanded
    main = Path(trees[0]["path"])
    ignored = git_batch(main, "ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--directory") or b""
    for entry in ignored.split(b"\0"):
        if not entry.endswith(b"/"):
            continue
        rel = os.fsdecode(entry[:-1])
        repo = main / rel
        if not (repo / ".git").is_dir() or git(repo, "remote") != "":
            continue
        base = (git(repo, "symbolic-ref", "--quiet", "HEAD") or "").strip()
        branches = git(repo, "for-each-ref", "--format=%(refname:lstrip=2)", f"--no-merged={base}", "refs/heads/") if base else None
        if branches:
            unlanded[rel] = branches.splitlines()
        expected = {_canon(str(Path(tree["path"]) / rel)): tree["path"] for tree in trees[1:]}
        if not expected:
            continue
        for member in _worktrees(repo)[1:]:
            outer = expected.get(_canon(member["path"]))
            checkout = Path(member["path"])
            if outer is None or not (checkout / ".git").is_file() or not same_repo(checkout, repo):
                continue
            status = git(checkout, "status", "--porcelain", "--untracked-files=all")
            if member["branch"]:
                merged = branches is not None and member["branch"] not in unlanded.get(rel, ())
            else:
                merged = bool(base and member["head"]) and git(repo, "merge-base", "--is-ancestor", member["head"], base) is not None
            verdict = "unknown" if status is None else "dirty" if status.strip() else "landed" if merged else "unmerged"
            members.setdefault(outer, []).append({"repo": rel, "branch": member["branch"], "path": member["path"], "verdict": verdict})
    return members, unlanded


def _worktree_lines(gs: dict, running: list[dict], rows: list[dict]) -> list[str]:
    """Linked worktrees (the first `worktree list` entry is the main one): `in use` = its path is recorded by a running dispatch (`worktrees` of a
    dispatch row with no report row: a fresh worktree is clean and at the default branch's HEAD, so it reads as merged while its worker reads), or it was born
    (`.git` written) after a running dispatch asked for isolation worktree but recorded none began (`since`, the call's start; `ts` on rows without it) and no
    dispatch row records it: T3 delegate_task returns before T3 adds the worktree, so its row holds none (lib/dispatch-log.ts); else `removable` = clean and HEAD
    merged into the default branch in each checkout of the set, else `unmerged` / `dirty`."""
    recorded = lambda dispatches: {_canon(w["path"]) for r in dispatches for w in (r.get("worktrees") or []) if isinstance(w, dict) and isinstance(w.get("path"), str)}  # noqa: E731
    paths, claimed = recorded(running), recorded(r for r in rows if r.get("t") == "dispatch")
    starts = [t for r in running if r.get("isolation") == "worktree" and not r.get("worktrees") and (t := _epoch(r.get("since") or r.get("ts"))) is not None]
    first = min(starts, default=None)
    members, unlanded = _private_worktrees(gs["worktrees"])
    out = []
    for wt in gs["worktrees"][1:]:
        late = first is not None and wt.get("born") is not None and wt["born"] >= first and _canon(wt["path"]) not in claimed
        nested = members.get(wt["path"], [])
        if _canon(wt["path"]) in paths or late:
            verdict = "in use"
        elif wt["dirty"] or any(m["verdict"] == "dirty" for m in nested):
            verdict = "dirty"
        elif wt["dirty"] is None or any(m["verdict"] == "unknown" for m in nested):
            verdict = "unknown"
        elif wt["merged"] and all(m["verdict"] == "landed" for m in nested):
            verdict = "removable"
        else:
            verdict = "unmerged"
        out.append(f"git worktree {wt['branch'] or '(detached)'} {wt['path']} {verdict}")
        out.extend(f"git member {m['repo']} {m['branch'] or '(detached)'} {m['path']} {m['verdict']}" for m in nested)
    out.extend(f"git unlanded member {repo} {branch}" for repo, branches in unlanded.items() for branch in branches)
    return out


def derive(g: Graph, gs: dict, rows: list[dict], plan: str | None = None, capped: bool = True,
           legacy: dict[str, str] | None = None) -> tuple[dict[str, list[str]], dict[str, int]]:
    """Every group's lines in order and the count each cap hid (module docstring, `show`). `plan` = a doc id: only that doc's items, no git / report group.
    `legacy` = the legacy docs (`migration_state`'s, docs_drift.legacy_docs): an item id in one reads `<id> legacy` on its line."""
    from docs_drift import legacy_tag  # deferred like migration_state's import

    s = lambda n: short(g, n) + legacy_tag(legacy or {}, n)  # noqa: E731

    def keep(nid: str) -> bool:
        if plan is None:
            return True
        node = g.nodes.get(nid, {})
        at = node.get("at") if node.get("type") == "request" else None
        return any(x == plan or (x or "").startswith(plan + "#") for x in (nid, at))

    groups: dict[str, list[str]] = {name: [] for name in GROUPS}
    hidden = {name: 0 for name in GROUPS}
    sections = [(nid, n) for nid, n in g.nodes.items() if n["type"] == "section" and _live(g, n["doc"]) and keep(nid)]
    requests = [(nid, n) for nid, n in g.nodes.items() if n["type"] == "request" and n["state"] == "open" and keep(nid)]  # `state` of a request = open | closed; its item state is `item_state`
    by_state = lambda kw: [(nid, (n["item_state"].partition(" ")[2]).strip()) for nid, n in [*sections, *requests] if (n.get("item_state") or "").partition(" ")[0] == kw]  # noqa: E731
    in_review = {nid: r for nid, r in gs["nodes"].items() if r["state"] == "review"}

    anomalies = [*gs["anomalies"], *state_anomalies(g, gs), *ledger_anomalies(g, rows), *[f for f in g.findings if f.endswith(UNKNOWN_REQUEST)]]
    groups["anomaly"] = [f"! {a}" for a in dict.fromkeys(anomalies) if plan is None or a.startswith(plan + "#") or a.startswith(plan + ":")]

    running = running_dispatches(rows)
    busy: set[str] = set()
    for r in running.values():
        nodes = dispatch_nodes(r)
        item = (lookup(g, nodes[0]) or nodes[0]) if nodes else None
        if item:
            busy.add(item)
        if keep(item) if item else plan is None:
            groups["running"].append(f"running {s(item) if item else '-'} {r.get('role') or 'implementer'} {r.get('id')} {_clip(r.get('task') or '')}" + (f" {r['model']}" if r.get("model") else ""))

    held = dict(by_state("held"))
    for nid, r in in_review.items():
        where = f"{r['sha'][:7]} {','.join(r['branches']) or '(no local branch)'}"
        if nid not in held and keep(nid):
            groups["review"].append(f"review {s(nid)} {where}")
    for nid, blocker in held.items():
        r = in_review.get(nid)
        groups["held"].append(f"held {s(nid)} {_clip(blocker)}" + (f" ({r['sha'][:7]} on {','.join(r['branches']) or '(no local branch)'})" if r else ""))
    for nid, n in requests:
        if nid not in in_review and not n.get("item_state"):
            d = n.get("decided")
            head, text = (f"decided {(d.get('ts') or '')[:10]}", d["record"]) if d else ("open", n.get("text") or "")
            groups["request"].append(f"request {nid} {head}" + (f" @{s(n['at'])}" if n.get("at") else "") + f" {json.dumps(_clip(text), ensure_ascii=False)}")
    groups["ask"] = [f"ask {s(nid)} {_clip(q)}" for nid, q in by_state("ask")]
    groups["manager"] = [f"manager {s(nid)} {_clip(a)}" for nid, a in by_state("manager")]
    for nid, n in g.nodes.items():
        if n["type"] in ITEM_MARK_TYPES["away"] and (n["type"] == "request" or _live(g, n.get("doc", nid))) and keep(nid):
            groups["away"] += [f"away {s(nid)} {a['date']} {_clip(a['text'])}" for a in n.get("away") or []]

    plans = {d for d, n in g.nodes.items() if n["type"] == "doc" and n.get("kind") == PLAN_KIND and n.get("status") in (None, "live")}
    reports = {d for d, n in g.nodes.items() if n["type"] == "doc" and n.get("kind") == REPORT_KIND and _live(g, d)}
    # `next` reads live plans and reports; a queued item anywhere else (a worker or state note, a plan with a status outside live) would be listed by no
    # group at all -- 6 of 16 items in one migration were. Not history (archive / superseded are filtered above), so it is a contradiction.
    for nid, n in sections:
        if n.get("item_state") == QUEUED and n["doc"] not in plans and n["doc"] not in reports:
            d = g.nodes.get(n["doc"], {})
            why = f"status {d.get('status')}" if d.get("kind") == PLAN_KIND else f"kind {d['kind']}" if d.get("kind") else "no kind"
            groups["anomaly"].append(f"! {nid}: state `queued` in a doc that is not a live plan ({why}): `next` never lists it; move the item into a plan")
    queued = {d: [(nid, n) for nid, n in sections if n["doc"] == d and n.get("item_state") == QUEUED and nid not in busy and nid not in gs["nodes"]] for d in plans | reports}
    for d in [*_plan_order(g, plans), *sorted(reports, key=_report_no)]:
        take = queued[d][:NEXT_PER_PLAN] if capped else queued[d]
        hidden["next"] += len(queued[d]) - len(take)
        groups["next"] += [f"next {s(nid)} {_clip(_heading_rest(n, nid))}".rstrip() for nid, n in take]
    groups["next"] += [f"next {nid} {json.dumps(_clip(n.get('text') or ''), ensure_ascii=False)}" for nid, n in requests
                       if n.get("item_state") == QUEUED and nid not in busy and nid not in gs["nodes"]]  # ledger order (node insertion = row order)
    groups["owed"] = [*owed_lines(g, gs, rows, doc=plan), *(f"archive? {d}: docs_move.mjs --archive {d}" for d in plan_candidates(g, gs, rows) if plan is None or d == plan)]

    if plan is None:
        listed = sorted((d for d in reports if (st := _report_state(g, d) or "") != QUEUED and st.partition(" ")[0] not in CLOSED_STATES + SECTION_GROUPS),
                        key=lambda d: -_report_no(d))  # queued exactly as `next` reads it: a report `next` does not list stays here
        groups["report"] = [f"report {s(d)}" + (f" [{st}]" if (st := _report_state(g, d)) else "") + f" {_clip(g.nodes[d].get('one_line') or g.nodes[d].get('title') or '')}" for d in listed]
        fallback = gs["runner"]["fallback"]  # first: it qualifies the worktree verdicts below
        groups["git"] = [*([f"git runner host: wsl.exe probe failed ({fallback}); worktree dirty may be false (symlinks, autocrlf)"] if fallback else []),
                         *(f"git in-progress {m}" for m in gs["in_progress"]), *_worktree_lines(gs, list(running.values()), rows),
                         *(f"git unpushed {u['branch']} ahead {u['ahead']}" for u in gs["unpushed"])]

    if capped:
        for name, cap in CAPS.items():
            total = len(groups[name])
            if total > cap:
                hidden[name] += total - cap
                groups[name] = groups[name][:cap]
    return groups, hidden


def _flat(names: list[str], groups: dict[str, list[str]], hidden: dict[str, int]) -> list[str]:
    return [line for n in names for line in [*groups[n], *([f"(+{hidden[n]}: docs_state.py show --filter {n})"] if hidden[n] else [])]]


def migration_state(state: tuple | None = None) -> tuple[str | None, dict[str, str], bool]:
    """(mode, legacy docs -> reason, done) of an incremental migration (L11); read-only. done = `incremental` with no legacy doc left and no module open (drain_next None, S5): `rec` removes the line
    (finish_migration). Any other mode value is returned as written, nothing counted. `state` = load_state's, reused by the plan-closed term (else loaded)."""
    mode = migration_mode(DOCS)
    if mode != INCREMENTAL:
        return mode, {}, False
    from docs_drift import _docs, legacy_docs  # the one definition of "legacy"; deferred like docs_graph's own import of it

    legacy = legacy_docs(_docs(), state)
    if legacy:
        return mode, legacy, False
    code = code_root(ROOT, None)
    return mode, legacy, drain_next((state or load_state(code))[0], code, {}) is None


def finish_migration() -> list[str]:
    """`rec`'s migration step: a finished incremental migration -> its `migration:` line removed from .project-docs, one output line; else []."""
    if not migration_state()[2] or not clear_migration(DOCS):
        return []
    return [f"migration {INCREMENTAL} done: no legacy doc left and no module open; removed the `migration:` line from docs/{OPT_IN}"]


def _route_log():
    """The routing log module (delegation-orchestrator scripts), appended to sys.path: a module of that dir never shadows one of this dir."""
    if str(ROUTE_SCRIPTS) not in sys.path:
        sys.path.append(str(ROUTE_SCRIPTS))
    import route_log

    return route_log


def routing_state() -> list[dict]:
    """Open routing attempts of this project (route_log.caller_project(cwd): the cwd's project root; the routing log is per OS user, rows carry their project): route_log.open_attempts. Outside a project: none.
    Rows without a project (older log) are route.mjs audit --all's only."""
    rl = _route_log()
    try:
        proj = rl.caller_project(None)
    except ValueError:  # no project root above the cwd
        return []
    return rl.open_attempts(rl.read_rows()[0], proj)


def note_state() -> list[tuple[str, str | None]]:
    """Leftover state notes of this project: route_log.leftover_notes of the cwd's project root. Outside a project: none."""
    rl = _route_log()
    try:
        return rl.leftover_notes(rl.caller_project(None))
    except ValueError:  # no project root above the cwd
        return []


def landing_routes(g: Graph, gs: dict, rows: list[dict], commits: dict[str, str]) -> list[str]:
    """Landed commits -> the sole handed-back, non-running, one-dispatch implementer attempt on each item closed as a first-time pass (route_log.close_landed). An item's eligible tasks: implementer Task: names (first dispatch node = item; no role = implementer) with a hand-back `report` row (`hand_backs`) and no running dispatch (`running_dispatches`); still-running tasks are skipped silently.
    gs state `landed` = commit on the default branch; a review hand-back closes nothing. -> output lines: `x <task> routing closed: done <candidate>`; `! <task> routing: <record instruction>` for open handed-back attempts not auto-closed (several open tasks on the item, several open attempts, or multi-dispatch)."""
    landed = [n for n in commits if (gs["nodes"].get(n) or {}).get("state") == "landed"]
    if not landed:
        return []
    rl = _route_log()
    try:
        proj = rl.caller_project(None)
    except ValueError:  # no project root above the cwd
        return []
    handed = hand_backs(rows)
    running_tasks = {r["task"] for r in running_dispatches(rows).values() if isinstance(r.get("task"), str)}
    out = []
    for node in landed:
        tasks = {r["task"] for r in rows if r.get("t") == "dispatch" and isinstance(r.get("task"), str) and (r.get("role") or "implementer") == "implementer"
                 and r.get("id") in handed and r["task"] not in running_tasks
                 and (nodes := dispatch_nodes(r)) and (lookup(g, nodes[0]) or nodes[0]) == node}
        if not tasks:
            continue
        closed, left = rl.close_landed(proj, tasks)
        out += [f"x {a['task']} routing closed: done {rl.cand_str(a['candidate'])}" for a in closed]
        out += [f"! {task} routing: {instruction}" for task, instruction in left.items()]
    return out


ROUTING_OLDEST = 3  # open routing tasks named on the `routing` line, oldest open first; `route.mjs audit` lists all


def note_lines(notes: list[tuple[str, str | None]] | None) -> list[str]:
    """The `routing` group's leftover state notes: task, last outcome, the one remove command."""
    if not notes:
        return []
    named = ", ".join(f"{task} ({outcome or 'no outcome'})" for task, outcome in notes)
    return [f"routing {len(notes)} leftover state note(s): {named}; remove those no continuation will read: route.mjs note --remove {' '.join(task for task, _ in notes)}"]


def routing_lines(opens: list[dict] | None) -> list[str]:
    """The `routing` group: the count and the oldest open tasks, so an outcome the PM never recorded stays visible."""
    if not opens:
        return []
    oldest = list(dict.fromkeys(a["task"] for a in sorted(opens, key=lambda a: a["t_open"])))[:ROUTING_OLDEST]
    return [f"routing {len(opens)} open attempt(s), this project; oldest: {', '.join(oldest)} (route.mjs audit)"]


def migration_lines(state: tuple[str | None, dict[str, str], bool] | None, capped: bool) -> list[str]:
    """The `migration` group: one line when capped (mode + count), + one `migration <doc> <reason>` line per legacy doc under `--filter migration`."""
    mode, legacy, done = state or (None, {}, False)
    if done:
        return [f"migration {INCREMENTAL} done: no legacy doc left and no module open; the next `rec` removes the `migration:` line from docs/{OPT_IN}"]
    if mode is None:
        return []
    if mode != INCREMENTAL:
        return [f"migration `{mode}`: not a mode (only `{INCREMENTAL}`) -- fix the `migration:` line of docs/{OPT_IN}"]
    if not legacy:
        return [f"migration {INCREMENTAL}: no legacy doc left, modules still to migrate: the flag stays until `drain next` is none (drain line, or a task on each module)"]
    head = (f"migration {INCREMENTAL}: {len(legacy)} legacy doc(s) left; each task migrates the legacy docs it touches (project-docs references/incremental-migration.md)"
            + (" -- docs_state.py show --filter migration lists them" if capped else ""))
    return [head] if capped else [head, *(f"migration {rel} {why}" for rel, why in legacy.items())]


def drain_line(g: Graph, code: Path, migration: tuple[str | None, dict[str, str], bool] | None) -> str | None:
    """S5 drain (req:111): `migration-drain: on` with `migration: incremental` -> one line, the module to drain next (docs_graph.drain_next); else None.
    A `migration-drain:` value other than on/off is an anomaly line, as `migration:` is."""
    value = drain_mode(DOCS)
    if value not in (None, "on", "off"):
        return f"migration-drain `{value}`: not a mode (only `on`, `off`) -- fix the `migration-drain:` line of docs/{OPT_IN}"
    mode, legacy, _done = migration or (None, {}, False)
    if value != "on" or mode != INCREMENTAL:
        return None
    pick = drain_next(g, code, legacy)
    if pick is None:
        return "drain next: none -- every module migrated"
    module, n, commits = pick
    return f"drain next: {module.label} ({n} legacy doc(s), {commits} commits {DRAIN_DAYS} d)"


def view(g: Graph, gs: dict, rows: list[dict], filters: tuple[str, ...] = (), max_chars: int = DEFAULT_MAX_CHARS, plan: str | None = None,
         migration: tuple[str | None, dict[str, str], bool] | None = None, routing: list[dict] | None = None, drain: str | None = None, notes: list[tuple[str, str | None]] | None = None) -> tuple[dict[str, list[str]], dict[str, int]]:
    """`derive`, then the groups in `filters` (all when empty; named groups are uncapped) cut from the tail, last group first, until the output fits `max_chars` (0 = no bound).
    A cut line is counted into its group's `(+N: ...)` line, never dropped silently. `migration` = `migration_state()`, `routing` = `routing_state()`, `notes` = `note_state()` (None: no line; `--plan` passes none of them)."""
    groups, hidden = derive(g, gs, rows, plan, capped=not filters, legacy=migration[1] if migration else None)
    groups["migration"] = migration_lines(migration, capped=not filters) + ([drain] if drain else [])
    groups["routing"] = routing_lines(routing) + note_lines(notes)
    names = [n for n in GROUPS if not filters or n in filters]
    groups = {n: groups[n] for n in names}
    hidden = {n: hidden[n] for n in names}
    while max_chars and sum(len(line) + 1 for line in _flat(names, groups, hidden)) > max_chars:
        victim = next((n for n in reversed(names) if groups[n]), None)
        if victim is None:
            break
        groups[victim].pop()
        hidden[victim] += 1
    return groups, hidden


def show(g: Graph, gs: dict, rows: list[dict], filters: tuple[str, ...] = (), max_chars: int = DEFAULT_MAX_CHARS, plan: str | None = None,
         migration: tuple[str | None, dict[str, str], bool] | None = None, routing: list[dict] | None = None, drain: str | None = None, notes: list[tuple[str, str | None]] | None = None) -> list[str]:
    """The output lines of `docs_state.py show` (module docstring)."""
    groups, hidden = view(g, gs, rows, filters, max_chars, plan, migration, routing, drain, notes)
    return _flat(list(groups), groups, hidden) or ["no open state"]


def message_reasons(rows: list[dict], session: str) -> list[str]:
    """The clean-point reason about the session's manager messages since opt-in: those with no ledger `msg` row, or why they could not be checked. No state store: nothing is recorded there, []."""
    if not state_on(DOCS):
        return []
    since = opted_in_at(rows)
    if since is None:
        return ["manager messages and hand-backs not checked: the ledger has no `optin` row"]
    try:
        keys = _transcripts.session_keys(session, since)
    except _transcripts.TranscriptError as e:
        return [f"manager messages not checked: {e}"]
    recorded = {r.get("key") for r in rows if r.get("t") == "msg"}
    missing = [k for k in dict.fromkeys(keys) if k not in recorded]
    return [f"unrecorded manager messages: {', '.join(missing)} (record with docs_state.py rec)"] if missing else []


def git_reasons(code: Path, gs: dict) -> list[str]:
    """The clean-point reason about the code root's git: an operation in progress, or a git that does not answer there (`git_state` then finds no marker). No `.git`: nothing to check."""
    if gs["in_progress"]:
        return [f"git operation in progress in the code root: {', '.join(gs['in_progress'])}"]
    if (code / ".git").exists() and not git(code, "rev-parse", "--git-dir"):
        return ["git operation in progress not checked: git failed in the code root"]
    return []


def clean_reasons(g: Graph, rows: list[dict], routing: list[dict], session: str) -> list[str]:
    """Why the dispatches of `session` (the calling PM's id) are not at a clean point: its open route attempts whose worker has ended (dispatch id with a ledger report row, any status) and its post-opt-in implementer hand-backs without a commit row that no `resolve` row clears, skipping either while a later-started dispatch of the same task name is still running (`running_dispatches`). [] = clean.
    Rows of other sessions and rows without a session never block."""
    reasons = []
    running = running_dispatches(rows)  # no report row (any status): the worker still runs, its attempt does not block
    ended = {r.get("id"): r for r in rows if r.get("t") == "dispatch" and r.get("id") is not None and r.get("id") not in running}
    latest_running: dict[str, float] = {}
    for r in running.values():
        task, started = r.get("task"), _epoch(r.get("ts"))
        if isinstance(task, str) and task.strip() and started is not None and started > latest_running.get(task, float("-inf")):
            latest_running[task] = started

    def continued(task: object, started: float | None) -> bool:
        return isinstance(task, str) and bool(task.strip()) and started is not None and latest_running.get(task, float("-inf")) > started

    mine = [a for a in routing if (d := a.get("dispatch") or {}).get("session") == session and (row := ended.get(d.get("id"))) is not None and not continued(a.get("task"), _epoch(row.get("ts")))]
    if mine:
        reasons.append(f"open routing attempts: {len(mine)} (route.mjs audit)")
    committed = {lookup(g, node) or node for node in commit_pairs(rows)}
    optin = _epoch(opted_in_at(rows))
    reports = hand_backs(rows)
    resolved = resolved_dispatches(rows)
    for dispatch in rows:
        if dispatch.get("session") != session or dispatch.get("t") != "dispatch" or dispatch.get("id") not in reports or (dispatch.get("role") or "implementer") != "implementer" or dispatch.get("id") in resolved:
            continue
        when = _epoch(dispatch.get("ts"))
        if optin is None or when is None or when < optin or continued(dispatch.get("task"), when):
            continue
        nodes = dispatch_nodes(dispatch)
        if not nodes:
            reasons.append(f"implementer hand-back {dispatch.get('id')} has no Nodes item or commit row")
            continue
        node = lookup(g, nodes[0]) or nodes[0]
        if node not in committed:
            reasons.append(f"implementer hand-back {dispatch.get('id')} has no commit row for {node}")
    return reasons


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest="command", required=True)
    sub.add_parser("rec", help="MUTATES: record the turn's requests / item state / away markers / commits / closed dispatches: JSON on stdin; removes a finished `migration:` line (module description)")
    ini = sub.add_parser("init", help="MUTATES: start project state here (docs/.agent + its repo, info/exclude line, opt-in marker and its optin ledger row); only after the manager's yes")
    ini.add_argument("--gate", action="store_true", help="also install the pre-commit gate (git_hooks.mjs --init); only on the manager's yes to it; refused with --layout off")
    ini.add_argument("--layout", choices=["off"], help="off = dispatch-only: request ledger, item state, Stop gate; no docs corpus, drift or hidden notes")
    ctx = sub.add_parser("context", help="read-only: judge --work ID (must be an id'd section or request) and context ids (`doc#Section`, `req:<n>`, `path#Symbol`) by kind, one `<id>: <why>` line per problem (`work <id>: <why>` for --work; did-you-mean candidates); no line = all resolve; the dispatch hook runs it on a brief's Nodes ids")
    ctx.add_argument("--work", metavar="ID", help="first Nodes item: must resolve to an id'd section or request")
    ctx.add_argument("ids", nargs="*", metavar="ID")
    sh = sub.add_parser("show", help="read-only: the project state derived from graph, git and ledger (module description)")
    sh.add_argument("--filter", action="append", choices=GROUPS, default=[], metavar="GROUP", help=f"only this group, uncapped; repeatable; one of {', '.join(GROUPS)}")
    sh.add_argument("--plan", metavar="DOC", help="only the items of this doc")
    sh.add_argument("--max-chars", type=int, default=DEFAULT_MAX_CHARS, help="output bound, tail cut into `(+N: ...)` lines; 0 = none")
    sh.add_argument("--json", action="store_true", help="{groups, hidden} instead of lines")
    sh.add_argument("--clean", action="store_true", help="with --session: print `clean` and exit 0, or the reasons (a check that could not be made included) and exit 1 (compaction precondition)")
    sh.add_argument("--session", metavar="ID", help="with --clean, required: the calling PM session's full id (the SessionStart injection names it); its manager messages, open routing attempts and hand-backs are checked")
    args = parser.parse_args()
    try:
        if args.command == "show":
            if args.clean and not args.session:
                raise RecError("--clean needs --session <this PM session's full id> (the SessionStart injection names it)")
            code = code_root(ROOT, None)
            g, gs, rows = load_state(code)
            if args.clean:
                reasons = [*git_reasons(code, gs), *clean_reasons(g, rows, routing_state(), args.session), *message_reasons(rows, args.session)]
                print("\n".join(reasons) or "clean")
                return 1 if reasons else 0
            plan = None
            if args.plan:
                plan = lookup(g, args.plan)
                if plan is None or g.nodes[plan]["type"] != "doc":
                    raise RecError(f"--plan {args.plan!r}: not a doc of the graph")
            migration = migration_state((g, gs, rows)) if plan is None else None
            drain = drain_line(g, code, migration) if plan is None else None
            routing = routing_state() if plan is None else None
            notes = note_state() if plan is None else None
            if args.json:
                groups, hidden = view(g, gs, rows, tuple(args.filter), args.max_chars, plan, migration, routing, drain, notes)
                print(json.dumps({"groups": groups, "hidden": hidden, "git_runner": gs["runner"]["name"]}, ensure_ascii=False, indent=1))
            else:
                print("\n".join(show(g, gs, rows, tuple(args.filter), args.max_chars, plan, migration, routing, drain, notes)))
            return 0
        if args.command == "init":
            print("\n".join(init(args.gate, args.layout == "off")))
            return 0
        if args.command == "context":
            g, code = build(states=False), code_root(ROOT, None)
            out: list[str] = []
            if args.work:
                node = lookup(g, args.work)
                if node is None or g.nodes[node]["type"] not in ("section", "request"):
                    near = _section_near(g, args.work) if "#" in args.work else ""
                    out.append(f"work {args.work}: names no id'd section or request{near}")
            symbols = Symbols(code) if args.ids else None
            out += [f"{name}: {why}" for name in args.ids if (why := _context_problem(g, name, code, symbols))]
            if out:
                print("\n".join(out))
            return 0
        try:
            payload = json.loads(sys.stdin.buffer.read().decode("utf-8"))  # bytes: piped stdin takes the locale encoding (the ANSI code page on Windows)
        except ValueError as e:
            raise RecError(f"stdin is not JSON: {e}")
        print("\n".join(record(payload) + finish_migration()))
        if own_session() is None:
            print(SEAT_UNKNOWN, file=sys.stderr)  # one line: the rows above keep the legacy 8-char stamp
        return 0
    except RecError as e:
        print(f"refused: {e}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
