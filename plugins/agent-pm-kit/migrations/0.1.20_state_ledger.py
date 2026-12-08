# SPDX-License-Identifier: MIT
"""0.1.20: item state and `! AWAY` markers move from doc lines into ledger rows; the ledger is their one home, a doc holds content only.

Every live doc of the corpus (docs/, minus archive/, own-docs roots, fetched paper sources): the first `State: <value>` line of an id'd section -> a `state` row {node, value as written, ts};
`! AWAY <date>: <text>` -> an `away` row {node, date, text, ts} (node = innermost id'd section, else the doc). Node ids are graph ids (docs-relative, `.agent/plan/x.md#S1`).
A row's ts = committer time of the line in the repo holding the doc (git blame; uncommitted or unknown -> now): `docs_state` judges "state rewritten after the landing" by it, as it judged the line before.
The lines leave the docs: a `State:` line is deleted (with a blank line it leaves doubled), the marker text is cut from its line (the line deleted when nothing else stays). A `State:` line outside an
id'd section or a second one in a section had no item: deleted, listed by plan. Values are carried as written; one outside the grammar shows as a `docs_state.py show` anomaly.
pending: the corpus is opted in (docs/.agent/.project-docs) and a live doc holds either line (fences skipped). plan: one line per row and per dropped line.
apply: under the ledger lock, rows appended in one write, then each doc replaced (line endings kept); verify (nothing pending, every row present); any failure -> ledger and docs restored, raise. A rerun is a no-op.
"""
import json
import os
import re
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path

VERSION = "0.1.20"
SCOPE = "project"
SUMMARY = "Item state (`State:` lines) and `! AWAY` markers move into ledger `state` / `away` rows; the doc lines are removed."
WHILE_PENDING = "docs_state.py show lists no held / ask / manager / next / away item from the docs, and `rec state` writes rows the old lines then contradict."

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "skills" / "project-docs" / "tools"))
from _project import (AWAY_MARK, HEADING_DECOR, HEADING_HASHES, LEDGER, OPT_IN, PAPERS, SECTION_ID_BODY, SECTION_ID_END, STATE_LINE, is_archived, is_own,  # noqa: E402
                      ledger_lock, own_roots, read_doc, write_doc)

SECTION = re.compile(rf"^({HEADING_HASHES}){HEADING_DECOR}({SECTION_ID_BODY}){SECTION_ID_END}")  # docs_graph.SECTION: the one id'd-heading form
HEADING = re.compile(r"^(#{1,6})\s")
FENCE = re.compile(r"^ {0,3}(`{3,}|~{3,})")
PRUNE = {".venv", ".uv-cache", ".git"}  # docs_drift._walk's pruned dirs


def _docs(docs):
    """docs-relative ids of the live corpus docs (docs_drift._docs minus archive/)."""
    own = own_roots(docs)
    out = []
    for here, dirs, names in os.walk(docs):
        dirs[:] = [d for d in dirs if d not in PRUNE]
        for n in names:
            rel = Path(here, n).relative_to(docs).as_posix()
            parts = rel.split("/")
            source = rel.startswith(PAPERS + "/") and len(parts) > len(PAPERS.split("/")) + 2 and parts[len(PAPERS.split("/")) + 1] == "source"
            if n.endswith(".md") and not is_archived(rel) and not is_own(rel, own) and not source:
                out.append(rel)
    return sorted(out)


def _scan(lines):
    """-> [(line no, kind state | away | stray, section id | None, match)] outside fences; stray = a `State:` line with no item (outside a section or a second one)."""
    heads, fenced, marks = [], False, []
    for no, line in enumerate(lines, 1):
        if FENCE.match(line):
            fenced = not fenced
            continue
        if fenced:
            continue
        if h := HEADING.match(line):
            m = SECTION.match(line)
            heads.append((no, len(h.group(1)), m.group(2) if m else None))
            continue
        s, a = STATE_LINE.match(line), AWAY_MARK.search(line)
        if s or a:
            marks.append((no, s, a))
    secs = []
    for i, (no, level, sid) in enumerate(heads):
        if sid is not None:
            secs.append((sid, no, next((n - 1 for n, lv, _ in heads[i + 1:] if lv <= level), len(lines))))
    out, seen = [], set()
    for no, s, a in marks:
        around = [sec for sec in secs if sec[1] < no <= sec[2]]
        sid = max(around, key=lambda sec: sec[1])[0] if around else None
        if a:
            out.append((no, "away", sid, a))
        elif sid is None or sid in seen:
            out.append((no, "stray", sid, s))
        else:
            seen.add(sid)
            out.append((no, "state", sid, s))
    return out


def _found(docs):
    """{doc: (text, newline, marks)} of every live doc holding a mark."""
    out = {}
    for rel in _docs(docs):
        text, nl = read_doc(docs / rel)
        marks = _scan(text.split("\n"))
        if marks:
            out[rel] = (text, nl, marks)
    return out


def _iso(epoch):
    return datetime.fromtimestamp(epoch, timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")  # docs_state._now_iso's shape


def _written(path, no, now):
    """ISO time line `no` of `path` was last committed (git blame in the repo holding it); uncommitted or unknown -> now."""
    r = subprocess.run(["git", "-C", str(path.parent), "blame", "--porcelain", "-L", f"{no},{no}", "--", path.name], capture_output=True, text=True, encoding="utf-8")
    m = re.search(r"^committer-time (\d+)$", r.stdout, re.M) if r.returncode == 0 and not re.match(r"0{40} ", r.stdout) else None
    return _iso(int(m.group(1))) if m else now


def _rows(docs, found, now):
    rows = []
    for rel, (_text, _nl, marks) in found.items():
        for no, kind, sid, m in marks:
            node = f"{rel}#{sid}" if sid else rel
            if kind == "state":
                rows.append({"t": "state", "node": node, "value": m.group(1), "ts": _written(docs / rel, no, now), "session": None})
            elif kind == "away":
                rows.append({"t": "away", "node": node, "date": m.group(1), "text": m.group(2), "ts": _written(docs / rel, no, now), "session": None})
    return rows


def _strip(text, marks):
    """The doc text with every mark removed (module docstring)."""
    lines = text.split("\n")
    drop = set()
    for no, kind, _sid, m in marks:
        i = no - 1
        if kind == "away":
            rest = lines[i][: m.start()].rstrip()
            if rest.strip(" -*>"):
                lines[i] = rest
                continue
        drop.add(i)
    for i in sorted(drop, reverse=True):
        del lines[i]
        if 0 < i < len(lines) and not lines[i].strip() and not lines[i - 1].strip():
            del lines[i]  # the blank line the mark sat between
        elif i == 0 and lines and not lines[0].strip():
            del lines[0]
    return "\n".join(lines)


def pending(root):
    docs = Path(root) / "docs"
    return (docs / OPT_IN).is_file() and bool(_found(docs))


def plan(root):
    docs = Path(root) / "docs"
    if not (docs / OPT_IN).is_file():
        return []
    out = []
    for rel, (_text, _nl, marks) in _found(docs).items():
        for no, kind, sid, m in marks:
            node = f"{rel}#{sid}" if sid else rel
            if kind == "state":
                out.append(f"{rel}:{no}: state row {node} = {m.group(1)}")
            elif kind == "away":
                out.append(f"{rel}:{no}: away row {node} {m.group(1)}")
            else:
                out.append(f"{rel}:{no}: `State:` " + ("outside an id'd section" if sid is None else f"second in section {sid}") + ": no item, line deleted")
    return out


def apply(root):
    docs = Path(root) / "docs"
    if not pending(root):
        return
    ledger = docs / LEDGER
    with ledger_lock(docs):
        found = _found(docs)
        rows = _rows(docs, found, _iso(datetime.now(timezone.utc).timestamp()))
        before = ledger.read_bytes() if ledger.is_file() else None
        saved = {rel: (docs / rel).read_bytes() for rel in found}
        try:
            if rows:
                with open(ledger, "ab") as f:
                    f.write("".join(f"{json.dumps(r, ensure_ascii=False)}\n" for r in rows).encode("utf-8"))
            for rel, (text, nl, marks) in found.items():
                write_doc(docs / rel, _strip(text, marks), nl)
            left = _found(docs)
            if left:
                raise RuntimeError(f"verify: marks left in {', '.join(left)}")
            written = ledger.read_text(encoding="utf-8").splitlines()[-len(rows):] if rows else []
            if [json.loads(x) for x in written] != rows:
                raise RuntimeError("verify: the ledger does not end with the migrated rows")
        except BaseException:
            for rel, b in saved.items():
                (docs / rel).write_bytes(b)
            if before is None:
                ledger.unlink(missing_ok=True)
            else:
                ledger.write_bytes(before)
            raise
