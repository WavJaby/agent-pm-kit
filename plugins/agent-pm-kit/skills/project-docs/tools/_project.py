"""Where a project starts and where its ledger lives: what route_log.py needs of lib/paths.ts and lib/project-docs/project.ts.

Default: read-only
"""
from __future__ import annotations

import functools
import json
import os
import re
from pathlib import Path

PRIVATE = ".agent"
LEDGER = f"{PRIVATE}/.ledger.jsonl"  # append-only JSONL of machine-written state rows, tracked by the docs/.agent repo (manager requests live nowhere else); lib/paths.ts DOCS_TABLE.LEDGER is the same name
ROOT_MARKERS = (f"docs/{PRIVATE}", ".git", "pyproject.toml")


def _private_repo(directory: Path) -> bool:
    """docs/.agent holds the private corpus's own .git: never the project root, the project is above it."""
    return directory.name == PRIVATE and directory.parent.name == "docs"


def _find_root(markers: tuple[str, ...], bound: Path | None, start: Path) -> Path | None:
    """Nearest dir at or above start holding one of markers; bound: stop after it (inclusive), None = whole chain. Dirs at or below the topmost docs/.agent are the corpus: never candidates."""
    chain = [start, *start.parents]
    dirs = chain[max((i for i, d in enumerate(chain) if _private_repo(d)), default=-1) + 1:]
    scope = dirs if bound is None else dirs[: dirs.index(bound) + 1]
    return next((d for d in scope if any((d / m).exists() for m in markers)), None)


def main_checkout(checkout: Path) -> Path:
    """The main worktree of the linked worktree at checkout (its .git file names <main>/.git/worktrees/<n>); else checkout itself.
    Itself: a main checkout, a submodule (gitdir .git/modules/x), a worktree of a bare repo or of a submodule (no main checkout above the common dir), an unreadable gitdir. Twin: paths.ts mainCheckout."""
    if not (checkout / ".git").is_file():
        return checkout
    common = _common_dir(canon_path(checkout))
    return Path(_parent(common)) if common is not None and common.endswith("/.git") else checkout


def same_repo(a: Path, b: Path) -> bool:
    """Both checkouts have one git common dir; False when either has none."""
    common = _common_dir(canon_path(a))
    return common is not None and common == _common_dir(canon_path(b))


def project_root(cwd: Path | None = None) -> Path | None:
    """The project root of cwd (default: the process cwd); None when no marker is above it. Twin: paths.ts projectRoot.
    The corpus belongs to the repo, not the checkout: a linked worktree resolves in its main checkout (cwd mapped to the same relative dir there).
    Except a worktree whose docs/.agent is a worktree of the main docs/.agent's repo: own content, so the worktree is the root (state: project_state_root).
    Any other docs/.agent in a linked worktree (plain dir, foreign repo) is never read: refused (SystemExit), its contents belong in the main corpus.
    A linked worktree of the corpus repo itself at any path (e.g. <proj>/.worktrees/<x>-docs): its main checkout is <proj>/docs/.agent -> the project owning that corpus."""
    cwd = Path(cwd if cwd is not None else Path.cwd()).resolve()  # the form git reports: 8.3 names expanded (RUNNER~1), symlinks followed (/var -> /private/var)
    corpus, repo, project = ROOT_MARKERS
    git = _find_root((repo,), None, cwd)  # the nearest .git that is not the corpus's own
    start = cwd
    if git is not None and (main := main_checkout(git)) != git:
        if _private_repo(main):
            return project_root(main)  # main is excluded from its own walk -> no loop
        if own := _find_root((corpus,), git, cwd):
            theirs = main / own.relative_to(git) / "docs" / PRIVATE
            if same_repo(own / "docs" / PRIVATE, theirs):
                return own
            raise SystemExit(f"{own / 'docs' / PRIVATE} is in a linked worktree and is no worktree of {theirs}'s repo: the corpus belongs to the repo"
                             " and is read from the main checkout. Move what it holds there, then delete it.")
        start, git = main / cwd.relative_to(git), main
    return _find_root((corpus,), git, start) or git or _find_root((project,), None, cwd)  # corpus bounded by the repo; the whole chain with none


def project_state_root(root: Path) -> Path:
    """Where the PM state of the project at root (ledger, per-project identity) lives: the same dir in the main checkout; root itself outside a linked worktree.
    Twin: paths.ts projectStateRoot."""
    real = Path(root).resolve()
    git = _find_root((ROOT_MARKERS[1],), None, real)
    if git is None or (main := main_checkout(git)) == git:
        return Path(root)
    return main / real.relative_to(git)


def ledger_path(docs: Path) -> Path:
    """The one ledger of the corpus at docs (<project>/docs): the main checkout's, never a worktree's tracked copy. Twin: paths.ts docsPaths().ledger."""
    return project_state_root(docs.parent) / "docs" / LEDGER


def _wsl_share(path: str | os.PathLike) -> re.Match[str] | None:
    """Match of `\\\\wsl.localhost\\<d>` / `\\\\wsl$\\<d>` (either slash) at the start of path: group 1 = the slash, group 2 = the distro."""
    return _WSL_SHARE.match(os.fspath(path))
_WSL_HOST_NAME = r"wsl(?:\.localhost|\$)"  # WSL's UNC host, either spelling: the one definition of "a WSL share" (JS twin in lib/paths.ts)
_WSL_HOST = re.compile(_WSL_HOST_NAME + "$", re.IGNORECASE)
_WSL_SHARE = re.compile(r"([\\/])\1" + _WSL_HOST_NAME + r"\1([^\\/]+)", re.IGNORECASE)  # one distro's root share, raw or canonical spelling
_DRIVE = re.compile(r"[A-Za-z]:(?:/|$)")
_ROOT = re.compile(r"/|[A-Z]:/|//[^/]+(?:/[^/]+)?")  # a canonical root, fullmatch


def _segs(parts: list[str], rooted: bool) -> list[str]:
    """`.` and empty dropped; `..` climbs only inside the path: a rooted path stops at its root, a relative one keeps leading `..`."""
    out: list[str] = []
    for x in parts:
        if x in ("", "."):
            continue
        if x != "..":
            out.append(x)
        elif out and out[-1] != "..":
            out.pop()
        elif not rooted:
            out.append("..")
    return out


def canon_path(p: str | os.PathLike) -> str:
    """Comparison key: forward slashes, no `.`/`..`/empty segments; UNC host lower-cased, wsl$ = wsl.localhost, WSL distro lower-cased, rest case-sensitive; drive letter upper-cased."""
    s = os.fspath(p).replace("\\", "/")
    if s.startswith("//"):
        parts = s[2:].split("/")
        host = parts[0]
        share = parts[1] if len(parts) > 1 else ""
        wsl = _WSL_HOST.match(host) is not None
        head = "//" + ("wsl.localhost" if wsl else host.lower())
        if share:
            head += "/" + (share.lower() if wsl else share)
        out = _segs(parts[2:], rooted=True)
        return head + "/" + "/".join(out) if out else head
    if _DRIVE.match(s):
        return s[0].upper() + ":/" + "/".join(_segs(s[2:].split("/"), rooted=True))
    if s.startswith("/"):
        return "/" + "/".join(_segs(s[1:].split("/"), rooted=True))
    return "/".join(_segs(s.split("/"), rooted=False))


def _child(d: str, name: str) -> str:
    return d + name if d.endswith("/") else f"{d}/{name}"


def _parent(c: str) -> str | None:
    """Parent of a canonical dir; None at its root."""
    if _ROOT.fullmatch(c):
        return None
    p = c[: c.rfind("/")]
    if p == "":
        return "/"
    if re.fullmatch(r"[A-Z]:", p):
        return p + "/"
    return p


def gitdir_target(raw: str, d: str) -> str | None:
    """The gitdir a .git file names, canonical, from its checkout dir d (canonical). POSIX: as is in a native checkout, under the distro in a WSL checkout; else None (cannot map)."""
    s = raw.replace("\\", "/")
    if s.startswith("//") or re.match(r"[A-Za-z]:/", s):
        return canon_path(s)
    if s.startswith("/"):
        distro = _wsl_share(d)
        if distro:
            return canon_path(distro.group(0) + s)
        return canon_path(s) if d.startswith("/") and not d.startswith("//") else None
    return canon_path(f"{d}/{s}")


@functools.cache
def _common_dir(d: str) -> str | None:
    """Canonical git common dir of the checkout at d: its .git dir, or the gitdir a .git file names reduced to the common dir above worktrees/<name>.
    Realpath'd: the repo's identity, whatever alias d or the gitdir line uses (8.3 RUNNER~1, /var -> /private/var; git writes its own realpath).
    None: missing, unreadable, no gitdir line, or not a dir."""
    dotgit = _child(d, ".git")
    if os.path.isdir(dotgit):
        return canon_path(real_path(dotgit))
    try:
        with open(dotgit, encoding="utf-8") as f:
            text = f.read()
    except OSError:
        return None
    m = re.search(r"^gitdir:[ \t]*(.*?)[ \t\r]*$", text, re.M)
    target = gitdir_target(m.group(1), d) if m and m.group(1) else None
    if target is None or not os.path.isdir(target):
        return None
    target = canon_path(real_path(target))
    up = _parent(target)
    return _parent(up) if up is not None and up.rsplit("/", 1)[-1] == "worktrees" else target


def real_path(p: str | os.PathLike) -> str:
    """realpath, or the absolute path when the file system does not answer: a \\\\wsl.localhost share can fail for a moment (WinError 64), which non-strict realpath raises. Both sides of a path comparison go through here."""
    try:
        return os.path.realpath(p)
    except OSError:
        return os.path.abspath(p)


def running_dispatches(rows: list[dict]) -> dict[str, dict]:
    """id -> dispatch row for each dispatch with no `report` row (any status); a re-dispatch of the id replaces the row."""
    reported = {r.get("id") for r in rows if r.get("t") == "report"}
    return {r.get("id"): r for r in rows if r.get("t") == "dispatch" and r.get("id") not in reported}


def read_ledger(path: Path) -> list[dict]:
    """Rows of the ledger JSONL in file order; absent file -> none, a torn or non-object line is skipped (lib/project-docs/project.ts `readLedger` does the same)."""
    try:
        text = path.read_text(encoding="utf-8")
    except FileNotFoundError:
        return []
    rows = []
    for line in text.split("\n"):
        try:
            row = json.loads(line) if line.strip() else None
        except ValueError:
            continue
        if isinstance(row, dict):
            rows.append(row)
    return rows
