#!/usr/bin/env python
# /// script
# requires-python = ">=3.11"
# ///
"""The runnable-tool inventory, derived instead of maintained. Read-only.

A hand-written inventory rots the same way a hand-written index does -- older than the code,
because people edit code and nobody edits the list. One corpus carried **514 lines** of tool
descriptions in the always-loaded `CLAUDE.md`, and **8 of 38** tools were missing from it.

So the derivable half is derived and never stored: path, purpose, arguments, how to invoke it.
Nothing is written down twice, and there is no generated file to fall behind -- callers
regenerate on demand.

What cannot be derived is **declared in the module docstring**, as trailing `Key: value` lines,
and stays in the source where `--help` prints it:

    Reads:   which shared data source it reads (only 7 of 36 name one in code -- the rest go
             through a shared API, so it has to be declared)
    Default: read-only | dry-run | mutating

Traps are neither: they belong in the hidden-notes tree, keyed to the symbol they concern, and
reach you when you open the file rather than on every turn.

A **tool** is any `.py` with `__main__` and at least one `add_argument`, positional included.
That is a property of the file, not of its directory -- naming `scripts/` here would be the same
mistake that hid agent tools from every default-configured sweep. Measured on one
repo: the test suite's 22 `__main__` files carry no argparse and drop out on their own, while
requiring a `--flag` had dropped a real CLI whose only argument is positional.

Default: read-only
"""

from __future__ import annotations

import argparse
import ast
import json
import re
import sys
from pathlib import Path

from _project import AGENTS_SKILLS, ONE_LINE_MAX_WORDS, code_files, git, instruction_files, linked_worktree, project_root, read_doc, repo_root, write_doc

PROJECT = project_root()  # shared corpus and instruction root; None outside a marked/git project until --skill or repo_root()
CHECKOUT = (linked_worktree() or PROJECT or Path.cwd()).resolve()  # code files and staged scope follow the active checkout

# Declared, not derived: a trailing `Key: value` block at the end of the module docstring.
FIELD = re.compile(r"^([A-Z][A-Za-z]+):\s+(.*)$")
DEFAULTS = {"read-only", "dry-run", "mutating"}

# There is deliberately **no list of "mutating" flag names** here. The first version had one
# (`--write`, `--execute`, `--apply`, `--delete`, `--download`, `--fix`) and asked for a
# `Default:` only from tools that matched it -- which silently excused `--overwrite`, present
# in four tools and as destructive as any of them. Whether a flag changes something is not
# derivable from its name, and a deny-list of names is the same shape as the mistake that made
# agent tools invisible: it works until someone picks a word that is not on it.
#
# ⇒ **every tool declares `Default:`**, and the heuristic is gone rather than widened. A
# read-only query tool saying so is information, not noise.


def first_line(tree: ast.AST) -> str:
    """First line of the module docstring, stripped; '' when there is none. docs_graph's candidates read it too."""
    doc = (ast.get_docstring(tree) or "").strip()
    return doc.splitlines()[0].strip() if doc else ""


def _parse(path: Path) -> dict | None:
    try:
        tree = ast.parse(path.read_text(encoding="utf-8", errors="ignore"))
    except (OSError, SyntaxError):
        return None
    source = path.read_text(encoding="utf-8", errors="ignore")
    named = {
        arg.value
        for node in ast.walk(tree)
        if isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute)
        and node.func.attr == "add_argument"
        for arg in node.args
        if isinstance(arg, ast.Constant) and isinstance(arg.value, str)
    }
    # Any argument at all, not just long options: `youtube_music.py` takes one **positional**
    # (`artist_url`) and nothing else, and requiring `--` dropped it from the inventory
    # entirely -- a tool is no less a tool for having no switches.
    if "__main__" not in source or not named:
        return None
    flags = sorted(a for a in named if a.startswith("--"))
    positional = sorted(a for a in named if not a.startswith("-"))

    doc = (ast.get_docstring(tree) or "").strip()
    lines = doc.splitlines()
    one_line = first_line(tree)
    # The trailing block only: a `Key: value` line in the middle of prose is prose.
    declared: dict[str, str] = {}
    for line in reversed(lines):
        if not line.strip():
            if declared:
                break
            continue
        m = FIELD.match(line.strip())
        if not m:
            break
        declared[m.group(1)] = m.group(2).strip()

    rel = path.relative_to(CHECKOUT)
    return {
        "path": rel.as_posix(),
        # The directory is what it is *about*, exactly as in the docs corpus. No list of known
        # names: a project invents its own categories and this one should not have to be taught.
        "category": rel.parent.as_posix(),
        "one_line": one_line,
        "flags": flags,
        "positional": positional,
        # PEP 723 inline metadata makes a script resolve its own dependencies, so it runs
        # without the project environment. The metadata block is the whole test -- a shebang
        # says nothing about it, and requiring both got this wrong for a file that had one.
        "runner": (f"uv run {rel.as_posix()}" if re.search(r"^# /// script\s*$", source, re.M)
                   else f"uv run python {rel.as_posix()}"),
        "reads": declared.get("Reads", ""),
        "default": declared.get("Default", ""),
    }


SKILLS = AGENTS_SKILLS  # private skill root: one dir per skill, its tools beside SKILL.md; the nested .agents repo is invisible to code_files
MARKERS = ("<!-- agent-pm-kit:tools:begin -->", "<!-- agent-pm-kit:tools:end -->")


def _skill_paths(skill: Path) -> list[Path]:
    return sorted(p for p in skill.rglob("*.py") if "__pycache__" not in p.parts and p.name != "__init__.py")


def collect() -> list[dict]:
    paths = {*code_files(CHECKOUT), *(p for s in (CHECKOUT / SKILLS).glob("*/") for p in _skill_paths(s))}
    return sorted(filter(None, (_parse(p) for p in paths)), key=lambda t: t["path"])


# ---- skills: the SKILL.md of a `.agents/skills/<name>/` dir is derived from its tools (listing between markers + frontmatter description)
def _purpose(t: dict) -> str:
    return t["one_line"].rstrip(".") or Path(t["path"]).stem


def listing(tools: list[dict]) -> str:
    return "".join(f"- `{t['path']}` -- {t['one_line'] or Path(t['path']).stem}\n" for t in tools)


def describe(tools: list[dict]) -> str:
    """Frontmatter description from the tools' one_lines, grouped by the first `_` token of the file stem; a group of 2+ is named by its longest shared token prefix (`ctx_optimum_*`)."""
    groups: dict[str, list[dict]] = {}
    for t in tools:
        groups.setdefault(Path(t["path"]).stem.split("_")[0], []).append(t)
    out = []
    for group in groups.values():
        tokens = [Path(t["path"]).stem.split("_") for t in group]
        shared = []
        for column in zip(*tokens):
            if len(set(column)) > 1:
                break
            shared.append(column[0])
        label = "_".join(shared) + "_*" if len(group) > 1 else "_".join(tokens[0])
        out.append(f"{label}: " + " / ".join(_purpose(t) for t in group) + ".")
    return " ".join(out)


FRONT = re.compile(r"\A---\n(.*?)\n---\n", re.S)


def _frontmatter(text: str) -> tuple[str, str]:
    """(frontmatter block, body); ('', text) when there is none."""
    m = FRONT.match(text)
    return (m.group(1), text[m.end():]) if m else ("", text)


def _description(front: str) -> str:
    m = re.search(r"^description:[ \t]*(.*)$", front, re.M)
    if not m:
        return ""
    value = m.group(1).strip()
    if value[:1] == '"':
        try:
            return json.loads(value)
        except ValueError:
            return value.strip('"')
    return value.strip("'")


def _with_description(front: str, description: str) -> str:
    line = f"description: {json.dumps(description, ensure_ascii=False)}"
    kept = re.sub(r"^description:.*(?:\n[ \t]+.*)*\n?", "", front + "\n", flags=re.M).rstrip("\n")
    return f"{kept}\n{line}" if kept else line


def _tools_of(skill: Path) -> list[dict]:
    return sorted(filter(None, (_parse(p) for p in _skill_paths(skill))), key=lambda t: t["path"])


def _with_listing(body: str, tools: list[dict]) -> str:
    block = f"{MARKERS[0]}\n{listing(tools)}{MARKERS[1]}"
    begin, end = body.find(MARKERS[0]), body.find(MARKERS[1])
    if begin >= 0 and end > begin:
        return body[:begin] + block + body[end + len(MARKERS[1]):]
    return body.rstrip("\n") + f"\n\n{block}\n"


def rewrite_skill(skill: Path) -> Path:
    """Regenerate `skill/SKILL.md`: the listing between the markers and the frontmatter description, both from the dir's tools. A missing SKILL.md is created (name = dir name)."""
    target = skill / "SKILL.md"
    tools = _tools_of(skill)
    if target.is_file():
        text, nl = read_doc(target)
    else:
        text, nl = f"---\nname: {skill.name}\n---\n\n# {skill.name}\n\nPaths are relative to the project root.\n", "\n"
    front, body = _frontmatter(text)
    front = _with_description(front, describe(tools) if tools else "")
    write_doc(target, f"---\n{front}\n---\n" + _with_listing(body, tools), nl)
    return target


FILE_NAME = re.compile(r"[\w./-]+\.py\b")


def skill_problems() -> list[str]:
    """Per `.agents/skills/<name>/SKILL.md`: listing drift, a script named by a non-root-relative path, a missing description, a description that is a file-name list."""
    out = []
    for skill in sorted(p for p in (CHECKOUT / SKILLS).glob("*/") if p.is_dir()):
        target, rel = skill / "SKILL.md", f"{SKILLS}/{skill.name}"
        tools = _tools_of(skill)
        if not target.is_file():
            if tools:
                out.append(f"{rel}: tools but no SKILL.md (`tool_inventory.py --skill {rel}` writes it)")
            continue
        front, body = _frontmatter(read_doc(target)[0])
        description = _description(front)
        if not description:
            out.append(f"{rel}/SKILL.md: no frontmatter description")
        else:
            names = {n for n in FILE_NAME.findall(description)}
            rest = FILE_NAME.sub("", description)
            if len(names) >= 2 or (names and len(re.findall(r"[A-Za-z]{3,}", rest)) < 3):
                out.append(f"{rel}/SKILL.md: description is a list of file names, not what the skill does")
        if tools and _with_listing(body, tools) != body:
            out.append(f"{rel}/SKILL.md: tool listing is stale (`tool_inventory.py --skill {rel}`)")
        for t in tools:
            name = Path(t["path"]).name
            for m in re.finditer(rf"[\w./-]*{re.escape(name)}(?!\w)", body):
                if m.group(0) != t["path"]:
                    out.append(f"{rel}/SKILL.md: `{name}` is not named by its root-relative path `{t['path']}`")
                    break
    return out


INVENTORY = re.compile(r"^#{2,3}\s+Script inventory\s*$", re.M)
NEXT_SECTION = re.compile(r"^##\s+\S", re.M)
FENCE = re.compile(r"^```.*?^```", re.M | re.S)
SPAN = re.compile(r"`([^`\n]+)`")
FLAG = re.compile(r"--[a-z][\w-]{2,}")
# A flag the prose is saying is GONE. The inventory is allowed -- and asked -- to record that a
# flag was deleted and must not come back, so a mention inside such a sentence is the document
# working correctly, not drifting.
RETIRED = re.compile(r"\b(deleted|removed|no longer|there is no|is gone|dropped|never existed)\b",
                     re.I)


def _skill_flags() -> set[str]:
    """Flags of the skill's own tools.

    A project's instruction file names them (`docs_drift.py --external-root ...`) and they are
    real, so counting only the project's tools would report every one of them as a ghost.
    """
    out: set[str] = set()
    for path in Path(__file__).resolve().parent.glob("*.py"):
        # Read directly rather than through `_parse`, which keys a tool by its repo-relative
        # path and raises for anything outside the project.
        try:
            tree = ast.parse(path.read_text(encoding="utf-8"))
        except (OSError, SyntaxError):
            continue
        for node in ast.walk(tree):
            if (isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute)
                    and node.func.attr == "add_argument"):
                out.update(a.value for a in node.args
                           if isinstance(a, ast.Constant) and str(a.value).startswith("--"))
    return out


def ghost_flags(tools: list[dict]) -> list[str]:
    """Flags the instruction file names that no tool defines.

    A phantom flag in a gate or measurement entry is the expensive kind: it reads as a check
    that runs. Measured on one corpus, 163 flags named and 4 of them defined nowhere -- one
    described a CUDA contract running every case on two prefill lines, and the contract had
    only ever run one.

    Three things keep this from crying wolf without a hand-kept list of exceptions, which
    would age exactly the way the entries do:

    - **Scope is the inventory section**, so `pytest --basetemp` in a section about pytest
      state is not read as a claim about a tool.
    - **A backtick span that begins with a command is a command**, not a claim: `rg --hidden`
      names ripgrep's flag. Fenced blocks are dropped for the same reason.
    - **A sentence that says the flag is gone is believed.**
    """
    real = {f for t in tools for f in t["flags"]} | _skill_flags() | {"--help"}
    out = []
    for doc in instruction_files(PROJECT):
        name = doc.relative_to(PROJECT).as_posix()
        text = doc.read_text(encoding="utf-8", errors="ignore")
        start = INVENTORY.search(text)
        if not start:
            continue
        after = NEXT_SECTION.search(text, start.end())
        section = FENCE.sub("", text[start.end(): after.start() if after else len(text)])
        for sentence in re.split(r"(?<=[.!?])\s+|\n\n", section):
            if RETIRED.search(sentence):
                continue
            claimed = set(FLAG.findall(sentence))
            for span in SPAN.findall(sentence):
                if not span.split()[0].startswith("-"):
                    claimed -= set(FLAG.findall(span))   # a command line, not a claim
            for flag in sorted(claimed - real):
                out.append(f"{name}: `{flag}` is named here but no tool defines it")
    return sorted(set(out))


def problems(tools: list[dict]) -> list[str]:
    """What a human still has to write. Every one of these is undeclarable from the code."""
    out = []
    for t in tools:
        if not t["one_line"]:
            out.append(f"{t['path']}: no module docstring, so it has no one-line purpose")
        elif len(t["one_line"].split()) > ONE_LINE_MAX_WORDS:
            out.append(f"{t['path']}: first docstring line is {len(t['one_line'].split())} words, "
                       f"over {ONE_LINE_MAX_WORDS}")
        if not t["default"]:
            out.append(f"{t['path']}: declares no `Default:` -- whether it is safe to run is the "
                       f"one thing a reader needs first, and no flag name can be trusted to say it")
        elif t["default"] not in DEFAULTS:
            out.append(f"{t['path']}: Default: {t['default']!r} is not one of {sorted(DEFAULTS)}")
    return out


def markdown(tools: list[dict], *, flags: bool = False) -> str:
    """The listing. Flags are opt-in on purpose.

    The whole surface is derivable, but *which flags matter* is a judgement and this tool has
    no way to make it -- printing all fourteen of a tool's options buries the one line that
    answers "is there already something for this", which is what the listing is read for.
    """
    out: list[str] = []
    for category, group in _by_category(tools).items():
        out.append(f"\n### `{category}/`\n")
        for t in group:
            safety = f" · **{t['default']}**" if t["default"] else ""
            reads = f" · reads `{t['reads']}`" if t["reads"] else ""
            out.append(f"- `{Path(t['path']).name}` — {t['one_line'] or '**no docstring**'}{safety}{reads}")
            if flags and t["flags"]:
                out.append(f"  `{'` `'.join(t['flags'])}`")
    return "\n".join(out).strip() + "\n"


def _by_category(tools: list[dict]) -> dict[str, list[dict]]:
    out: dict[str, list[dict]] = {}
    for t in tools:
        out.setdefault(t["category"], []).append(t)
    return dict(sorted(out.items()))


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--json", action="store_true", help="machine-readable, for another tool")
    ap.add_argument("--flags", action="store_true", help="also list every option of every tool")
    ap.add_argument("--check", action="store_true",
                    help="exit 1 on anything a human still has to declare, and on a flag the "
                         "instruction file names that no tool has")
    ap.add_argument("--skill", metavar="DIR",
                    help="rewrite DIR/SKILL.md (a `.agents/skills/<name>` dir): the listing between the tools markers and the frontmatter description, from the dir's tools")
    ap.add_argument("--staged", action="store_true",
                    help="with --check, only tools staged for commit")
    args = ap.parse_args()

    if args.skill:
        skill = Path(args.skill)
        print(rewrite_skill((skill if skill.is_absolute() else CHECKOUT / skill).resolve()))
        return 0
    if PROJECT is None:
        repo_root()
    tools = collect()
    if args.staged:
        # The only honest scope for a pre-commit gate: a commit must not fail over a file the
        # author did not touch.
        out = git(CHECKOUT, "diff", "--cached", "--name-only", "--diff-filter=ACM") or ""
        staged = {line for line in out.splitlines() if line.endswith(".py")}
        tools = [t for t in tools if t["path"] in staged]
    if args.json:
        print(json.dumps(tools, indent=2))
        return 0
    if args.check:
        found = problems(tools)
        if not args.staged:
            found += skill_problems()  # the private skills are not git-staged in this repo
        # Not under `--staged`: the instruction file is one file, often gitignored, and a
        # commit must not fail over drift in a document the author did not touch.
        ghosts = [] if args.staged else ghost_flags(tools)
        if ghosts:
            print(f"{len(ghosts)} flag(s) named in the instruction file that no tool defines")
            for line in ghosts:
                print(f"  {line}")
        print(f"{len(tools)} tools; {len(found)} need a declaration")
        for line in found:
            print(f"  {line}")
        return 1 if (found or ghosts) else 0

    print(markdown(tools, flags=args.flags))
    found = problems(tools)
    if found:
        print(f"\n{len(found)} tool(s) need a declaration; run --check for the list.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
