# SPDX-License-Identifier: MIT
""".agents/ and .claude/ become private repos (ignored by the project, own git repo, no remote); agent tools and the private CLAUDE.md move into .agents/.

Steps, each only where its state is left:
1. the two tracked files the kit put there leave the project's index (git rm --cached); .claude/settings.json holding only autoMemoryEnabled: false is deleted (setup `memory off` writes it into the config dir);
2. scripts/.agent/ -> .agents/skills/: a subdirectory is one skill, the loose files are the skill agent-tools; a skill without SKILL.md gets one written by `tool_inventory.py --skill` (description and listing from its tools);
3. gitignored CLAUDE.md and a hand-written .claude/CLAUDE.md -> .agents/AGENTS.md (file imports re-based); tracked CLAUDE.md = @AGENTS.md, AGENTS.md created when absent;
4. .gitignore: CLAUDE.md and scripts/.agent/ lines go, /.agents/ and /.claude/ come;
5. git init + commit of both repos, with the .claude outputs of tools/project_rules.mjs; scripts/.agent/ is deleted last, once its copy reads back from the .agents commit.
Changes to tracked files stay uncommitted. Refused before any change: other tracked files under .agents/ or .claude/, a foreign repo there, other settings in .claude/settings.json, Claude auto-memory on in a config dir while .claude/settings.json is what turns it off, a skill name already taken.
A failure before the deletion restores the files and the index. A pre-existing private repo keeps a commit already made.
A host folder that is not a git repo: git-only steps (git rm --cached, foreign-tracked check, .gitignore rewrite, index snapshot, ignore verification) are skipped and named in plan; root CLAUDE.md stays untouched (warned if lacking @AGENTS.md); the rest runs.

References to scripts/.agent/ are rewritten on request only: `uv run --no-project --quiet <this file> refs PROJECT [--write]` (without --write: the list).

Reads: the project's git state, .gitignore, CLAUDE.md, AGENTS.md, .agents/, .claude/, scripts/.agent/, docs/**, every config dir's settings.json
Writes: apply: those, both private repos and the project's index; refs --write: docs/**, .agents/**, AGENTS.md
Default: read-only
"""
import json, os, re, shutil, stat, subprocess, sys
from pathlib import Path

VERSION = "0.1.30"
SCOPE = "project"
SUMMARY = "Make .agents/ and .claude/ private git repos, move scripts/.agent/ into .agents/skills/ and a gitignored CLAUDE.md into .agents/AGENTS.md (tracked CLAUDE.md = @AGENTS.md)."
WHILE_PENDING = "worker worktree sets carry none of this project's private rules, skills or agent tools."

PLUGIN = Path(__file__).resolve().parent.parent
for _d in (PLUGIN / "skills" / "delegation-orchestrator" / "scripts", PLUGIN / "skills" / "project-docs" / "tools"):
    if str(_d) not in sys.path:
        sys.path.insert(0, str(_d))
from _paths import NAME, config_dirs, read_json  # noqa: E402
from _project import layout_on, read_doc, write_doc  # noqa: E402

TOOLS_DIR = "scripts/.agent"
SKILLS_DIR = ".agents/skills"
LOOSE_SKILL = "agent-tools"
PRIVATE = {".agents": ("__pycache__/",), ".claude": ("settings.local.json", "worktrees/")}  # repo -> its own .gitignore lines
TRACKED_BY_KIT = (f".agents/rules/{NAME}-memory.md", ".claude/settings.json")
SETTINGS = ".claude/settings.json"
DROP_LINES = ("CLAUDE.md", "/CLAUDE.md", "scripts/.agent", "/scripts/.agent", "scripts/.agent/", "/scripts/.agent/")
ADD_LINES = ("/.agents/", "/.claude/")
IMPORT = "@AGENTS.md"
GENERATED = f"<!-- {NAME}:generated "  # first line of a .claude/CLAUDE.md that project_rules wrote (lib/project-rules.ts GENERATED_HEAD)
MESSAGE = "chore: private repo (migration 0.1.30_private_repos)"


def _git(root, *args, check=True):
    r = subprocess.run(["git", "-C", str(root), *args], capture_output=True, text=True, encoding="utf-8", errors="replace")
    if check and r.returncode:
        raise RuntimeError(f"git {' '.join(args)} in {root}: {(r.stderr or r.stdout).strip()}")
    return r


def _is_home(root):
    return os.path.normcase(os.path.realpath(root)) == os.path.normcase(os.path.realpath(os.path.expanduser("~")))


def _git_state(root):
    """-> (eligible_root, is_git_root): existing dir, not the home directory (whose .claude is a config dir), and either outside git or the top of its work tree."""
    if not root.is_dir() or _is_home(root):
        return False, False
    top = _git(root, "rev-parse", "--show-toplevel", check=False).stdout.strip()
    if not top:
        return True, False
    is_top = os.path.samefile(top, root)
    return is_top, is_top


def _linked(p):
    try:
        st = os.lstat(p)
    except OSError:
        return False
    return stat.S_ISLNK(st.st_mode) or bool(getattr(st, "st_file_attributes", 0) & getattr(stat, "FILE_ATTRIBUTE_REPARSE_POINT", 0x400))


def _walk(top):
    """-> (files, dirs, nested) below top, relative posix: .git, __pycache__ and Claude's worktrees/ are not entered; nested = dirs holding their own .git."""
    files, dirs, nested = [], [], []
    for d, subs, names in os.walk(top):
        rel = Path(d).relative_to(top)
        if rel.parts and (".git" in subs or ".git" in names):
            nested.append(rel.as_posix())
        subs[:] = sorted(s for s in subs if s not in (".git", "__pycache__") and not (top.name == ".claude" and not rel.parts and s == "worktrees"))
        dirs += [(rel / s).as_posix() for s in subs]
        files += [(rel / n).as_posix() for n in sorted(names) if n != ".git"]
    return files, dirs, nested


def _copies(root):
    """(source, destination), repo-relative, of every file under scripts/.agent."""
    return [(f"{TOOLS_DIR}/{f}", f"{SKILLS_DIR}/{f}" if "/" in f else f"{SKILLS_DIR}/{LOOSE_SKILL}/{f}") for f in _walk(root / TOOLS_DIR)[0]]


def _tracked(root, *paths):
    return [p for p in _git(root, "ls-files", "-z", "--", *paths).stdout.split("\0") if p]


def _ignored(root, path):
    return _git(root, "check-ignore", "-q", path, check=False).returncode == 0


def _gitignore(root):
    f = root / ".gitignore"
    return read_doc(f) if f.is_file() else ("", "\n")


def _pending(root, is_git):
    if _walk(root / TOOLS_DIR)[0] or any((root / p).is_dir() and not (root / p / ".git").is_dir() for p in PRIVATE):
        return True
    if is_git and any(line.strip() in DROP_LINES for line in _gitignore(root)[0].split("\n")):
        return True
    if layout_on(root / "docs"):
        if any(not (root / p / ".git").is_dir() for p in PRIVATE):
            return True
        if is_git and any(not _ignored(root, f"{p}/") for p in PRIVATE):
            return True
    return False


def pending(root):
    root = Path(root)
    ok, is_git = _git_state(root)
    return ok and _pending(root, is_git)


def _refusals(root, is_git=None):
    """Every reason not to touch this project; [] = go."""
    out = []
    if is_git is None:
        ok, is_git = _git_state(root)
        if not ok:
            return [f"{root} is not a directory, is the home directory, or is a subdirectory of a git work tree"]
    for p in (*PRIVATE, TOOLS_DIR):
        top = root / p
        if _linked(top) or (top.exists() and not top.is_dir()):
            out.append(f"{p} is a link or a file, not a directory of this project")
    if out:
        return out
    configs = {os.path.normcase(os.path.realpath(d)) for d in config_dirs(os.path.expanduser("~"))}
    if os.path.normcase(os.path.realpath(root / ".claude")) in configs:
        out.append(".claude is a Claude config dir")
    if is_git:
        foreign = [f for f in _tracked(root, *PRIVATE) if f not in TRACKED_BY_KIT]
        if foreign:
            out.append(f"tracked files under .agents/ or .claude/ (the project's own; a private repo would untrack them): {', '.join(foreign)}")
    for p in PRIVATE:
        git = root / p / ".git"
        if git.is_file():
            out.append(f"{p} is a worktree or submodule of another repo")
        elif git.is_dir() and _git(root / p, "remote").stdout.strip():
            out.append(f"{p} is a repo with a remote: not private")
    for p in (*PRIVATE, TOOLS_DIR):
        for n in _walk(root / p)[2]:
            out.append(f"{p}/{n} holds its own .git")
    settings = root / SETTINGS
    if settings.is_file():
        try:
            data = json.loads(settings.read_bytes().decode("utf-8-sig"))
        except ValueError:
            data = None
        if not (isinstance(data, dict) and list(data) == ["autoMemoryEnabled"] and data["autoMemoryEnabled"] is False):
            out.append(f"{SETTINGS} holds more than autoMemoryEnabled: false: move the other members out first")
        elif _memory_on():  # deleting the file would turn memory on for this project
            out.append(f"Claude auto-memory is on in {', '.join(_memory_on())} and {SETTINGS} is what turns it off here: run `setup.py memory off --platform claude` (the Manager's yes) first")
    if (root / TOOLS_DIR / LOOSE_SKILL).is_dir() and any("/" not in f for f in _walk(root / TOOLS_DIR)[0]):
        out.append(f"{TOOLS_DIR}/{LOOSE_SKILL}/ exists beside loose files, which become the skill of that name: rename it")
    for src, dst in _copies(root):
        if (root / dst).exists() and (root / dst).read_bytes() != (root / src).read_bytes():
            out.append(f"{dst} exists and differs from {src}")
    return out


def _missing_skills(root):
    """{SKILL.md destination: skill dir} for every skill the copy creates without one; tool_inventory.py --skill writes it (description + listing from the tools)."""
    skills = {}
    for src, dst in _copies(root):
        skills.setdefault(dst[len(SKILLS_DIR) + 1:].split("/")[0], []).append(dst)
    return {f"{SKILLS_DIR}/{name}/SKILL.md": f"{SKILLS_DIR}/{name}" for name, files in sorted(skills.items())
            if not (root / SKILLS_DIR / name / "SKILL.md").exists() and f"{SKILLS_DIR}/{name}/SKILL.md" not in files}


def _write_skills(root, skills):
    tool = PLUGIN / "skills" / "project-docs" / "tools" / "tool_inventory.py"
    for skill in skills.values():
        r = subprocess.run([sys.executable, str(tool), "--skill", skill], cwd=root, capture_output=True, text=True, encoding="utf-8", errors="replace")
        if r.returncode:
            raise RuntimeError(f"tool_inventory --skill {skill} failed: {(r.stderr or r.stdout).strip()}")


def _rebase_imports(root, text, base):
    """`@file` imports of a text moving from `base` into .agents/: re-pointed where they name a file; an import of the public or the private AGENTS.md alone on its line goes (both load already)."""
    home = root / ".agents"
    loaded = [os.path.normcase(os.path.abspath(p)) for p in (root / "AGENTS.md", home / "AGENTS.md")]

    def target(path):
        if path.startswith(("~", "/")) or os.path.isabs(path):
            return None
        full = os.path.abspath(base / path)
        return full if os.path.isfile(full) else None

    def move(m):
        path = m.group(1).rstrip(".,;:)")
        full = target(path)
        return m.group(0) if full is None else "@" + Path(os.path.relpath(full, home)).as_posix() + m.group(1)[len(path):]

    out, fence = [], False
    for line in text.split("\n"):
        if line.lstrip().startswith("```"):
            fence = not fence
        elif not fence:
            alone = line.strip()
            if alone.startswith("@") and os.path.normcase(os.path.abspath(base / alone[1:])) in loaded:  # by name: the public one may not exist yet
                continue
            parts = line.split("`")  # even parts are outside code spans
            parts[::2] = [re.sub(r"(?<![\w`])@(\S+)", move, p) for p in parts[::2]]
            line = "`".join(parts)
        out.append(line)
    return "\n".join(out)


def _moves(root, is_git=True):
    """Instruction files whose text goes into .agents/AGENTS.md: [(relative path, text)]."""
    out = []
    for rel in ("CLAUDE.md", ".claude/CLAUDE.md"):
        f = root / rel
        if not f.is_file():
            continue
        text = read_doc(f)[0].lstrip("\ufeff")
        if rel == "CLAUDE.md":
            private = is_git and not _tracked(root, rel) and _ignored(root, rel) and text.strip() != IMPORT
        else:
            private = not text.startswith(GENERATED)
        if private:
            out.append((rel, text))
    return out


def _agents_text(root, is_git=True):
    """-> (new .agents/AGENTS.md text or None when nothing moves, [(source, first line, last line, headings)])."""
    f = root / ".agents" / "AGENTS.md"
    text = read_doc(f)[0].strip("\n") if f.is_file() else ""
    ranges, moved = [], False
    for rel, source in _moves(root, is_git):
        moved = True
        body = _rebase_imports(root, source, (root / rel).parent).strip("\n")
        if not body or body in text:
            continue
        first = text.count("\n") + 3 if text else 1
        text = f"{text}\n\n{body}" if text else body
        ranges.append((rel, first, first + body.count("\n"), [ln.lstrip("#").strip() for ln in body.split("\n") if re.match(r"#{1,3}\s", ln)]))
    return (f"{text}\n" if text else "") if moved else None, ranges


def _new_gitignore(root):
    """-> (new text or None when unchanged, newline, dropped lines, added lines)."""
    text, nl = _gitignore(root)
    lines = text.split("\n")
    if lines and not lines[-1]:
        lines.pop()
    kept = [ln for ln in lines if ln.strip() not in DROP_LINES]
    dropped = [ln.strip() for ln in lines if ln.strip() in DROP_LINES]
    added = [a for a in ADD_LINES if a not in {ln.strip() for ln in kept}]
    new = "".join(f"{ln}\n" for ln in (*kept, *added))
    return (new if dropped or added else None), nl, dropped, added


def _memory_on():
    return [d for d in config_dirs(os.path.expanduser("~")) if read_json(os.path.join(d, "settings.json")).get("autoMemoryEnabled") is not False]


def _public_claude(root, moving):
    """A CLAUDE.md that stays as it is but lacks the import -> its report line."""
    f = root / "CLAUDE.md"
    if "CLAUDE.md" in moving or not f.is_file() or IMPORT in [ln.strip() for ln in read_doc(f)[0].split("\n")]:
        return []
    return [f"CLAUDE.md is public text (tracked, or not ignored) without an `{IMPORT}` line: not touched; add the line by hand"]


# ---- references to scripts/.agent (on request)

_REF = re.compile(r"(?<![\w-])scripts([/\\])\.agent(?![\w-])(?:([/\\])([\w.*{}<>-]*))?")
_REF_SUFFIXES = {".agents": {".md", ".py", ".sh", ".ps1", ".mjs", ".js", ".ts", ".json"}, "docs": {".md", ".note"}}


def _subskills(root):
    old = root / TOOLS_DIR
    if old.is_dir():
        return {p.name for p in old.iterdir() if p.is_dir() and p.name != "__pycache__"}
    new = root / SKILLS_DIR
    return {p.name for p in new.iterdir() if p.is_dir() and p.name != LOOSE_SKILL} if new.is_dir() else set()


def _rewrite(line, subs):
    def new(m):
        sep, slash, part = m.group(1), m.group(2) or "", m.group(3) or ""
        head = sep.join((".agents", "skills"))
        if part and part not in subs and ("." in part.rstrip(".") or "*" in part):
            head += sep + LOOSE_SKILL
        return head + slash + part
    return _REF.sub(new, line)


def references(root, write=False):
    """Every line of docs/, .agents/ and AGENTS.md naming scripts/.agent, archive docs excepted: ["path:line: old -> new"]; write: rewrites them."""
    root = Path(root)
    files = [root / "AGENTS.md"] if (root / "AGENTS.md").is_file() else []
    for top, suffixes in _REF_SUFFIXES.items():
        for d, subs, names in os.walk(root / top):
            subs[:] = sorted(s for s in subs if s not in (".git", "archive", "__pycache__"))
            files += [Path(d) / n for n in sorted(names) if Path(n).suffix in suffixes]
    subskills, out = _subskills(root), []
    for f in files:
        try:
            text, nl = read_doc(f)
        except (OSError, UnicodeDecodeError):
            continue
        if not _REF.search(text):
            continue
        lines = text.split("\n")
        for i, line in enumerate(lines):
            changed = _rewrite(line, subskills)
            if changed != line:
                out.append(f"{f.relative_to(root).as_posix()}:{i + 1}: {line.strip()} -> {changed.strip()}")
                lines[i] = changed
        if write:
            write_doc(f, "\n".join(lines), nl)
    return out


# ---- plan / apply

def plan(root):
    root = Path(root).resolve()
    ok, is_git = _git_state(root)
    if not ok or not _pending(root, is_git):
        return []
    why = _refusals(root, is_git)
    if why:
        return [f"refuse: {w}" for w in why]
    if is_git:
        lines = [f"git rm --cached {f} (stays on disk; uncommitted)" for f in _tracked(root, *TRACKED_BY_KIT)]
    else:
        lines = [
            "skip git rm --cached (root is not a git repo)",
            "skip foreign-tracked file check under .agents/ and .claude/ (root is not a git repo)",
        ]
    if (root / SETTINGS).is_file():
        lines.append(f"delete {SETTINGS} (only autoMemoryEnabled: false)")
    on = _memory_on()
    if on:
        lines.append(f"WARNING: no config dir setting turns Claude auto-memory off in {', '.join(on)}: it is on for this project after this; run `setup.py memory off --platform claude` (the Manager's yes)")
    copies = _copies(root)
    lines += [f"copy {src} -> {dst}" for src, dst in copies]
    lines += [f"write {skill} (tool_inventory.py --skill)" for skill in _missing_skills(root)]
    lines += [f"check {src}: resolves paths from __file__, and moves one directory deeper" for src, _ in copies
              if src.endswith(".py") and b"__file__" in (root / src).read_bytes()]
    if copies:
        lines.append(f"delete {TOOLS_DIR}/ once the copy is committed in .agents")
    if (root / "docs" / ".agent" / "hidden-note" / TOOLS_DIR).is_dir():
        lines.append(f"hidden notes under docs/.agent/hidden-note/{TOOLS_DIR}/ are keyed by the old paths: move them by hand")
    agents, ranges = _agents_text(root, is_git)
    moving = [rel for rel, _ in _moves(root, is_git)]
    lines += [f"move the text of {rel} -> .agents/AGENTS.md" for rel in moving]
    lines += [f".agents/AGENTS.md lines {a}-{b} come from {rel}" + (f" (sections: {'; '.join(heads)})" if heads else "") + ": move what is public into AGENTS.md" for rel, a, b, heads in ranges]
    suffix = " (uncommitted)" if is_git else ""
    if "CLAUDE.md" in moving or not (root / "CLAUDE.md").exists():
        lines.append(f"write CLAUDE.md = {IMPORT}{suffix}")
    lines += _public_claude(root, moving)
    if not (root / "AGENTS.md").exists():
        lines.append(f"create AGENTS.md (title line{', uncommitted' if is_git else ''})")
    if (root / "AGENTS.override.md").exists():
        lines.append("AGENTS.override.md: Codex reads it instead of AGENTS.md; not touched")
    if is_git:
        _, _, dropped, added = _new_gitignore(root)
        changes = [f"{verb} {', '.join(found)}" for verb, found in (("drop", dropped), ("add", added)) if found]
        if changes:
            lines.append(f".gitignore (uncommitted): {'; '.join(changes)}")
    else:
        lines.append("skip .gitignore update (root is not a git repo)")
    lines += [f"{'commit in' if (root / p / '.git').is_dir() else 'git init + commit'} {p} (no remote; .gitignore: {', '.join(PRIVATE[p])})" for p in PRIVATE]
    lines.append("generate .claude/CLAUDE.md and .claude/skills copies from .agents (tools/project_rules.mjs), committed in .claude")
    found = references(root)
    if found:
        lines.append(f"{len(found)} line(s) name {TOOLS_DIR}/, not rewritten by apply: `uv run --no-project --quiet \"{Path(__file__).resolve()}\" refs \"{root}\" [--write]`")
        lines += [f"  {r}" for r in found]
    if is_git:
        lines.append("commit the project's uncommitted changes before making a worktree set: a set sees only committed ignore rules")
    else:
        lines.append("skip ignore verification and worktree-set commit reminder (root is not a git repo)")
    return lines


def _remove_tree(path):
    def writable(func, p, _):  # git objects are read-only on Windows
        os.chmod(p, stat.S_IWRITE | stat.S_IREAD)
        func(p)
    if path.exists():
        shutil.rmtree(path, **{"onexc" if sys.version_info >= (3, 12) else "onerror": writable})


def _snapshot(root, is_git=True):
    paths = [root / "CLAUDE.md", root / "AGENTS.md"]
    if is_git:
        paths += [root / ".gitignore", root / _git(root, "rev-parse", "--git-path", "index").stdout.strip()]
    files = {f: f.read_bytes() if f.is_file() else None for f in paths}
    repos = {}
    for p in PRIVATE:
        top = root / p
        names, dirs, _ = _walk(top)
        repos[p] = (top.is_dir(), (top / ".git").is_dir(), {n: (top / n).read_bytes() for n in names}, set(dirs))
    return files, repos


def _restore(root, snapshot):
    files, repos = snapshot
    for f, data in files.items():
        if data is None:
            f.unlink(missing_ok=True)
        elif not f.is_file() or f.read_bytes() != data:
            f.write_bytes(data)
    for p, (existed, had_repo, names, dirs) in repos.items():
        top = root / p
        if not existed:
            _remove_tree(top)
            continue
        if not had_repo:
            _remove_tree(top / ".git")
        now_files, now_dirs, _ = _walk(top)
        for n in now_files:
            if n not in names:
                (top / n).unlink()
        for d in sorted(set(now_dirs) - dirs, key=len, reverse=True):
            if not any((top / d).iterdir()):
                (top / d).rmdir()
        for n, data in names.items():
            f = top / n
            if not f.is_file() or f.read_bytes() != data:
                f.parent.mkdir(parents=True, exist_ok=True)
                f.write_bytes(data)


def _project_rules(root):
    node = shutil.which("node")
    if not node:
        raise RuntimeError("node is not on PATH: it generates the .claude outputs")
    r = subprocess.run([node, str(PLUGIN / "tools" / "project_rules.mjs"), str(root)], capture_output=True, text=True, encoding="utf-8", errors="replace")
    try:
        return json.loads(r.stdout)
    except ValueError:
        raise RuntimeError(f"project_rules failed: {(r.stderr or r.stdout).strip()}") from None


def _commit(repo, fresh, paths):
    """A new repo: everything. An existing one: only `paths`, what this run touched, whatever else is staged. -f: a global ignore must not drop a copied tool."""
    if fresh:
        _git(repo, "add", "-A")
    known = set(_tracked(repo, "."))
    paths = sorted({p for p in paths if (repo / p).is_file() or p in known})
    if paths:
        _git(repo, "add", "-f", "-A", "--", *paths)
    ours = [p for p in _git(repo, "diff", "--cached", "--name-only", "-z", "--", *([] if fresh else paths)).stdout.split("\0") if p] if fresh or paths else []
    if ours:
        _git(repo, "commit", "-q", "-m", MESSAGE, *([] if fresh else ["--", *ours]))


def apply(root):
    root = Path(root).resolve()
    ok, is_git = _git_state(root)
    if not ok or not _pending(root, is_git):
        return
    why = _refusals(root, is_git)
    if why:
        raise RuntimeError(f"refused, nothing changed: {'; '.join(why)}")
    report = plan(root)
    copies, stubs, fresh = _copies(root), _missing_skills(root), {p: not (root / p / ".git").is_dir() for p in PRIVATE}
    snapshot = _snapshot(root, is_git)
    try:
        tracked = _tracked(root, *TRACKED_BY_KIT) if is_git else []
        if tracked:
            _git(root, "rm", "-q", "--cached", "--", *tracked)
        (root / SETTINGS).unlink(missing_ok=True)
        for src, dst in copies:
            (root / dst).parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(root / src, root / dst)
        _write_skills(root, stubs)
        agents, _ = _agents_text(root, is_git)
        moving = [rel for rel, _ in _moves(root, is_git)]
        if agents is not None:
            write_doc(root / ".agents" / "AGENTS.md", agents)
        if ".claude/CLAUDE.md" in moving:
            (root / ".claude" / "CLAUDE.md").unlink()
        if "CLAUDE.md" in moving or not (root / "CLAUDE.md").exists():
            write_doc(root / "CLAUDE.md", f"{IMPORT}\n")
        if not (root / "AGENTS.md").exists():
            write_doc(root / "AGENTS.md", f"# {root.name}\n")
        if is_git:
            ignore, nl, _, _ = _new_gitignore(root)
            if ignore is not None:
                write_doc(root / ".gitignore", ignore, nl)
        for p, lines in PRIVATE.items():
            own = root / p / ".gitignore"
            text, own_nl = read_doc(own) if own.is_file() else ("", "\n")
            missing = [ln for ln in lines if ln not in {x.strip() for x in text.split("\n")}]
            if missing:
                write_doc(own, text + ("" if not text or text.endswith("\n") else "\n") + "".join(f"{ln}\n" for ln in missing), own_nl)
            if fresh[p]:
                _git(root / p, "init", "-q")
                _git(root / p, "config", "core.autocrlf", "false")  # the tools write LF; a host `true` would check CRLF out into every worker set
        rules = _project_rules(root)
        report += [f"project rules: {problem}" for problem in rules["problems"]]
        _commit(root / ".agents", fresh[".agents"], [dst[len(".agents/"):] for _, dst in copies] + [s[len(".agents/"):] for s in stubs]
                + ["AGENTS.md", ".gitignore", TRACKED_BY_KIT[0][len(".agents/"):]])
        _commit(root / ".claude", fresh[".claude"], [p[len(".claude/"):] for p in (*rules["written"], *rules["removed"])] + [".gitignore", "CLAUDE.md"])
        if is_git:
            for p in PRIVATE:
                if not _ignored(root, f"{p}/"):
                    raise RuntimeError(f"verify failed: {p}/ is not ignored (a `!` line or another ignore file overrides .gitignore)")
        for src, dst in copies:
            committed = _git(root / ".agents", "rev-parse", "--verify", "--quiet", f"HEAD:{dst[len('.agents/'):]}", check=False).stdout.strip()
            if committed != _git(root / ".agents", "hash-object", f"--path={dst[len('.agents/'):]}", str(root / src)).stdout.strip():
                raise RuntimeError(f"verify failed: {dst} in the .agents commit is not {src}")
    except BaseException:
        _restore(root, snapshot)
        raise
    _remove_tree(root / TOOLS_DIR)  # last: its copy is committed
    print("\n".join(report), file=sys.stderr)


def main(argv):
    if len(argv) < 2 or argv[0] != "refs" or argv[2:] not in ([], ["--write"]):
        print("usage: 0.1.30_private_repos.py refs PROJECT [--write]", file=sys.stderr)
        return 2
    write = argv[2:] == ["--write"]
    found = references(Path(argv[1]).resolve(), write)
    print("\n".join(found))
    print(f"{len(found)} line(s) {'rewritten: commit them in their repos' if write else 'would change; --write rewrites them'}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
