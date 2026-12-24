#!/usr/bin/env python
# /// script
# requires-python = ">=3.11"
# ///
"""Move a document, data file or directory and rewrite every reference. Dry-run by default.

Move and rewrite are one operation: a hand move left `docs/model-workers-inventory.md` named with authority by documents nobody updated.

One rule for every reference, any suffix, inbound or outbound: resolve the token before the move (the way docs_drift does: relative to the citing file, then docs-relative, then root-relative); it must name an existing file or directory. Map that target and the citing file through the moves; if the token as written still resolves to the mapped target from the citing file's new place, it stays, else it is rewritten in the form it was written in (relative stays relative, docs-relative stays docs-relative, `docs/...` stays root-relative).
=> a whole tree moved together keeps every link inside it unchanged; a moved file's links out of the tree follow its new depth; a token naming nothing that exists (another repo's path, a skill's own `references/`) is never touched.

Tokens: a link target `[text](path)`, or a whole backticked span `` `path/with/slash` `` (optional `#anchor` / `:line` tail), or -- anywhere in the text, backticked or bare -- an absolute path under this project's root (`E:/Proj/docs/plan/x.md`, its backslash form, its JSON-escaped double-backslash form; drive case-insensitive on Windows): its part below the root is mapped like a root-relative token (it must exist before the move) and respelled with the root prefix and separators as written. A path into another project or through another spelling of the root (`/mnt/e/...`, `/e/...`, a symlinked or 8.3 form) is never touched. A backticked single segment (`plan`, `data/`, `doc.md`) is a word, not a citation -- rewritten only when the move renames its target's basename, since a bare basename otherwise still resolves by name. A doc under `docs/.agent/archive/` is a verbatim copy: only tokens whose target moves are rewritten there.

Rewritten: .md / .json under docs/ and the project instruction files (root CLAUDE.md / AGENTS.md, .agents/AGENTS.md, .agents/rules/*.md; generated .claude/CLAUDE.md excluded) (`rewritable`). A match anywhere else scanned (scripts/, .agents/skills/, code, .txt, the project's own docs) is listed for a hand check, never rewritten. Exception: when a doc moves into archive/, instruction files are listed, not rewritten -- a project rule naming the retired doc would otherwise name history as current (the manager decides its new text; drift `dangling` keeps it visible).
Every README with index markers on the parent chains of the old and the new paths is regenerated after the move (`docs_readme.refresh`); none is created (archive/ is exempt from `uncovered` and `orphan`).
Own docs (`_project.own_roots`, declared in docs/.agent/.external-roots) are read-only: a pair moving into or out of one is refused. Line endings are kept per file.

Pairs: `OLD:NEW` in one argument, or `OLD NEW` as two (Git Bash rewrites a colon pair of paths into a `;` list).

`--archive DOC...` retires instead: each target is the doc's mirrored path under docs/.agent/archive/ (`.agent/plan/x/a.md` -> `.agent/archive/plan/x/a.md`), a directory moving whole; kind and status stay, the path is the retirement. Refused: a doc outside docs/.agent/, one already archived, a target that exists.

`--copied-from SRC DOC...` moves nothing: text copied out of SRC into each DOC (HANDOFF rows homed in report/, a plan) has its tokens respelled from SRC's directory to DOC's by the same rule (`rebase`); tokens written for DOC stay.

The ledger (docs/.agent/.ledger.jsonl) is a citation store too: its `node` / `at` / `nodes` fields naming a moved doc or `doc#id` anchor (docs-relative, bare or `docs/` form) are rewritten in place under the ledger lock (`_project.rewrite_ledger_nodes`, shared with docs_split), so one move updates every citation. The rows' content is unchanged; the docs/.agent repo keeps the old text. From a linked worktree a move that would rewrite it is refused: the ledger is the main checkout's.
In a sparse corpus worktree (a worktree set's docs/.agent leaves paper sources out) the sources under each OLD are checked out first, dry run included (`_project.materialize`).
Area ownership lines of docs/.agent/.project-docs (`<docs-relative prefix> <owner>`) at or under a moved path follow it too (`area_rewrite`), in the form written.

--write is all or nothing: each pair is one rename (never a copy), and a failure on any pair (a Windows sharing violation: a shell or editor whose cwd is inside the source) undoes the renames and rewrites already done, then exits naming the path.

A rename is riskier than a move: `PLAN.md`, `README.md` and `EVIDENCE.md` each name six or more files in a corpus, so a bare mention cannot be attributed and the move refuses unless --allow-basename-change.

Default: dry-run
"""

from __future__ import annotations

import argparse
import functools
import os
import posixpath
import re
import sys
from pathlib import Path

from _project import AGENTS_SKILLS, ARCHIVE, EXTERNAL_ROOTS, LEDGER, OPT_IN, PRIVATE, instruction_files, is_archived, is_instruction_file, is_own, ledger_path, materialize, own_roots, read_doc, repo_root, rewrite_ledger_nodes, write_doc
import _paths  # noqa: E402  _project put its directory on sys.path; the one atomic replace (retries a transient Windows hold)

# Everything that can name a document is scanned: a script naming an evidence file is a reference too, listed for a hand check (`rewritable`).
SCAN = ("docs", "scripts", AGENTS_SKILLS)
SUFFIXES = {".md", ".py", ".json", ".txt"}
LINK = re.compile(r"(\]\()([^)\s]+)(\))")
SPAN = re.compile(r"(`)([^`\n]+)(`)")
PATH_TOKEN = re.compile(r"([A-Za-z0-9_./-]+)((?:#|:)[^`\s]*)?")
EXTERNAL = re.compile(r"[a-z][a-z0-9+.-]*:|#|/|<")  # URL, in-page anchor, absolute path, placeholder


def _files(root: Path) -> list[Path]:
    out: list[Path] = instruction_files(root)
    for entry in SCAN:
        target = root / entry
        if target.is_file():
            out.append(target)
        elif target.is_dir():
            out += [p for p in target.rglob("*")
                    if p.is_file() and not {".uv-cache", ".git"} & set(p.parts) and p.suffix in SUFFIXES]
    return sorted(out)


def _read(path: Path) -> tuple[str, str] | None:
    """read_doc, or None for a file that is not UTF-8 text."""
    try:
        return read_doc(path)
    except (OSError, UnicodeDecodeError):
        return None


def rewritable(rel: str) -> bool:
    """Repo-relative file a mover may rewrite: a .md / .json under docs/, or an editable project instruction file (root CLAUDE.md / AGENTS.md, .agents/AGENTS.md, .agents/rules/*.md).
    Everything else that matches (scripts, .agents/skills/, code, .txt anywhere) is listed, never rewritten: a script that names an old path on purpose (an importer of the old layout) was silently repointed once, and code cannot be told apart from prose about the corpus."""
    return is_instruction_file(rel) or (rel.startswith("docs/") and posixpath.splitext(rel)[1] in {".md", ".json"})


@functools.lru_cache(maxsize=8)
def _absolute_pattern(root: str) -> re.Pattern:
    """(root as written)(tail below it) for `root` (posix spelling): separators of either kind and any count (JSON escapes `\\\\`), the drive case-insensitive on Windows.
    The tail is names joined by separators and never ends in a dot (a sentence period stays outside); a longer directory name (`ATL2`) is no match."""
    parts = r"[\\/]+".join(re.escape(p) for p in root.rstrip("/").split("/"))
    return re.compile(rf"(?<![\w.\\/-])({parts})((?:[\\/]+[A-Za-z0-9_.-]*[A-Za-z0-9_-])+)", re.I if os.name == "nt" else 0)


def _rewrite_absolute(text: str, moves: "_Moves") -> tuple[str, int]:
    """Absolute paths under moves.root in `text` -> (text with each moved target respelled, count). `_retarget`'s rule for the root form: the target
    must exist before the move, `moves.after` says where it goes; the root prefix and the first separator run are kept as written."""
    if not moves.root.is_absolute():
        return text, 0
    hits = 0

    def sub(m: re.Match) -> str:
        nonlocal hits
        names = [n for n in re.split(r"[\\/]+", m.group(2)) if n]
        if {".", ".."} & set(names):
            return m.group(0)
        target = "/".join(names)
        goal = moves.after(target)
        if goal == target or not moves.exists_before(target):
            return m.group(0)
        hits += 1
        sep = re.match(r"[\\/]+", m.group(2)).group()
        return m.group(1) + sep + sep.join(goal.split("/"))

    return _absolute_pattern(moves.root.as_posix()).sub(sub, text), hits


def _within(path: str, base: str) -> bool:
    return path == base or path.startswith(base + "/")


class _Moves:
    """Repo-relative posix (old, new) pairs; answers where a pre-move path goes and what exists after."""

    def __init__(self, root: Path, pairs: list[tuple[str, str]]):
        self.root = root
        self.pairs = [(posixpath.normpath(f"docs/{o}"), posixpath.normpath(f"docs/{n}")) for o, n in pairs]

    def after(self, path: str) -> str:
        for old, new in sorted(self.pairs, key=lambda p: -len(p[0])):
            if _within(path, old):
                return new + path[len(old):]
        return path

    def exists_before(self, path: str) -> bool:
        return (self.root / path).exists()

    def exists_after(self, path: str) -> bool:
        for old, new in sorted(self.pairs, key=lambda p: -len(p[1])):
            if _within(path, new):
                return (self.root / (old + path[len(new):])).exists()
        if any(_within(new, path) for _, new in self.pairs):
            return True  # a parent directory of a destination is created by the move
        if any(_within(path, old) for old, _ in self.pairs):
            return False
        return (self.root / path).exists()


def _resolve(citing_dir: str, name: str, exists) -> tuple[str, str] | None:
    """(form, repo-relative target) of the first candidate that exists; order as docs_drift._resolve. None = names nothing here."""
    for form, cand in (("rel", posixpath.join(citing_dir, name)), ("docs", posixpath.join("docs", name)), ("root", name)):
        cand = posixpath.normpath(cand)
        if cand != ".." and not cand.startswith("../") and exists(cand):
            return form, cand
    return None


def _retarget(name: str, old_dir: str, new_dir: str, moves: _Moves, *, archive: bool, word: bool, rebase: bool = False) -> str | None:
    """New spelling of path token `name` cited from old_dir (pre-move) / new_dir (post-move), or None to leave it. rebase: a token that resolves
    from new_dir at all stays (it was written there)."""
    hit = _resolve(old_dir, name.rstrip("/") or name, moves.exists_before)
    if not hit:
        return None
    form, target = hit
    goal = moves.after(target)
    if (archive or word) and goal == target:
        return None
    if word and posixpath.basename(goal) == posixpath.basename(target):
        return None
    now = _resolve(new_dir, name.rstrip("/") or name, moves.exists_after)
    if now and (rebase or now[1] == goal):
        return None
    if form == "rel":
        spelled = posixpath.relpath(goal, new_dir or ".")
        if name.startswith("./") and not spelled.startswith("../"):
            spelled = "./" + spelled
    elif form == "docs" and _within(goal, "docs"):
        spelled = posixpath.relpath(goal, "docs")
    else:
        spelled = goal
    return spelled + ("/" if name.endswith("/") and not spelled.endswith("/") else "")


def _rewrite(text: str, old_dir: str, new_dir: str, moves: _Moves, *, archive: bool, rebase: bool = False) -> tuple[str, int]:
    """Rewrite every link target and backticked path in `text`; dirs are repo-relative. -> (text, references rewritten)."""
    hits = 0

    def token(raw: str, link: bool) -> str | None:
        if link:
            if EXTERNAL.match(raw):
                return None
            path, _, anchor = raw.partition("#")
            tail = f"#{anchor}" if anchor else ""
        else:
            m = PATH_TOKEN.fullmatch(raw)
            if not m or raw.startswith("/"):
                return None
            path, tail = m.group(1), m.group(2) or ""
        if not path or path in {".", ".."}:
            return None
        new = _retarget(path, old_dir, new_dir, moves, archive=archive, word=not link and "/" not in path.rstrip("/"), rebase=rebase)
        return None if new is None else new + tail

    def sub(m: re.Match, link: bool) -> str:
        nonlocal hits
        new = token(m.group(2), link)
        if new is None or new == m.group(2):
            return m.group(0)
        hits += 1
        return f"{m.group(1)}{new}{m.group(3)}"

    text = LINK.sub(lambda m: sub(m, True), text)
    text = SPAN.sub(lambda m: sub(m, False), text)
    text, absolute = _rewrite_absolute(text, moves)
    return text, hits + absolute


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("moves", nargs="+", metavar="OLD:NEW",
                        help="docs-relative source and destination, e.g. vram-accounting.md:reference/vram-accounting.md, or OLD NEW as two arguments "
                             "(Git Bash rewrites a colon pair of paths); with --archive: DOC only")
    parser.add_argument("--archive", action="store_true",
                        help="each argument is a docs-relative doc or directory under .agent/, moved to its mirrored path under .agent/archive/")
    parser.add_argument("--allow-basename-change", action="store_true",
                        help="the basename changes and its bare mentions were read; none means this document")
    parser.add_argument("--copied-from", metavar="SRC",
                        help="nothing moves: each argument is a docs-relative doc holding text copied out of SRC (e.g. HANDOFF rows into report/R40.md); "
                             "its paths written relative to SRC are respelled for its own location")
    parser.add_argument("--write", action="store_true", help="apply; default prints the plan and changes nothing")
    args = parser.parse_args()
    root = repo_root()
    if args.copied_from:
        rebase(root, args.copied_from, args.moves, write=args.write)
        if not args.write:
            print("\nDry run. Nothing changed. Pass --write to apply.")
        return 0
    pairs = [archive_pair(a) for a in args.moves] if args.archive else move_pairs(args.moves)
    move(root, pairs, write=args.write, allow_basename_change=args.allow_basename_change)
    import docs_readme  # its DOCS is repo_root()'s, the same root main() moves under; move() itself takes any root (0.1.18), so the refresh is here
    docs_readme.refresh([p for pair in pairs for p in pair], write=args.write)
    if not args.write:
        print("\nDry run. Nothing changed. Pass --write to apply.")
    return 0


def rebase(root: Path, src: str, docs: list[str], *, write: bool, say=print) -> int:
    """Text copied out of docs-relative `src` into each of `docs` keeps paths written relative to src's directory, which dangle from the new one
    (V8c: 70 findings from HANDOFF rows homed in report/). The move rule with no move: a token that resolves from src's directory and no longer
    resolves to the same file from the doc's is respelled in its form; a token that resolves from the doc's directory (written for the doc
    itself) or not from src's stays. -> references rewritten. A doc outside docs/, under an own-docs root, or missing -> SystemExit before anything changes."""
    own = own_roots(root / "docs")
    src = posixpath.normpath(src.replace("\\", "/"))
    targets = [posixpath.normpath(d.replace("\\", "/")) for d in docs]
    for d in targets:
        if is_own(d, own) or not (root / "docs" / d).is_file():
            raise SystemExit(f"docs/{d}: not a document of the corpus")
    total = 0
    for d in targets:
        path = root / "docs" / d
        text, nl = read_doc(path)
        new, count = _rewrite(text, posixpath.dirname(f"docs/{src}"), posixpath.dirname(f"docs/{d}"), _Moves(root, []), archive=False, rebase=True)
        say(f"  docs/{d}: {count} reference(s) respelled from docs/{src}'s directory")
        if write and count:
            write_doc(path, new, nl)
        total += count
    return total


def move_pairs(args: list[str]) -> list[tuple[str, str]]:
    """Arguments -> (OLD, NEW) pairs: `OLD:NEW` in one argument, or OLD NEW as two consecutive ones. Git Bash (MSYS) converts a colon pair of
    relative paths into a `;`-joined Windows path list, so the two-argument form is the one that survives every shell."""
    pairs: list[tuple[str, str]] = []
    pending: str | None = None
    for arg in args:
        if ":" in arg:
            if pending is not None:
                raise SystemExit(f"'{pending}' has no NEW: an OLD NEW pair cannot be split by '{arg}'")
            old, _, new = arg.partition(":")
            if not old or not new:
                raise SystemExit(f"'{arg}' is not OLD:NEW")
            pairs.append((old, new))
        elif pending is None:
            pending = arg
        else:
            pairs.append((pending, arg))
            pending = None
    if pending is not None:
        hint = " (a ';' in it: Git Bash rewrote an OLD:NEW argument; pass OLD NEW as two arguments)" if ";" in pending else ""
        raise SystemExit(f"'{pending}' has no NEW: pass OLD:NEW or OLD NEW{hint}")
    return pairs


def archive_pair(doc: str) -> tuple[str, str]:
    """Docs-relative DOC -> (DOC, its mirrored archive path). Outside PRIVATE or already archived -> SystemExit; existence is move's check."""
    doc = posixpath.normpath(doc.replace("\\", "/"))
    if not doc.startswith(PRIVATE + "/"):
        raise SystemExit(f"'{doc}' is not under {PRIVATE}/; --archive retires private docs only")
    if is_archived(doc):
        raise SystemExit(f"'{doc}' is already under {ARCHIVE}/")
    return doc, f"{ARCHIVE}/{doc[len(PRIVATE) + 1:]}"


KEYED_LINE = re.compile(r"^[A-Za-z][\w-]*:")  # = lib/paths.ts KEYED_LINE: `owner:`, `migration:`, `module-exclude:` lines are settings, not areas
AREA_FORM = re.compile(r"^(\./)?(docs/)?(.*?)(/?)$")


def area_rewrite(docs: Path, moves: _Moves) -> tuple[str, int, str] | None:
    """docs/.agent/.project-docs with every area prefix (`<docs-relative prefix> <owner>`, notes-stop.mjs parseAreas) at or under a moved path
    mapped through the moves, in the form it was written (`./`, `docs/`, trailing `/` kept); keyed lines, comments and line endings untouched.
    -> (new text, prefixes rewritten, newline) or None when none changes."""
    try:
        text, nl = read_doc(docs / OPT_IN)
    except OSError:
        return None
    lines, hits = text.split("\n"), 0
    for i, line in enumerate(lines):
        body = line.split("#", 1)[0]
        token = body.split()[0] if len(body.split()) >= 2 else None
        if token is None or KEYED_LINE.match(body.strip()):
            continue
        dot, docs_prefix, path, slash = AREA_FORM.match(token).groups()
        new = moves.after(f"docs/{path}")[len("docs/"):] if path else path
        if new != path:
            lines[i] = line.replace(token, f"{dot or ''}{docs_prefix or ''}{new}{slash}", 1)
            hits += 1
    return ("\n".join(lines), hits, nl) if hits else None


def move(root: Path, pairs: list[tuple[str, str]], *, write: bool, allow_basename_change: bool = False, say=print) -> int:
    """Move docs-relative OLD -> NEW pairs under root/docs together and rewrite every reference; write False = report only. -> references rewritten.
    Invalid pair -> SystemExit before anything changes. Pairs are applied as one move (each token resolved once against the whole mapping). The one mover:
    docs migrations import this, never a second copy."""
    ROOT, DOCS = root, root / "docs"
    own = own_roots(DOCS)
    # Dry run too: a source a sparse corpus worktree left out would not resolve as a reference target, and `git rm` of its paper dir would keep it in the index.
    if papers := materialize(DOCS, [old for old, _ in pairs]):
        say(f"checked out the sources of {len(papers)} paper(s) this worktree left out: {', '.join(papers)}")
    for old, new in pairs:
        if is_own(old, own) or is_own(new, own):
            raise SystemExit(f"'{old}:{new}': the project's own docs (an own-docs root in docs/{EXTERNAL_ROOTS}) are read-only: no move into or out of them")
        if not (DOCS / old).exists():
            raise SystemExit(f"docs/{old} does not exist")
        if (DOCS / new).exists():
            raise SystemExit(f"docs/{new} already exists; refusing to overwrite")
        # Only an ambiguous *old* basename makes a rename unsafe: a distinctive name has one referent, so its bare mentions are rewritten.
        if Path(old).name != Path(new).name and not allow_basename_change:
            twins = [p for p in DOCS.rglob(Path(old).name) if ".uv-cache" not in p.parts]
            if len(twins) > 1:
                bare = sorted({p.relative_to(ROOT).as_posix() for p in _files(root)
                               if re.search(rf"`{re.escape(Path(old).name)}`", (_read(p) or ("",))[0])})
                raise SystemExit(
                    f"'{old}:{new}' renames, and `{Path(old).name}` names {len(twins)} files here "
                    "-- a bare mention cannot be attributed, so it cannot be rewritten safely.\n"
                    f"{len(bare)} file(s) mention it barely; read them, and pass "
                    "--allow-basename-change if none of them means this document:\n  "
                    + "\n  ".join(bare[:12]))

    moves = _Moves(root, pairs)
    # A project rule (CLAUDE.md / AGENTS.md) naming a doc that is being retired must not become a rule naming history ("start every session at
    # archive/legacy/HANDOFF.md"): what replaces it is the manager's decision, so it is listed and left to dangle, where drift `dangling` shows it.
    # A live private doc moving under archive/; a whole old-layout tree moving into docs/.agent (0.1.18: `archive` -> `.agent/archive`) retires nothing.
    retiring = any(old.startswith(PRIVATE + "/") and not is_archived(old) and is_archived(new) for old, new in pairs)
    edits: dict[Path, tuple[str, str]] = {}
    listed: list[str] = []
    total = 0
    for citing in _files(root):
        found = _read(citing)
        if found is None:
            continue
        rel = citing.relative_to(ROOT).as_posix()
        archive = citing.suffix == ".md" and rel.startswith("docs/") and is_archived(rel[len("docs/"):])
        new, count = _rewrite(found[0], posixpath.dirname(rel), posixpath.dirname(moves.after(rel)), moves, archive=archive)
        if not count:
            continue
        if retiring and is_instruction_file(rel):
            listed.append(f"{rel}: {count} reference(s), not rewritten -- a project rule naming a doc moved into archive/: the manager decides its new text")
        elif rewritable(rel) and not (rel.startswith("docs/") and is_own(rel[len("docs/"):], own)):  # own docs: listed, never rewritten
            edits[citing] = (new, found[1])
            total += count
            say(f"  {rel}: {count} reference(s)")
        else:
            listed.append(f"{rel}: {count} reference(s), not rewritten")

    ledger_hits = rewrite_ledger_nodes(DOCS, lambda path, _anchor: moves.after(path), write=False)
    if ledger_hits:
        say(f"  docs/{LEDGER}: {ledger_hits} node field(s)")
    areas = area_rewrite(DOCS, moves)
    if areas:
        say(f"  docs/{OPT_IN}: {areas[1]} area prefix(es)")
    if listed:
        say(f"\n{len(listed)} file(s) outside the rewritten set (rewritable) name a moved path -- check each by hand:")
        for line in listed:
            say(f"  {line}")
    say(f"\n{len(pairs)} file(s) to move, {total} reference(s) to rewrite in {len(edits)} file(s):")
    for old, new in pairs:
        say(f"  docs/{old} -> docs/{new}")
    if not write:
        return total

    _write_all(DOCS, pairs, edits, (lambda: rewrite_ledger_nodes(DOCS, lambda path, _anchor: moves.after(path), write=True)) if ledger_hits else None, areas)
    say(f"\nRewrote {total} reference(s), moved {len(pairs)} file(s). "
        "Run the drift gate to confirm nothing dangles.")
    return total


def held_hint(ex: BaseException) -> str:
    """Windows sharing violation / access denied on a rename: almost always a process whose cwd or open file is inside the source."""
    code = getattr(ex, "winerror", None)
    if code == 32:
        return " -- another process holds it open: close shells / editors whose cwd or open file is inside it, then rerun"
    if code == 5:
        return " -- access denied: often a shell / editor whose cwd is inside it; close those, then rerun"
    return ""


def _write_all(DOCS: Path, pairs, edits, ledger, areas) -> None:
    """The write phase, all or nothing: references, then one rename per pair (never a copy: shutil.move's copytree+rmtree fallback left a half-deleted
    source beside a full copy when Windows refused the rename), then ledger + areas. Any failure -> renames undone in reverse, rewritten files back to
    their old bytes, created parents removed, SystemExit naming the failing path. No pre-flight probe: a rename is the only reliable test of a rename."""
    saved: list[tuple[Path, bytes | None]] = []  # (path, bytes before our write; None = did not exist), in write order
    done: list[tuple[Path, Path]] = []
    made: list[Path] = []
    step = "rewriting references"

    def keep(path: Path) -> None:
        saved.append((path, path.read_bytes() if path.is_file() else None))

    try:
        # References first: a rewrite that fails leaves every path still pointing at a file that is still there.
        for path, (text, nl) in edits.items():
            keep(path)
            write_doc(path, text, nl)
        for old, new in pairs:
            src, dst = DOCS / old, DOCS / new
            step = f"moving docs/{old} -> docs/{new}"
            for p in reversed(dst.parents):
                if not p.exists():
                    p.mkdir()
                    made.append(p)
            _paths.replace(src, dst, drop_tmp=False)  # same tree: a rename; retries a transient Windows hold, then raises
            done.append((src, dst))
        step = "rewriting the ledger / area lines"
        if ledger:
            keep(ledger_path(DOCS))
            ledger()
        if areas:
            keep(DOCS / OPT_IN)
            write_doc(DOCS / OPT_IN, areas[0], areas[2])
    except BaseException as ex:
        stuck = []
        for src, dst in reversed(done):
            try:
                _paths.replace(dst, src, drop_tmp=False)
            except OSError as back:
                stuck.append(f"docs/{dst.relative_to(DOCS).as_posix()} (not moved back: {back})")
        for path, data in reversed(saved):  # after the renames: every saved path is at its old place again
            try:
                if data is None:
                    path.unlink(missing_ok=True)
                else:
                    path.write_bytes(data)
            except OSError as back:
                stuck.append(f"{path} (old bytes not restored: {back})")
        for p in reversed(made):
            if p.is_dir() and not any(p.iterdir()):
                p.rmdir()
        if not isinstance(ex, Exception):  # Ctrl-C / exit: restored, then propagated as is
            raise
        state = "nothing changed" if not stuck else "restore incomplete, fix by hand: " + "; ".join(stuck)
        raise SystemExit(f"{step} failed: {ex}{held_hint(ex)}; {state}") from ex


if __name__ == "__main__":
    sys.exit(main())
