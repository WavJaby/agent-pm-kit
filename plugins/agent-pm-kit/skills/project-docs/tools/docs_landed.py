#!/usr/bin/env python
# /// script
# requires-python = ">=3.11"
# ///
"""List code-repo commits since a date that may have landed one doc item.

For the migration step that turns old notes into items: a note's state can be stale against the code (work merged after the note's last line),
and a landing made outside the PM leaves no ledger row, so `docs_state.py show` cannot see it. This lists candidates; the agent judges each one
and records a real landing (`docs_state.py rec` `commits`) or a corrected `State:` line. Nothing is matched by meaning, only by names.

ITEM = `<doc>#<id>`, doc docs-relative (`.agent/plan/x.md`) or bare (`plan/x.md`, read under `.agent/`). Names taken from its section (heading to the
next heading of the same or a higher level): the id itself (word-bounded), every backticked span without spaces (identifiers, paths, branch
names; 4+ chars), and every word of the section that is a branch of the code root. A commit of any ref since SINCE is a candidate when its subject or
body contains a name (a merge's "Merge branch 'x'" included), or, off HEAD only, the ref it was reached by (`git log --all --source`) does: on HEAD
that ref is any branch sharing the history, so it would name every older commit. Output, oldest first: `<sha7> <date> <ref> <subject>  <- <names>`,
`ref` = HEAD when the commit is on the checked-out branch.

Reads: the item's doc, the code root (`--code-root`, else docs/.agent/.code-root, else the project) and its git log
Default: read-only
"""
from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from _project import HEADING_DECOR, HEADING_HASHES, PRIVATE, SECTION_ID_BODY, SECTION_ID_END, code_root, git, read_doc, repo_root  # noqa: E402

MIN_NAME = 4  # shorter backticked spans (`ok`, `-n`, `x`) match nearly every commit: noise, not a name
HEADING = re.compile(rf"^({HEADING_HASHES}){HEADING_DECOR}({SECTION_ID_BODY}){SECTION_ID_END}")
ANY_HEADING = re.compile(r"^(#{1,6})\s")
SPAN = re.compile(r"`([^`\s]+)`")
WORD = re.compile(r"[\w./-]+")


def section(text: str, sid: str) -> str | None:
    """The section whose heading carries `sid`, heading line included, up to the next heading of the same or a higher level; fenced blocks are kept."""
    lines = text.split("\n")
    for i, line in enumerate(lines):
        m = HEADING.match(line)
        if m and m.group(2) == sid:
            level, out = len(m.group(1)), [line]
            for nxt in lines[i + 1:]:
                h = ANY_HEADING.match(nxt)
                if h and len(h.group(1)) <= level:
                    break
                out.append(nxt)
            return "\n".join(out)
    return None


def names(sec: str, sid: str, branches: set[str]) -> list[str]:
    """The id, backticked spans of MIN_NAME+ chars, and section words that are branches of the code root; once each, in first-seen order."""
    out = {sid: None}
    for span in SPAN.findall(sec):
        if len(span) >= MIN_NAME:
            out[span] = None
    for word in WORD.findall(sec):
        if word.strip("./-") in branches:
            out[word.strip("./-")] = None
    return list(out)


def candidates(code: Path, terms: list[str], since: str) -> list[str]:
    """One line per commit of any ref since `since` whose subject/body or source ref contains a term; oldest first."""
    log = git(code, "log", "--all", "--source", f"--since={since}", "--date=short", "--reverse", "--format=%x1e%H%x1f%S%x1f%ad%x1f%s%x1f%b")
    if log is None:
        raise SystemExit(f"git log failed in the code root {code}: not a work tree?")
    head = set((git(code, "rev-list", f"--since={since}", "HEAD") or "").split())
    pats = [(t, re.compile(rf"(?<![A-Za-z0-9_]){re.escape(t)}(?![A-Za-z0-9_])")) for t in terms]
    out = []
    for rec in log.split("\x1e")[1:]:
        sha, ref, date, subject, body = (rec.split("\x1f") + [""] * 5)[:5]
        text = f"{subject}\n{body}"
        on_head = sha in head
        hit = [t for t, p in pats if p.search(text) or (not on_head and p.search(ref))]
        if hit:
            where = "HEAD" if on_head else ref.removeprefix("refs/heads/").removeprefix("refs/remotes/")
            out.append(f"{sha[:7]} {date} {where} {subject}  <- {', '.join(hit)}")
    return out


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("item", metavar="DOC#ID", help="the item: docs-relative doc (or bare, read under .agent/) + section id")
    parser.add_argument("--since", required=True, metavar="DATE", help="the source note's date (YYYY-MM-DD or anything git --since takes)")
    parser.add_argument("--code-root", metavar="DIR", help="the code checkout (default: docs/.agent/.code-root, else the project)")
    args = parser.parse_args()
    doc, _, sid = args.item.partition("#")
    if not sid:
        parser.error(f"{args.item!r}: expected DOC#ID")
    root = repo_root()
    docs = root / "docs"
    path = docs / doc if (docs / doc).is_file() else docs / PRIVATE / doc
    if not path.is_file():
        raise SystemExit(f"{doc}: no such doc under docs/ or docs/{PRIVATE}/")
    sec = section(read_doc(path)[0], sid)
    if sec is None:
        raise SystemExit(f"{doc}: no heading with id {sid}")
    code = code_root(root, args.code_root)
    refs = git(code, "for-each-ref", "--format=%(refname:short)", "refs/heads", "refs/remotes") or ""
    branches = {r.split("/", 1)[1] if r.startswith("origin/") else r for r in refs.split()}
    terms = names(sec, sid, branches)
    print(f"names: {', '.join(terms)}")
    lines = candidates(code, terms, args.since)
    print("\n".join(lines) if lines else f"no commit since {args.since} names any of them")
    return 0


if __name__ == "__main__":
    sys.exit(main())
