#!/usr/bin/env python
# /// script
# requires-python = ">=3.11"
# ///
"""List code-repo commits since a date that may have landed one doc item, ranked.

For the migration step that turns old notes into items: a note's state can be stale against the code (work merged after the note's last line),
and a landing made outside the PM leaves no ledger row, so `docs_state.py show` cannot see it. This lists candidates; the agent judges each one
and records a real landing (`docs_state.py rec` `commits`) or a corrected `State:` line. Nothing is matched by meaning, only by names and words.
Recall is not promised: a rebased landing whose branch is gone and whose message names nothing of the section stays invisible.

ITEM = `<doc>#<id>`, doc docs-relative (`.agent/plan/x.md`) or bare (`plan/x.md`, read under `.agent/`). Taken from its section (heading to the
next heading of the same or a higher level):
- names: the id itself, every backticked span without spaces (identifiers, paths, branch names; 4+ chars), every word of the section that is a
  branch of the repo; matched case-sensitively, bounded by non-identifier characters.
- feature words: every other word of the section (letters first, 4+ chars), matched case-insensitively as whole words.
A commit of any ref since SINCE is a candidate when its subject or body contains one (a merge's "Merge branch 'x'" included), or, off HEAD only,
the ref it was reached by (`git log --all --source`) does: on HEAD that ref is any branch sharing the history, so it would name every older commit.

Discrimination, per repo, over the window's commits (N = commits of any ref since SINCE): a term that matches df of them carries log2(N/df) bits.
A term matching more than half the window (and more than one commit) carries under one bit -- it cannot single out a commit, it only says the
window is about this repo -- so it is dropped, as is the repo's default branch name (in prose it names every commit). A candidate's score is the
sum of its terms' bits; output is highest score first, then oldest first.

Repos searched: the code root (`--code-root`, else docs/.agent/.code-root, else the project), plus every `.external-roots` entry outside docs/
that is a git work tree (another repo the docs cite, e.g. a second code repo), each once. Output per candidate:
`<score> <sha7> <date> <ref> <subject>  <- <names>  ~ <words>`, `ref` = HEAD when the commit is on the checked-out branch, prefixed `<repo>:` when
more than one repo is searched.

Reads: the item's doc, the code root and external roots and their git logs
Default: read-only
"""
from __future__ import annotations

import argparse
import math
import re
import sys
from dataclasses import dataclass
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from _project import (HEADING_DECOR, HEADING_HASHES, PRIVATE, SECTION_ID_BODY, SECTION_ID_END, code_root, external_root_entries, git, read_doc,  # noqa: E402
                      repo_root, to_host)

MIN_NAME = 4  # shorter backticked spans and words (`ok`, `-n`, `x`, "fix", "the") match nearly every commit: noise, not a name
HEADING = re.compile(rf"^({HEADING_HASHES}){HEADING_DECOR}({SECTION_ID_BODY}){SECTION_ID_END}")
ANY_HEADING = re.compile(r"^(#{1,6})\s")
SPAN = re.compile(r"`([^`\s]+)`")
WORD = re.compile(r"[\w./-]+")
FEATURE = re.compile(r"[A-Za-z][A-Za-z0-9_]*")
TOKEN = re.compile(r"[A-Za-z0-9_]+")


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
    """The id, backticked spans of MIN_NAME+ chars, and section words that are branches of the repo; once each, in first-seen order."""
    out = {sid: None}
    for span in SPAN.findall(sec):
        if len(span) >= MIN_NAME:
            out[span] = None
    for word in WORD.findall(sec):
        if word.strip("./-") in branches:
            out[word.strip("./-")] = None
    return list(out)


def feature_words(sec: str, taken: list[str]) -> list[str]:
    """Lowercased section words of MIN_NAME+ chars not already a name (nor a part of one); once each, first-seen order."""
    inside = {t.lower() for name in taken for t in TOKEN.findall(name)}
    out: dict[str, None] = {}
    for word in FEATURE.findall(SPAN.sub(" ", sec)):
        low = word.lower()
        if len(low) >= MIN_NAME and low not in inside:
            out[low] = None
    return list(out)


@dataclass
class Commit:
    sha: str
    ref: str
    date: str
    subject: str
    text: str  # subject + body, plus the source ref off HEAD (see the module docstring)
    tokens: set[str]


def window(code: Path, since: str) -> list[Commit]:
    """Commits of any ref since `since`, oldest first."""
    log = git(code, "log", "--all", "--source", f"--since={since}", "--date=short", "--reverse", "--format=%x1e%H%x1f%S%x1f%ad%x1f%s%x1f%b")
    if log is None:
        raise SystemExit(f"git log failed in {code}: not a work tree?")
    head = set((git(code, "rev-list", f"--since={since}", "HEAD") or "").split())
    out = []
    for rec in log.split("\x1e")[1:]:
        sha, ref, date, subject, body = (rec.split("\x1f") + [""] * 5)[:5]
        on_head = sha in head
        ref = "HEAD" if on_head else ref.removeprefix("refs/heads/").removeprefix("refs/remotes/")
        text = f"{subject}\n{body}" + ("" if on_head else f"\n{ref}")
        out.append(Commit(sha, ref, date, subject, text, {t.lower() for t in TOKEN.findall(text)}))
    return out


def rank(commits: list[Commit], terms: list[str], words: list[str], default: str | None) -> tuple[list[tuple[float, Commit, list[str], list[str]]], list[str]]:
    """-> ([(score, commit, names hit, words hit)] highest score first then oldest, dropped terms). Bits and the drop rule: module docstring."""
    pats = {t: re.compile(rf"(?<![A-Za-z0-9_]){re.escape(t)}(?![A-Za-z0-9_])") for t in terms}
    hits = {c.sha: ([t for t, p in pats.items() if p.search(c.text)], [w for w in words if w in c.tokens]) for c in commits}
    n = len(commits)
    df: dict[str, int] = {}
    for named, worded in hits.values():
        for t in (*named, *worded):
            df[t] = df.get(t, 0) + 1
    dropped = [t for t in (*terms, *words) if t == default or (df.get(t, 0) > 1 and df.get(t, 0) * 2 > n)]
    out = []
    for c in commits:
        named, worded = ([t for t in group if t not in dropped] for group in hits[c.sha])
        if named or worded:
            out.append((sum(math.log2(n / df[t]) for t in (*named, *worded)), c, named, worded))
    order = {c.sha: i for i, c in enumerate(commits)}
    out.sort(key=lambda r: (-r[0], order[r[1].sha]))
    return out, dropped


def repos(root: Path, flag: str | None) -> list[Path]:
    """The code root, then each external root outside docs/ that is a git work tree; one per work tree (by its top level)."""
    docs = (root / "docs").resolve()
    seen: dict[str, Path] = {}
    for cand in (code_root(root, flag), *(root / e for e in external_root_entries(root / "docs"))):
        try:
            real = cand.resolve()
        except OSError:
            continue
        if real == docs or docs in real.parents or not real.is_dir():
            continue
        top = git(real, "rev-parse", "--show-toplevel")
        key = to_host(real, top.strip()) if top else None  # a WSL runner prints POSIX: back onto the root's share, comparable with host-run answers
        if key and key not in seen:
            seen[key] = real
    return list(seen.values())


def default_branch_name(code: Path) -> str | None:
    from docs_graph import default_branch  # heavy module (graph build): only its one helper is used
    ref = default_branch(code)
    return ref.split("/", 1)[1] if ref and ref.startswith("origin/") else ref


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("item", metavar="DOC#ID", help="the item: docs-relative doc (or bare, read under .agent/) + section id")
    parser.add_argument("--since", required=True, metavar="DATE", help="the source note's date (YYYY-MM-DD or anything git --since takes)")
    parser.add_argument("--code-root", metavar="DIR", help="the code checkout (default: docs/.agent/.code-root, else the project); external roots are added")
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
    found = repos(root, args.code_root)
    if not found:
        raise SystemExit(f"no git work tree at the code root {code_root(root, args.code_root)}")
    total = 0
    for code in found:
        refs = git(code, "for-each-ref", "--format=%(refname:short)", "refs/heads", "refs/remotes") or ""
        branches = {r.split("/", 1)[1] if r.startswith("origin/") else r for r in refs.split()}
        terms = names(sec, sid, branches)
        words = feature_words(sec, terms)
        commits = window(code, args.since)
        ranked, dropped = rank(commits, terms, words, default_branch_name(code))
        label = f"{code.name}:" if len(found) > 1 else ""
        print(f"{code.as_posix()}: {len(commits)} commit(s) since {args.since}; names: {', '.join(terms)}; "
              f"{len(words)} feature word(s)" + (f"; dropped (match most of the window or the default branch): {', '.join(dropped)}" if dropped else ""))
        for score, c, named, worded in ranked:
            print(f"{score:.1f} {c.sha[:7]} {c.date} {label}{c.ref} {c.subject}  <- {', '.join(named) or '-'}" + (f"  ~ {', '.join(worded)}" if worded else ""))
        total += len(ranked)
    if not total:
        print(f"no commit since {args.since} names any of them")
    return 0


if __name__ == "__main__":
    sys.exit(main())
