#!/usr/bin/env python
# /// script
# requires-python = ">=3.11"
# ///
"""Exercise the whole hidden-note lifecycle in a throwaway git repository.

Every case here is a defect that was found by hand, once, and would have shipped silently:
markers swallowed by the first one in a docstring, a tool's `Default:` deleted by the strip
that removed the note above it, a note on a private symbol with no key, the notes tree
itself landing in the first commit. A mechanism whose failures are all quiet needs a suite
more than most.

It builds a fresh project in a temp directory and drives the real entry points -- `uv run
notes.py`, `git commit` -- rather than importing anything, because the failures being guarded
against live in the wiring: what the parser keys, what git stages, what the gate block runs.

Nothing outside the temp directory is read or written; the current project is untouched. One exception: a run first removes `project-docs-selftest-*`
temp dirs older than a day (a killed run cannot clean up after itself; `--keep` dirs go the same way).
A command or leg past its time bound is killed with its process tree and recorded as a failure naming it.

Default: read-only
"""

from __future__ import annotations

import argparse
import json
import locale
import os
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time
from datetime import date, datetime, timezone
from pathlib import Path

from _project import MSG_KEY, NOTES, ONE_LINE_MAX_WORDS, PRIVATE, SEAT_UNKNOWN, SESSION_ENVS, brief_nodes, dispatch_nodes, own_session, private_refs

TOOLS = Path(__file__).resolve().parent
sys.path.insert(0, str(TOOLS.parents[1] / "delegation-orchestrator" / "scripts"))
from _paths import TEST_LOAD_FACTOR, run_no_pipes  # noqa: E402

FAILURES: list[str] = []
VERBOSE = False
RUNNING: Path | None = None  # leg child: file holding the command last started, read by the parent when the leg times out
TEST_TRANSCRIPT_LOCK = threading.Lock()
TMP_PREFIX = "project-docs-selftest-"
STALE_TMP_S = 24 * 3600  # a temp dir this old has no live run: the slowest run seen took 40 min (the one killed 2026-12-08)

# Time bounds = slowest measured alone x TEST_LOAD_FACTOR. Measured 2026-12-08 with `-j 1`, Windows 11, 20 cpus. They end a hang; they are no performance gate.
CALL_ALONE_S = 7  # slowest single command: `docs_state.py show`, 6.7 s
LEG_ALONE_S = 21  # slowest leg: docs_show, 20.6 s
CALL_TIMEOUT_S = CALL_ALONE_S * TEST_LOAD_FACTOR
LEG_TIMEOUT_S = LEG_ALONE_S * TEST_LOAD_FACTOR


OLD_TS = "2000-01-01T00:00:00.000Z"  # a state written before every fixture commit: an open state over a landed commit stays an anomaly


def seed_test_messages(stdin: str | None, env: dict | None) -> None:
    """Give every rec fixture key a synthetic local typed-prompt record unless its transcript already defines that message id."""
    if not stdin or (env or {}).get("SELFTEST_NO_MESSAGE_SEED") == "1":
        return
    try:
        messages = json.loads(stdin).get("msgs")
    except (ValueError, AttributeError):
        return
    if not isinstance(messages, dict):
        return
    home = (env or {}).get("USERPROFILE") or (env or {}).get("HOME") or os.environ.get("USERPROFILE") or os.environ.get("HOME")
    if not home:
        return
    session = own_session(env) or own_session() or ""
    root = Path(home) / ".claude" / "projects" / "selftest"
    grouped: dict[Path, list[tuple[str, str]]] = {}
    for key in messages:
        if not isinstance(key, str) or not MSG_KEY.fullmatch(key):
            continue
        prefix, message_id = key.split(".", 1)
        name = session if session.startswith(prefix) else prefix
        grouped.setdefault(root / f"{name}.jsonl", []).append((key, message_id))
    with TEST_TRANSCRIPT_LOCK:
        for path, keyed in grouped.items():
            path.parent.mkdir(parents=True, exist_ok=True)
            existing = path.read_text(encoding="utf-8") if path.is_file() else ""
            known = set()
            for line in existing.splitlines():
                try:
                    row = json.loads(line)
                except ValueError:
                    continue
                attachment = row.get("attachment")
                ids = [row.get("uuid"), row.get("promptId"), attachment.get("source_uuid") if isinstance(attachment, dict) else None]
                known.update(i[:8] for i in ids if isinstance(i, str))
            stamp = datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")
            additions = []
            for key, message_id in keyed:
                if message_id in known:
                    continue
                additions.append(json.dumps({"type": "user", "uuid": "11111111-1111-4111-8111-111111111111", "promptId": f"{message_id}-0000-4000-8000-000000000000",
                                             "promptSource": "sdk", "timestamp": stamp, "message": {"role": "user", "content": f"selftest manager message for {key}"}}))
                known.add(message_id)
            if additions:
                with path.open("a", encoding="utf-8", newline="\n") as f:
                    f.write("".join(line + "\n" for line in additions))


def seed_marks(docs: Path, ts: str | None = None) -> None:
    """Fixture shorthand: the docs under `docs` spell item state and away markers as `State:` / `! AWAY` lines (readable in the fixture); the shipped
    0.1.20_state_ledger parser turns them into the ledger rows the tools read. The lines stay in the docs as prose; a row equal to the node's current
    mark is not appended, so a fixture re-seeds after editing a line."""
    import importlib.util

    spec = importlib.util.spec_from_file_location("state_ledger", TOOLS.parents[2] / "migrations" / "0.1.20_state_ledger.py")
    mig = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mig)  # type: ignore[union-attr]
    ledger = docs / PRIVATE / ".ledger.jsonl"
    rows = [json.loads(x) for x in ledger.read_text(encoding="utf-8").splitlines() if x.strip()] if ledger.is_file() else []
    state = {r["node"]: r.get("value") for r in rows if r.get("t") == "state"}
    away = {(r["node"], r.get("date"), r.get("text")) for r in rows if r.get("t") == "away"}
    parsed = mig._rows(docs, mig._found(docs), mig._iso(time.time()))
    new = [r for r in parsed if (r["t"] == "state" and state.get(r["node"]) != r["value"]) or (r["t"] == "away" and (r["node"], r["date"], r["text"]) not in away)]
    lines = {r["node"] for r in parsed if r["t"] == "state"}
    new += [{"t": "state", "node": n, "value": None, "ts": mig._iso(time.time()), "session": None} for n, v in state.items() if v is not None and n not in lines]  # a line the fixture deleted
    for r in new if ts else []:
        r["ts"] = ts  # `ts`: every new row's time (default: git blame of the line, else now)
    ledger.parent.mkdir(parents=True, exist_ok=True)
    with open(ledger, "a", encoding="utf-8", newline="\n") as f:
        f.write("".join(json.dumps(r) + "\n" for r in new))


def bounded(args: list[str], cwd: Path | None = None, stdin: str | None = None, env: dict | None = None, encoding: str | None = None, timeout: float | None = None) -> subprocess.CompletedProcess:
    """The one way this suite starts a command: output read in the locale encoding, stdin sent as UTF-8, closed unless given (an inherited open one blocked a commit hook for 34 min),
    TimeoutExpired past `timeout` (CALL_TIMEOUT_S) with the whole tree killed (no pipes: a grandchild holding one would outlive the kill and block the read)."""
    enc = encoding or locale.getpreferredencoding(False)
    seed_test_messages(stdin, env)
    if RUNNING:
        RUNNING.write_text(f"{' '.join(map(str, args))} (cwd {cwd})", encoding="utf-8")
    data = None if stdin is None else stdin.replace("\n", os.linesep).encode("utf-8")
    timeout = timeout or CALL_TIMEOUT_S
    rc, out, err = run_no_pipes(args, timeout, data, encoding=enc, cwd=cwd, env=env)
    out, err = (t.replace("\r\n", "\n") for t in (out, err))
    if rc is None:
        raise subprocess.TimeoutExpired(args, timeout, out, err)
    return subprocess.CompletedProcess(args, rc, out, err)


def hung(what: str, e: subprocess.TimeoutExpired) -> str:
    """-> the failure line for a command bounded() killed."""
    return f"{what}: timeout after {e.timeout:g} s: {' '.join(map(str, e.cmd))}\n{(e.stderr or e.output or '')[-300:]}"


def run(args: list[str], cwd: Path, check: bool = False) -> subprocess.CompletedProcess:
    p = bounded(args, cwd)
    if VERBOSE:
        print(f"    $ {' '.join(args[:3])} ... -> {p.returncode}")
    if check and p.returncode != 0:
        raise SystemExit(f"setup command failed: {args}\n{p.stdout}\n{p.stderr}")
    return p


def tool(name: str, *args: str, cwd: Path) -> subprocess.CompletedProcess:
    return run(["uv", "run", str(TOOLS / name), *args], cwd)


def together(calls: list[tuple[Path, str]]) -> list[subprocess.CompletedProcess]:
    """`docs_state.py rec` once per (cwd, stdin), all at the same time."""
    from concurrent.futures import ThreadPoolExecutor
    with ThreadPoolExecutor(max_workers=len(calls)) as ex:
        return list(ex.map(lambda c: bounded(["uv", "run", str(TOOLS / "docs_state.py"), "rec"], *c), calls))


def check(name: str, condition: bool, detail: str = "") -> None:
    print(f"  {'PASS' if condition else 'FAIL'}  {name}")
    if not condition:
        FAILURES.append(f"{name}{(': ' + detail) if detail else ''}")
        if detail:
            print(f"        {detail}")


def new_project(root: Path) -> None:
    """A minimal project: git, a package, one annotated function."""
    (root / "src" / "demo").mkdir(parents=True)
    (root / "pyproject.toml").write_text('[project]\nname = "demo"\n', encoding="utf-8")
    run(["git", "init", "-q", "."], root, check=True)
    run(["git", "config", "user.email", "t@example.com"], root, check=True)
    run(["git", "config", "user.name", "t"], root, check=True)


SOURCE = '''"""What the module does.

@@ module-level note: measured 41.2 ms on the reference host
"""

# Declared on purpose: a private function outside `__all__` still keys its note.
__all__ = ["WINDOW", "widen", "Reader", "Config"]

from dataclasses import dataclass

WINDOW: int = 4096
"""What the constant is.

@@ attribute note
"""


def widen(x: int) -> int:
    """Return the widened value.

    @@ first note about widen
    @@ second note about widen
    """
    return x * 2


def _private(x: int) -> int:
    """Internal helper.

    @@ a note on a private symbol
    """
    return x


class Reader:
    """Reads."""

    def read(self) -> int:
        """Read one.

        @@ a note on a method
        """
        return 1

    @property
    def size(self) -> int:
        """How many are readable.

        @@ a note on a property
        """
        return 2


@dataclass
class Config:
    """Settings."""

    flag: bool = False
    """Whether to flag.

    @@ a note on a defaulted field
    """
'''

TOOL_SOURCE = '''#!/usr/bin/env python
"""A demo command-line tool.

@@ a trap about this tool

Default: dry-run
"""
import argparse


def main() -> int:
    p = argparse.ArgumentParser()
    p.add_argument("--execute", action="store_true")
    p.parse_args()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
'''


JAVA_SOURCE = '''/**
 * File-level Javadoc.
 * @@ file note: reads the telemetry table
 */
package demo;

import java.util.List;

/**
 * A Thing does things.
 *
 * @@ class note: the cache is per-request
 */
@Service
public class Thing<T> extends Base {
    /** Upper bound. @@ mid-line is prose, not a marker */
    private static final int MAX = 3, MIN = 1;

    /** @@ pure note on a field */
    @Autowired
    private Base base;

    @Override
    public List<String> run(int a, java.util.Map<String, T> b) {
        return null;
    }

    /**
     * Overload.
     * @@ the no-arg form is what the scheduler calls
     * @@replace second marker replaces the first
     */
    public void run() {
        int x = 1;
        int y = 2;
    }

    Thing(int x) {}

    static class Inner {
        /**
         * Human text stays.
         * @@ tried int here, overflowed
         */
        void g() {}
    }

    enum E { /** @@ A is the default */ A, B; void h() {} }

    record R(int x, String y) { R { } }
}
'''


def java_leg(root: Path) -> None:
    """The same lifecycle through the Java backend: Javadoc markers, a `.note` file, stale/lost/stranded, a rename carried across."""
    src_dir = root / "src" / "main" / "java" / "demo"
    src_dir.mkdir(parents=True)
    src = src_dir / "Thing.java"
    src.write_text(JAVA_SOURCE, encoding="utf-8")
    N = "notes.py"

    print("\njava: extraction")
    dry = tool(N, "extract", cwd=root)
    seen = [line.split()[1] for line in dry.stdout.splitlines() if line.startswith(("append", "replace"))]
    check("every Javadoc marker is seen, and only markers", len(seen) == 7 and "Thing.MAX" not in "".join(seen), dry.stdout)
    check("an overloaded method is keyed by its parameter types", any(s.endswith(".run()") for s in seen), str(seen))
    check("a same-line Javadoc on an enum constant is seen", any(s.endswith(".E.A") for s in seen), str(seen))
    check("java markers count as pending", tool(N, "pending", cwd=root).returncode == 1)
    written = tool(N, "extract", "--write", cwd=root)
    check("java extraction writes", written.returncode == 0, written.stdout + written.stderr)
    note_path = root / "docs" / NOTES / "src" / "main" / "java" / "demo" / "Thing.java.note"
    check("the java .note mirrors the repository", note_path.is_file(), str(list((root / "docs").rglob("*"))))
    note = note_path.read_text(encoding="utf-8") if note_path.is_file() else ""
    check("every java note under its symbol, in source order, a replaced one keeping only the replacement", note == (
        "## <module>\nfile note: reads the telemetry table\n\n"
        "## Thing\nclass note: the cache is per-request\n\n"
        "## Thing.base\npure note on a field\n\n"
        "## Thing.run()\nsecond marker replaces the first\n\n"
        "## Thing.Inner.g\ntried int here, overflowed\n\n"
        "## Thing.E.A\nA is the default\n"), note)
    after = src.read_text(encoding="utf-8")
    check("the java source keeps its human Javadoc", "Human text stays." in after and "A Thing does things." in after, after)
    check("a Javadoc that was only a note is gone, code intact", "/** @@" not in after and "private Base base;" in after and "enum E { A, B;" in after, after)
    check("mid-line `@@` is left as prose", "mid-line is prose" in after, after)
    check("nothing is pending once extracted; prose `@@` does not count", tool(N, "pending", cwd=root).returncode == 0)

    print("\njava: drift")
    body = after.replace("int y = 2;", "int y = 3;").replace("private Base base;", "private Base core;")
    src.write_text(body, encoding="utf-8")
    stale = tool(N, "stale", cwd=root).stdout
    check("an edited body reports STALE", "STALE   src/main/java/demo/Thing.java#Thing.run()" in stale, stale)
    check("a renamed field reports LOST", "LOST    src/main/java/demo/Thing.java#Thing.base" in stale, stale)
    tool(N, "ok", "--all", "--write", cwd=root)
    tool(N, "move", "src/main/java/demo/Thing.java#Thing.base", "src/main/java/demo/Thing.java#Thing.core", "--write", cwd=root)
    check("ok + move clear the report", "0 stale, 0 lost, 0 stranded" in tool(N, "stale", cwd=root).stdout)

    run(["git", "add", "-A"], root, check=True)
    run(["git", "commit", "-qm", "java"], root, check=True)
    (src_dir / "util").mkdir()
    run(["git", "mv", "src/main/java/demo/Thing.java", "src/main/java/demo/util/Thing2.java"], root, check=True)
    stale = tool(N, "stale", cwd=root).stdout
    check("a moved file reports STRANDED with a git proposal", "STRANDED src/main/java/demo/Thing.java" in stale and "git: file rename" in stale, stale)
    accepted = tool(N, "renames", "--accept", "--write", cwd=root).stdout
    # 7 markers, 6 notes: `@@replace` folded two markers on `run()` into one note.
    moved = root / "docs" / NOTES / "src" / "main" / "java" / "demo" / "util" / "Thing2.java.note"
    heads = [ln for ln in moved.read_text(encoding="utf-8").splitlines() if ln.startswith("## ")] if moved.is_file() else []
    check("accepting the proposal carries every note", sorted(heads) == ["## <module>", "## Thing", "## Thing.E.A", "## Thing.Inner.g", "## Thing.core", "## Thing.run()"] and "kept" not in accepted, f"{heads}\n{accepted}")
    check("the old .note file is retired", not note_path.exists() and "0 stranded" in tool(N, "stale", cwd=root).stdout)


# One marked item per key row of `_lang_rust.py`'s table; the expected `.note` below spells every key literally.
RUST_SOURCE = '''//! Demo crate.
//! @@ file: the crate root note

/// Config holder.
/// @@ struct: owns the config
#[derive(Debug)]
pub struct Config<T> {
    /// @@ field: seconds, not millis
    pub timeout: u64,
    /// @@ raw field: `r#` is not part of the key
    pub r#type: T,
}

impl<T> Config<T> {
    /// @@ inherent: builds the default
    pub fn new() -> Self { todo!() }

    /// Same name as the field.
    /// @@ method: reads the field back
    pub fn timeout(&self) -> u64 { self.timeout }
}

impl<T> Default for Config<T> {
    /// @@ trait impl: qualified by the trait
    fn default() -> Self { todo!() }
}

/// @@ enum: Fast skips the checksum
pub enum Mode {
    /// @@ variant: the default
    Fast,
    Slow,
}

/// @@ union: both views alias
pub union Bits {
    /// @@ union field
    pub raw: u32,
    pub half: [u16; 2],
}

/// @@ trait: implemented by every reader
pub trait Source {
    /// @@ assoc type
    type Item;
    /// @@ assoc const
    const LIMIT: usize;
    /// @@ trait method: blocks
    fn read(&self) -> Self::Item;
}

/// @@ alias: shared handle
pub type Handle = std::sync::Arc<u8>;

/// @@ const: bytes
pub const MAX: usize = 4;
/// @@ static: process-wide
pub static COUNTER: u8 = 0;
/// @@ anonymous const: no key, stays in the source
const _: () = ();

/// @@ free fn: entry point
pub fn run() {}

/// @@ raw fn
pub fn r#match() {}

/// @@ macro: expands twice
macro_rules! shout {
    () => {};
}

pub mod inner {
    //! @@ inline mod: its own note
    /// @@ mod fn
    pub fn helper() {}
}

/// @@ unix flavour
#[cfg(unix)]
pub fn platform() {}

/// @@ windows flavour
#[cfg(windows)]
pub fn platform() {}

pub struct Level;

impl From<u8> for Level {
    /// @@ from u8
    fn from(_: u8) -> Self { Level }
}

impl From<u16> for Level {
    /// @@ from u16
    fn from(_: u16) -> Self { Level }
}

unsafe extern "C" {
    /// @@ ffi fn
    pub fn puts();
    /// @@ unread: the grammar has no `safe fn`
    safe fn getpid() -> i32;
}
'''

RUST_KEYS = [
    "<module>", "Config", "Config.$timeout", "Config.$type", "Config.new", "Config.timeout", "Config<Default>.default",
    "Mode", "Mode.Fast", "Bits", "Bits.$raw", "Source", "Source.Item", "Source.LIMIT", "Source.read", "Handle", "MAX", "COUNTER",
    "run", "match", "shout!", "inner", "inner.helper", "platform[cfg(unix)]", "platform[cfg(windows)]",
    "Level<From<u8>>.from", "Level<From<u16>>.from", "puts",
]
RUST_NOTES = [
    "file: the crate root note", "struct: owns the config", "field: seconds, not millis", "raw field: `r#` is not part of the key",
    "inherent: builds the default", "method: reads the field back", "trait impl: qualified by the trait",
    "enum: Fast skips the checksum", "variant: the default", "union: both views alias", "union field",
    "trait: implemented by every reader", "assoc type", "assoc const", "trait method: blocks", "alias: shared handle",
    "const: bytes", "static: process-wide", "free fn: entry point", "raw fn", "macro: expands twice",
    "inline mod: its own note", "mod fn", "unix flavour", "windows flavour", "from u8", "from u16", "ffi fn",
]


def rust_leg(root: Path) -> None:
    """The Rust backend end to end: every key row from `///` / `//!` runs into a `.note`, the source keeps its human half, a file the grammar reads in part keeps its clean items and says so, a CRLF file keeps its line endings."""
    src_dir = root / "crates" / "demo" / "src"
    src_dir.mkdir(parents=True)
    src = src_dir / "lib.rs"
    src.write_text(RUST_SOURCE, encoding="utf-8", newline="\n")
    crlf = src_dir / "crlf.rs"
    crlf.write_bytes(b"/// kept\r\n/// @@ crlf note\r\n/// second line\r\npub fn f() {}\r\n")
    N = "notes.py"

    print("\nrust: extraction")
    dry = tool(N, "extract", cwd=root)
    seen = [line.split()[1] for line in dry.stdout.splitlines() if line.startswith(("append", "replace"))]
    check("every marker on a keyed item is seen: 28 + the CRLF file's", len(seen) == 29, dry.stdout)
    written = tool(N, "extract", "--write", cwd=root)
    check("rust extraction writes", written.returncode == 0 and "wrote 2 .note files" in written.stdout, written.stdout + written.stderr)
    note_dir = root / "docs" / NOTES / "crates" / "demo" / "src"
    note = (note_dir / "lib.rs.note").read_text(encoding="utf-8") if (note_dir / "lib.rs.note").is_file() else ""
    check("every key row files its note under its literal key, in source order", note == "\n".join(f"## {k}\n{t}\n" for k, t in zip(RUST_KEYS, RUST_NOTES, strict=True)), note)
    after = src.read_text(encoding="utf-8")
    check("the source keeps its human doc lines", "/// Config holder.\n#[derive(Debug)]" in after and "/// Same name as the field.\n    pub fn timeout" in after and "//! Demo crate.\n" in after, after)
    check("a doc that was only a note is gone, code intact", "pub struct Config<T> {\n    pub timeout: u64,\n    pub r#type: T,\n}" in after and "pub mod inner {\n    pub fn helper() {}\n}" in after, after)
    check("`const _` and an item inside an ERROR range keep their marker and have no key", after.count("@@") == 2 and "no key" in after and "the grammar has no `safe fn`" in after, after)
    check("the CRLF file keeps its line endings", crlf.read_bytes() == b"/// kept\r\npub fn f() {}\r\n", repr(crlf.read_bytes()))
    check("its note text is the lines between the marker and the end of the block", "## f\ncrlf note\nsecond line\n" in (note_dir / "crlf.rs.note").read_text(encoding="utf-8"))
    check("nothing is pending once extracted; the two unkeyed markers are not notes", tool(N, "pending", cwd=root).returncode == 0)

    print("\nrust: query round trip + drift")
    queried = tool(N, "query", "--all", cwd=root).stdout
    check("query reads each note back under its key", all(f"=== crates/demo/src/lib.rs#{k} ===\n{t}\n" in queried for k, t in zip(RUST_KEYS[1:], RUST_NOTES[1:], strict=True)), queried)
    stale = tool(N, "stale", cwd=root).stdout
    check("a file read in part says so, with the lines", "PARTIAL crates/demo/src/lib.rs\n        unparsed lines, no keys there: " in stale and "0 stale, 0 lost, 0 stranded" in stale, stale)
    body = after.replace("pub fn run() {}", "pub fn run() { () }").replace("pub timeout: u64", "pub secs: u64")
    src.write_text(body, encoding="utf-8", newline="\n")
    stale = tool(N, "stale", cwd=root).stdout
    check("an edited fn reports STALE, a renamed field LOST", "STALE   crates/demo/src/lib.rs#run" in stale and "LOST    crates/demo/src/lib.rs#Config.$timeout" in stale, stale)


C_HEADER = """/** @@ file note */
#include <stddef.h>
extern "C" {
/** Public name.
 * @@ prototype note
 */
char *lookup(int id);
}
typedef struct { int n; } Count;
typedef struct Tag { int n; } Alias, *AliasPtr;
typedef int (*Callback)(int);
enum Mode { OFF, ON };
int (*variable)(int);
#if FAST
int run(void);
#else
int run(void);
#endif
int forward(void);
/** @@ shared prototype */ int forward(void);
struct Pending;
struct Pending;
typedef unsigned Size;
typedef unsigned Size;
"""
C_HEADER_KEYS = ["lookup", "Count", "Alias", "AliasPtr", "Tag", "Callback", "Mode", "run[if=FAST]", "run[if=FAST,else]", "forward", "Pending", "Size"]
C_SOURCE = """int value(void);
/** @@ definition note */ int value(void) {
    struct Local { int n; };
    return BOGUS @;
}
/** @@ unreadable */ int broken(@);
int (*factory(void))(int) { return 0; }
int value(void);
/** @@ attributed note */ static IRAM_ATTR void recover(void *p, size_t n _unused_) {
    const char *delims = "} /*";
    char open = '{'; // }
#define OPEN_BRACE \\
    {
    BODY_CALL(p); /* } */
}
/** @@ unverified */ int uncertain(void) {
    @;
#if LEFT
    {
#endif
    }
}
"""


def c_leg(tmp: Path) -> None:
    """C hidden notes and graph intake share declaration keys and exact source spans."""
    root = git_repo(tmp / "c-proj")
    (root / "docs" / PRIVATE).mkdir(parents=True)
    header, source = root / "api.h", root / "api.c"
    header.write_bytes(C_HEADER.replace("\n", "\r\n").encode())
    source.write_bytes(C_SOURCE.encode())
    around = tool("docs_graph.py", "around", "api.c#value", cwd=root)
    check("C intake selects the definition after its prototype", around.stdout.splitlines()[:2] == ["node api.c#value code L2-5", "read: Read api.c offset=2 limit=4"], around.stdout + around.stderr)
    around = tool("docs_graph.py", "around", "api.h#lookup", cwd=root)
    check("header prototype spans only its declaration", around.stdout.splitlines()[:2] == ["node api.h#lookup code L7-7", "read: Read api.h offset=7 limit=1"], around.stdout + around.stderr)
    around = tool("docs_graph.py", "around", "api.h#forward", cwd=root)
    check("repeated prototype keeps its first span", around.stdout.splitlines()[:1] == ["node api.h#forward code L19-19"], around.stdout + around.stderr)
    around = tool("docs_graph.py", "around", "api.c#recover", cwd=root)
    check("attribute macros leave the function's name and verified end intact", around.stdout.splitlines()[:1] == ["node api.c#recover code L9-15"], around.stdout + around.stderr)
    result = tool("notes.py", "extract", "--write", cwd=root)
    check("C extraction writes both stores", result.returncode == 0 and "wrote 2 .note files" in result.stdout, result.stdout + result.stderr)
    expected = C_HEADER.replace("/** @@ file note */\n", "").replace("/** Public name.\n * @@ prototype note\n */", "/** Public name. */").replace("/** @@ shared prototype */ ", "")
    check("C strip preserves all other header bytes including CRLF", header.read_bytes() == expected.replace("\n", "\r\n").encode())
    clean = C_SOURCE.replace("/** @@ definition note */ ", "").replace("/** @@ attributed note */ ", "")
    check("C strip removes only the verified functions' marked comments", source.read_bytes() == clean.encode())
    notes = tool("notes.py", "query", "--all", cwd=root)
    for key, body in [("api.h", "file note"), ("api.h#lookup", "prototype note"), ("api.h#forward", "shared prototype"), ("api.c#value", "definition note"), ("api.c#recover", "attributed note")]:
        check(f"C note under {key}", f"=== {key} ===\n{body}\n" in notes.stdout, notes.stdout + notes.stderr)
    stale = tool("notes.py", "stale", cwd=root)
    check("C stale lists only the broken prototype and unverified function", "PARTIAL api.c\n        unparsed lines, no keys there: 6, 16-22\n" in stale.stdout, stale.stdout + stale.stderr)


THING_JAVA = "package demo;\n\npublic class Thing {\n    public int run() {\n        return 1;\n    }\n}\n"
THING_MARKED = THING_JAVA.replace("    public int run", "    /** @@ the scheduler calls this without arguments */\n    public int run")
HOST_JAVA = "package host;\n\npublic class Host {\n    public void go() {}\n}\n"
HOST_MARKED = HOST_JAVA.replace("    public void go", "    /** @@ NOTE */\n    public void go")


def code_root_leg(tmp: Path) -> None:
    """A project whose code lives in another repository: its notes under `@code/`, extraction from a worktree of it, `stale` against the primary checkout only."""
    print("\ncode root: @code/ keys, --checkout, primary-only judgement")
    N = "notes.py"
    proj, code, wt = tmp / "cr-proj", tmp / "cr-code", tmp / "cr-wt"
    thing = Path("src/main/java/demo/Thing.java")
    declared = proj / "docs" / PRIVATE / ".code-root"
    declared.parent.mkdir(parents=True)  # no .git in the project: a host dir whose corpus is the marker (docs on the host, code in another repo)
    declared.write_text(f"{code}\n", encoding="utf-8")
    (proj / "scripts").mkdir()
    (proj / "scripts" / "Host.java").write_text(HOST_MARKED.replace("NOTE", "host trap: the exit code is swallowed"), encoding="utf-8")
    git_repo(code)
    (code / thing.parent).mkdir(parents=True)
    (code / thing).write_text(THING_JAVA, encoding="utf-8")
    (code / "scripts").mkdir()
    (code / "scripts" / "Host.java").write_text(HOST_JAVA, encoding="utf-8")  # same relative path as the project's own file
    run(["git", "add", "-A"], code, check=True)
    run(["git", "commit", "-qm", "base"], code, check=True)
    run(["git", "worktree", "add", "-q", str(wt), "-b", "feature"], code, check=True)
    (wt / thing).write_text(THING_MARKED, encoding="utf-8")
    hub = proj / "docs" / NOTES
    index_path = hub / ".notes-index.json"

    dry = tool(N, "extract", "--checkout", str(wt), cwd=proj)
    seen = sorted(line.split()[1] for line in dry.stdout.splitlines() if line.startswith("append"))
    check("--checkout reads the worktree's markers and the project's own", seen == ["@code/src/main/java/demo/Thing.java#Thing.run", "scripts/Host.java#Host.go"], dry.stdout + dry.stderr)
    pending = tool(N, "pending", cwd=proj)
    check("without --checkout the code root's primary checkout is read, and holds no marker", pending.returncode == 1 and "@code" not in pending.stdout, pending.stdout + pending.stderr)
    written = tool(N, "extract", "--checkout", str(wt), "--write", cwd=proj)
    check("extraction from the worktree writes", written.returncode == 0, written.stdout + written.stderr)
    check("the code-root note is filed under @code/, mirroring the checkout", (hub / "@code" / thing.with_name(thing.name + ".note")).is_file(), str(sorted(p.relative_to(hub) for p in hub.rglob("*.note"))))
    check("the project file's note keeps its project-relative key", (hub / "scripts" / "Host.java.note").is_file() and not (hub / "src").exists(), str(sorted(p.relative_to(hub) for p in hub.rglob("*.note"))))
    keys = sorted(json.loads(index_path.read_text(encoding="utf-8"))) if index_path.is_file() else []
    check("the index keys follow the notes tree", keys == ["@code/src/main/java/demo/Thing.java", "scripts/Host.java"], str(keys))
    check("the worktree source is stripped, the primary checkout untouched", (wt / thing).read_text(encoding="utf-8") == THING_JAVA and (code / thing).read_text(encoding="utf-8") == THING_JAVA)

    print("\ncode root: stale judges the primary checkout only")
    base = tool(N, "stale", cwd=proj).stdout
    check("a fresh extraction is not stale", "0 stale, 0 lost, 0 stranded" in base, base)
    (wt / thing).write_text(THING_JAVA.replace("return 1", "return 2"), encoding="utf-8")
    check("an edit in the worktree is not judged", "0 stale, 0 lost, 0 stranded" in tool(N, "stale", cwd=proj).stdout)
    (code / thing).write_text(THING_JAVA.replace("return 1", "return 3"), encoding="utf-8")
    edited = tool(N, "stale", cwd=proj).stdout
    check("an edit in the primary checkout is", "STALE   @code/src/main/java/demo/Thing.java#Thing.run\n" in edited, edited)
    tool(N, "ok", "--all", "--write", cwd=proj)
    (wt / thing).write_text(THING_JAVA, encoding="utf-8")

    print("\ncode root: one relative path, two files")
    (wt / "scripts" / "Host.java").write_text(HOST_MARKED.replace("NOTE", "code-root note"), encoding="utf-8")
    run(["git", "add", "scripts/Host.java"], wt, check=True)
    (wt / thing).write_text(THING_MARKED, encoding="utf-8")  # unstaged: --staged must not see it
    staged = tool(N, "pending", "--checkout", str(wt), "--staged", cwd=proj)
    check("pending --staged reads the worktree's own index", staged.returncode == 1 and "@code/scripts/Host.java" in staged.stdout and "Thing" not in staged.stdout, staged.stdout + staged.stderr)
    (wt / thing).write_text(THING_JAVA, encoding="utf-8")
    tool(N, "extract", "--checkout", str(wt), "--write", cwd=proj)
    index = json.loads(index_path.read_text(encoding="utf-8"))
    check("scripts/Host.java of the project and of the code root are two keys",
          "host trap" in json.dumps(index.get("scripts/Host.java")) and "code-root note" in json.dumps(index.get("@code/scripts/Host.java")), str(index))

    print("\ncode root: a rename in the code root pairs under @code/")
    run(["git", "mv", str(thing), "src/main/java/demo/Thing2.java"], code, check=True)
    moved = tool(N, "stale", cwd=proj).stdout
    check("the staged rename is proposed with @code/ keys",
          "STRANDED @code/src/main/java/demo/Thing.java" in moved and "-> @code/src/main/java/demo/Thing2.java" in moved, moved)
    accepted = tool(N, "renames", "--accept", "--write", cwd=proj).stdout
    check("accepting it re-files the note", "kept" not in accepted and (hub / "@code" / "src/main/java/demo/Thing2.java.note").is_file() and not (hub / "@code" / thing.with_name(thing.name + ".note")).exists(), accepted)

    print("\ncode root: refusals")
    foreign = git_repo(tmp / "cr-foreign")
    (foreign / "Other.java").write_text(HOST_JAVA, encoding="utf-8")
    refused = tool(N, "pending", "--checkout", str(foreign), cwd=proj)
    check("a checkout of another repository is refused", refused.returncode != 0 and "not a worktree of the code root" in refused.stdout + refused.stderr, refused.stdout + refused.stderr)
    declared.write_text(f"{tmp / 'cr-missing'}\n", encoding="utf-8")
    gone = tool(N, "pending", cwd=proj)
    check("a code root that is not a directory is an error, not an empty tree", gone.returncode != 0 and "is not a directory" in gone.stdout + gone.stderr, gone.stdout + gone.stderr)
    declared.write_text(f"{code}\n", encoding="utf-8")
    (proj / "@code").mkdir()
    (proj / "@code" / "Bad.java").write_text(HOST_JAVA, encoding="utf-8")
    clash = tool(N, "pending", cwd=proj)
    check("a project directory named @code is refused", clash.returncode != 0 and "collides" in clash.stdout + clash.stderr, clash.stdout + clash.stderr)


def worktree_gate_leg(tmp: Path) -> None:
    """Started in a linked worktree, extract / pending / the commit gate read that worktree: its markers and staged set, never the main checkout's."""
    print("\nworktree cwd: the gate judges the commit being made")
    N = "notes.py"
    proj, wt = git_repo(tmp / "wg-proj"), tmp / "wg-wt"
    (proj / "src").mkdir()
    (proj / "src" / "m.py").write_text("def f():\n    return 1\n", encoding="utf-8")
    (proj / "src" / "other.py").write_text("def g():\n    return 2\n", encoding="utf-8")
    run(["git", "add", "-A"], proj, check=True)
    run(["git", "commit", "-qm", "base"], proj, check=True)
    tool("git_hooks.py", "--init", cwd=proj)
    run(["git", "worktree", "add", "-q", str(wt), "-b", "feature"], proj, check=True)
    marked = 'def g():\n    """@@ main checkout note"""\n    return 2\n'
    (proj / "src" / "other.py").write_text(marked, encoding="utf-8")  # the PM's staged marker: no business of a worktree commit
    run(["git", "add", "src/other.py"], proj, check=True)
    (wt / "src" / "m.py").write_text('def f():\n    """@@ worktree note"""\n    return 3\n', encoding="utf-8")
    run(["git", "add", "src/m.py"], wt, check=True)
    staged = tool(N, "pending", "--staged", cwd=wt)
    check("pending --staged in a worktree sees its staged marker only", staged.returncode == 1 and "src/m.py#f" in staged.stdout and "src/other.py" not in staged.stdout, staged.stdout + staged.stderr)
    commit = run(["git", "commit", "-qm", "marked"], wt)
    check("the commit gate refuses it", commit.returncode != 0 and "worktree note" in commit.stdout + commit.stderr, commit.stdout + commit.stderr)
    written = tool(N, "extract", "--write", cwd=wt / "src")
    note = proj / "docs" / NOTES / "src" / "m.py.note"
    check("extract from the worktree files the note in the main corpus", written.returncode == 0 and note.is_file() and note.read_text(encoding="utf-8") == "## f\nworktree note\n", written.stdout + written.stderr)
    check("and rewrites the worktree only", "@@" not in (wt / "src" / "m.py").read_text(encoding="utf-8") and (proj / "src" / "other.py").read_text(encoding="utf-8") == marked)
    run(["git", "add", "src/m.py"], wt, check=True)
    commit = run(["git", "commit", "-qm", "clean"], wt)
    check("the extracted commit lands although the main checkout has a staged marker", commit.returncode == 0, commit.stdout + commit.stderr)
    body = "".join(f"    x{i} = {i}\n" for i in range(12))  # enough unchanged lines for git to pair the rename
    (wt / "src" / "m.py").write_text(f"def f():\n{body}", encoding="utf-8")
    run(["git", "commit", "-qam", "body"], wt, check=True)
    run(["git", "mv", "src/m.py", "src/renamed.py"], wt, check=True)
    (wt / "src" / "renamed.py").write_text(f'def f():\n    """@@ note in a renamed file"""\n{body}', encoding="utf-8")
    run(["git", "add", "src/renamed.py"], wt, check=True)
    status = run(["git", "diff", "--cached", "--name-status"], wt).stdout
    staged = tool(N, "pending", "--staged", cwd=wt)
    check("a marker in a staged rename is pending", status.startswith("R") and staged.returncode == 1 and "src/renamed.py#f" in staged.stdout, status + staged.stdout + staged.stderr)
    (wt / "src" / "two words.py").write_text('def g():\n    """@@ note under a spaced name"""\n    return 1\n', encoding="utf-8")
    run(["git", "add", "src/two words.py"], wt, check=True)
    staged = tool(N, "pending", "--staged", cwd=wt)
    check("a marker in a staged path with a space is pending", staged.returncode == 1 and "src/two words.py#g" in staged.stdout, staged.stdout + staged.stderr)


# notes.py with one grammar made unimportable: argv = tools dir, then notes.py's own.
NO_JAVA = """import sys
sys.modules["tree_sitter_java"] = None
sys.path.insert(0, sys.argv.pop(1))
import notes
raise SystemExit(notes.main())
"""


def grammar_leg(tmp: Path) -> None:
    """A grammar that does not import refuses the run: the other language's write must not rebuild the index or digests without it."""
    print("\nmissing grammar: refused, nothing rewritten")
    proj = git_repo(tmp / "gm-proj")
    (proj / "src").mkdir()
    (proj / "src" / "Thing.java").write_text(THING_MARKED, encoding="utf-8")
    tool("notes.py", "extract", "--write", cwd=proj)
    (proj / "src" / "m.py").write_text('def f():\n    """@@ python note"""\n    return 1\n', encoding="utf-8")
    hub = proj / "docs" / NOTES
    before = [(hub / n).read_bytes() for n in (".notes-index.json", ".notes-hashes.json")]
    script = tmp / "no_java.py"
    script.write_text(NO_JAVA, encoding="utf-8")
    for command in (("stale",), ("extract", "--write")):
        done = run(["uv", "run", "--no-project", "--with-requirements", str(TOOLS / "notes.py"), "python", str(script), str(TOOLS), *command], proj)
        check(f"{command[0]} without the Java grammar fails naming it", done.returncode != 0 and "its grammar does not import" in done.stderr and "STRANDED" not in done.stdout, done.stdout + done.stderr)
    check("index, digests and the unextracted source are untouched",
          [(hub / n).read_bytes() for n in (".notes-index.json", ".notes-hashes.json")] == before and "@@" in (proj / "src" / "m.py").read_text(encoding="utf-8"))


def index_rename_leg(tmp: Path) -> None:
    """The untracked index is rebuilt when missing or older than a .note; a rename committed after the note was written is still proposed."""
    print("\nindex rebuild + committed rename")
    N = "notes.py"
    proj = git_repo(tmp / "ir-proj")
    (proj / "src").mkdir()
    (proj / "src" / "old.py").write_text('def f():\n    """@@ the note"""\n    a = 1\n    b = 2\n    c = 3\n    d = 4\n    return 1\n', encoding="utf-8")
    (proj / "doc.md").write_text("text\n", encoding="utf-8")
    run(["git", "add", "doc.md"], proj, check=True)
    run(["git", "commit", "-qm", "base"], proj, check=True)
    tool(N, "extract", "--write", cwd=proj)  # stamps a HEAD that does not hold old.py yet, as an extract before the commit does
    hub = proj / "docs" / NOTES
    index, hashes = hub / ".notes-index.json", hub / ".notes-hashes.json"
    index.unlink()
    stale = tool(N, "stale", cwd=proj)
    check("stale rebuilds a missing index", stale.returncode == 0 and "0 stale, 0 lost, 0 stranded" in stale.stdout and index.is_file(), stale.stdout + stale.stderr)
    note = hub / "src" / "old.py.note"
    note.write_text("## f\nedited by a pull\n", encoding="utf-8")
    os.utime(index, (note.stat().st_mtime - 10,) * 2)
    digests = hashes.read_bytes()
    tool(N, "query", "--all", cwd=proj)
    check("an index older than a .note is rebuilt by any command, digests untouched",
          json.loads(index.read_text(encoding="utf-8")) == {"src/old.py": {"src/old.py#f": "edited by a pull"}} and hashes.read_bytes() == digests, index.read_text(encoding="utf-8"))
    run(["git", "add", "-A", "src"], proj, check=True)
    run(["git", "commit", "-qm", "add old"], proj, check=True)
    run(["git", "mv", "src/old.py", "src/new.py"], proj, check=True)
    (proj / "src" / "new.py").write_text("def f():\n    a = 1\n    b = 2\n    c = 3\n    d = 4\n    return 2\n", encoding="utf-8")  # edited too: no body digest can pair it
    run(["git", "mv", "doc.md", "other.md"], proj, check=True)
    run(["git", "commit", "-qam", "rename"], proj, check=True)
    run(["git", "mv", "other.md", "third.md"], proj, check=True)  # staged non-source rename: once stopped the run
    stale = tool(N, "stale", cwd=proj)
    check("a committed rename is proposed", stale.returncode == 0 and "proposal: src/old.py\n               -> src/new.py  (git: file rename" in stale.stdout, stale.stdout + stale.stderr)
    (proj / "src" / "x.py").write_text('def h():\n    """@@ unrelated"""\n', encoding="utf-8")
    tool(N, "extract", "--write", cwd=proj)  # a write while the note is stranded keeps the rename base
    stale = tool(N, "stale", cwd=proj)
    check("and still is after an unrelated write", "-> src/new.py  (git: file rename" in stale.stdout, stale.stdout + stale.stderr)


def whole_file_move_leg(tmp: Path) -> None:
    """A whole-file move keeps, and names, each note the new file has no free place for: symbol gone, or another note already there."""
    print("\nwhole-file move: notes without a place stay")
    N = "notes.py"
    for how in ("move", "marker"):
        proj = git_repo(tmp / f"wfm-{how}")
        hub = proj / "docs" / NOTES / "src"
        hub.mkdir(parents=True)
        (proj / "src").mkdir()
        (proj / "src" / "new.py").write_text(('"""@@move src/old.py"""\n\n\n' if how == "marker" else "") + "def f():\n    return 1\n\n\ndef g():\n    return 2\n", encoding="utf-8")
        old, new = hub / "old.py.note", hub / "new.py.note"
        old.write_text("## f\nf trap\n\n## g\nold g trap\n\n## gone\ngone trap\n", encoding="utf-8")
        new.write_text("## g\nnew g trap\n", encoding="utf-8")
        args = ("move", "src/old.py", "src/new.py") if how == "move" else ("extract",)
        dry = tool(N, *args, cwd=proj)
        kept = [f"kept     src/old.py#{s}  (src/new.py#{s} {why}) in docs/{NOTES}/src/old.py.note" for s, why in (("g", "already has another note"), ("gone", "is no symbol there"))]
        check(f"{how}: the dry run names the notes that stay", dry.returncode == 0 and [ln for ln in dry.stdout.splitlines() if ln.startswith("kept")] == kept, dry.stdout + dry.stderr)
        done = tool(N, *args, "--write", cwd=proj)
        got = [p.read_text(encoding="utf-8") if p.is_file() else None for p in (old, new)]
        check(f"{how}: they stay in the old .note file, the rest is re-homed", done.returncode == 0 and "retired" not in done.stdout
              and got == ["## g\nold g trap\n\n## gone\ngone trap\n", "## f\nf trap\n\n## g\nnew g trap\n"], f"{got}\n{done.stdout}{done.stderr}")
        stale = tool(N, "stale", cwd=proj).stdout
        check(f"{how}: and are reported STRANDED", "STRANDED src/old.py" in stale and "0 stale, 0 lost, 1 stranded" in stale, stale)


def piped_utf8_leg(tmp: Path) -> None:
    """Piped text is UTF-8 whatever the host's code page: cp1252 forced on stdin, as on a Western Windows."""
    print("\npiped stdin is UTF-8")
    proj = git_repo(tmp / "pu-proj")
    hub = proj / "docs" / NOTES / "src"
    hub.mkdir(parents=True)
    (proj / "docs" / PRIVATE / ".project-docs").write_text("", encoding="utf-8")
    (proj / "docs" / PRIVATE / "plan").mkdir()
    (proj / "docs" / PRIVATE / "plan" / "p.md").write_text("# Plan\n\n## S1 First\ntext\n", encoding="utf-8")
    (proj / "src").mkdir()
    (proj / "src" / "a.py").write_text("def 新名():\n    return 1\n", encoding="utf-8")
    (hub / "a.py.note").write_text("## 舊名\ntrap\n", encoding="utf-8")
    env = {**os.environ, "PYTHONIOENCODING": "cp1252:replace"}
    text = "held 等待審查 é"
    rec = bounded(["uv", "run", str(TOOLS / "docs_state.py"), "rec"], proj, json.dumps({"state": {"plan/p.md#S1": text}}, ensure_ascii=False), env=env)
    ledger = proj / "docs" / PRIVATE / ".ledger.jsonl"
    got = [json.loads(ln).get("value") for ln in ledger.read_text(encoding="utf-8").splitlines()] if ledger.is_file() else []
    check("rec stores the text as sent", rec.returncode == 0 and got == [text], f"{got!r} {rec.stderr}")
    moved = bounded(["uv", "run", str(TOOLS / "notes.py"), "move", "--stdin", "--write"], proj, "src/a.py#舊名 src/a.py#新名\n", env=env)
    note = (hub / "a.py.note").read_text(encoding="utf-8")
    check("move --stdin finds the names as sent", moved.returncode == 0 and note == "## 新名\ntrap\n", f"{note!r} {moved.stderr}")


def same_stem_leg(tmp: Path) -> None:
    """`a.py` and `a.java` in one directory: two key paths, two `.note` files."""
    print("\nsame stem, two languages")
    proj = git_repo(tmp / "ss-proj")
    (proj / "src").mkdir()
    (proj / "src" / "a.py").write_text('def f():\n    """@@ python note"""\n    return 1\n', encoding="utf-8")
    (proj / "src" / "a.java").write_text("class a {\n    /** @@ java note */\n    void g() {}\n}\n", encoding="utf-8")
    written = tool("notes.py", "extract", "--write", cwd=proj)
    hub = proj / "docs" / NOTES / "src"
    got = {p.name: p.read_text(encoding="utf-8") for p in hub.glob("*.note")} if hub.is_dir() else {}
    check("each source file keeps its own notes", written.returncode == 0 and got == {"a.py.note": "## f\npython note\n", "a.java.note": "## a.g\njava note\n"},
          f"{got}\n{written.stdout}{written.stderr}")
    queried = tool("notes.py", "query", "--all", cwd=proj).stdout
    check("and its own keys", queried == "=== src/a.java#a.g ===\njava note\n\n=== src/a.py#f ===\npython note\n\n", queried)


# One item per key shape `_lang_rust` can emit beyond a plain path (generic collisions, non-path self types, macros, cfg suffixes, a cfg parent), then Java's overload spellings. Expected keys are literal.
SHAPES_RUST = """pub struct Config<T> { pub timeout: u64, t: T }
pub struct Foo<T>(T);
impl Foo<u32> { pub fn new() {} }
impl Foo<u64> { pub fn new() {} }
pub trait Source { fn read(&self); }
impl<'a> Source for &'a Config<u8> { fn read(&self) {} }
impl Source for [u8; 4] { fn read(&self) {} }
impl Source for (u8, u16) { fn read(&self) {} }
impl Source for *const u8 { fn read(&self) {} }
impl<T> Default for Config<T> { fn default() -> Self { todo!() } }
pub struct Level;
impl From<Vec<u8>> for Level { fn from(_: Vec<u8>) -> Self { Level } }
impl From<Vec<u16>> for Level { fn from(_: Vec<u16>) -> Self { Level } }
macro_rules! shout { () => {}; }
#[cfg(all(unix, not(target_os = "macos")))]
pub fn platform() {}
#[cfg(windows)]
pub fn platform() {}
#[cfg(feature = "a")]
#[cfg(unix)]
pub fn both() {}
#[cfg(windows)]
pub fn both() {}
#[cfg(unix)]
pub struct Gate { pub fd: i32 }
#[cfg(windows)]
pub struct Gate { pub handle: usize }
pub mod inner { pub fn helper() {} }
"""
SHAPES_RUST_KEYS = [
    "Config", "Config.$timeout", "Config.$t", "Foo", "Foo<u32>.new", "Foo<u64>.new", "Source", "Source.read",
    "&'aConfig<u8><Source>.read", "[u8;4]<Source>.read", "(u8,u16)<Source>.read", "*constu8<Source>.read", "Config<Default>.default",
    "Level", "Level<From<Vec<u8>>>.from", "Level<From<Vec<u16>>>.from", "shout!",
    'platform[cfg(all(unix,not(target_os="macos")))]', "platform[cfg(windows)]", 'both[cfg(all(feature="a",unix))]', "both[cfg(windows)]",
    "Gate[cfg(unix)]", "Gate[cfg(unix)].$fd", "Gate[cfg(windows)]", "Gate[cfg(windows)].$handle", "inner", "inner.helper",
]
SHAPES_JAVA = "class K<T> {\n    void run() {}\n    void run(int a, String... rest) {}\n    void put(java.util.Map<String, T> m) {}\n    void put(int[] a) {}\n    class In { void g() {} }\n}\n"
SHAPES_JAVA_KEYS = ["K", "K.run()", "K.run(int,String...)", "K.put(Map<String,T>)", "K.put(int[])", "K.In", "K.In.g"]


def citation_keys_leg(tmp: Path) -> None:
    """Every key shape a backend emits is citable, as a mention and as a link, and resolves to the symbol (one grammar for notes and citations)."""
    print("\nnote keys are citations")
    proj = git_repo(tmp / "ck-proj")
    (proj / "src").mkdir()
    cases = {"src/lib.rs": (SHAPES_RUST, SHAPES_RUST_KEYS), "src/K.java": (SHAPES_JAVA, SHAPES_JAVA_KEYS),
             "src/api.h": (C_HEADER, C_HEADER_KEYS), "src/api.c": (C_SOURCE, ["value[decl]", "value", "factory", "recover"]),
             "src/shapes.mjs": (JS_SHAPES, JS_SHAPES_KEYS), "src/legacy.cjs": (JS_LEGACY, JS_LEGACY_KEYS),
             "src/shapes.ts": (TS_SHAPES, TS_SHAPES_KEYS), "src/types.d.ts": (TS_DTS, TS_DTS_KEYS), "src/comp.tsx": (TS_TSX, TS_TSX_KEYS)}
    for rel, (source, _keys) in cases.items():
        (proj / rel).write_text(source, encoding="utf-8")
    emitted = run(["uv", "run", "--no-project", "--with-requirements", str(TOOLS / "notes.py"), "python", "-c",
                   "import json, sys; sys.path.insert(0, sys.argv[1]); from pathlib import Path; from _lang import backend_for; "
                   "print(json.dumps({f: [k for k in backend_for(Path(f)).parse(Path(f).read_text(encoding='utf-8')) if k] for f in sys.argv[2:]}))",
                   str(TOOLS), *cases], proj)
    got = json.loads(emitted.stdout or "{}")
    for rel, (_source, keys) in cases.items():
        check(f"{rel}: the backend emits exactly these keys", sorted(got.get(rel, [])) == sorted(keys), f"{got.get(rel)}\n{emitted.stderr}")
    run(["git", "add", "-A"], proj, check=True)
    run(["git", "commit", "-qm", "src"], proj, check=True)
    wanted = {(rel, key, form) for rel, (_s, keys) in cases.items() for key in keys for form in ("mention", "link")}
    doc = proj / "docs" / PRIVATE / "plan" / "p.md"
    doc.parent.mkdir(parents=True)
    doc.write_text("# p\n\n" + "".join(f"- `{rel}#{key}` and [x]({rel}#{key}).\n" for rel, (_s, keys) in cases.items() for key in keys)
                   + "- [no](src/lib.rs#Gate[cfg(none)].$fd), `src/lib.rs#12`, `src/lib.rs#<symbol>`.\n", encoding="utf-8")
    out = tool("docs_links.py", "check", "--json", f"docs/{PRIVATE}/plan/p.md", cwd=proj)
    rows = json.loads(out.stdout or '{"citations": []}')["citations"]
    ok = {(r["path"], r["symbol"], r["form"]) for r in rows if r["state"] == "OK"}
    check("each key parses and resolves in both forms", ok == wanted, f"missing {sorted(wanted - ok)}\nextra {sorted(ok - wanted)}\n{out.stderr}")
    other = [(r["symbol"], r["state"]) for r in rows if (r["path"], r["symbol"], r["form"]) not in wanted]
    check("a key no symbol has is UNRESOLVED; a line number or placeholder mention is no symbol", other == [("Gate[cfg(none)].$fd", "UNRESOLVED")], str(other))


def plain_worktree_leg(tmp: Path) -> None:
    """A project without .code-root whose own repo has a worktree: the worktree's notes key project-relative, as the primary's (`@code/` is for a declared code root only)."""
    print("\nplain worktree: project-relative keys, no @code/")
    N = "notes.py"
    proj, wt = tmp / "pw-proj", tmp / "pw-wt"
    thing = Path("src/main/java/demo/Thing.java")
    git_repo(proj)
    (proj / thing.parent).mkdir(parents=True)
    (proj / thing).write_text(THING_JAVA, encoding="utf-8")
    run(["git", "add", "-A"], proj, check=True)
    run(["git", "commit", "-qm", "base"], proj, check=True)
    run(["git", "worktree", "add", "-q", str(wt), "-b", "feature"], proj, check=True)
    (wt / thing).write_text(THING_MARKED, encoding="utf-8")
    dry = tool(N, "extract", "--checkout", str(wt), cwd=proj)
    seen = sorted(line.split()[1] for line in dry.stdout.splitlines() if line.startswith("append"))
    check("--checkout of a plain project's worktree reads its markers under the project's own keys", seen == ["src/main/java/demo/Thing.java#Thing.run"], dry.stdout + dry.stderr)


# The retired stub tree, written literally: what the stub-era extract left behind. Sources have moved on since -- two functions swapped, a field renamed away, one file gone -- so stub order and source order part.
STORE_PY = 'def second() -> int:\n    return 2\n\n\ndef first() -> int:\n    return 1\n'
STORE_PYI = ('"""module trap: cold start 3 s"""\n\n'
             'def first() -> int:\n    """\n    first trap\n    ## not a heading\n    """\n\n'
             'def second() -> int:\n    """second trap"""\n')
STORE_THING = 'package demo;\n\npublic class Thing {\n    private int limit = 3;\n\n    public void run() {}\n\n    public void stop() {}\n}\n'
STORE_THING_STUB = ('package demo;\n\npublic class Thing {\n'
                    '    /** retry bound */\n    private int max;\n'
                    '    /**\n     * run trap\n     * ## not a heading\n     * \\## already escaped\n     */\n    public void run();\n'
                    '    /** stop trap */\n    public void stop();\n}\n')
STORE_HOST_STUB = 'package host;\n\npublic class Host {\n    /** host trap */\n    public void go();\n}\n'
# Reads the store through notes.py's own reader; argv: tools dir, cwd: the fixture project.
STORE_READER = """import json, sys
sys.path.insert(0, sys.argv[1])
import notes
print(json.dumps({name: text for m in sorted(notes._note_paths()) for name, text in notes._store_read(m).items()}))
"""
STORE_THING_ID = "@code/src/main/java/demo/Thing.java#Thing"
STORE_NOTES = {
    STORE_THING_ID + ".run": "run trap\n## not a heading\n\\## already escaped",
    STORE_THING_ID + ".stop": "stop trap",
    STORE_THING_ID + ".max": "retry bound",
    "scripts/tool.py": "module trap: cold start 3 s",
    "scripts/tool.py#second": "second trap",
    "scripts/tool.py#first": "first trap\n## not a heading",
    "src/main/java/host/Host.java#Host.go": "host trap",
}


def note_store_leg(tmp: Path) -> None:
    """Retired stubs -> `.note` files: Python, Java and an `@code/` file, with literal file text, the reader's map and `query --all` on the store."""
    print("\nnote store: migrate-store from the retired stub tree")
    N = "notes.py"
    proj, code = tmp / "ns-proj", tmp / "ns-code"
    (proj / "docs" / PRIVATE).mkdir(parents=True)
    (proj / "docs" / PRIVATE / ".code-root").write_text(f"{code}\n", encoding="utf-8")
    git_repo(code)
    hub = proj / "docs" / NOTES
    for path, text in ((proj / "scripts" / "tool.py", STORE_PY), (code / "src" / "main" / "java" / "demo" / "Thing.java", STORE_THING),
                       (hub / "scripts" / "tool.pyi", STORE_PYI), (hub / "@code" / "src" / "main" / "java" / "demo" / "Thing.java", STORE_THING_STUB),
                       (hub / "src" / "main" / "java" / "host" / "Host.java", STORE_HOST_STUB)):
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text, encoding="utf-8")
    stubs = sorted(p for p in hub.rglob("*") if p.suffix in (".pyi", ".java"))
    before = [p.read_bytes() for p in stubs]
    store = [hub / "@code" / "src" / "main" / "java" / "demo" / "Thing.java.note", hub / "scripts" / "tool.py.note", hub / "src" / "main" / "java" / "host" / "Host.java.note"]
    check("before migration no command sees a stub's notes", tool(N, "query", "--all", cwd=proj).stdout == "no notes\n")

    dry = tool(N, "migrate-store", cwd=proj)
    listing = (f"docs/{NOTES}/@code/src/main/java/demo/Thing.java.note  (3 notes)\n    Thing.run\n    Thing.stop\n    Thing.max\n"
               f"docs/{NOTES}/scripts/tool.py.note  (3 notes)\n    <module>\n    second\n    first\n"
               f"docs/{NOTES}/src/main/java/host/Host.java.note  (1 notes)\n    Host.go\n"
               "\n7 notes in 3 files from 3 stubs; 0 other .note file(s) kept\nread-only; pass --write to write the .note files\n")
    check("migrate-store lists symbols per file, in source order", dry.stdout == listing, dry.stdout + dry.stderr)
    check("the dry run writes nothing", not list(hub.rglob("*.note")))
    planned = tool(N, "migrate-store", "--json", cwd=proj)
    check("--json is the plan as {note key: text}", planned.returncode == 0 and json.loads(planned.stdout or "null") == STORE_NOTES, planned.stdout + planned.stderr)

    migrated = tool(N, "migrate-store", "--write", cwd=proj)
    expected = [b"## Thing.run\nrun trap\n\\## not a heading\n\\\\## already escaped\n\n## Thing.stop\nstop trap\n\n## Thing.max\nretry bound\n",
                b"## <module>\nmodule trap: cold start 3 s\n\n## second\nsecond trap\n\n## first\nfirst trap\n\\## not a heading\n",
                b"## Host.go\nhost trap\n"]
    got = [p.read_bytes() if p.is_file() else None for p in store]
    check("--write writes one .note per annotated file, text literal", migrated.returncode == 0 and got == expected, f"{got}\n{migrated.stdout}{migrated.stderr}")
    check("the stubs are left as they were", [p.read_bytes() for p in stubs] == before and len(stubs) == 3)

    reader = tmp / "ns-reader.py"
    reader.write_text(STORE_READER, encoding="utf-8")

    def read_store() -> subprocess.CompletedProcess:
        return run(["uv", "run", "--no-project", "--with-requirements", str(TOOLS / N), "python", str(reader), str(TOOLS)], proj)

    back = read_store()
    check("the reader returns every note under its key", back.returncode == 0 and json.loads(back.stdout or "null") == STORE_NOTES, back.stdout + back.stderr)
    queried = tool(N, "query", "--all", cwd=proj).stdout
    blocks = [f"=== {name} ===\n{text}\n\n" for name, text in STORE_NOTES.items()]
    check("`query --all` reads the store, the source-less file included", all(b in queried for b in blocks) and len(queried) == sum(map(len, blocks)), queried)
    stale = tool(N, "stale", cwd=proj).stdout
    check("the source-less file reads STRANDED", "STRANDED src/main/java/host/Host.java" in stale, stale)

    print("\nnote store: refusals and reruns")
    for bad, message in (("## Host.go\na\n\n## Host.go\nb\n", "appears twice"), ("stray\n## Host.go\na\n", "before the first")):
        store[2].write_text(bad, encoding="utf-8")
        broken = read_store()
        check(f"a .note with a heading error is refused ({message})", broken.returncode != 0 and message in broken.stderr, broken.stdout + broken.stderr)
    store[2].write_bytes(expected[2])
    again = tool(N, "migrate-store", "--write", cwd=proj)
    check("a rerun changes nothing", again.returncode == 0 and [p.read_bytes() for p in store] == expected, again.stdout + again.stderr)
    # A user who updated and ran `extract` before the migration: the .note file it started is merged, never overwritten.
    store[1].write_bytes(expected[1] + b"\n## first.extra\nwritten after the update\n")
    (hub / "scripts" / "tool.pyi").unlink()
    kept = tool(N, "migrate-store", "--write", cwd=proj)
    check("a .note no stub feeds is kept as it is", kept.returncode == 0 and "1 other .note file(s) kept" in kept.stdout
          and store[1].read_bytes() == expected[1] + b"\n## first.extra\nwritten after the update\n", kept.stdout + kept.stderr)
    store[0].write_bytes(expected[0].replace(b"stop trap", b"stop trap, edited after the update"))
    clash = tool(N, "migrate-store", "--write", cwd=proj)
    check("a name stub and .note hold with different text is refused, store untouched", clash.returncode != 0 and "Thing.java#Thing.stop differ" in clash.stderr
          and b"edited after the update" in store[0].read_bytes(), clash.stdout + clash.stderr)


def docs_move_leg(tmp: Path) -> None:
    """A directory move that also changes depth, cited from outside and from inside itself."""
    print("\ndocs_move: a directory, one level deeper")
    root = tmp / "docs-proj"
    (root / "docs" / ".agent" / "plan" / "topic" / "evidence").mkdir(parents=True)
    (root / "private").mkdir()
    (root / "private" / "x.json").write_text("{}", encoding="utf-8")
    (root / "docs" / ".agent" / "STATUS.md").write_text(
        "Plan: [topic](plan/topic/README.md), evidence `docs/.agent/plan/topic/evidence/e.md`.\n"
        f"Absolute: {root.resolve()}{os.sep}docs{os.sep}.agent{os.sep}plan{os.sep}topic{os.sep}README.md, other tree {root.resolve()}2/docs/.agent/plan/topic/README.md.\n", encoding="utf-8")
    readme = root / "docs" / ".agent" / "plan" / "topic" / "README.md"
    readme.write_text(
        "See [evidence](./evidence/e.md) and [sibling](evidence/e.md). Uses `.worktreeinclude` and `.md` files.\n"
        "Back to [status](../../STATUS.md). Raw [data](../../../../private/x.json). Self `docs/.agent/plan/topic/README.md`.\n",
        encoding="utf-8")
    (root / "docs" / ".agent" / "plan" / "topic" / "evidence" / "e.md").write_text("Up [readme](../README.md).\n", encoding="utf-8")
    run(["git", "init", "-q"], root, check=True)
    out = tool("docs_move.py", "--write", ".agent/plan/topic:.agent/archive/old/topic", cwd=root)
    moved = root / "docs" / ".agent" / "archive" / "old" / "topic"
    text = (moved / "README.md").read_text(encoding="utf-8") if (moved / "README.md").is_file() else ""
    status_text = (root / "docs" / ".agent" / "STATUS.md").read_text(encoding="utf-8")
    check("the directory moved", (moved / "evidence" / "e.md").is_file(), out.stdout + out.stderr)
    # rel(old) from a file inside the moved directory is ".", and a "." prefix matched every
    # `.dotfile` token and every `./x` link -- 20 corrupted references in one real archive move.
    check("a `.dotfile` token inside the directory is not a path", "`.worktreeinclude`" in text and "`.md`" in text, text)
    check("an internal relative link stays as written", "](./evidence/e.md)" in text and "](evidence/e.md)" in text, text)
    check("an outbound link follows the new depth", "](../../../STATUS.md)" in text, text)
    check("an outbound link to a non-doc file follows too", "](../../../../../private/x.json)" in text, text)
    check("an absolute self-reference is rewritten", "`docs/.agent/archive/old/topic/README.md`" in text, text)
    check("a file inside links back unchanged", "](../README.md)" in (moved / "evidence" / "e.md").read_text(encoding="utf-8"))
    check("inbound references are rewritten", "](archive/old/topic/README.md)" in status_text
          and "`docs/.agent/archive/old/topic/evidence/e.md`" in status_text, status_text)
    check("an absolute path under the project root is respelled in its separators; a longer sibling root is not",
          f"{root.resolve()}{os.sep}docs{os.sep}.agent{os.sep}archive{os.sep}old{os.sep}topic{os.sep}README.md," in status_text
          and f"{root.resolve()}2/docs/.agent/plan/topic/README.md." in status_text, status_text)

    print("\ndocs_drift: an unreadable directory among the sources")
    # Python 3.11's Path.rglob raises on a dangling junction/symlink (a broken package-cache entry did it) and took the whole
    # drift run down; 3.13 skips it. Pinned to 3.11, the floor the tool declares, so this check can fire at all.
    (root / "scripts").mkdir()
    (root / "scripts" / "tool.py").write_text("def kept(): pass\n", encoding="utf-8")
    (root / "gone").mkdir()
    link = root / "scripts" / "broken"
    made = run(["cmd", "/c", "mklink", "/J", str(link), str(root / "gone")], root) if os.name == "nt" else None
    if os.name != "nt":
        os.symlink(root / "gone", link, target_is_directory=True)
    (root / "gone").rmdir()
    check("the dangling link exists", os.path.lexists(link), "" if made is None else made.stdout + made.stderr)
    # `uv run --isolated` still uses the script-keyed cached env (docs-drift-<hash> under environments-v2, measured: pyvenv.cfg flipped 3.13 -> 3.11), which concurrent 3.13 legs share;
    # switching it rebuilds in place -> access denied on Windows. Running as `python <file>` with --with takes the script out of the cached env: a throwaway env, same dependency as docs_drift.py's header.
    drift = run(["uv", "run", "--isolated", "--no-project", "--python", "3.11", "--with", "griffe>=1.0", "python", str(TOOLS / "docs_drift.py"), "--only", "stale-symbol"], root)
    check("drift survives it", "Traceback" not in drift.stderr and drift.returncode in (0, 1), drift.stderr[-800:])


def docs_archive_leg(tmp: Path) -> None:
    """--archive: mirrored targets for a file and a directory, refusals, and the ledger's node fields following the move."""
    print("\ndocs_move --archive: mirrored path, refusals, ledger")
    root = tmp / "archive-move-proj"
    agent = root / "docs" / PRIVATE
    (agent / "plan" / "x").mkdir(parents=True)
    (agent / "report").mkdir()
    (agent / "archive" / "report").mkdir(parents=True)
    (agent / "plan" / "x" / "a.md").write_text("---\nkind: plan\none_line: A\n---\n## S1 one\nState: queued\n", encoding="utf-8")
    (agent / "plan" / "x" / "b.md").write_text("Sibling [a](a.md#S1).\n", encoding="utf-8")
    (agent / "report" / "R1.md").write_text("## R1 r\n", encoding="utf-8")
    (agent / "report" / "R2.md").write_text("## R2 r\n", encoding="utf-8")
    (agent / "archive" / "report" / "R2.md").write_text("## R2 old\n", encoding="utf-8")
    (agent / "README.md").write_text("[r1](report/R1.md), [plan](plan/x/a.md#S1)\n", encoding="utf-8")
    rows = [{"t": "req", "id": 1, "text": "t", "at": f"{PRIVATE}/plan/x/a.md#S1"},
            {"t": "commit", "node": f"{PRIVATE}/plan/x/a.md#S1", "sha": "0" * 40},
            {"t": "dispatch", "id": "d", "nodes": [f"{PRIVATE}/plan/x/b.md", "src/y.py"]},
            {"t": "commit", "node": f"{PRIVATE}/plan/xy.md#S1", "sha": "1" * 40}]  # prefix twin of plan/x: must not move
    ledger = agent / ".ledger.jsonl"
    before = "".join(json.dumps(r) + "\n" for r in rows)
    ledger.write_text(before, encoding="utf-8")
    run(["git", "init", "-q"], root, check=True)
    dry = tool("docs_move.py", "--archive", f"{PRIVATE}/plan/x", cwd=root)
    check("--archive dry run: mirrored target, ledger fields counted, nothing changed",
          f"docs/{PRIVATE}/plan/x -> docs/{PRIVATE}/archive/plan/x" in dry.stdout and "3 node field(s)" in dry.stdout
          and (agent / "plan" / "x" / "a.md").is_file() and ledger.read_text(encoding="utf-8") == before, dry.stdout + dry.stderr)
    out = tool("docs_move.py", "--archive", "--write", f"{PRIVATE}/plan/x", f"{PRIVATE}/report/R1.md", cwd=root)
    got = [json.loads(ln) for ln in ledger.read_text(encoding="utf-8").splitlines()]
    check("--archive: a directory moves whole, a file to its mirror, kind kept",
          (agent / "archive" / "plan" / "x" / "b.md").is_file() and (agent / "archive" / "report" / "R1.md").is_file()
          and "kind: plan" in (agent / "archive" / "plan" / "x" / "a.md").read_text(encoding="utf-8"), out.stdout + out.stderr)
    index = (agent / "README.md").read_text(encoding="utf-8")
    check("--archive: inbound links follow", index == "[r1](archive/report/R1.md), [plan](archive/plan/x/a.md#S1)\n", index)
    check("ledger: node / at / nodes follow the move, anchors kept, other rows and fields untouched", got == [
        {**rows[0], "at": f"{PRIVATE}/archive/plan/x/a.md#S1"}, {**rows[1], "node": f"{PRIVATE}/archive/plan/x/a.md#S1"},
        {**rows[2], "nodes": [f"{PRIVATE}/archive/plan/x/b.md", "src/y.py"]}, rows[3]], str(got))
    for arg, why in ((f"{PRIVATE}/archive/plan/x", "already under"), (f"{PRIVATE}/report/R2.md", "already exists"), ("reference/pub.md", "is not under")):
        p = tool("docs_move.py", "--archive", "--write", arg, cwd=root)
        check(f"--archive refuses {arg}: {why}", p.returncode != 0 and why in p.stdout + p.stderr and (agent / "report" / "R2.md").is_file(), p.stdout + p.stderr)


def sparse_papers_leg(tmp: Path) -> None:
    """A worktree set's corpus member leaves paper sources out (worktree_set create): paper.py checks one paper out on its first call; docs_move of a paper dir
    moves its left-out source too (absent, `git rm` would keep it in the index) and rewrites a link into it."""
    print("\nsparse corpus member: paper.py and docs_move check left-out sources out")
    root = git_repo(tmp / "sparse-proj")
    (root / ".gitignore").write_text(f"/docs/{PRIVATE}/\n", encoding="utf-8")
    for args in (["add", "-A"], ["commit", "-qm", "base"], ["branch", "-M", "main"]):
        run(["git", *args], root, check=True)
    (root / "docs").mkdir()
    agent = git_repo(root / "docs" / PRIVATE)
    # most fetched papers hold nothing but source/: in the set their dir does not exist at all (git makes no empty dir)
    one, two, gone, studied = "trap_2508.21433", "trap_2508.30000", "gone_2603.3", "studied_2601.1"
    for rel, text in {f"papers/{one}/source/main.tex": "\\section{Sparse intro}\n", f"papers/{two}/source/main.tex": "\\section{Two}\n",
                      f"papers/{gone}/source/a.tex": "\\section{Moved}\n",
                      f"papers/{studied}/README.md": "study\n", f"papers/{studied}/source/main.tex": "\\section{Studied}\n",
                      "plan/a.md": f"See [the paper](../papers/{gone}/), [its source](../papers/{gone}/source/a.tex), [studied](../papers/{studied}/README.md).\n"}.items():
        (agent / rel).parent.mkdir(parents=True, exist_ok=True)
        (agent / rel).write_text(text, encoding="utf-8")
    for args in (["add", "-A"], ["commit", "-qm", "corpus"]):
        run(["git", *args], agent, check=True)
    made = run(["node", str(TOOLS.parents[2] / "tools" / "worktree_set.mjs"), "create", "s1", "--project", str(root)], root)
    wt = Path(made.stdout.strip().splitlines()[-1]) if made.returncode == 0 else root / "missing"
    member = wt / "docs" / PRIVATE
    check("the set's corpus member leaves paper sources out: a source-only paper has no dir", (member / f"papers/{studied}/README.md").is_file()
          and not (member / f"papers/{studied}/source").exists() and not (member / f"papers/{one}").exists(), made.stdout + made.stderr)

    # the docs tools in the set say what they say in main, before any source is checked out (paths of the set respelled as main's)
    for name, args in (("docs_drift", ("docs_drift.py",)), ("docs_links check", ("docs_links.py", "check")), ("docs_graph around", ("docs_graph.py", "around", f"{PRIVATE}/plan/a.md"))):
        in_main, in_set = tool(*args, cwd=root), tool(*args, cwd=wt)
        said = lambda p, base: (p.stdout + p.stderr).replace(str(base), "<root>").replace(str(base).replace(os.sep, "/"), "<root>")
        check(f"{name}: the set reports what main reports", (in_main.returncode, said(in_main, root)) == (in_set.returncode, said(in_set, wt)),
              f"main rc {in_main.returncode}:\n{said(in_main, root)[-1500:]}\nset rc {in_set.returncode}:\n{said(in_set, wt)[-1500:]}")

    out = tool("paper.py", "outline", "2508.21433", cwd=wt)
    check("paper.py outline of a source-only paper by a partial name checks out its source and reads it",
          out.returncode == 0 and "Sparse intro" in out.stdout and (member / f"papers/{one}/source/main.tex").is_file(), out.stdout + out.stderr)
    check("only that paper's source", not (member / f"papers/{two}").exists() and not (member / f"papers/{studied}/source").exists())
    amb = tool("paper.py", "outline", "trap", cwd=wt)
    check("an ambiguous name lists the matches and checks nothing out", amb.returncode != 0 and two in amb.stderr and not (member / f"papers/{two}").exists(), amb.stdout + amb.stderr)
    miss = tool("paper.py", "outline", "nope", cwd=wt)
    check("an unknown name lists every fetched paper, left-out ones included", miss.returncode != 0 and all(n in miss.stderr for n in (one, two, gone, studied)), miss.stdout + miss.stderr)
    for what, arg, cwd, paper in (("an absolute path, no dir on disk", str(member / "papers" / two), wt, two), ("a relative path", f"{PRIVATE}/papers/{studied}", wt / "docs", studied)):
        out = tool("paper.py", "outline", arg, cwd=cwd)
        check(f"paper.py outline of {what} to a paper whose source is left out", out.returncode == 0 and (member / "papers" / paper / "source/main.tex").is_file(), out.stdout + out.stderr)

    mv = tool("docs_move.py", "--write", f"{PRIVATE}/papers/{gone}:{PRIVATE}/archive/papers/{gone}", cwd=wt)
    for args in (["add", "-A", "--sparse"], ["commit", "-qm", "archive"]):
        run(["git", *args], member, check=True)
    tracked = run(["git", "ls-files", f"papers/{gone}", f"archive/papers/{gone}"], member).stdout.split()
    check("docs_move of a source-only paper dir moves its left-out source along: nothing stays in the index", tracked == [f"archive/papers/{gone}/source/a.tex"], mv.stdout + mv.stderr + repr(tracked))
    plan = (member / "plan/a.md").read_text(encoding="utf-8")
    check("links to the moved paper dir and into its source are rewritten", f"](../archive/papers/{gone}/)" in plan and f"](../archive/papers/{gone}/source/a.tex)" in plan, plan)


def docs_drift_external_leg(tmp: Path) -> None:
    """A name outside the corpus resolves from a declared external root, root-relative, and from no other place."""
    print("\ndocs_drift: external roots")
    root = tmp / "ext-proj"
    (root / "docs" / ".agent" / "report").mkdir(parents=True)
    (root / "pyproject.toml").write_text('[project]\nname = "ext"\n', encoding="utf-8")
    ext, other = tmp / "ext-root", tmp / "other-root"
    (ext / "tooling").mkdir(parents=True)
    other.mkdir()
    (ext / "AGENTS.md").write_text("rules\n", encoding="utf-8")
    (ext / "tooling" / "flaky.md").write_text("flaky\n", encoding="utf-8")
    (other / "only-flag.md").write_text("flag\n", encoding="utf-8")
    (root / "docs" / ".agent" / "report" / "R1.md").write_text(
        "Rules in `AGENTS.md`. Link [flaky](tooling/flaky.md) and mention `tooling/flaky.md`.\n"
        "Bare `flaky.md` is not searched for under a root. Shorthand `state/x.md`, a file nowhere `nowhere.md`,\n"
        "and a flag-only name `only-flag.md`.\n",
        encoding="utf-8")

    def drift(*extra: str) -> str:
        p = tool("docs_drift.py", "--only", "dangling", *extra, cwd=root)
        return p.stdout + p.stderr

    bare = drift()
    check("without a root, names outside the corpus are dangling",
          "names `AGENTS.md`" in bare and "names `tooling/flaky.md`" in bare, bare)
    # Every "not reported" below also requires the check to have run: a usage error prints no names at all.
    flagged = drift("--external-root", str(ext))
    check("a root-relative name resolves from its root, as a link or in backticks",
          "=== dangling:" in flagged and "AGENTS.md" not in flagged and "tooling/flaky.md" not in flagged, flagged)
    check("a bare name is not searched for under a root",
          "names `flaky.md`" in flagged, flagged)
    check("a shorthand and an absent file stay dangling",
          "`state/x.md`" in flagged and "`nowhere.md`" in flagged, flagged)
    (root / "docs" / ".agent" / ".external-roots").write_text(f"# declared once for the corpus\n\n{ext}\n", encoding="utf-8")
    declared = drift()
    check("docs/.agent/.external-roots declares the same root without a flag",
          "=== dangling:" in declared and "AGENTS.md" not in declared and "tooling/flaky.md" not in declared, declared)
    both = drift("--external-root", str(other))
    check("a flag adds to the declared roots",
          "=== dangling:" in both and "AGENTS.md" not in both and "only-flag.md" not in both, both)
    missing = drift("--external-root", str(tmp / "no-such-root"))
    check("a root that is not a directory is reported, not skipped", "is not a directory" in missing, missing)

    # docs_links reads the same declaration: a cited path under a declared root is not its code root's to judge.
    (ext / "tooling" / "ext_code.py").write_text("X = 1\n", encoding="utf-8")
    (root / "docs" / ".agent" / "report" / "R2.md").write_text("Cites [code](tooling/ext_code.py) and [gone](tooling/never.py).\n", encoding="utf-8")
    new_project(root)

    def link_rows() -> dict[str, str]:
        p = tool("docs_links.py", "check", "--json", f"docs/{PRIVATE}/report/R2.md", cwd=root)
        try:
            return {r["path"]: r["state"] for r in json.loads(p.stdout)["citations"]}
        except ValueError:
            return {"error": p.stdout + p.stderr}

    declared_rows = link_rows()
    check("docs_links: a citation into a declared external root is not reported; an absent one still is",
          "tooling/ext_code.py" not in declared_rows and declared_rows.get("tooling/never.py") == "UNRESOLVED", str(declared_rows))
    (root / "docs" / ".agent" / ".external-roots").unlink()
    undeclared_rows = link_rows()
    check("docs_links: without the declaration the same citation is UNRESOLVED",
          undeclared_rows.get("tooling/ext_code.py") == "UNRESOLVED", str(undeclared_rows))


def docs_index_code_root_leg(tmp: Path) -> None:
    """docs_index finds the code root like the other tools: a repo whose Python package is not under `src/` indexes without a traceback, and its symbols resolve."""
    print("\ndocs_index: code root")
    root = tmp / "index-proj"
    (root / "docs" / ".agent" / "report").mkdir(parents=True)
    (root / "pkg").mkdir()
    (root / "pyproject.toml").write_text('[project]\nname = "idx"\n', encoding="utf-8")
    (root / "pkg" / "__init__.py").write_text("def widget_maker():\n    pass\n", encoding="utf-8")
    (root / "docs" / ".agent" / "report" / "R1.md").write_text("`widget_maker` in pkg/__init__.py builds widgets.\n", encoding="utf-8")
    p = tool("docs_index.py", cwd=root)
    check("docs_index runs on a repo with no src/ and counts the resolved citation", p.returncode == 0 and "1 resolved code citations" in p.stdout, p.stdout + p.stderr)


def docs_drift_links_leg(tmp: Path) -> None:
    """A link resolves from its own directory when the target is a repo file, dangles when it leaves the repo; a bare name is judged in the corpus or a declared root."""
    print("\ndocs_drift: links resolve from the citing file's directory")
    root = tmp / "drift-links-proj"
    (root / "docs" / ".agent" / "plan" / "x").mkdir(parents=True)
    (root / "docs" / "pub").mkdir(parents=True)
    (root / "plugins" / "skill" / "references").mkdir(parents=True)
    (root / "pyproject.toml").write_text('[project]\nname = "links"\n', encoding="utf-8")
    (root / "plugins" / "skill" / "references" / "guide.md").write_text("guide\n", encoding="utf-8")
    (tmp / "drift-links-outside.md").write_text("beside the repo, not in it\n", encoding="utf-8")
    (root / "docs" / ".agent" / "plan" / "x" / "M1.md").write_text(
        "Link [guide](../../../../plugins/skill/references/guide.md) and [gone](../../../../plugins/skill/references/gone.md).\n"
        "Link [out](../../../../../drift-links-outside.md) leaves the repo.\n"
        "Mention `plugins/skill/references/guide.md`, bare `guide.md`, and `nowhere.md`.\n", encoding="utf-8")
    (root / "docs" / "pub" / "cite.md").write_text("See [the plan](../.agent/plan/x/M1.md).\n", encoding="utf-8")

    def drift(check_name: str) -> str:
        p = tool("docs_drift.py", "--only", check_name, cwd=root)
        return p.stdout + p.stderr

    dangling = drift("dangling")
    check("a link to a repo file beside the citing file is not dangling; a missing one is",
          "links to `../../../../plugins/skill/references/gone.md`, which does not exist" in dangling
          and "links to `../../../../plugins/skill/references/guide.md`" not in dangling, dangling)
    check("a link that leaves the repo is dangling though its file exists",
          "links to `../../../../../drift-links-outside.md`, which does not exist" in dangling, dangling)
    check("a root-relative mention of a repo file resolves; a bare name is judged in the corpus or a declared root",
          "names `plugins/skill/references/guide.md`" not in dangling
          and "names `guide.md`, and no file of that name in the corpus or a declared root" in dangling, dangling)
    check("exactly four dangling names; the public link into docs/.agent is not one",
          "=== dangling: 4 ===" in dangling and "pub/cite.md" not in dangling, dangling)
    leak = drift("leak")
    check("the public link into docs/.agent is still a leak",
          "=== leak: 1 ===" in leak and "pub/cite.md:1: cites private `.agent/plan/x/M1.md`" in leak, leak)


def docs_drift_archive_leg(tmp: Path) -> None:
    """`kind: archive` exempts a document as a source from dangling and duplicate-id; a live copy of its text is still judged."""
    print("\ndocs_drift: archive exemption")
    root = tmp / "archive-proj"
    (root / "docs" / ".agent" / "archive").mkdir(parents=True)
    (root / "pyproject.toml").write_text('[project]\nname = "arch"\n', encoding="utf-8")
    body = "Names `gone.md`, links [gone](gone-link.md).\n\n## R1 first\n\n## R1 second\n"
    (root / "docs" / ".agent" / "archive" / "plan").mkdir()
    (root / "docs" / ".agent" / "archive" / "plan" / "old.md").write_text(
        "---\nkind: plan\none_line: Retired plan kept as history\n---\n\n" + body, encoding="utf-8")
    (root / "docs" / ".agent" / "live.md").write_text(
        "---\nkind: state\none_line: Live copy of the same text\n---\n\n" + body
        + "A live link into the archive still resolves: [old](archive/plan/old.md).\n", encoding="utf-8")
    p = tool("docs_drift.py", "--only", "dangling", "--only", "duplicate-id", cwd=root)
    text = p.stdout + p.stderr
    # The live copy is the control: it proves the checks ran over this text, so the silence below is the exemption.
    check("a live document's dangling names are still reported",
          ".agent/live.md: names `gone.md`" in text and ".agent/live.md: links to `gone-link.md`" in text, text)
    check("a live document's repeated section id is still reported", ".agent/live.md: section id `R1`" in text, text)
    check("an archive document reports no dangling name and no repeated id", "archive/plan/old.md" not in text, text)
    check("a live link into an archive document still resolves", "links to `archive/plan/old.md`" not in text, text)


def docs_layout_leg(tmp: Path) -> None:
    """Layout v2: kind derived from location (written only in working sets), retired = under archive/ mirroring the live tree; drift `kind` / `archive-mirror`, docs_frontmatter refusals."""
    print("\nlayout: kind from location, archive by path")
    root = tmp / "layout-proj"
    agent = root / "docs" / PRIVATE
    for d in ("report", "plan/t", "reference/t/evidence", "papers/p", "archive/plan/t", "archive/scratch", "archive/legacy/scratch"):
        (agent / d).mkdir(parents=True)
    (root / "pyproject.toml").write_text('[project]\nname = "layout"\n', encoding="utf-8")
    docs = {
        "report/R2.md": "one_line: derived, nothing written",                 # clean
        "report/R3.md": "kind: unscheduled-finding\none_line: restated",      # restates its path
        "report/R1.md": "kind: plan\none_line: contradicted",                 # contradicts its path
        "plan/t/a.md": "kind: run-evidence\none_line: retired kind name",     # old vocabulary
        "plan/t/b.md": "kind: evidence\none_line: new name\nstatus: stale",   # retired status
        "plan/t/c.md": "kind: state\none_line: clean working-set kind",       # clean
        "reference/t/evidence/e.md": "kind: evidence\none_line: working set",  # clean: evidence/ under the module mirror writes its kind
        "papers/p/README.md": "kind: paper-study\none_line: restated",        # restates its path
        "archive/plan/t/old.md": "kind: plan\none_line: mirrored, clean",     # clean
        "archive/scratch/x.md": "one_line: mirrors nothing",                    # archive-mirror
        "archive/legacy/scratch/y.md": "kind: archive\none_line: legacy",     # legacy: no mirror finding; old kind still one
    }
    for rel, front in docs.items():
        (agent / rel).write_text(f"---\n{front}\n---\n\n# x\n", encoding="utf-8")
    (agent / "plan" / "t" / "README.md").write_text("---\nkind: plan\none_line: working-set README\n---\n\n# t\n\n<!-- index:begin -->\n<!-- index:end -->\n", encoding="utf-8")  # markers, but below a live top dir: writes its own kind
    p = tool("docs_drift.py", "--only", "kind", "--only", "archive-mirror", cwd=root)
    text = p.stdout + p.stderr
    a = PRIVATE
    check("drift kind: restated x2, contradicted, retired kind, retired status -- each once; clean docs and archive docs (legacy kind kept) silent",
          "=== kind: 5 ===" in text and f"{a}/report/R3.md: kind `unscheduled-finding` restates its path" in text
          and f"{a}/report/R1.md: kind `plan` contradicts its path (`unscheduled-finding`)" in text
          and f"{a}/plan/t/a.md: kind `run-evidence` is not one of" in text and f"{a}/plan/t/b.md: status `stale`" in text
          and f"{a}/papers/p/README.md: kind `paper-study` restates" in text
          and not any(f"{a}/{c}:" in text for c in ("report/R2.md", "plan/t/c.md", "reference/t/evidence/e.md", "archive/plan/t/old.md", "archive/legacy/scratch/y.md")), text)
    check("drift archive-mirror: a doc outside legacy/ mirroring no live dir, once", "=== archive-mirror: 1 ===" in text and f"{a}/archive/scratch/x.md" in text, text)
    check("drift kind: a working-set README with index markers writes its own kind (plan), no contradiction", f"{a}/plan/t/README.md" not in text, text)

    data = tmp / "layout-front.json"
    for entry, needle in (({"report/R2.md": {"kind": "plan", "one_line": "x"}}, "contradicts its path"),
                          ({"report/R2.md": {"kind": "unscheduled-finding", "one_line": "x"}}, "the path already says"),
                          ({"plan/t/c.md": {"kind": "durable-decision", "one_line": "x"}}, "is not one of"),
                          ({"plan/t/c.md": {"kind": "run-evidence", "one_line": "x"}}, "is not one of"),
                          ({"plan/t/c.md": {"kind": "archive", "one_line": "x"}}, "is not one of"),
                          ({"plan/t/c.md": {"kind": None, "one_line": "x"}}, "kind is missing and the path states none"),
                          ({"plan/t/c.md": {"kind": "state", "one_line": "x", "status": "stale"}}, "status 'stale'")):
        data.write_text(json.dumps({f"{a}/{k}": v for k, v in entry.items()}), encoding="utf-8")
        p = tool("docs_frontmatter.py", str(data), cwd=root)
        check(f"docs_frontmatter refuses {entry}", p.returncode != 0 and needle in p.stdout, p.stdout + p.stderr)
    data.write_text(json.dumps({f"{a}/report/R2.md": {"one_line": "derived kind"}, f"{a}/plan/t/c.md": {"kind": "evidence", "one_line": "written kind"}}), encoding="utf-8")
    p = tool("docs_frontmatter.py", str(data), "--write", cwd=root)
    m1, c = (agent / "report" / "R2.md").read_text(encoding="utf-8"), (agent / "plan" / "t" / "c.md").read_text(encoding="utf-8")
    check("docs_frontmatter writes no kind where the path states one, the written one in a working set",
          p.returncode == 0 and m1.startswith("---\none_line: derived kind\n---") and c.startswith("---\nkind: evidence\n"), p.stdout + p.stderr + m1 + c)


def migration_tools_leg(tmp: Path) -> None:
    """V8a: the tool gaps two real-corpus migrations hit -- frontmatter merge + per-entry refusal, line endings kept by every writer, docs_split
    links / stub frontmatter / set README, `show` anomaly for a stray queued item, docs_move OLD NEW + bare ledger nodes + rewrite scope + archive
    READMEs, docs_readme root-relative dirs."""
    print("\nmigration tools: frontmatter merge, line endings, split, show, move, readme")
    root = tmp / "v8a-proj"
    agent = root / "docs" / PRIVATE
    for d in ("plan/t", "plan/s", "plan/u", "report"):
        (agent / d).mkdir(parents=True)
    (root / "scripts" / ".agent").mkdir(parents=True)
    run(["git", "init", "-q"], root, check=True)
    a = PRIVATE

    def put(rel: str, text: str, crlf: bool = False) -> Path:
        path = root / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(text.replace("\n", "\r\n" if crlf else "\n").encode("utf-8"))
        return path

    def endings(path: Path) -> str:
        raw = path.read_bytes()
        return "crlf" if raw.count(b"\r\n") == raw.count(b"\n") and b"\r\r" not in raw else "lf" if b"\r" not in raw else "mixed"

    # 1+2 docs_frontmatter: merge keeps unnamed fields, null deletes, refusal per entry, line endings kept
    m1 = put(f"docs/{a}/plan/t/m1.md", "---\nkind: plan\none_line: old\nstatus: unknown\nmeasured: 2026-12-01, host A\n---\n\n# m1\n", crlf=True)
    m2 = put(f"docs/{a}/plan/t/m2.md", "---\nkind: plan\none_line: two\nstatus: unknown\n---\n\n# m2\n")
    m3 = put(f"docs/{a}/plan/t/m3.md", "---\nkind: plan\none_line: three\n---\n\n# m3\n")
    m4 = put(f"docs/{a}/plan/t/m4.md", "---\nkind: plan\none_line: four\ndate: 2026-11-01\n---\n\n# m4\n")
    data = tmp / "v8a-front.json"
    data.write_text(json.dumps({f"{a}/plan/t/m1.md": {"kind": "evidence", "one_line": "new line"}, f"{a}/plan/t/m2.md": {"status": None},
                                f"{a}/plan/t/m3.md": {"status": "stale"}, f"{a}/plan/t/m4.md": {"one_line": "four again"}}), encoding="utf-8")
    m3_before = m3.read_bytes()
    p = tool("docs_frontmatter.py", str(data), "--write", cwd=root)
    t1 = m1.read_bytes().decode("utf-8")
    check("docs_frontmatter merges: fields the entry does not name are kept (measured, status)",
          t1 == "---\r\nkind: evidence\r\none_line: new line\r\nstatus: unknown\r\nmeasured: 2026-12-01, host A\r\n---\r\n\r\n# m1\r\n", repr(t1) + p.stdout + p.stderr)
    check("docs_frontmatter: null deletes a field", m2.read_text(encoding="utf-8") == "---\nkind: plan\none_line: two\n---\n\n# m2\n", m2.read_text(encoding="utf-8"))
    check("docs_frontmatter refuses per entry: bad entries listed, files untouched, the rest written, exit 1",
          p.returncode == 1 and "REFUSED .agent/plan/t/m3.md: status 'stale'" in p.stdout and m3.read_bytes() == m3_before
          and "1 entry refused" in p.stdout, p.stdout + p.stderr)
    check("docs_frontmatter: a stray field the entry does not name is kept, unjudged; the named field is written",
          m4.read_text(encoding="utf-8") == "---\nkind: plan\none_line: four again\ndate: 2026-11-01\n---\n\n# m4\n", m4.read_text(encoding="utf-8"))
    check("docs_frontmatter: a CRLF doc stays CRLF, an LF doc stays LF", endings(m1) == "crlf" and endings(m2) == "lf", f"{endings(m1)} {endings(m2)}")
    data.write_text(json.dumps({f"{a}/plan/t/m4.md": {"date": None, "measured": "2026-11-01"}}), encoding="utf-8")
    p = tool("docs_frontmatter.py", str(data), "--write", cwd=root)
    check("docs_frontmatter: a stray field in the file is deleted by null, its value moved", p.returncode == 0
          and m4.read_text(encoding="utf-8") == "---\nkind: plan\none_line: four again\nmeasured: 2026-11-01\n---\n\n# m4\n", m4.read_text(encoding="utf-8") + p.stdout)

    # 2 docs_readme / docs_renumber keep endings; 6 docs_readme resolves a root-relative dir
    rd = put(f"docs/{a}/plan/t/README.md", "---\nkind: index\none_line: t\n---\n\n<!-- index:begin -->\n<!-- index:end -->\n", crlf=True)
    p = tool("docs_readme.py", "--write", f"docs/{a}/plan/t", cwd=root)
    check("docs_readme: a root-relative dir is resolved, the CRLF README stays CRLF",
          p.returncode == 0 and "no README.md" not in p.stdout and "m1.md" in rd.read_text(encoding="utf-8") and endings(rd) == "crlf", p.stdout + p.stderr)
    rl = put(f"docs/{a}/plan/README.md", "---\none_line: plans\n---\n\n<!-- index:begin -->\n<!-- index:end -->\n")
    p = tool("docs_readme.py", "--write", f"{a}/plan", cwd=root)
    check("docs_readme: an LF README stays LF (write_text wrote CRLF on Windows)", p.returncode == 0 and "t/" in rl.read_text(encoding="utf-8") and endings(rl) == "lf", p.stdout + p.stderr)
    p = tool("docs_readme.py", "no/such/dir", cwd=root)
    check("docs_readme: a dir that is not under docs/ is a clear error", p.returncode != 0 and "is not a directory under docs/" in p.stderr, p.stdout + p.stderr)
    rn = put(f"docs/{a}/plan/t/rn.md", "---\nkind: plan\none_line: rn\n---\n\n## S1 a\n\n## S1 b\n", crlf=True)
    p = tool("docs_renumber.py", "--write", f"{a}/plan/t/rn.md:8:S2", "--keep", f"{a}/plan/t/rn.md:*", cwd=root)
    check("docs_renumber: a CRLF doc stays CRLF", p.returncode == 0 and "## S2 b" in rn.read_text(encoding="utf-8") and endings(rn) == "crlf", p.stdout + p.stderr)
    rn2 = put(f"docs/{a}/plan/t/rn2.md", "---\nkind: plan\none_line: rn2\n---\n\n## S1 a\n\n## S1 b\n")
    p = tool("docs_renumber.py", "--write", f"{a}/plan/t/rn2.md:8:S2", "--keep", f"{a}/plan/t/rn2.md:*", cwd=root)
    check("docs_renumber: an LF doc stays LF", p.returncode == 0 and "## S2 b" in rn2.read_text(encoding="utf-8") and endings(rn2) == "lf", p.stdout + p.stderr)
    data.write_text(json.dumps({f"{a}/plan/t/m3.md": {"one_line": "three again"}}), encoding="utf-8")
    p = tool("docs_frontmatter.py", str(data), "--write", cwd=root)
    check("docs_frontmatter: an LF doc it rewrites stays LF", p.returncode == 0 and "three again" in m3.read_text(encoding="utf-8") and endings(m3) == "lf", p.stdout + p.stderr)

    # 3 docs_split: moved links follow depth, stub frontmatter, set README with index, exit 0; in place; kind only where the location states none
    put(f"docs/{a}/plan/other.md", "---\nkind: plan\none_line: o\n---\n")
    src = put(f"docs/{a}/plan/s/big.md", "---\nkind: plan\none_line: big plan\n---\n\nPreamble [o](../other.md).\n\n## S1 **First** part: the cut\n\nSee [o](../other.md).\n\n## S2 second\n\nText.\n", crlf=True)
    put(f"docs/{a}/report/R5.md", "---\none_line: m\n---\n\nSee `.agent/plan/s/big.md` S2 and [big](../plan/s/big.md).\n")
    p = tool("docs_split.py", "--write", f"{a}/plan/s/big.md", f"{a}/plan/s/design", cwd=root)
    design = agent / "plan" / "s" / "design"
    s1 = (design / "S1.md").read_text(encoding="utf-8") if (design / "S1.md").is_file() else ""
    readme = (design / "README.md").read_text(encoding="utf-8") if (design / "README.md").is_file() else ""
    check("docs_split exits 0 after a successful write and removes the source", p.returncode == 0 and not src.exists(), p.stdout + p.stderr)
    check("docs_split: a relative link in a moved section follows the new depth", "[o](../../other.md)" in s1, s1)
    check("docs_split: stub frontmatter, one_line from the heading, the source's kind", s1.startswith("---\nkind: plan\none_line: First part: the cut\n---\n"), s1)
    check("docs_split: the set README holds the source frontmatter, preamble (links rewritten) and a generated index",
          readme.startswith("---\nkind: plan\none_line: big plan\n---\n") and "[o](../../other.md)" in readme and "[`S1.md`](S1.md)" in readme, readme)
    check("docs_split: new files take the source's CRLF", endings(design / "S1.md") == "crlf" and endings(design / "README.md") == "crlf")
    m1t = (agent / "report" / "R5.md").read_text(encoding="utf-8")
    check("docs_split: inbound references follow", "[big](../plan/s/design/README.md)" in m1t, m1t)
    put(f"docs/{a}/plan/u/README.md", "---\nkind: plan\none_line: u\n---\n\n# u\n\n## R1 a finding\n\nx\n")
    put(f"docs/{a}/plan/u/keep.md", "---\nkind: plan\none_line: keep\n---\n")
    p = tool("docs_split.py", "--write", f"{a}/plan/u/README.md", f"{a}/plan/u", cwd=root)
    u = (agent / "plan" / "u" / "README.md").read_text(encoding="utf-8")
    check("docs_split in place: the source stays as the set README, index lists the new and existing files",
          p.returncode == 0 and "## R1" not in u and "[`R1.md`](R1.md)" in u and "[`keep.md`](keep.md)" in u and (agent / "plan" / "u" / "R1.md").is_file(), u + p.stdout + p.stderr)
    check("docs_split: an LF source gives LF files", endings(agent / "plan" / "u" / "README.md") == "lf" and endings(agent / "plan" / "u" / "R1.md") == "lf")
    put(f"docs/{a}/plan/t/findings.md", "---\nkind: plan\none_line: f\n---\n\n## R7 a report\n\nx\n")
    p = tool("docs_split.py", "--write", f"{a}/plan/t/findings.md", f"{a}/report/new", cwd=root)
    r7 = (agent / "report" / "new" / "R7.md").read_text(encoding="utf-8") if (agent / "report" / "new" / "R7.md").is_file() else ""
    check("docs_split: no kind written where the location states one", p.returncode == 0 and r7.startswith("---\none_line: a report\n---\n"), r7 + p.stdout + p.stderr)
    # 3b docs_split rewrites ledger nodes (V8e): a section's anchor -> its own file, anchor kept; the bare source -> the set README; each in its own form
    put(f"docs/{a}/plan/w/big.md", "---\nkind: plan\none_line: w\n---\n\n## S1 one\n\nx\n\n## S2 two\n\ny\n")
    split_rows = [{"t": "commit", "node": "plan/w/big.md#S1", "sha": "0" * 40},
                  {"t": "dispatch", "id": "d", "nodes": [".agent/plan/w/big.md#S2", "plan/w/big.md", "plan/other.md"]},
                  {"t": "request", "at": "docs/.agent/plan/w/big.md#S1"}]
    split_ledger = agent / ".ledger.jsonl"
    split_ledger.write_text("".join(json.dumps(r) + "\n" for r in split_rows), encoding="utf-8")
    before = split_ledger.read_bytes()
    dry = tool("docs_split.py", f"{a}/plan/w/big.md", f"{a}/plan/w/set", cwd=root)
    check("docs_split dry run counts the ledger fields and writes nothing", "docs/.agent/.ledger.jsonl: 4 node field(s)" in dry.stdout and split_ledger.read_bytes() == before, dry.stdout + dry.stderr)
    p = tool("docs_split.py", "--write", f"{a}/plan/w/big.md", f"{a}/plan/w/set", cwd=root)
    got = [json.loads(ln) for ln in split_ledger.read_text(encoding="utf-8").splitlines()]
    check("docs_split: ledger node / nodes / at naming a split section land on its file, the bare source on the set README", got == [
        {**split_rows[0], "node": "plan/w/set/S1.md#S1"},
        {**split_rows[1], "nodes": [".agent/plan/w/set/S2.md#S2", "plan/w/set/README.md", "plan/other.md"]},
        {**split_rows[2], "at": "docs/.agent/plan/w/set/S1.md#S1"}], str(got) + p.stdout + p.stderr)

    # 5 docs_move: OLD NEW as two args, rewrite scope, bare ledger nodes, archive READMEs
    put(f"docs/{a}/report/R27.md", "---\none_line: r27\n---\n\n## R27 x\n")
    put(f"docs/{a}/plan/z/a.md", "---\nkind: plan\none_line: za\n---\n")
    put("CLAUDE.md", "Inbox `docs/.agent/report/R27.md`.\n")
    agents_md = put(".agents/AGENTS.md", "Inbox `docs/.agent/report/R27.md`.\n")
    agents_rule = put(".agents/rules/inbox.md", "---\ntrigger: always_on\n---\n\nInbox `docs/.agent/report/R27.md`.\n")
    gen_claude = put(".claude/CLAUDE.md", "Generated `docs/.agent/report/R27.md`.\n")
    script = put(".agents/skills/importer/importer.py", "\"\"\"Imports `docs/.agent/report/R27.md` from the old layout, on purpose.\"\"\"\n")
    rows = [{"t": "dispatch", "id": "d", "nodes": ["report/R27.md#R27", "plan/t/m1.md"]}, {"t": "commit", "node": "report/R27.md#R27", "sha": "0" * 40},
            {"t": "commit", "node": "docs/.agent/report/R27.md", "sha": "1" * 40}]
    ledger = agent / ".ledger.jsonl"
    ledger.write_text("".join(json.dumps(r) + "\n" for r in rows), encoding="utf-8")
    p = tool("docs_move.py", "--archive", "--write", f"{a}/report/R27.md", f"{a}/plan/z/a.md", cwd=root)
    got = [json.loads(ln) for ln in ledger.read_text(encoding="utf-8").splitlines()]
    check("docs_move: bare and docs/ ledger nodes follow the move in their own form", got == [
        {**rows[0], "nodes": ["archive/report/R27.md#R27", "plan/t/m1.md"]}, {**rows[1], "node": "archive/report/R27.md#R27"},
        {**rows[2], "node": "docs/.agent/archive/report/R27.md"}], str(got) + p.stdout + p.stderr)
    check("docs_move: a script under .agents/skills/ is listed, not rewritten; instruction files naming an archived doc are listed, not rewritten; .claude/CLAUDE.md excluded",
          "docs/.agent/report/R27.md" in script.read_text(encoding="utf-8") and ".agents/skills/importer/importer.py: 1 reference(s), not rewritten" in p.stdout
          and "CLAUDE.md: 1 reference(s), not rewritten -- a project rule naming a doc moved into archive/" in p.stdout
          and ".agents/AGENTS.md: 1 reference(s), not rewritten -- a project rule naming a doc moved into archive/" in p.stdout
          and ".agents/rules/inbox.md: 1 reference(s), not rewritten -- a project rule naming a doc moved into archive/" in p.stdout
          and ".claude/CLAUDE.md" not in p.stdout and "docs/.agent/report/R27.md" in gen_claude.read_text(encoding="utf-8")
          and (root / "CLAUDE.md").read_text(encoding="utf-8") == "Inbox `docs/.agent/report/R27.md`.\n"
          and agents_md.read_text(encoding="utf-8") == "Inbox `docs/.agent/report/R27.md`.\n"
          and "docs/.agent/report/R27.md" in agents_rule.read_text(encoding="utf-8"), p.stdout + p.stderr)
    put("CLAUDE.md", "Plans `docs/.agent/plan/t/m2.md`.\n")
    put(".agents/AGENTS.md", "Plans `docs/.agent/plan/t/m2.md`.\n")
    put(".agents/rules/inbox.md", "Plans `docs/.agent/plan/t/m2.md`.\n")
    put(".claude/CLAUDE.md", "Plans `docs/.agent/plan/t/m2.md`.\n")
    p = tool("docs_move.py", "--write", f"{a}/plan/t/m2.md", f"{a}/plan/u/m2.md", cwd=root)
    check("docs_move: a move that retires nothing rewrites root and .agents instruction files, never .claude/CLAUDE.md",
          "`docs/.agent/plan/u/m2.md`" in (root / "CLAUDE.md").read_text(encoding="utf-8")
          and "`docs/.agent/plan/u/m2.md`" in agents_md.read_text(encoding="utf-8")
          and "`docs/.agent/plan/u/m2.md`" in agents_rule.read_text(encoding="utf-8")
          and "`docs/.agent/plan/t/m2.md`" in gen_claude.read_text(encoding="utf-8")
          and ".claude/CLAUDE.md" not in p.stdout, p.stdout + p.stderr)
    arc = agent / "archive"
    d = tool("docs_drift.py", "--only", "orphan", "--only", "uncovered", cwd=root)
    check("docs_move --archive: no archive README created; archive/ is exempt from orphan and uncovered",
          not list(arc.rglob("README.md")) and "archive/" not in d.stdout, p.stdout + d.stdout + d.stderr)
    p = tool("docs_move.py", "--write", f"{a}/plan/other.md", f"{a}/plan/t/other.md", cwd=root)
    check("docs_move: OLD NEW as two arguments", p.returncode == 0 and (agent / "plan" / "t" / "other.md").is_file(), p.stdout + p.stderr)
    p = tool("docs_move.py", f"{a}/plan/t/other.md;{a}/plan/x.md", cwd=root)
    check("docs_move: a lone mangled argument names the two-argument form", p.returncode != 0 and "two arguments" in p.stderr, p.stdout + p.stderr)

    # 4 show: a queued item outside a live plan is an anomaly; one in a live plan is `next`
    put(f"docs/{a}/plan/t/note.md", "---\nkind: state\none_line: worker note\n---\n\n## O1 follow-up\nState: queued\n")
    put(f"docs/{a}/plan/t/live.md", "---\nkind: plan\none_line: live plan\n---\n\n## S5 item\nState: queued\n")
    seed_marks(root / "docs")
    p = tool("docs_state.py", "show", cwd=root)
    check("show: a queued item in a non-plan doc -> one `!` line; in a live plan -> next",
          f"! {a}/plan/t/note.md#O1: state `queued` in a doc that is not a live plan (kind state)" in p.stdout and "next plan/t/live.md#S5" in p.stdout
          and "next plan/t/note.md" not in p.stdout, p.stdout + p.stderr)


def migration_fixes_leg(tmp: Path) -> None:
    """V8d-2: an untouched over-long one_line no longer refuses an entry and is drift `one-line`; the frontmatter dry run lists only its map;
    move / frontmatter regenerate the marked READMEs they affect; `docs_move --copied-from` respells copied paths; drift is silent on a project
    file with an invalid escape."""
    print("\nmigration fixes: one_line, README refresh, copied rows, quiet drift")
    root = tmp / "v8d-proj"
    agent = root / "docs" / PRIVATE
    for d in ("plan/t", "plan/v", "report"):
        (agent / d).mkdir(parents=True)
    new_project(root)
    a = PRIVATE
    marker = "<!-- index:begin -->\n<!-- index:end -->\n"
    long_line = " ".join(["word"] * (ONE_LINE_MAX_WORDS + 1))  # one word over the limit, whatever the limit is
    put = lambda rel, text: (agent / rel).write_text(text, encoding="utf-8")  # noqa: E731
    put("plan/t/README.md", "---\nkind: index\none_line: t\n---\n\n" + marker)
    put("plan/v/README.md", "---\nkind: index\none_line: v\n---\n\n" + marker)
    put("plan/t/long.md", f"---\nkind: working-state\none_line: {long_line}\n---\n\n# long\n")
    put("plan/t/other.md", "---\nkind: plan\none_line: other\n---\n\n# other\n")
    tool("docs_readme.py", "--write", cwd=root)

    d = tool("docs_drift.py", "--only", "one-line", cwd=root)
    check("drift one-line: an over-long one_line is a finding, at the write path's limit",
          "=== one-line: 1 ===" in d.stdout and f"{a}/plan/t/long.md: one_line is {ONE_LINE_MAX_WORDS + 1} words, over {ONE_LINE_MAX_WORDS}" in d.stdout, d.stdout + d.stderr)
    data = tmp / "v8d-front.json"
    data.write_text(json.dumps({f"{a}/plan/t/long.md": {"kind": "state"}}), encoding="utf-8")
    p = tool("docs_frontmatter.py", str(data), cwd=root)
    check("docs_frontmatter dry run: lists only the docs of its map", p.returncode == 0 and "plan/t/long.md" in p.stdout and "other.md" not in p.stdout
          and "README.md: index may change" in p.stdout, p.stdout + p.stderr)
    p = tool("docs_frontmatter.py", str(data), "--write", cwd=root)
    long_text = (agent / "plan" / "t" / "long.md").read_text(encoding="utf-8")
    check("docs_frontmatter: an untouched over-long one_line does not refuse the entry's other field",
          p.returncode == 0 and long_text.startswith(f"---\nkind: state\none_line: {long_line}\n---"), long_text + p.stdout)
    readme_t = (agent / "plan" / "t" / "README.md").read_text(encoding="utf-8")
    check("docs_frontmatter --write regenerates the marked README listing the doc", "| [`long.md`](long.md) | state |" in readme_t, readme_t + p.stdout)
    data.write_text(json.dumps({f"{a}/plan/t/other.md": {"one_line": long_line}}), encoding="utf-8")
    p = tool("docs_frontmatter.py", str(data), cwd=root)
    check("docs_frontmatter: a named over-long one_line is still refused", p.returncode == 1 and "one_line is" in p.stdout and "REFUSED" in p.stdout, p.stdout)

    p = tool("docs_move.py", "--write", f"{a}/plan/t/other.md", f"{a}/plan/v/other.md", cwd=root)
    readme_t = (agent / "plan" / "t" / "README.md").read_text(encoding="utf-8")
    readme_v = (agent / "plan" / "v" / "README.md").read_text(encoding="utf-8")
    check("docs_move (plain): both the source and the target listing are regenerated",
          "other.md" not in readme_t and "[`other.md`](other.md)" in readme_v, readme_t + readme_v + p.stdout + p.stderr)
    d = tool("docs_drift.py", "--only", "generated-stale", cwd=root)
    check("no generated-stale finding left after the tools ran", "=== generated-stale: 0 ===" in d.stdout, d.stdout + d.stderr)

    put("HANDOFF.md", "# Handoff\n")
    row = "- follow-up: see `plan/v/other.md` and [t](plan/t/long.md); `.agent/plan/t/README.md` stays; `nowhere/x.md` names nothing\n"
    put("report/R1.md", "---\none_line: copied row\n---\n\n## R1 copied\nState: queued\n\nOwn link [up](../plan/v/README.md).\n" + row)
    dry = tool("docs_move.py", "--copied-from", f"{a}/HANDOFF.md", f"{a}/report/R1.md", cwd=root)
    p = tool("docs_move.py", "--copied-from", f"{a}/HANDOFF.md", f"{a}/report/R1.md", "--write", cwd=root)
    r1 = (agent / "report" / "R1.md").read_text(encoding="utf-8")
    check("docs_move --copied-from: paths written relative to the source respelled for the doc; own, docs-relative and unknown ones kept",
          "`../plan/v/other.md`" in r1 and "[t](../plan/t/long.md)" in r1 and "[up](../plan/v/README.md)" in r1 and "`.agent/plan/t/README.md`" in r1
          and "`nowhere/x.md`" in r1 and "2 reference(s)" in dry.stdout, r1 + dry.stdout + p.stdout + p.stderr)

    (root / "scripts").mkdir()
    (root / "scripts" / "esc.py").write_text('PATH = "C:\\in"\n', encoding="utf-8")  # '\i' is an invalid escape: a SyntaxWarning on parse
    d = tool("docs_drift.py", "--only", "stale-symbol", cwd=root)
    check("drift: no SyntaxWarning from a project file on stderr", "SyntaxWarning" not in d.stderr and "=== stale-symbol" in d.stdout, d.stderr)


def docs_landed_leg(tmp: Path) -> None:
    """docs_landed: commits since a date naming the item (id, backticked identifier, branch) or a feature word of its section, ranked; a term matching
    most of the window or the default branch name dropped; an external root that is a git repo searched too; older and unrelated commits not listed."""
    print("\ndocs_landed: candidate commits for an item")
    root = tmp / "landed-proj"
    root.mkdir()
    new_project(root)
    def commit(repo: Path, msg: str, date: str) -> None:
        (repo / "f.txt").write_text(msg, encoding="utf-8")
        run(["git", "add", "f.txt"], repo, check=True)
        bounded(["git", "commit", "-qm", msg], repo, env={**os.environ, "GIT_AUTHOR_DATE": f"{date}T12:00:00", "GIT_COMMITTER_DATE": f"{date}T12:00:00"}).check_returncode()
    commit(root, "old: cpu_governor tweak", "2026-11-01")
    default = run(["git", "branch", "--show-current"], root, check=True).stdout.strip()
    doc = root / "docs" / ".agent" / "plan" / "cpu.md"
    doc.parent.mkdir(parents=True)
    doc.write_text("---\nkind: plan\none_line: cpu\n---\n\n## O1 fund the patch\nState: ask fund it?\n\n"
                   f"Touches `cpu_governor` on branch cpu-fix. The kernel patch lands on {default}.\n\n## O2 other\n\n`unrelated_name`\n", encoding="utf-8")
    commit(root, "kernel docs only", "2026-11-28")
    run(["git", "checkout", "-qb", "cpu-fix"], root, check=True)
    commit(root, "lower the clock", "2026-11-29")  # named only by its branch
    commit(root, "O1: cap cpu_governor", "2026-11-29")
    run(["git", "checkout", "-q", "-"], root, check=True)  # back on the default branch: cpu-fix unmerged, every commit on it a candidate
    commit(root, "unrelated_name fix", "2026-11-30")  # O2's name, not O1's
    commit(root, "kernel: governor patch", "2026-11-30")  # a feature word of O1 ("patch"), no name
    commit(root, "kernel: tune", "2026-11-30")  # "kernel" is in 4 of the window's 7 commits: more than half -> dropped, this one unlisted
    commit(root, "kernel: log", "2026-11-30")
    p = tool("docs_landed.py", "plan/cpu.md#O1", "--since", "2026-11-15", cwd=root)
    out = p.stdout
    cands = [ln for ln in out.splitlines() if ln[:1].isdigit()]
    check("docs_landed: names = id, backticked identifier, branches the section names", f"names: O1, cpu_governor, cpu-fix, {default};" in out, out + p.stderr)
    check("docs_landed: lists the branch commit and the id/identifier commit since the date, nothing older or unrelated",
          any("lower the clock  <- cpu-fix" in ln for ln in cands) and any("cpu-fix O1: cap cpu_governor  <- O1, cpu_governor, cpu-fix" in ln for ln in cands)
          and "old:" not in out and "unrelated_name fix" not in out, out + p.stderr)
    check("docs_landed: a feature word of the section finds a commit that names nothing", any("kernel: governor patch  <- -  ~ patch" in ln for ln in cands), out)
    check("docs_landed: the default branch name and a word in most of the window are dropped, their only matches unlisted",
          f"dropped (match most of the window or the default branch): {default}, kernel" in out and "kernel: tune" not in out and "docs only" not in out, out)
    check("docs_landed: the commit naming the id and an identifier ranks first", bool(cands) and "O1: cap cpu_governor" in cands[0], out)
    ext = tmp / "landed-ext"
    ext.mkdir()
    new_project(ext)
    commit(ext, "port cpu_governor to the second repo", "2026-11-30")
    (root / "docs" / ".agent" / ".external-roots").write_text(f"{ext.as_posix()}\n", encoding="utf-8")
    p = tool("docs_landed.py", "plan/cpu.md#O1", "--since", "2026-11-15", cwd=root)
    check("docs_landed: an external root that is a git repo is searched too, its candidates labelled by repo",
          "landed-ext:HEAD port cpu_governor to the second repo" in p.stdout and "landed-proj:cpu-fix O1: cap" in p.stdout, p.stdout + p.stderr)
    p = tool("docs_landed.py", "plan/cpu.md#O9", "--since", "2026-11-15", cwd=root)
    check("docs_landed: an unknown id is refused", p.returncode != 0 and "no heading with id O9" in p.stderr, p.stdout + p.stderr)


def docs_drift_orphan_leg(tmp: Path) -> None:
    """A corpus-root README (docs/README.md, docs/.agent/README.md) is never an orphan; another unnamed document still is."""
    print("\ndocs_drift: root indexes are not orphans")
    root = tmp / "orphan-proj"
    (root / "docs" / ".agent").mkdir(parents=True)
    (root / "pyproject.toml").write_text('[project]\nname = "orphan"\n', encoding="utf-8")
    (root / "docs" / "README.md").write_text("# Public index\n", encoding="utf-8")
    (root / "docs" / ".agent" / "README.md").write_text("# Private index\n", encoding="utf-8")
    (root / "docs" / ".agent" / "lone.md").write_text("# Nothing names this\n", encoding="utf-8")
    p = tool("docs_drift.py", "--only", "orphan", cwd=root)
    text = p.stdout + p.stderr
    # The control: the unnamed document is reported, so the silence on the two indexes is the exemption, not a check that did not run.
    check("an unnamed private document is still an orphan", "  .agent/lone.md: nothing in docs" in text, text)
    check("the private corpus's top README is not an orphan", "  .agent/README.md:" not in text, text)
    check("the public top README is not an orphan", "  README.md:" not in text, text)
    ev = root / "docs" / ".agent" / "plan" / "t" / "evidence"
    ev.mkdir(parents=True)
    (ev / "run.md").write_text("# Uncited run\n", encoding="utf-8")
    p = tool("docs_drift.py", "--only", "orphan", "--only", "uncovered", cwd=root)
    text = p.stdout + p.stderr
    check("an evidence doc is exempt from uncovered only: nothing citing it is still an orphan",
          "evidence/run.md: nothing in docs" in text and "evidence/run.md: no README" not in text, text)
    (root / ".agents" / "rules").mkdir(parents=True)
    (root / ".agents" / "rules" / "r.md").write_text("See `.agent/lone.md` and [nope](.agent/nope.md).\n", encoding="utf-8")
    (root / ".claude").mkdir(parents=True)
    (root / ".claude" / "CLAUDE.md").write_text("See `.agent/plan/t/evidence/run.md` and [nope](.agent/nope2.md).\n", encoding="utf-8")
    p = tool("docs_drift.py", "--only", "orphan", "--only", "dangling", cwd=root)
    text = p.stdout + p.stderr
    check("docs_drift: .agents/rules counts as referrer and dangling source; .claude/CLAUDE.md is ignored",
          "  .agent/lone.md:" not in text and ".agents/rules/r.md: links to `.agent/nope.md`" in text
          and ".claude/CLAUDE.md" not in text and "evidence/run.md: nothing in docs" in text, text)


def docs_links_leg(tmp: Path) -> None:
    """S1 gate: a doc citing src/a.c sees edit -> CHANGED, affirm -> OK, rename -> MOVED + new path, delete -> GONE + sha; plus the grammar edges."""
    print("\ndocs_links: citation states")
    root = tmp / "links-proj"
    (root / "src").mkdir(parents=True)
    plan_dir = root / "docs" / PRIVATE / "plan"
    plan_dir.mkdir(parents=True)
    (root / "pyproject.toml").write_text('[project]\nname = "links"\n', encoding="utf-8")
    body = "".join(f"line {i} of a.c\n" for i in range(20))  # rename detection needs content to match
    (root / "src" / "a.c").write_text(body, encoding="utf-8")
    (root / "src" / "m.py").write_text("def f():\n    return 1\n\n\nclass K:\n    def g(self):\n        pass\n", encoding="utf-8")
    (root / "src" / "gone.c").write_text("int gone;\n", encoding="utf-8")
    (root / "src" / "gone.h").write_text("#pragma once\n", encoding="utf-8")
    doc = plan_dir / "p.md"

    def links(*args: str) -> tuple[str, int]:
        p = tool("docs_links.py", *args, cwd=root)
        return p.stdout + p.stderr, p.returncode

    def states() -> dict[tuple[str, str | None], dict]:
        p = tool("docs_links.py", "check", "--json", f"docs/{PRIVATE}/plan/p.md", cwd=root)
        out = p.stdout  # stderr carries uv's install lines
        try:
            return {(r["path"], r["symbol"]): r for r in json.loads(out)["citations"]}
        except ValueError:
            return {("error", out): {}}

    new_project(root)
    run(["git", "add", "src", "pyproject.toml"], root, check=True)
    run(["git", "commit", "-q", "-m", "add"], root, check=True)
    first = run(["git", "rev-parse", "HEAD"], root).stdout.strip()
    doc.write_text(f"---\nkind: plan\none_line: Cites code\nstatus: live\ncode_at: {first}\n---\n\n"
                   "Uses [a](src/a.c), [f](src/m.py#f), [g](src/m.py#K.g), [nope](src/m.py#missing), [line](src/a.c#12), "
                   "[later](src/never.c), `src/gone.c/.h`, `src/notyet.c`, [doc](other.md), ![img](src/img.c), `[x](src/fenced.c)`.\n",
                   encoding="utf-8")
    s = states()
    check("unchanged code is OK", s.get(("src/a.c", None), {}).get("state") == "OK", str(s))
    check("a symbol the backend finds is OK", s.get(("src/m.py", "f"), {}).get("state") == "OK"
          and s.get(("src/m.py", "K.g"), {}).get("state") == "OK", str(s))
    check("a symbol not found is UNRESOLVED", s.get(("src/m.py", "missing"), {}).get("state") == "UNRESOLVED", str(s))
    check("a line citation is refused", s.get(("src/a.c", "12"), {}).get("state") == "LINE", str(s))
    check("a declared link to a path never built is UNRESOLVED; a mention of one is silent",
          s.get(("src/never.c", None), {}).get("state") == "UNRESOLVED" and ("src/notyet.c", None) not in s, str(s))
    check("md links, images and code spans are not citations", ("other.md", None) not in s and ("src/fenced.c", None) not in s
          and ("src/img.c", None) not in s, str(s))

    (root / "src" / "a.c").write_text(body + "edited\n", encoding="utf-8")
    run(["git", "commit", "-qam", "edit a"], root, check=True)
    check("edit -> CHANGED", states().get(("src/a.c", None), {}).get("state") == "CHANGED")
    since, rc = links("check", "--since", "HEAD~1")
    check("--since names the doc citing the changed path, exit 1", rc == 1 and "CHANGED" in since and "src/a.c" in since
          and "m.py" not in since, since)
    out, rc = links("affirm", f"docs/{PRIVATE}/plan/p.md")
    check("affirm refuses while a citation does not resolve", rc != 0 and "missing" in out and first in doc.read_text(encoding="utf-8"), out)
    text = doc.read_text(encoding="utf-8")
    doc.write_text(text.replace(", [nope](src/m.py#missing), [line](src/a.c#12), [later](src/never.c)", ""), encoding="utf-8")
    (root / "src" / "a.c").write_text(body + "dirty\n", encoding="utf-8")
    out, rc = links("affirm", f"docs/{PRIVATE}/plan/p.md")
    check("affirm refuses while a cited path has uncommitted changes", rc != 0 and "uncommitted" in out, out)
    run(["git", "checkout", "--", "src/a.c"], root, check=True)
    out, rc = links("affirm", f"docs/{PRIVATE}/plan/p.md", "--at", "nosuchrev")
    check("affirm refuses a rev that is not a commit", rc != 0, out)
    run(["git", "checkout", "-qb", "side"], root, check=True)
    (root / "src" / "side.c").write_text("int s;\n", encoding="utf-8")
    run(["git", "add", "src"], root, check=True)
    run(["git", "commit", "-qm", "side"], root, check=True)
    side = run(["git", "rev-parse", "HEAD"], root).stdout.strip()
    run(["git", "checkout", "-q", "-"], root, check=True)
    out, rc = links("affirm", f"docs/{PRIVATE}/plan/p.md", "--at", side)
    check("affirm refuses a commit not in HEAD's history", rc != 0 and "not in HEAD's history" in out, out)
    out, rc = links("affirm", f"docs/{PRIVATE}/plan/p.md")
    head = run(["git", "rev-parse", "HEAD"], root).stdout.strip()
    check("affirm sets code_at = HEAD", rc == 0 and f"code_at: {head}" in doc.read_text(encoding="utf-8"), out)
    check("affirm -> OK", states().get(("src/a.c", None), {}).get("state") == "OK")
    out, rc = links("check", "--since", "HEAD~1")
    check("--since is silent once affirmed", rc == 0, out)

    (root / "src" / "sub").mkdir()
    (root / "src" / "a.c").rename(root / "src" / "sub" / "a2.c")
    (root / "src" / "gone.c").unlink()
    (root / "src" / "gone.h").unlink()
    s = states()
    check("an uncommitted deletion is GONE (worktree)", s.get(("src/gone.c", None), {}).get("detail", {}).get("sha") == "worktree", str(s))
    run(["git", "add", "-A", "src"], root, check=True)
    run(["git", "commit", "-qm", "move and delete"], root, check=True)
    sha = run(["git", "log", "-1", "--format=%h"], root).stdout.strip()
    s = states()
    moved, gone = s.get(("src/a.c", None), {}), s.get(("src/gone.c", None), {})
    check("rename -> MOVED + new path", moved.get("state") == "MOVED" and moved["detail"].get("new") == "src/sub/a2.c", str(moved))
    check("delete -> GONE + sha", gone.get("state") == "GONE" and gone["detail"].get("sha") == sha, str(gone))
    check("`x.c/.h` names both files", s.get(("src/gone.h", None), {}).get("state") == "GONE", str(s))
    out, rc = links("affirm", f"docs/{PRIVATE}/plan/p.md")
    check("affirm refuses while a cited path is GONE/MOVED", rc != 0, out)

    (plan_dir / "done.md").write_text("---\nstatus: done, landed\n---\n\n`src/gone.c`\n", encoding="utf-8")
    (plan_dir.parent / "archive" / "plan").mkdir(parents=True)
    (plan_dir.parent / "archive" / "plan" / "old.md").write_text("---\nkind: plan\n---\n\n`src/gone.c`\n", encoding="utf-8")  # archived = path, not a field
    out, _rc = links("check")
    check("default set skips a done plan and an archive", "p.md" in out and "done.md" not in out and "old.md" not in out, out)

    (root / ".agents" / "rules").mkdir(parents=True)
    (root / ".agents" / "AGENTS.md").write_text("Uses `src/gone.c`.\n", encoding="utf-8")
    (root / ".agents" / "rules" / "r.md").write_text("Uses `src/gone.h`.\n", encoding="utf-8")
    (root / ".claude").mkdir(parents=True)
    (root / ".claude" / "CLAUDE.md").write_text("Uses `src/gone.c`.\n", encoding="utf-8")
    out, _rc = links("check")
    check("default set includes .agents/AGENTS.md and .agents/rules/*.md, skips .claude/CLAUDE.md",
          ".agents/AGENTS.md" in out and ".agents/rules/r.md" in out and ".claude/CLAUDE.md" not in out, out)

    elsewhere = tmp / "links-code"
    elsewhere.mkdir()
    for name in ("src", ".git"):
        shutil.move(root / name, elsewhere / name)  # a move, not copy + rmtree: git objects are read-only on Windows
    out, _rc = links("check")
    check("without the code root, nothing resolves to GONE", "GONE" not in out, out)
    (root / "docs" / PRIVATE / ".code-root").write_text(f"# code checkout\n{elsewhere.as_posix()}\n", encoding="utf-8")
    out, _rc = links("check")
    check("docs/.agent/.code-root points at a checkout elsewhere", f"deleted in {sha}" in out, out)


def docs_graph_leg(tmp: Path) -> None:
    """G gate: hierarchy by location, `parent:` override, link + citation + relation edges, bad edges -> findings (load still succeeds), around/path output."""
    print("\ndocs_graph: nodes, edges, findings")
    root = tmp / "graph-proj"
    topic = root / "docs" / PRIVATE / "plan" / "topic"
    (topic / "sub").mkdir(parents=True)
    (root / "src").mkdir()
    new_project(root)
    (root / "src" / "a.c").write_text("int a;\n", encoding="utf-8")
    run(["git", "add", "src", "pyproject.toml"], root, check=True)
    run(["git", "commit", "-qm", "code"], root, check=True)
    (root / "src" / "a.c").write_text("int a = 1;\n", encoding="utf-8")
    run(["git", "commit", "-qam", "edit"], root, check=True)
    first = run(["git", "rev-parse", "HEAD~1"], root).stdout.strip()
    files = {
        "README.md": "# Topic\n\nIndex.\n",
        "a.md": f"---\nkind: plan\ncode_at: {first}\nrelations:\n  - {{type: extends, to: b.md}}\n  - type: blocks\n    to: sub/c.md\n---\n# A\n\n"
                "See [b's S1](b.md#S1) and [b missing](b.md#S9), cites [a](src/a.c).\n",
        "b.md": "# B\n\n## S1 First\n\ntext\n\n## S2 Second\n\nmore\n",
        "d.md": "---\nrelations:\n  - {type: extends, to: nowhere.md}\n  - {type: Bad Type, to: a.md}\n  - just-a-string\n  - {type: parent, to: a.md}\n---\n# D\n",
        "e.md": "---\nparent: f.md\n---\n# E\n",
        "f.md": "---\nparent: e.md\n---\n# F\n",
        "g.md": "---\nparent: missing.md\n---\n# G\n",
        "sub/README.md": "# Sub\n",
        "sub/c.md": "---\nparent: ../a.md\n---\n# C\n",
        "sub/h.md": "# H\n\n`docs/.agent/plan/topic/b.md` mentioned.\n",
        "big.md": "# Big\n\n" + "x" * 2552 + "\n",  # 2560 bytes (2563 with CRLF on Windows) -> 2.5KB; 3 lines
    }
    for name, text in files.items():
        (topic / name).write_text(text, encoding="utf-8")

    p = tool("docs_graph.py", "json", cwd=root)
    try:
        g = json.loads(p.stdout)
    except ValueError:
        check("docs_graph json loads despite bad edges", False, p.stdout + p.stderr)
        return
    check("docs_graph json loads despite bad edges", p.returncode == 0 and g.get("schema") == 1, p.stderr)
    t = f"{PRIVATE}/plan/topic/"
    edges = {(e["from"].removeprefix(t), e["to"].removeprefix(t), e["type"], e.get("rel")) for e in g["edges"]}
    parent = {e["from"].removeprefix(t): (e["to"].removeprefix(t), e.get("source")) for e in g["edges"] if e["type"] == "parent"}
    check("location: dir README parents its docs and the sub-dir README", parent.get("b.md") == ("README.md", "location")
          and parent.get("sub/README.md") == ("README.md", "location") and parent.get("sub/h.md") == ("sub/README.md", "location"), str(parent))
    check("frontmatter parent: overrides location", parent.get("sub/c.md") == ("a.md", "frontmatter"), str(parent))
    check("link to a section id -> doc#ID edge", ("a.md", "b.md#S1", "link", None) in edges, str(edges))
    check("backticked docs/ path -> mention edge", ("sub/h.md", "b.md", "mention", None) in edges, str(edges))
    check("relations, both list forms -> relation edges", ("a.md", "b.md", "relation", "extends") in edges
          and ("a.md", "sub/c.md", "relation", "blocks") in edges, str(edges))
    cites = [e for e in g["edges"] if e["type"] == "cites"]
    check("citation edge carries docs_links state", [(e["to"], e.get("state")) for e in cites] == [("src/a.c", "CHANGED")], str(cites))
    found = "\n".join(g["findings"])
    for what, needle in (("anchor missing", "no section S9"), ("relation target missing", "nowhere.md"), ("bad relation type", "Bad Type"),
                         ("entry not a mapping", "just-a-string"), ("reserved relation type", "`parent` has its own field"),
                         ("parent target missing", "missing.md"), ("parent cycle", "closes a cycle")):
        check(f"bad edge -> finding: {what}", needle in found, found)
    check("cycle: the dropped override falls back to location", parent.get("e.md") == ("README.md", "location")
          and parent.get("f.md") == ("e.md", "frontmatter"), str(parent))
    drift = tool("docs_drift.py", "--only", "graph", cwd=root)
    check("docs_drift --only graph lists the same findings", f"=== graph: {len(g['findings'])} ===" in drift.stdout, drift.stdout + drift.stderr)

    p_a = tool("docs_graph.py", "around", "plan/topic/a.md", cwd=root)
    out = p_a.stdout.splitlines()
    check("around: node, up, down, out/in edges, code status, one line each",
          out[0].startswith("node plan/topic/a.md plan ") and out[1] == "up plan/topic/README.md" and "down plan/topic/sub/c.md" in out
          and "1 out link plan/topic/b.md#S1 L11" in out and "1 out relation:extends plan/topic/b.md" in out
          and any(ln.startswith("code CHANGED src/a.c L11") for ln in out), p_a.stdout + p_a.stderr)
    p_c = tool("docs_graph.py", "around", "src/a.c", cwd=root)
    check("around a code node: who cites it, with state", "code CHANGED plan/topic/a.md L11" in p_c.stdout, p_c.stdout + p_c.stderr)
    check("around a code node: size = file lines", p_c.stdout.splitlines()[0] == "node src/a.c code 1L", p_c.stdout + p_c.stderr)
    (root / "src" / "u.go").write_text("package main\nfunc x() {}\n", encoding="utf-8")
    p_batch = tool("docs_graph.py", "around", "plan/topic/a.md", "src/a.c", cwd=root)
    check("around multi-id: blocks in order separated by a blank line, matching single calls",
          p_batch.returncode == 0 and p_batch.stdout == p_a.stdout.rstrip("\n") + "\n\n" + p_c.stdout, p_batch.stdout + p_batch.stderr)
    p_be = tool("docs_graph.py", "around", "--best-effort", "plan/topic/a.md", "no/such.md", "src/u.go#x", "src/a.c", cwd=root)
    blocks = p_be.stdout.strip().split("\n\n")
    check("around --best-effort: inline errors for missing + unsupported-symbol ids, later ids still print, exit 0",
          p_be.returncode == 0 and len(blocks) == 4 and blocks[0] == p_a.stdout.strip()
          and blocks[1].startswith("error no/such.md:") and blocks[2].startswith("error src/u.go#x:")
          and "no language backend" in blocks[2] and blocks[3] == p_c.stdout.strip(), p_be.stdout + p_be.stderr)
    p_strict = tool("docs_graph.py", "around", "plan/topic/a.md", "no/such.md", cwd=root)
    p_strict_go = tool("docs_graph.py", "around", "src/u.go#x", cwd=root)
    check("around without --best-effort: missing or unsupported-symbol id still exits non-zero",
          p_strict.returncode != 0 and p_strict_go.returncode != 0, p_strict.stderr + p_strict_go.stderr)
    (root / "src" / "u.go").unlink()
    p = tool("docs_graph.py", "around", f"docs/{PRIVATE}/plan/topic/b.md#S1", cwd=root)
    check("around doc#Section: size = L<first>-<end>, its read line, parent = its doc, inbound link", p.stdout.splitlines()[:3] == ["node plan/topic/b.md#S1 section L3-6", f"read: Read docs/{PRIVATE}/plan/topic/b.md offset=3 limit=4", "up plan/topic/b.md"]
          and "1 in link plan/topic/a.md L11" in p.stdout, p.stdout + p.stderr)
    p = tool("docs_graph.py", "around", "plan/topic/big.md", cwd=root)
    check("around doc: size = <KB> <lines>L", p.stdout.splitlines()[0] == "node plan/topic/big.md 2.5KB 3L", p.stdout + p.stderr)
    check("brief Nodes: line -> ids in order (CRLF ok)", brief_nodes("Task: graph-state\nNodes: req:41 plan/x/README.md#G2a src/a.c\r\n") == ["req:41", "plan/x/README.md#G2a", "src/a.c"]
          and brief_nodes("Task: x\nsee Nodes: y\n") == [] and brief_nodes("Task: x\n") == [])
    check("brief Nodes: line split on commas too; a stored pre-split dispatch row is normalised on read",
          brief_nodes("Nodes: a.md#V8b, b.md#L11,c.md#S1\n") == ["a.md#V8b", "b.md#L11", "c.md#S1"]
          and dispatch_nodes({"nodes": ["a.md#V8b,", "b.md#L11"]}) == ["a.md#V8b", "b.md#L11"] and dispatch_nodes({}) == [])
    p = tool("docs_graph.py", "path", "plan/topic/sub/h.md", "src/a.c", cwd=root)
    check("path: shortest edge path, either direction", p.stdout.splitlines() == [
        "plan/topic/sub/h.md -mention-> plan/topic/b.md", "plan/topic/b.md <-link- plan/topic/a.md",
        "plan/topic/a.md -cites-> src/a.c"], p.stdout + p.stderr)

    data = tmp / "graph-front.json"
    data.write_text(json.dumps({f"{t}g.md": {"kind": "plan", "one_line": "G", "parent": "a.md", "relations": [{"type": "blocks", "to": "b.md"}]}}), encoding="utf-8")
    p = tool("docs_frontmatter.py", str(data), "--write", cwd=root)
    g = json.loads(tool("docs_graph.py", "json", cwd=root).stdout)
    edges = {(e["from"].removeprefix(t), e["to"].removeprefix(t), e["type"], e.get("rel")) for e in g["edges"]}
    check("docs_frontmatter writes parent + relations the graph reads", p.returncode == 0 and ("g.md", "a.md", "parent", None) in edges
          and ("g.md", "b.md", "relation", "blocks") in edges and not any(f.startswith(f"{t}g.md") for f in g["findings"]), p.stdout + p.stderr)
    data.write_text(json.dumps({f"{t}g.md": {"kind": "plan", "one_line": "G", "relations": [{"type": "derived_from", "to": "b.md"}]}}), encoding="utf-8")
    p = tool("docs_frontmatter.py", str(data), cwd=root)
    check("docs_frontmatter refuses a relation type that has its own field", p.returncode != 0 and "derived_from" in p.stdout, p.stdout + p.stderr)


def docs_candidates_leg(tmp: Path) -> None:
    """L7b gate: `docs_graph.py candidates` nominates by size (one Read cannot take it) and by growth since the one_line last changed (git of docs/.agent's own repo, renames followed); a doc whose growth history is censored or absent is listed as unmeasurable; nothing is written."""
    print("\ndocs_graph candidates: size and growth nominations")
    root = tmp / "candidates-proj"
    corpus = root / "docs" / PRIVATE
    topic = corpus / "plan" / "topic"
    topic.mkdir(parents=True)
    new_project(root)
    for args in (["init", "-q", "."], ["config", "user.email", "t@example.com"], ["config", "user.name", "t"]):
        run(["git", *args], corpus, check=True)
    # Growth amounts: the two edges of the gap plan docs-hygiene V6 measured (4110 B judged below, 11427 B above); the threshold sits between them.
    below, above = 4110, 11427
    # Size limits of the harness Read tool: 2000 lines, 25000 tokens at ~4 bytes per token.
    read_lines, read_bytes = 2000, 25_000 * 4
    doc = lambda one_line, body="": f"---\nkind: plan\none_line: {one_line}\n---\n\n# T\n{body}"  # noqa: E731
    pad = lambda n: "y" * (n - 1) + "\n"  # noqa: E731  exactly n bytes

    def commit(msg: str) -> None:
        run(["git", "add", "-A"], corpus, check=True)
        run(["git", "commit", "-qm", msg], corpus, check=True)

    (topic / "old.md").write_text(doc("Present when the history starts"), encoding="utf-8")
    commit("root: history starts with old.md")
    for name in ("grown", "steady", "reworded", "moved-from"):
        (topic / f"{name}.md").write_text(doc(f"The {name} plan"), encoding="utf-8")
    commit("add four docs")
    (topic / "grown.md").write_text(doc("The grown plan", pad(above)), encoding="utf-8")
    (topic / "steady.md").write_text(doc("The steady plan", pad(below)), encoding="utf-8")
    (topic / "reworded.md").write_text(doc("The reworded plan, now covering more", pad(above)), encoding="utf-8")
    (topic / "old.md").write_text(doc("Present when the history starts", pad(above)), encoding="utf-8")
    (topic / "moved-from.md").write_text(doc("The moved-from plan", pad(above)), encoding="utf-8")
    commit("grow and reword")
    run(["git", "mv", "plan/topic/moved-from.md", "plan/topic/moved.md"], corpus, check=True)
    commit("rename only: the growth sits before it, so only a followed rename sees it")
    (topic / "fresh.md").write_text(doc("Never committed", pad(above)), encoding="utf-8")
    (topic / "long.md").write_text(doc("Many short lines", "l\n" * (read_lines + 1)), encoding="utf-8")
    (topic / "wide.md").write_text(doc("Few long lines", pad(read_bytes + 1)), encoding="utf-8")
    before = {p: p.read_bytes() for p in (root / "docs").rglob("*") if p.is_file() and ".git" not in p.parts}

    p = tool("docs_graph.py", "candidates", cwd=root)
    lines = p.stdout.splitlines()
    by = lambda kind: sorted(ln.split()[1] for ln in lines if ln.split()[0] == kind)  # noqa: E731
    check("candidates exits 0", p.returncode == 0, p.stdout + p.stderr)
    check("size: over Read's line limit and over its byte budget -> both listed; nothing else", by("size") == ["plan/topic/long.md", "plan/topic/wide.md"], p.stdout)
    check("growth: above the gap since the one_line was set, also across a rename -> listed; below it, or reworded -> not",
          by("growth") == ["plan/topic/grown.md", "plan/topic/moved.md"], p.stdout)
    check("growth line carries the bytes added (independent: the padding written)", any(ln.startswith(f"growth plan/topic/grown.md  +{above / 1024:.1f}KB since ") for ln in lines), p.stdout)
    check("unmeasurable: history starts with the doc's one_line, or never committed -> listed with the reason",
          {ln.split()[1]: ln.split("  ", 2)[2] for ln in lines if ln.startswith("unmeasurable")}.get("plan/topic/old.md") == "history starts with its current one_line"
          and any(ln.startswith("unmeasurable  plan/topic/fresh.md  never committed") for ln in lines), p.stdout)
    check("read-only: no file written", before == {p: p.read_bytes() for p in (root / "docs").rglob("*") if p.is_file() and ".git" not in p.parts}, p.stdout)


def docs_state_leg(tmp: Path) -> None:
    """G3a gate (I2): item state and away markers come from ledger rows only -- latest `state` row per node wins, null deletes, a request is an item too,
    an `away` row with text null clears the node's markers; a `State:` / `! AWAY` line in a doc is prose. Rows naming no item and bad values are `show` anomalies."""
    print("\nstate: ledger `state` / `away` rows in the graph and in show anomalies")
    root = tmp / "state-proj"
    topic = root / "docs" / PRIVATE / "plan" / "topic"
    topic.mkdir(parents=True)
    new_project(root)
    (topic / "README.md").write_text("# Topic\n", encoding="utf-8")
    (topic / "a.md").write_text("# Plan\n\n## S1 Good\n\n## S2 Bad\n\n## S3 Dropped then cleared\n\n## S4 Prose only\nState: queued\n! AWAY 2026-12-01: prose -- not -- read\n\n"
                                "## S5 Away cleared\n", encoding="utf-8")
    t = f"{PRIVATE}/plan/topic/a.md"
    ts = "2026-12-05T00:00:00.000Z"
    rows = [{"t": "req", "id": "req:1", "ts": ts, "msg": "a1b2c3d4.00000001", "text": "a request"},
            {"t": "state", "node": f"{t}#S1", "value": "held P0 probe", "ts": ts}, {"t": "state", "node": f"{t}#S1", "value": "queued", "ts": "2026-12-06T00:00:00.000Z"},
            {"t": "state", "node": f"{t}#S2", "value": "waiting", "ts": ts},
            {"t": "state", "node": f"{t}#S3", "value": "dropped 2026-12-05 no", "ts": ts}, {"t": "state", "node": f"{t}#S3", "value": None, "ts": ts},
            {"t": "state", "node": "req:1", "value": "ask which?", "ts": ts},
            {"t": "state", "node": f"{t}#S9", "value": "queued", "ts": ts},
            {"t": "away", "node": t, "date": "2026-12-03", "text": "top -- why -- ev", "ts": ts},
            {"t": "away", "node": f"{t}#S5", "date": "2026-12-04", "text": "x -- y -- z", "ts": ts}, {"t": "away", "node": f"{t}#S5", "date": "2026-12-05", "text": None, "ts": ts},
            {"t": "away", "node": "req:1", "date": "2026-12-04", "text": "picked B -- cheaper -- R3", "ts": ts}]
    (root / "docs" / PRIVATE / ".ledger.jsonl").write_text("".join(json.dumps(r) + "\n" for r in rows), encoding="utf-8")

    g = json.loads(tool("docs_graph.py", "json", cwd=root).stdout)
    nodes = {n["id"]: n for n in g["nodes"]}
    state = {i.removeprefix(f"{t}#"): (n["item_state"], n["item_state_at"]) for i, n in nodes.items() if "item_state" in n}
    check("graph: item state = the latest row per node as written, null deletes, a request is an item, a doc line is prose", state == {
        "S1": ("queued", "2026-12-06T00:00:00.000Z"), "S2": ("waiting", ts), "req:1": ("ask which?", ts)}, str(state))
    away = {i.removeprefix(f"{t}#") if i != t else "": n["away"] for i, n in nodes.items() if "away" in n}
    check("graph: away rows on doc, section and request nodes; a null row clears the node; a doc marker is prose", away == {
        "": [{"date": "2026-12-03", "text": "top -- why -- ev"}], "req:1": [{"date": "2026-12-04", "text": "picked B -- cheaper -- R3"}]}, str(away))
    p = tool("docs_state.py", "show", "--filter", "anomaly", "--filter", "away", "--filter", "ask", cwd=root)
    check("show: a state row naming no item and a value outside the grammar are anomalies; away and ask list the request", p.stdout.splitlines() == [
        "! no default branch (origin/HEAD, main, master all absent): landing not judged",
        f"! {t}#S2: state `waiting`: unknown state `waiting`; known: queued, held, ask, manager, dropped",
        f"! {t}#S9: state row names no section or request of the graph",
        f"! {t}#S1: state `queued` in a doc that is not a live plan (no kind): `next` never lists it; move the item into a plan",
        "ask req:1 which?",
        "away plan/topic/a.md 2026-12-03 top -- why -- ev",
        "away req:1 2026-12-04 picked B -- cheaper -- R3"], p.stdout + p.stderr)
    from _project import state_problem
    check("state grammar: queued bare, held/ask/manager need an argument, dropped needs date + why",
          [state_problem(v) is None for v in ("queued", "queued x", "held P0", "ask q?", "manager do it", "dropped 2026-12-05 why", "dropped why", "dropped 2026-12-05", "")]
          == [True, False, True, True, True, True, False, False, False])


def git_state_leg(tmp: Path) -> None:
    """G3b gate: `git_state` in a temp repo -- landed, review + branch, gone (gc'd), queued + landed join, origin/HEAD default + unpushed, no default branch, in-progress markers (per worktree)."""
    print("\ngit_state: landed / review / gone, worktrees, unpushed, in-progress markers")
    root = tmp / "gs-proj"
    (root / "docs" / PRIVATE).mkdir(parents=True)

    def repo(path: Path, branch: str) -> None:
        run(["git", "init", "-q", "-b", branch, "."], path, check=True)
        run(["git", "config", "user.email", "t@example.com"], path, check=True)
        run(["git", "config", "user.name", "t"], path, check=True)

    def commit(path: Path, name: str) -> str:
        (path / name).write_text(name, encoding="utf-8")
        run(["git", "add", name], path, check=True)
        run(["git", "commit", "-qm", name], path, check=True)
        return run(["git", "rev-parse", "HEAD"], path, check=True).stdout.strip()

    repo(root, "main")
    base = commit(root, "base")
    run(["git", "checkout", "-qb", "feat"], root, check=True)
    review = commit(root, "feat")
    run(["git", "checkout", "-q", "main"], root, check=True)
    run(["git", "checkout", "-qb", "lost"], root, check=True)
    lost = commit(root, "lost")
    run(["git", "checkout", "-q", "main"], root, check=True)
    run(["git", "branch", "-qD", "lost"], root, check=True)
    run(["git", "reflog", "expire", "--expire=now", "--all"], root, check=True)
    run(["git", "gc", "-q", "--prune=now"], root, check=True)
    landed = commit(root, "landed")
    wt = tmp / "gs-wt"
    run(["git", "worktree", "add", "-q", str(wt), "-b", "wtb"], root, check=True)
    check("setup: the deleted branch's commit is gone after gc", run(["git", "cat-file", "-e", f"{lost}^{{commit}}"], root).returncode != 0)

    cwd = os.getcwd()
    os.chdir(root)  # docs_links resolves ROOT at import: needs a project above the cwd
    try:
        import docs_graph as dg
    finally:
        os.chdir(cwd)
    L, R, X = "p.md#L", "p.md#R", "p.md#X"
    gs = dg.git_state(root, {L: landed, R: review, X: lost})
    check("git_state: sha on main -> landed; sha on an unmerged branch -> review + that branch; gc'd sha -> gone + anomaly", gs["default"] == "main" and gs["nodes"] == {
        L: {"sha": landed, "state": "landed", "branches": []},
        R: {"sha": review, "state": "review", "branches": ["feat"]},
        X: {"sha": lost, "state": "gone", "branches": []}} and gs["anomalies"] == [f"{X}: recorded commit {lost} is not in the repository"], str(gs))
    check("git_state: worktree list (main + linked), no upstream -> no unpushed, nothing in progress",
          sorted(w["branch"] for w in gs["worktrees"]) == ["main", "wtb"] and gs["unpushed"] == [] and gs["in_progress"] == [], str(gs))

    # V8e: a code root opened over WSL's UNC share lists worktrees added inside WSL as POSIX paths; they map onto the same share and distro.
    porcelain = "worktree //wsl.localhost/Distro/srv/repo\nHEAD aaa\nbranch refs/heads/main\n\nworktree /srv/wt-feat\nHEAD bbb\nbranch refs/heads/feat\n"
    real_git = dg.git
    dg.git = lambda _code, *args, **_kw: porcelain if args[:2] == ("worktree", "list") else None
    try:
        unc = dg._worktrees(Path(r"\\wsl.localhost\Distro\srv\repo"))
        legacy = dg._worktrees(Path(r"\\wsl$\Other\srv\repo"))
        plain = dg._worktrees(root)
    finally:
        dg.git = real_git
    check("WSL UNC root: a POSIX worktree path -> the root's share and distro; the main entry git already spelled for Windows stays",
          [w["path"] for w in unc] == ["//wsl.localhost/Distro/srv/repo", r"\\wsl.localhost\Distro\srv\wt-feat"], str(unc))
    check("WSL root in the \\\\wsl$ spelling keeps that spelling and its own distro", legacy[1]["path"] == r"\\wsl$\Other\srv\wt-feat", str(legacy))
    check("a root outside WSL's share: worktree paths unchanged", [w["path"] for w in plain] == ["//wsl.localhost/Distro/srv/repo", "/srv/wt-feat"], str(plain))

    os.chdir(root)
    try:
        import docs_state as ds
    finally:
        os.chdir(cwd)
    g = dg.Graph()
    for nid, st in ((L, "queued"), (R, "queued"), (X, "queued")):
        g.node(nid, "section", item_state=st)
    check("queued + landed -> anomaly; queued + review / gone -> none", ds.state_anomalies(g, gs) == [f"{L}: state `queued` but commit {landed} is on main"])
    # Every open state waits on something; a landed commit under any of them is a line nobody updated (a PM reported "blocked on a decision" for work merged a week before).
    for st, kw in (("held P0 probe", "held"), ("manager pick the cache layout", "manager"), ("ask keep the v1 format?", "ask")):
        g.node(L, "section", item_state=st)
        check(f"{kw} + landed -> one anomaly naming item and commit", ds.state_anomalies(g, gs) == [f"{L}: state `{kw}` but commit {landed} is on main"], str(ds.state_anomalies(g, gs)))
    g.nodes[L].pop("item_state")
    check("no State + landed -> no anomaly", ds.state_anomalies(g, gs) == [])
    pre = [{"t": "dispatch", "id": "old", "ts": "2026-12-04T00:00:00.000Z", "nodes": []}, {"t": "adopt", "ts": "2026-12-05T00:00:00.000Z"}, {"t": "optin", "ts": "2026-12-05T00:00:00.000Z", "session": None}, {"t": "dispatch", "id": "new", "ts": "2026-12-06T00:00:00.000Z", "nodes": []}]
    check("ledger anomalies judge dispatches from the optin row on only; an old `adopt` row is no row", ds.ledger_anomalies(g, pre) == ['-: dispatch new brief has no `Nodes:` line (clear: rec {"resolve": {"new": "<reason>"}})'], str(ds.ledger_anomalies(g, pre)))
    ctx = [{"t": "optin", "ts": "2026-12-05T00:00:00.000Z"}, {"t": "dispatch", "id": "d-ctx", "ts": "2026-12-06T00:00:00.000Z", "role": "researcher", "nodes": [L, "gone/renamed.py#Sym"]}]
    g.node(L, "section")
    check("running dispatch: a context node that no longer resolves is still a line", len(ds.ledger_anomalies(g, ctx)) == 1 and "names no file" in ds.ledger_anomalies(g, ctx)[0], str(ds.ledger_anomalies(g, ctx)))
    for st in ("completed", "cancelled"):
        done = ctx + [{"t": "report", "id": "d-ctx", "status": st}]
        check(f"{st} dispatch: context renamed after the hand-back / end -> no line", ds.ledger_anomalies(g, done) == [], str(ds.ledger_anomalies(g, done)))
    impl = [dict(r, role="implementer") if r["t"] == "dispatch" else r for r in ctx] + [{"t": "report", "id": "d-ctx", "status": "completed"}]
    check("handed-back implementer keeps the missing-commit check", len(ds.ledger_anomalies(g, impl)) == 1 and "no recorded commit" in ds.ledger_anomalies(g, impl)[0], str(ds.ledger_anomalies(g, impl)))
    g.nodes.pop(L, None)
    no_row = [r for r in pre if r["t"] != "optin"]
    check("ledger anomalies: no optin row, no dispatch judged", ds.ledger_anomalies(g, no_row) == [], str(ds.ledger_anomalies(g, no_row)))

    run(["git", "update-ref", "refs/remotes/origin/main", base], root, check=True)
    run(["git", "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main"], root, check=True)
    for key, value in (("remote.origin.url", "."), ("remote.origin.fetch", "+refs/heads/*:refs/remotes/origin/*"), ("branch.main.remote", "origin"), ("branch.main.merge", "refs/heads/main")):
        run(["git", "config", key, value], root, check=True)
    gs = dg.git_state(root, {L: landed, "p.md#B": base})
    check("origin/HEAD is the default: a commit past origin/main -> review on main, the base -> landed; main is 1 ahead of its upstream",
          gs["default"] == "origin/main" and gs["nodes"] == {
              L: {"sha": landed, "state": "review", "branches": ["main", "wtb"]},
              "p.md#B": {"sha": base, "state": "landed", "branches": []}} and gs["unpushed"] == [{"branch": "main", "ahead": 1}], str(gs))

    (root / ".git" / "MERGE_HEAD").write_text(base + "\n", encoding="utf-8")
    check("MERGE_HEAD present -> in progress; the linked worktree has its own git dir and stays clear",
          dg.git_state(root, {})["in_progress"] == ["MERGE_HEAD"] and dg.git_state(wt, {})["in_progress"] == [])
    (root / ".git" / "rebase-merge").mkdir()
    check("rebase-merge dir adds its marker", dg.git_state(root, {})["in_progress"] == ["MERGE_HEAD", "rebase-merge"])

    odd = tmp / "gs-trunk"
    odd.mkdir()
    repo(odd, "trunk")
    only = commit(odd, "only")
    gs = dg.git_state(odd, {"p.md#T": only})
    check("no origin/HEAD, no main / master -> anomaly, existing sha not judged", gs["default"] is None and gs["nodes"] == {} and gs["anomalies"] == [
        "no default branch (origin/HEAD, main, master all absent): landing not judged"], str(gs))
    check("next line: the heading after its id, decoration and separator dropped; a bare id heading adds nothing",
          ds._heading_rest({"title": "**R10**: Fix the cap"}, "x.md#R10") == "Fix the cap" and ds._heading_rest({"title": "R10"}, "x.md#R10") == "")
    runner_leg(root, gs)


def _local_sh() -> str | None:
    """A POSIX sh on this host: PATH, else the one Git for Windows ships next to git (`Git/cmd/git.exe` -> `Git/bin/sh.exe` or `Git/usr/bin/sh.exe`)."""
    found = shutil.which("sh")
    if found or not shutil.which("git"):
        return found
    base = Path(shutil.which("git")).resolve().parents[1]
    return next((str(p) for p in (base / "bin" / "sh.exe", base / "usr" / "bin" / "sh.exe") if p.is_file()), None)


def framing_checks(co, where: str) -> None:
    """The coprocess frame carries any git answer byte-exact: NUL + past the 64 KiB pipe buffer, empty, stderr only, rc 1 vs 128, stdin and args sh would expand."""
    import threading as th

    blob, arg = b"a'b\n\n$(x) `y` \\ \xc3\xbc", "a\n'$HOME' \"q\" \\"
    cases = [
        (["head", "-c", "70000", "/dev/zero"], None, (0, b"\0" * 70000, b"")),
        (["printf", "%s", ""], None, (0, b"", b"")),
        (["sh", "-c", "echo e >&2; exit 1"], None, (1, b"", b"e\n")),
        (["sh", "-c", "exit 128"], None, (128, b"", b"")),
        (["cat"], blob, (0, blob, b"")),
        (["printf", "%s", arg], None, (0, arg.encode("utf-8"), b"")),
        (["exit", "3"], None, (3, b"", b"")),  # a builtin name runs in a subshell: the loop survives (next case)
        (["cd", "/"], None, (0, b"", b"")),
    ]
    got = [co.run(argv, stdin) for argv, stdin, _ in cases]
    bad = [(c[0], g) for c, g in zip(cases, got) if g != c[2]]
    check(f"coprocess frame byte-exact ({where}): NUL > 64 KiB, empty, stderr only, rc 1 / 128 / 3, stdin + args with quotes, $(), newlines; loop survives `exit`",
          not bad and co.dead is None, repr(bad)[:300])
    answers: dict[int, object] = {}
    threads = [th.Thread(target=lambda i=i: answers.__setitem__(i, co.run(["printf", "%s", str(i)]))) for i in range(8)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    check(f"concurrent callers each get their own frame ({where})", answers == {i: (0, str(i).encode(), b"") for i in range(8)}, repr(answers)[:300])


def coprocess_leg() -> None:
    """R28-S2: one long-lived shell per distro carries the WSL tier's git calls. The shipped loop under a local sh; every way it can stop answering
    (closed, malformed, short, hung, pipe gone) -> one reason, later calls None, `_git_run` reruns per-call; then the real wsl.exe, gated by the probe."""
    import contextlib
    import io
    import time

    import _project as pj

    sh = _local_sh()
    check("a local POSIX sh runs the transport test", sh is not None, "no sh on PATH or beside git")
    if sh is None:
        return
    co = pj._Coprocess([sh, "-c", pj.COPROC_LOOP], deadline=CALL_TIMEOUT_S)  # a live shell: the product's COPROC_FRAME_S would turn a loaded host into "dead"
    try:
        framing_checks(co, "local sh")
    finally:
        co.proc.stdin.close()
        co.proc.wait()
    check("EOF on stdin ends the loop rc 0 (its temp dir trap runs)", co.proc.returncode == 0, str(co.proc.returncode))

    py = [sys.executable, "-c"]
    hang_s = 0.5  # the one wait this test pays: a fake that never answers is killed at its deadline
    slack_s = CALL_TIMEOUT_S  # interpreter start, kill and reap on a loaded host
    fakes = {  # fake coprocesses, one failure each; python, so kill() ends the pipe's only writer
        "output closed": "import sys; sys.stdin.readline()",
        "bad header": "import sys; sys.stdin.readline(); sys.stdout.buffer.write(b'W\\0S\\0L\\0\\n'); sys.stdout.flush()",
        "short frame (3 of 10 bytes)": "import sys; sys.stdin.readline(); sys.stdout.buffer.write(b'0 10 0\\nabc'); sys.stdout.flush()",
        f"no frame in {hang_s:g} s": "import sys, time; sys.stdin.readline(); time.sleep(60)",
    }
    for why, src in fakes.items():
        deadline = hang_s if why.startswith("no frame") else slack_s  # an answering fake fails by itself: its deadline is out of reach, so a slow interpreter start is not read as a hang
        fake = pj._Coprocess([*py, src], deadline=deadline)
        t0 = time.monotonic()
        try:
            fake.run(["git", "status"])
            raised = None
        except pj._CoprocDead as e:
            raised = str(e)
        took = time.monotonic() - t0
        check(f"coprocess stops answering -> _CoprocDead {why!r}, killed, later calls None (no hang: {took:.1f} s)",
              raised is not None and raised.startswith(why) and fake.run(["git", "status"]) is None and fake.proc.wait() is not None and took < deadline + slack_s, f"{raised!r} {took:.1f}s")
    gone = pj._Coprocess([*py, "pass"])
    gone.proc.wait()
    try:
        gone.run(["git", "status"])
        raised = None
    except pj._CoprocDead as e:
        raised = str(e)
    check("coprocess already exited -> _CoprocDead (pipe failed or output closed), stdin closed (no GC re-flush of the frame -> `Exception ignored ... OSError`)",
          raised is not None and (raised.startswith("pipe failed") or raised == "output closed") and gone.proc.stdin.closed, repr(raised))

    unc = r"\\wsl.localhost\Distro\repo"
    real_probe, real_run = pj._probe_wsl, subprocess.run
    calls: list[list[str]] = []
    co = pj._Coprocess([sh, "-c", pj.COPROC_LOOP], deadline=CALL_TIMEOUT_S)  # a live shell: the product's COPROC_FRAME_S would turn a loaded host into "dead"
    try:
        pj._PROBES.clear()
        pj._probe_wsl = lambda d: None
        pj._COPROCS["Distro"] = co
        pj.subprocess.run = lambda argv, **kw: calls.append(argv) or subprocess.CompletedProcess(argv, 0, b"per-call", b"")
        framed = pj._git_run(Path(unc), "--version")
        check("WSL root with a live coprocess -> the call goes through it (no subprocess.run), argv = git -C <posix> --no-optional-locks",
              calls == [] and framed.args == ["git", "-C", "/repo", "--no-optional-locks", "--version"] and isinstance(framed.returncode, int) and framed.stdout + framed.stderr,
              f"{calls} {framed.args} {framed.stdout[:40]!r}")
        co.proc.kill()
        co.proc.wait()
        err = io.StringIO()
        with contextlib.redirect_stderr(err):
            first, second = pj._git_run(Path(unc), "status"), pj._git_run(Path(unc), "status")
        check("coprocess died mid-run -> this and later calls run one wsl.exe each (`_git_argv`), one stderr line naming why",
              [c[:2] for c in calls] == [["wsl.exe", "-d"]] * 2 and first.stdout == second.stdout == b"per-call" and err.getvalue().count("\n") == 1 and "git coprocess wsl:Distro stopped" in err.getvalue(),
              f"{calls} {err.getvalue()!r}")
    finally:
        pj._probe_wsl, pj.subprocess.run = real_probe, real_run
        pj._PROBES.clear()
        pj._COPROCS.pop("Distro", None)

    try:  # real wsl.exe, gated by the same probe the product uses; prints which ran
        listed = bounded(["wsl.exe", "-l", "-q"], encoding="utf-16-le").stdout.split()
    except OSError:
        listed = []
    distro = listed[0] if listed else None
    why = pj._probe_wsl(distro) if distro else "no wsl.exe or no distro"
    if why is None:
        try:
            pj._COPROCS[distro].deadline = CALL_TIMEOUT_S
            framing_checks(pj._COPROCS[distro], "real wsl.exe")
        finally:
            live = pj._COPROCS.pop(distro)
            live.proc.stdin.close()
            live.proc.wait()
            pj._PROBES.clear()
    print(f"  real wsl.exe coprocess: {'ran' if why is None else f'skipped ({why})'}")


def runner_leg(root: Path, gs: dict) -> None:
    """R28: git runs where the files live. Tier by probe (stubbed, counted: the guard is shown to fire both ways), paths across the seam, the fallback line."""
    import _project as pj
    import docs_graph as dg
    import docs_state as ds

    check("a plain checkout runs host git, recorded", gs["runner"] == {"name": "host", "fallback": None}, str(gs["runner"]))
    unc, legacy = r"\\wsl.localhost\Distro\a b\ü", r"\\wsl$\Other\srv"
    check("to_runner: share -> distro POSIX path (spaces, non-ASCII kept); share root -> /; other paths unchanged",
          [pj.to_runner(unc), pj.to_runner(legacy), pj.to_runner("//wsl.localhost/Distro"), pj.to_runner(str(root))] == ["/a b/ü", "/srv", "/", str(root)])
    check("to_host(to_runner(p)) == p in either spelling; a POSIX path under a non-WSL root, or a UNC path, unchanged",
          pj.to_host(unc, pj.to_runner(unc)) == unc and pj.to_host(legacy, pj.to_runner(legacy)) == legacy
          and pj.to_host(root, "/srv/x") == "/srv/x" and pj.to_host(unc, "//host/s") == "//host/s")
    real_probe, calls = pj._probe_wsl, []
    try:
        for answer in (None, "rc -1: WSL_E_DISTRO_NOT_FOUND"):
            pj._PROBES.clear()
            pj._probe_wsl = lambda d, a=answer: calls.append(d) or a
            argv, again = pj._git_argv(Path(unc), "status"), pj._git_argv(Path(unc + r"\sub"), "status")
            if answer is None:
                check("WSL root + probe ok -> wsl.exe --exec git, POSIX -C, no safe.directory, --no-optional-locks",
                      argv == ["wsl.exe", "-d", "Distro", "--exec", "git", "-C", "/a b/ü", "--no-optional-locks", "status"] and pj.git_runner(unc) == ("wsl:Distro", None), str(argv))
            else:
                check("WSL root + probe failed -> host argv with safe.directory, reason recorded",
                      argv[:2] == ["git", "-C"] and f"safe.directory={Path(unc)}" in argv and pj.git_runner(unc) == ("host", answer), str(argv))
            check("probe memoized per distro per process (one call for two roots on one share)", calls == ["Distro"], str(calls))
            calls.clear()
        host = pj._git_argv(root, "status")
        check("non-WSL root -> host argv, probe never asked", host[:2] == ["git", "-C"] and "--no-optional-locks" in host and calls == [], str(calls))
    finally:
        pj._probe_wsl = real_probe
        pj._PROBES.clear()
    missing = pj._probe_wsl("NoSuchDistro-selftest")  # real wsl.exe: rc -1 + UTF-16 text; no wsl.exe: OSError. Either -> not None
    check("real probe of a missing distro -> refused with a reason (rc + text checked, not error parsing)", isinstance(missing, str) and missing, repr(missing))
    fb = {**gs, "worktrees": gs["worktrees"][:1], "unpushed": [], "in_progress": [], "runner": {"name": "host", "fallback": "rc -1"}}
    lines = ds.derive(dg.Graph(), fb, [])[0]["git"]
    check("WSL root fell back -> one git line first naming the reason; host / wsl runners print none",
          lines == ["git runner host: wsl.exe probe failed (rc -1); worktree dirty may be false (symlinks, autocrlf)"]
          and ds.derive(dg.Graph(), {**fb, "runner": {"name": "wsl:D", "fallback": None}}, [])[0]["git"] == [], str(lines))


def seat_leg(tmp: Path) -> None:
    """Seat gate: `docs_state.py rec` stamps every row's `session` with the full id of the first set SESSION_ENVS var (Claude, Codex, Antigravity), whichever message key it records; all unset -> rows keep the 8-char prefix of their key and one `seat: unknown` line goes to stderr."""
    print("\nseat: rec stamps the writer's full session id; unset -> legacy stamp + one `seat: unknown` line")
    root = tmp / "seat-proj"
    (root / "docs" / PRIVATE).mkdir(parents=True)
    new_project(root)
    (root / "docs" / PRIVATE / ".project-docs").write_text("", encoding="utf-8")
    ledger = root / "docs" / PRIVATE / ".ledger.jsonl"
    claude_id = "0e69b4ff-1111-4222-8333-444455556666"
    agy_id = "11111111-1111-4111-8111-111111111111"
    codex_id = "22222222-2222-4222-8222-222222222222"
    unset = {k: v for k, v in os.environ.items() if k not in SESSION_ENVS}

    def rec(env: dict, payload: object) -> subprocess.CompletedProcess:
        return bounded(["uv", "run", str(TOOLS / "docs_state.py"), "rec"], root, json.dumps(payload), env=env)

    p = rec({**unset, "CLAUDE_CODE_SESSION_ID": claude_id}, {"msgs": {"a1b2c3d4.00000001": [{"text": "first"}]}})
    check("seat: rec with Claude env -> exit 0, no seat line", p.returncode == 0 and SEAT_UNKNOWN not in p.stderr, p.stderr)
    p = rec({**unset, "ANTIGRAVITY_CONVERSATION_ID": agy_id}, {"msgs": {"11111111.00000001": None}})
    check("seat: rec with Antigravity env -> exit 0, no seat line", p.returncode == 0 and SEAT_UNKNOWN not in p.stderr, p.stderr)
    p = rec({**unset, "CODEX_THREAD_ID": codex_id}, {"msgs": {"22222222.00000001": None}})
    check("seat: rec with Codex env -> exit 0, no seat line", p.returncode == 0 and SEAT_UNKNOWN not in p.stderr, p.stderr)
    p = rec(unset, {"msgs": {"b1b2c3d4.00000002": None}})
    check("seat: rec without any session env -> exit 0, one seat line", p.returncode == 0 and p.stderr.count(SEAT_UNKNOWN) == 1, p.stderr)
    p = rec({**unset, "CLAUDE_CODE_SESSION_ID": claude_id}, {"msgs": {"e5e5e5e5.00000005": None}})
    check("seat: a key of another session id is stamped with the writer's id", p.returncode == 0, p.stderr)
    got = [(r["t"], r["session"], r.get("key")) for r in [json.loads(ln) for ln in ledger.read_text(encoding="utf-8").splitlines()]]
    check("seat: rows carry the env's full id; without it the key's 8-char prefix; msg keys keep 8 chars",
          got == [("req", claude_id, None), ("msg", claude_id, "a1b2c3d4.00000001"), ("msg", agy_id, "11111111.00000001"),
                  ("msg", codex_id, "22222222.00000001"), ("msg", "b1b2c3d4", "b1b2c3d4.00000002"), ("msg", claude_id, "e5e5e5e5.00000005")], str(got))


def docs_message_gate_leg(tmp: Path) -> None:
    """`rec` keys must name a unique local manager message at or after opt-in; classifier remains sticky.managerMessages."""
    print("\nrec: message keys resolve through the local manager-message classifier")
    home = tmp / "home-docs_message_gate"
    home.mkdir(exist_ok=True)
    os.environ["HOME"] = os.environ["USERPROFILE"] = str(home)
    plugin = TOOLS.parents[2]
    writers = {
        "docs_state.py": (TOOLS / "docs_state.py", {"req", "msg", "state", "away", "commit", "close", "report", "resolve", "optin"}),
        "dispatch-log.ts": (plugin / "lib" / "dispatch-log.ts", {"dispatch", "report", "consult"}),
        "0.1.20_state_ledger.py": (plugin / "migrations" / "0.1.20_state_ledger.py", {"state", "away"}),
        "0.1.22_optin_row.py": (plugin / "migrations" / "0.1.22_optin_row.py", {"optin"}),
        "0.1.22_req_citations.py": (plugin / "migrations" / "0.1.22_req_citations.py", {"close"}),
        "0.1.25_fold_decisions.py": (plugin / "migrations" / "0.1.25_fold_decisions.py", {"msg", "close"}),
        "0.1.33_req_record_retire.py": (plugin / "migrations" / "0.1.33_req_record_retire.py", {"close"}),
    }
    found = {name: set(re.findall(r'(?:"t"|t)\s*:\s*"([a-z]+)"', path.read_text(encoding="utf-8"))) for name, (path, _expected) in writers.items()}
    doc = (TOOLS / "docs_state.py").read_text(encoding="utf-8").split('"""', 2)[1]
    rows = doc.split("Rows:", 1)[1].split("\nA report", 1)[0]
    declared = set(re.findall(r"`([a-z]+)`\s*\{t(?:[, ])", rows))
    expected = {name: types for name, (_path, types) in writers.items()}
    check("ledger row inventory matches every writer and lists migrations / retired adopt", found == expected and declared == set().union(*expected.values())
          and "Migrations write `state`, `away`, `optin` and `close` with `session: null`" in doc and "`adopt` is a retired row type and old rows are ignored" in doc,
          f"writers={found}; declared={declared}")

    root = tmp / f"message-gate-proj-{time.time_ns()}"
    new_project(root)
    private = root / "docs" / PRIVATE
    (private / "plan").mkdir(parents=True, exist_ok=True)
    (private / "plan" / "p.md").write_text("---\nkind: plan\n---\n# P\n", encoding="utf-8")
    (private / ".project-docs").write_text("", encoding="utf-8")
    ledger = private / ".ledger.jsonl"
    cutoff = "2026-12-01T00:00:00.000Z"
    ledger.write_text(json.dumps({"t": "optin", "ts": cutoff, "session": None}) + "\n", encoding="utf-8")
    transcript = Path(os.environ["HOME"]) / ".claude" / "projects" / "selftest" / "m2test01.jsonl"
    transcript.parent.mkdir(parents=True, exist_ok=True)

    def message(mid: str, text: str, ts: str) -> dict:
        return {"type": "user", "uuid": f"{mid}-1111-4111-8111-111111111111", "promptId": f"{mid}-0000-4000-8000-000000000000", "promptSource": "sdk", "timestamp": ts,
                "message": {"role": "user", "content": text}}

    records = [message("00000001", "before opt-in", "2026-11-30T00:00:00.000Z"),
               message("00000002", "<task-notification><status>completed</status></task-notification>", "2026-12-02T00:00:00.000Z"),
               message("00000003", "record this manager request", "2026-12-02T00:00:00.000Z")]
    transcript.write_text("".join(json.dumps(r) + "\n" for r in records), encoding="utf-8")

    def rec(key: str, *, seed: bool = True) -> subprocess.CompletedProcess:
        return bounded(["uv", "run", str(TOOLS / "docs_state.py"), "rec"], root, json.dumps({"msgs": {key: [{"text": "request"}]}}),
                       env=None if seed else dict(os.environ, SELFTEST_NO_MESSAGE_SEED="1"))  # env replaces the whole environment: merge, or uv loses HOME and PATH and fetches from the network

    before = ledger.read_bytes()
    p = rec("m2test01.00000001")
    check("pre-opt-in transcript message -> refused, ledger unchanged", p.returncode == 2 and "at or after opt-in" in p.stderr and ledger.read_bytes() == before, p.stderr)
    p = rec("m2test01.00000002")
    check("unstamped task notification -> refused, ledger unchanged", p.returncode == 2 and "at or after opt-in" in p.stderr and ledger.read_bytes() == before, p.stderr)
    p = rec("m2test01.00000003")
    check("post-opt-in manager message -> request recorded", p.returncode == 0 and {r.get("key") for r in (json.loads(x) for x in ledger.read_text(encoding="utf-8").splitlines())} == {None, "m2test01.00000003"}, p.stdout + p.stderr)
    before = ledger.read_bytes()
    p = rec("m2miss01.00000004", seed=False)
    check("missing session transcript -> refused, ledger unchanged", p.returncode == 2 and "expected one local transcript" in p.stderr and ledger.read_bytes() == before, p.stderr)
    for project in ("selftest-a", "selftest-b"):
        ambiguous = transcript.parent.parent / project / "m2ambig0.jsonl"  # session prefix = 8 chars (MSG_KEY)
        ambiguous.parent.mkdir(parents=True, exist_ok=True)
        ambiguous.write_text("", encoding="utf-8")
    p = rec("m2ambig0.00000005", seed=False)
    check("ambiguous session transcript -> refused, ledger unchanged", p.returncode == 2 and "found 2" in p.stderr and ledger.read_bytes() == before, p.stderr)


def docs_around_words_leg(tmp: Path) -> None:
    """`around` reads a message's words from its local transcript at query time (_transcripts.stored_text): typed text, citation quote, option answer, legacy uuid key, automated notice, missing / ambiguous transcript, not found; a failed lookup -> bare `msg <key>` lines. The ledger holds keys only."""
    print("\naround: message words are read from the transcript at query time")
    home = tmp / "home-docs_around_words"
    home.mkdir(exist_ok=True)
    os.environ["HOME"] = os.environ["USERPROFILE"] = str(home)
    root = tmp / f"around-words-proj-{time.time_ns()}"
    new_project(root)
    private = root / "docs" / PRIVATE
    private.mkdir(parents=True, exist_ok=True)
    (private / ".project-docs").write_text("", encoding="utf-8")
    ledger = private / ".ledger.jsonl"
    day = "2026-12-02T00:00:00.000Z"
    projects = home / ".claude" / "projects"

    def ids(prefix: str, tail: str) -> str:  # built, not literal: the public-lint denylist flags uuid-shaped literals
        return f"{prefix}-{tail}"

    def typed(prompt_id: str, text: str, *, uuid: str | None = None, origin: dict | None = None) -> dict:
        row = {"type": "user", "uuid": uuid or f"{prompt_id}-1111-4111-8111-111111111111", "promptId": f"{prompt_id}-0000-4000-8000-000000000000", "promptSource": "sdk",
               "timestamp": day, "message": {"role": "user", "content": text}}
        return {**row, "origin": origin} if origin else row

    asked = {"type": "assistant", "uuid": "asked-1111", "message": {"role": "assistant", "content": [
        {"type": "tool_use", "id": "tu1", "name": "AskUserQuestion", "input": {"questions": [{"question": "Which path?", "header": "Path", "options": [{"label": "Option A"}, {"label": "Option B"}]}]}}]}}
    answer = {"type": "user", "uuid": ids("00000021", "1111-4111-8111-111111111111"), "promptId": ids("00000020", "0000-4000-8000-000000000000"), "timestamp": day,
              "message": {"role": "user", "content": [{"type": "tool_result", "tool_use_id": "tu1", "content": "answered"}]}, "toolUseResult": {"answers": {"Which path?": "Option B"}}}
    quote = typed("00000012", 'a reply to quote\n<assistant_citations>[{"citation":{"text":"the plan line","comment":"a note"}}]</assistant_citations>')
    legacy = typed("00000042", "legacy text", uuid=ids("00000041", "1111-4111-8111-111111111111"))  # key = session + uuid of the record, before ec221e8
    notice = typed("00000051", "<task-notification><status>completed</status></task-notification>", origin={"kind": "task-notification"})

    def transcript(project: str, session: str, records: list[dict]) -> None:
        d = projects / project
        d.mkdir(parents=True, exist_ok=True)
        (d / f"{session}.jsonl").write_text("".join(json.dumps(r) + "\n" for r in records), encoding="utf-8")

    transcript("selftest-w", "m2text01", [typed("00000011", "please use token: quartzfox42 for the job\nsecond line"), quote, asked, answer, legacy, notice])
    (projects / "selftest-w" / "m2fail01.jsonl").mkdir(parents=True)  # a directory: reading it fails, so the node run fails and the lookup raises
    for project in ("selftest-a", "selftest-b"):
        transcript(project, "m2ambig0", [typed("00000071", "two copies")])  # session prefix = 8 chars (MSG_KEY)

    keys = ["m2text01.00000011", "m2text01.00000012", "m2text01.00000021", "m2text01.00000041", "m2text01.00000051", "m2miss01.00000061", "m2ambig0.00000071", "m2text01.00000099"]
    rows = [{"t": "optin", "ts": "2026-12-01T00:00:00.000Z", "session": None},
            {"t": "req", "id": "req:1", "ts": day, "session": None, "text": "request one", "msg": "m2text01.00000011"},
            {"t": "req", "id": "req:2", "ts": day, "session": None, "text": "request two", "msg": "m2fail01.00000081"}]
    rows += [{"t": "msg", "key": key, "session": None, "ts": day, "reqs": ["req:1"]} for key in keys]
    rows += [{"t": "msg", "key": "m2fail01.00000081", "session": None, "ts": day, "reqs": ["req:2"]}]
    ledger.write_text("".join(json.dumps(r) + "\n" for r in rows), encoding="utf-8")

    g = bounded(["uv", "run", str(TOOLS / "docs_graph.py"), "around", "req:1"], root)
    out = g.stdout.splitlines()
    check("around req:1 exits 0", g.returncode == 0, g.stdout + g.stderr)
    for line in ["msg m2text01.00000011 2026-12-02", "  | please use token: quartzfox42 for the job", "  | second line",
                 "msg m2text01.00000012 2026-12-02", "  | a reply to quote", "  > the plan line -- a note",
                 "msg m2text01.00000021 2026-12-02", "  ? Which path? -> Option B",
                 "msg m2text01.00000041 2026-12-02", "  | legacy text",
                 "msg m2text01.00000051 (automated notice)",
                 "msg m2miss01.00000061 (no transcript on this host)",
                 "msg m2ambig0.00000071 (ambiguous: 2 transcripts)",
                 "msg m2text01.00000099 (not found in its transcript)"]:
        check(f"around req:1 prints {line!r}", line in out, g.stdout)
    g2 = bounded(["uv", "run", str(TOOLS / "docs_graph.py"), "around", "req:2"], root)
    check("around with a failed transcript lookup: exit 0, bare msg line", g2.returncode == 0 and "msg m2fail01.00000081" in g2.stdout.splitlines()
          and not any(line.startswith("msg m2fail01.00000081 ") for line in g2.stdout.splitlines()), g2.stdout + g2.stderr)
    stored = [json.loads(x) for x in ledger.read_text(encoding="utf-8").splitlines()]
    check("ledger: message rows hold keys only, no words", all("text" not in r for r in stored if r.get("t") == "msg"), str(stored))


def docs_request_leg(tmp: Path) -> None:
    """G3h gate: `docs_state.py rec` and the request nodes of `docs_graph.build` in a temp code repo -- the Q8 example, refusals leave every file byte-identical, the lock, atomic write order, closure by landing, implementer anomaly."""
    print("\nrec: requests, item state, commits, ledger lock, request nodes")
    root = tmp / "req-proj"
    topic = root / "docs" / PRIVATE / "plan" / "topic"
    topic.mkdir(parents=True)
    (root / "pyproject.toml").write_text('[project]\nname = "demo"\n', encoding="utf-8")
    for cmd in (["git", "init", "-q", "-b", "main", "."], ["git", "config", "user.email", "t@example.com"], ["git", "config", "user.name", "t"]):
        run(cmd, root, check=True)

    def commit(name: str) -> str:
        (root / name).write_text(name, encoding="utf-8")
        run(["git", "add", name], root, check=True)
        run(["git", "commit", "-qm", name], root, check=True)
        return run(["git", "rev-parse", "HEAD"], root, check=True).stdout.strip()

    (root / "src").mkdir()
    (root / "src" / "x.py").write_text("def run():\n    return 1\n", encoding="utf-8")  # a context id of the dispatches below: judged against the code root
    main_sha = commit("base")
    run(["git", "checkout", "-qb", "feat"], root, check=True)
    feat_sha = commit("feat")
    run(["git", "checkout", "-q", "main"], root, check=True)
    plan = topic / "p.md"
    plan.write_text("# Plan\n\n## S1 First\ntext one\n\n## S2 Second\ntext two\n\n## S3 Third\nbody three\n\n"
                    "## D6 Decision\nbody six\n\n## P0 Probe\ntail\n", encoding="utf-8")
    P = "plan/topic/p.md"
    N = f"{PRIVATE}/{P}"  # graph id
    ledger = root / "docs" / PRIVATE / ".ledger.jsonl"

    def rec(payload: object) -> subprocess.CompletedProcess:
        return bounded(["uv", "run", str(TOOLS / "docs_state.py"), "rec"], root, json.dumps(payload))

    def snapshot() -> dict[str, bytes]:
        return {str(f.relative_to(root)): f.read_bytes() for f in (root / "docs").rglob("*") if f.is_file()}

    def rows() -> list[dict]:
        return [json.loads(ln) for ln in ledger.read_text(encoding="utf-8").splitlines()] if ledger.exists() else []

    def py(code: str, stdin: str = "") -> subprocess.CompletedProcess:
        """Code run in the project's cwd with the tools importable: docs_links binds ROOT at import, one project per process."""
        return bounded([sys.executable, "-c", f"import sys; sys.path.insert(0, {str(TOOLS)!r})\n{code}"], root, stdin)

    # --- opt-in gate: the marker alone
    before = snapshot()
    p = rec({"msgs": {"a1b2c3d4.00000001": None}})
    check("rec without the opt-in marker -> exit 2, nothing written", p.returncode == 2 and "not opted in" in p.stderr and snapshot() == before, p.stderr)
    (root / "docs" / PRIVATE / ".project-docs").write_text("", encoding="utf-8")
    check("the `adopt` subcommand is gone", tool("docs_state.py", "adopt", cwd=root).returncode == 2)

    # --- the Q8 example: requests (closed with a record / open attached), ack, item state set / replaced / deleted, commit by sha prefix
    today = date.today().isoformat()
    p = rec({"state": {f"{P}#S2": "queued", f"{P}#S3": "queued"}})
    check("rec state alone: one `state` row per item, no doc written", p.returncode == 0 and p.stdout.splitlines()[:2] == [
        f"~ {P}#S2 state: (none) -> queued", f"~ {P}#S3 state: (none) -> queued"] and "State" not in plan.read_text(encoding="utf-8"), p.stdout + p.stderr)
    p = rec({"msgs": {"a1b2c3d4.00000007": [{"text": "keep manual compaction", "at": f"{P}#D6", "record": "O3: manual compaction stays; no Now write first", "new": "first request on that decision"},
                                      {"text": "probe the Stop payload"}],
                      "a1b2c3d4.00000008": None},
             "state": {f"{P}#S1": "ask which option?", f"{P}#S2": "held P0", f"{P}#S3": None},
             "commits": {f"{P}#S1": main_sha[:7]}})
    check("rec: output lines (an `at` + `record` item stays open: its record is a citation, not a closure)", p.returncode == 0 and p.stdout.splitlines() == [
        f'+ req:1 a1b2c3d4.00000007 "keep manual compaction" open @{P}#D6',
        "+ req:1 decided: O3: manual compaction stays; no Now write first",
        '+ req:2 a1b2c3d4.00000007 "probe the Stop payload" open',
        "= a1b2c3d4.00000008 null",
        f"~ {P}#S1 state: (none) -> ask which option?",
        f"~ {P}#S2 state: queued -> held P0",
        f"- {P}#S3 state: queued",
        f"> {P}#S1 {main_sha[:7]} landed",
        "= req:1 stays open: close {req:1} if answered, state queued if work follows",
        "open requests: 2 (docs_state.py show --filter request)"], p.stdout + p.stderr)  # S1's state is written after its commit landed: a revisited state, no anomaly
    got = rows()
    check("rec: ledger rows (ts dropped; sha prefix stored full)", all(re.fullmatch(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z", r.pop("ts")) for r in got) and got == [
        {"t": "state", "node": f"{N}#S2", "value": "queued", "session": None}, {"t": "state", "node": f"{N}#S3", "value": "queued", "session": None},
        {"t": "req", "id": "req:1", "session": "a1b2c3d4", "msg": "a1b2c3d4.00000007", "text": "keep manual compaction", "at": f"{N}#D6", "new": "first request on that decision"},
        {"t": "req", "id": "req:2", "session": "a1b2c3d4", "msg": "a1b2c3d4.00000007", "text": "probe the Stop payload"},
        {"t": "msg", "key": "a1b2c3d4.00000007", "session": "a1b2c3d4", "reqs": ["req:1", "req:2"]},  # no words in the ledger
        {"t": "msg", "key": "a1b2c3d4.00000008", "session": "a1b2c3d4", "reqs": None},
        {"t": "state", "node": f"{N}#S1", "value": "ask which option?", "session": "a1b2c3d4"}, {"t": "state", "node": f"{N}#S2", "value": "held P0", "session": "a1b2c3d4"},
        {"t": "state", "node": f"{N}#S3", "value": None, "session": "a1b2c3d4"},
        {"t": "commit", "node": f"{N}#S1", "sha": main_sha, "session": "a1b2c3d4"}] and len(main_sha) == 40, str(got))
    check("rec: doc lines (no state line written; the record cites req:1 as `(on req:1)`, not a closure)", plan.read_text(encoding="utf-8") == (
        "# Plan\n\n## S1 First\ntext one\n\n## S2 Second\ntext two\n\n## S3 Third\nbody three\n\n"
        f"## D6 Decision\nbody six\n- {today} [user] O3: manual compaction stays; no Now write first (on req:1)\n\n## P0 Probe\ntail\n"))

    # --- request nodes, req: cites edges, unknown id
    (topic / "q.md").write_text("# Q\n\nCites req:77 and `req:88` here.\n\n```\nreq:99\n```\n", encoding="utf-8")
    (topic.parents[1] / "archive" / "plan" / "topic").mkdir(parents=True, exist_ok=True)
    (topic.parents[1] / "archive" / "plan" / "topic" / "old.md").write_text("---\nkind: plan\n---\n# Old\n\n## A1 Archived\nbody\n\nreq:55\n", encoding="utf-8")
    g = json.loads(tool("docs_graph.py", "json", cwd=root).stdout)
    nodes = {n["id"]: n for n in g["nodes"]}
    check("graph: request nodes carry text / msg / at / state / closed_by", {k: {x: y for x, y in v.items() if x != "messages"} for k, v in nodes.items() if k.startswith("req:")} == {
        "req:1": {"id": "req:1", "type": "request", "text": "keep manual compaction", "msgs": ["a1b2c3d4.00000007"], "at": f"{N}#D6", "state": "open"},
        "req:2": {"id": "req:2", "type": "request", "text": "probe the Stop payload", "msgs": ["a1b2c3d4.00000007"], "state": "open"}}, str(nodes))
    cites = [(e["from"], e["to"], e["line"]) for e in g["edges"] if e["to"].startswith("req:")]
    check("graph: `req:` cites edge from the innermost id'd section around the line (else the doc), with its line", cites == [(f"{N}#D6", "req:1", 14)], str(cites))
    check("graph: unknown id -> one finding each, plain or in an inline code span; fenced block and archive doc ignored", [f for f in g["findings"] if "req:" in f] == [
        f"{PRIVATE}/plan/topic/q.md:3: cites `req:77`: no such request in the ledger", f"{PRIVATE}/plan/topic/q.md:3: cites `req:88`: no such request in the ledger"], str(g["findings"]))
    p = tool("docs_graph.py", "around", "req:1", cwd=root)
    check("around a request node: kind column and the citing section", p.stdout.splitlines()[0] == "node req:1 request" and f"1 in cites {P}#D6 L14" in p.stdout, p.stdout + p.stderr)
    # a request at a section of an archived doc is closed (closed_by archived); a `(req:<n>)` line in an archived doc no longer closes it; a live `at` stays open
    old_md = topic.parents[1] / "archive" / "plan" / "topic" / "old.md"
    old_md.write_text(old_md.read_text(encoding="utf-8") + "\nrecorded (req:91)\n", encoding="utf-8")
    before_rows = ledger.read_bytes()
    with ledger.open("a", encoding="utf-8") as f:
        for rid, at in (("req:90", f"{PRIVATE}/archive/plan/topic/old.md#A1"), ("req:91", None), ("req:92", N + "#D6")):
            f.write(json.dumps({"t": "req", "id": rid, "msg": "a1b2c3d4.00000099", "text": "archive probe", **({"at": at} if at else {})}) + "\n")
    arch = {n["id"]: (n["state"], n.get("closed_by")) for n in json.loads(tool("docs_graph.py", "json", cwd=root).stdout)["nodes"] if n["id"] in ("req:90", "req:91", "req:92")}
    check("graph: request `at` an archived doc -> closed by archived; `(req:91)` in an archived doc stays open; live `at` open", arch == {
        "req:90": ("closed", "archived"), "req:91": ("open", None), "req:92": ("open", None)}, str(arch))
    p = tool("docs_graph.py", "around", "req:90", cwd=root)
    check("around an archived-closed request shows why", "archived" in p.stdout, p.stdout + p.stderr)
    ledger.write_bytes(before_rows)
    (topic / "q.md").unlink()
    old_md.unlink()

    # --- refusals: exit 2 and every file byte-identical, though the payload also holds a valid request
    good = {"a1b2c3d4.00000030": [{"text": "valid part"}]}
    for name, payload in (
            ("invalid state value", {"msgs": good, "state": {f"{P}#S2": "waiting"}}),
            ("unknown `at`", {"msgs": {"a1b2c3d4.00000030": [{"text": "x", "at": f"{P}#Z9"}]}}),
            ("archived `at`", {"msgs": {"a1b2c3d4.00000030": [{"text": "x", "at": f"{PRIVATE}/archive/plan/topic/old.md#A1", "record": "should refuse"}]}}),
            ("`at` without `record`", {"msgs": {"a1b2c3d4.00000030": [{"text": "x", "at": f"{P}#D6"}]}}),
            ("unknown `commits` node", {"msgs": good, "commits": {f"{P}#Z9": main_sha}}),
            ("unresolvable sha", {"msgs": good, "commits": {f"{P}#S1": "deadbeef"}}),
            ("re-recorded key", {"msgs": {"a1b2c3d4.00000007": None}}),
            ("malformed key", {"msgs": {"m7": None}}),
            ("old .m<n> key form", {"msgs": {"a1b2c3d4.m7": None}})):
        before = snapshot()
        p = rec(payload)
        check(f"refused: {name} -> exit 2, files byte-identical", p.returncode == 2 and p.stderr.startswith("refused:") and snapshot() == before, f"rc={p.returncode} {p.stderr}")

    # --- L3a F2: a missing grammar is a finding on its citation; a .py citation still resolves with tree_sitter_java blocked
    (root / "l3afix").mkdir()
    (root / "l3afix" / "x.py").write_text("def run():\n    return 1\n", encoding="utf-8")
    (root / "l3afix" / "T.java").write_text("class T { void run() {} }\n", encoding="utf-8")
    p = py("import sys; sys.modules['tree_sitter_java'] = None\n"
           "from pathlib import Path\n"
           "from docs_links import Symbols\n"
           "s = Symbols(Path.cwd())\n"
           "print(s.lookup('l3afix/x.py', 'run'))\n"
           "print(s.lookup('l3afix/T.java', 'run'))\n")
    out = p.stdout.splitlines()
    check("F2: .py citation resolves; .java citation reports 'does not import' and names tree_sitter_java", p.returncode == 0 and len(out) == 2 and out[0] == "None" and "does not import" in out[1] and "tree_sitter_java" in out[1], p.stdout + p.stderr)
    (root / "l3afix" / "x.py").unlink()
    (root / "l3afix" / "T.java").unlink()
    (root / "l3afix").rmdir()

    # --- L3a F3: the head markers the index and the drift check read
    p = py("from _project import SUPERSEDED_MARK, UNKNOWN_MARK\n"
           "print(bool(SUPERSEDED_MARK.search('! SUPERSEDED 2026-12-01 by M5')), bool(UNKNOWN_MARK.search('! UNKNOWN 2026-12-01 -- figure wrong')))\n"
           "print(bool(SUPERSEDED_MARK.search('! superseded 2026-12-01 by M5')), bool(SUPERSEDED_MARK.search('**SUPERSEDED** 2026-12-01')))\n")
    check("F3: `! SUPERSEDED` and `! UNKNOWN` heads match; `! superseded` does not; bold `**SUPERSEDED**` still matches", p.returncode == 0 and p.stdout.splitlines() == ["True True", "False True"], p.stdout + p.stderr)

    # --- the latest commit row per node wins; an unmerged branch is `review`
    p = rec({"commits": {f"{P}#S1": feat_sha[:7]}})
    check("second commits entry for a node wins; branch not on main -> review + branch", p.returncode == 0 and p.stdout.splitlines()[0] == f"> {P}#S1 {feat_sha[:7]} review feat", p.stdout + p.stderr)
    check("ledger lock sits beside the ledger, the name the corpus .gitignore ignores", py("import _project\nprint(_project.LEDGER_LOCK)").stdout.strip() == f"{PRIVATE}/.ledger.lock")
    check("ledger reader: commit_pairs keeps the latest row", py("import docs_state, json\nfrom docs_links import DOCS\nfrom _project import LEDGER, read_ledger\n"
                                                              "print(json.dumps(docs_state.commit_pairs(read_ledger(DOCS / LEDGER))))").stdout.strip() == json.dumps({f"{N}#S1": feat_sha}))

    # --- os.replace raises: ledger first, so the request exists and stays open; the doc is untouched
    before_doc = plan.read_bytes()
    boom = ("import os, json, sys, docs_state\n"
            "def boom(*a, **k): raise OSError('disk gone')\n"
            "os.replace = boom\n"
            "docs_state.record(json.loads(sys.stdin.read()))\n")
    p = py(boom, json.dumps({"msgs": {"a1b2c3d4.00000009": [{"text": "lost write", "at": f"{P}#D6", "record": "never lands", "new": "its own need"}]}}))
    g = json.loads(tool("docs_graph.py", "json", cwd=root).stdout)
    req3 = next((n for n in g["nodes"] if n["id"] == "req:3"), {})
    check("os.replace raises -> ledger row present, doc unchanged, request open, no temp file left",
          p.returncode != 0 and "disk gone" in p.stderr and plan.read_bytes() == before_doc and req3.get("text") == "lost write" and req3.get("state") == "open"
          and not list(topic.glob(".*.tmp")), f"{p.stderr} {req3}")

    # --- concurrent rec: ids allocated under the lock
    done = [(p.returncode, p.stderr) for p in together([(root, json.dumps({"msgs": {f"a1b2c3d4.0000004{i}": [{"text": f"concurrent {i}", "new": "its own need"}]}})) for i in range(4)])]
    ids = sorted(r["id"] for r in rows() if r.get("t") == "req" and r["text"].startswith("concurrent"))
    check("four concurrent rec -> four distinct ids, next after the highest", all(rc == 0 for rc, _ in done) and ids == ["req:4", "req:5", "req:6", "req:7"], f"{done} {ids}")

    # --- closure: a commit row for req:<n> on main closes it, on an unmerged branch it stays open (review); an implementer report with no commit row is an anomaly
    ledger_rows = [{"t": "optin", "ts": "2026-01-01T00:00:00.000Z", "session": None}, {"t": "dispatch", "id": "agent-impl", "role": "implementer", "nodes": [f"{P}#S2", "src/x.py"], "task": "t"}, {"t": "report", "id": "agent-impl", "status": "completed"},
                   {"t": "dispatch", "id": "agent-res", "role": "researcher", "nodes": [f"{P}#S3"], "task": "t"}, {"t": "report", "id": "agent-res", "status": "completed"}]
    with open(ledger, "a", encoding="utf-8") as f:
        f.write("".join(json.dumps(r) + "\n" for r in ledger_rows))
    join = ("import docs_graph as dg, docs_state as ds, json\n"
            "from docs_links import DOCS, ROOT\nfrom _project import LEDGER, code_root, read_ledger\n"
            "rows = read_ledger(DOCS / LEDGER)\ng = dg.build(states=False)\n"
            "gs = dg.git_state(code_root(ROOT, None), ds.commit_pairs(rows))\ndg.close_by_landing(g, gs)\n"
            "print(json.dumps({'req': {k: [n['state'], n.get('closed_by')] for k, n in g.nodes.items() if n['type'] == 'request'},\n"
            "                  'review': {k: v['branches'] for k, v in gs['nodes'].items() if v['state'] == 'review'}, 'anomalies': ds.ledger_anomalies(g, rows)}))\n")
    first = json.loads(py(join).stdout)
    check("implementer report without a commit row -> anomaly; researcher report -> none", first["anomalies"] == [f"{N}#S2: dispatch agent-impl implementer report has no recorded commit (clear: rec {{\"resolve\": {{\"agent-impl\": \"<reason>\"}}}})"], str(first))
    p = rec({"commits": {"req:2": main_sha[:7], "req:3": feat_sha[:7], f"{N}#S2": main_sha[:7]}})
    check("rec commits for requests: landed / review lines, open count; S2 held, written after the landing -> no anomaly", p.returncode == 0 and p.stdout.splitlines() == [
        f"> req:2 {main_sha[:7]} landed", f"> req:3 {feat_sha[:7]} review feat", f"> {P}#S2 {main_sha[:7]} landed",
        "open requests: 6 (docs_state.py show --filter request)"], p.stdout + p.stderr)
    after = json.loads(py(join).stdout)
    check("request closed by a landed commit (req:2); an `(on req:1)` citation and an unmerged branch leave it open (req:1, req:3 review on feat)",
          after["req"]["req:1"] == ["open", None] and after["req"]["req:2"] == ["closed", main_sha] and after["req"]["req:3"] == ["open", None]
          and after["review"] == {f"{N}#S1": ["feat"], "req:3": ["feat"]} and after["anomalies"] == [], str(after))
    requests_as_items(root, P, N, rec, rows, snapshot, py, commit)

    # --- S10 reword and split: every refusal leaves the files byte-identical; then the rows, output and graph of each form
    def open_count() -> int:  # the count `rec` prints: the state loader, git state included (a landed-but-unclosed request is closed there)
        return int(py("import docs_state as ds\nfrom docs_links import ROOT\nfrom _project import code_root\n"
                      "g, gs, rows = ds.load_state(code_root(ROOT, None))\nprint(sum(1 for n in g.nodes.values() if n['type'] == 'request' and n['state'] == 'open'))\n").stdout)

    texts = {r["id"]: r["text"] for r in rows() if r.get("t") == "req"}  # the first text of every request so far
    top = max(int(i.partition(":")[2]) for i in texts)
    twin = next(i for i, t in texts.items() if t == "fix both follow-ups")  # open, made by requests_as_items
    key, key2 = "a1b2c3d4.00000031", "a1b2c3d4.00000032"
    for name, payload in (
            ("reword of an unknown request", {"msgs": {key: [{"ref": "req:999", "text": "x"}]}}),
            ("reword to the current text", {"msgs": {key: [{"ref": "req:4", "text": texts["req:4"]}]}}),
            ("reword given twice in one call", {"msgs": {key: [{"ref": "req:4", "text": "a"}, {"ref": "req:4", "text": "b"}]}}),
            ("split into one part", {"msgs": {key: [{"text": "only", "from": "req:4"}]}}),
            ("split part without text", {"msgs": {key: [{"from": "req:4"}, {"text": "b", "from": "req:4"}]}}),
            ("split of a closed request", {"msgs": {key: [{"text": "a", "from": "req:5"}, {"text": "b", "from": "req:5"}]}}),
            ("split and reword of one request", {"msgs": {key: [{"text": "a", "from": "req:4"}, {"text": "b", "from": "req:4"}, {"ref": "req:4", "text": "new"}]}}),
            ("split of a request closed in the same call", {"msgs": {key: [{"text": "a", "from": "req:4"}, {"text": "b", "from": "req:4"}]}, "close": {"req:4": "dropped"}}),
            ("ref and from in one item", {"msgs": {key: [{"ref": "req:4", "from": "req:4", "text": "a"}]}})):
        before = snapshot()
        p = rec(payload)
        check(f"refused: {name} -> exit 2, files byte-identical", p.returncode == 2 and p.stderr.startswith("refused:") and snapshot() == before, f"rc={p.returncode} {p.stderr}")

    n_open = open_count()
    p = rec({"msgs": {key: [{"ref": "req:4", "text": "reworded once"}]}})
    reword_row, link_row = [{k: v for k, v in r.items() if k != "ts"} for r in rows()[-2:]]
    day = rows()[-2]["ts"][:10]
    check("reword: `~` line with the old and new text, the link, the open count unchanged", p.returncode == 0 and p.stdout.splitlines() == [
        f'~ req:4 text: {json.dumps(texts["req:4"])} -> "reworded once"', f"+ {key} -> req:4", f"open requests: {n_open} (docs_state.py show --filter request)"], p.stdout + p.stderr)
    check("reword: a `req` row with the same id and the new text, no `msg`; the link on the key's `msg` row", reword_row == {"t": "req", "id": "req:4", "session": "a1b2c3d4", "text": "reworded once"}
          and link_row == {"t": "msg", "key": key, "session": "a1b2c3d4", "reqs": ["req:4"]}, str(reword_row) + str(link_row))
    node4 = next(n for n in json.loads(tool("docs_graph.py", "json", cwd=root).stdout)["nodes"] if n["id"] == "req:4")
    check("reword: the graph holds the last text and the replaced one; around prints the replaced text", node4["text"] == "reworded once" and node4.get("texts") == [{"ts": rows()[-2]["ts"], "text": texts["req:4"]}]
          and f'text {day} before: {json.dumps(texts["req:4"])}' in tool("docs_graph.py", "around", "req:4", cwd=root).stdout.splitlines(), str(node4))

    p = rec({"msgs": {key2: [{"text": "part one of four", "from": "req:4"}, {"text": "part two of four", "from": "req:4"}, {"text": "part one of twin", "from": twin}, {"text": "part two of twin", "from": twin}]}})
    a, b, c, d = (f"req:{top + k}" for k in range(1, 5))  # the new ids, in call order
    want = [f'+ {a} {key2} "part one of four" open from req:4', f'+ {b} {key2} "part two of four" open from req:4',
            f'+ {c} {key2} "part one of twin" open from {twin}', f'+ {d} {key2} "part two of twin" open from {twin}',
            f"x req:4 split into {a},{b}", f"x {twin} split into {c},{d}", f"open requests: {n_open + 2} (docs_state.py show --filter request)"]
    check("split: a `+` line per part with `from`, an `x` line per source (two sources in one call), open count +2", p.returncode == 0 and all(line in p.stdout.splitlines() for line in want), p.stdout + p.stderr)
    splits = [{k: v for k, v in r.items() if k != "ts"} for r in rows() if r.get("t") == "close" and isinstance(r.get("into"), list)]
    check("split: one close row per source, `into` = its parts; each part's `req` row names its source", splits == [
        {"t": "close", "node": "req:4", "into": [a, b], "reason": f"split into {a},{b}", "session": "a1b2c3d4"},
        {"t": "close", "node": twin, "into": [c, d], "reason": f"split into {c},{d}", "session": "a1b2c3d4"}]
          and [r.get("from") for r in rows() if r.get("t") == "req" and r.get("from")] == ["req:4", "req:4", twin, twin], str(splits))
    nodes = {n["id"]: n for n in json.loads(tool("docs_graph.py", "json", cwd=root).stdout)["nodes"]}
    check("split: source closed_by split with `into` = the parts; each part open, its parent edge to the source, and it took the source's messages",
          nodes["req:4"]["state"] == "closed" and nodes["req:4"]["closed_by"] == "split" and nodes["req:4"]["into"] == [a, b]
          and nodes[a]["state"] == "open" and nodes[b]["state"] == "open" and key in nodes[a]["msgs"] and key2 in nodes[a]["msgs"]
          and {"from": a, "to": "req:4", "type": "parent", "source": "split"} in json.loads(tool("docs_graph.py", "json", cwd=root).stdout)["edges"], str(nodes.get("req:4")))
    around4 = tool("docs_graph.py", "around", "req:4", cwd=root).stdout.splitlines()
    around_a = tool("docs_graph.py", "around", a, cwd=root).stdout.splitlines()
    check("split: around prints the split on the source and `up` the source on a part", f"split into {a},{b}" in around4 and "up req:4" in around_a, str(around4) + str(around_a))

    p = rec({"msgs": {"a1b2c3d4.00000033": [{"ref": "req:6"}]}})  # a question about a closed request: links the key, decides nothing, reopens nothing
    check("question: `ref` without record links the key only; the closed request stays closed", p.returncode == 0 and p.stdout.splitlines()[0] == "+ a1b2c3d4.00000033 -> req:6"
          and json.loads(tool("docs_graph.py", "json", cwd=root).stdout)["nodes"] and next(n for n in json.loads(tool("docs_graph.py", "json", cwd=root).stdout)["nodes"] if n["id"] == "req:6")["state"] == "closed", p.stdout + p.stderr)


def docs_request_policy_leg(tmp: Path) -> None:
    """Bare and parenthesized request mentions stay references, request decisions leave their parent open, and done closes need evidence."""
    print("\nrequest policy: references, parent decisions, close evidence")
    root = tmp / "request-policy-proj"
    new_project(root)
    private = root / "docs" / PRIVATE
    plan = private / "plan" / "p.md"
    plan.parent.mkdir(parents=True, exist_ok=True)
    plan.write_text("---\nkind: plan\nstatus: live\n---\n# P\n\n## S1 Main\nBody\n", encoding="utf-8")
    (private / ".project-docs").write_text("", encoding="utf-8")
    ledger = private / ".ledger.jsonl"
    ledger.write_text(json.dumps({"t": "optin", "ts": "2026-12-01T00:00:00.000Z", "session": None}) + "\n", encoding="utf-8")
    P = "plan/p.md"

    def rec(payload: object) -> subprocess.CompletedProcess:
        return bounded(["uv", "run", str(TOOLS / "docs_state.py"), "rec"], root, json.dumps(payload))

    def graph() -> dict:
        return json.loads(tool("docs_graph.py", "json", cwd=root).stdout)

    def requests() -> str:
        return tool("docs_state.py", "show", "--filter", "request", cwd=root).stdout

    p = rec({"msgs": {"policy01.00000001": [{"text": "first request"}]}})
    check("request 1 is recorded open", p.returncode == 0 and "req:1" in p.stdout, p.stdout + p.stderr)
    before = ledger.read_bytes()
    p = rec({"close": {"req:1": "done"}})
    check("done close without a landed commit or live reference -> refused, ledger unchanged", p.returncode == 2 and "needs a landed request commit or a live doc reference" in p.stderr and ledger.read_bytes() == before, p.stderr)
    plan.write_text("---\nkind: plan\nstatus: live\n---\n# P\n\n## S1 Main\nReference req:1.\n", encoding="utf-8")
    state = graph()
    request = next(n for n in state["nodes"] if n["id"] == "req:1")
    check("bare req:1 adds a cites edge and leaves the request open / listed", request["state"] == "open" and "request req:1 open" in requests()
          and any(e["from"].endswith("/plan/p.md#S1") and e["to"] == "req:1" and e["type"] == "cites" for e in state["edges"]), str(request))
    p = rec({"close": {"req:1": "done after reference"}})
    check("done close with the live bare reference -> closes explicitly", p.returncode == 0 and "x req:1 closed" in p.stdout, p.stdout + p.stderr)

    p = rec({"msgs": {"policy01.00000002": [{"text": "second request"}]}})
    plan.write_text("---\nkind: plan\nstatus: live\n---\n# P\n\n## S1 Main\nManual record (req:2).\n", encoding="utf-8")
    state = graph()
    request = next(n for n in state["nodes"] if n["id"] == "req:2")
    check("handwritten `(req:2)` adds a cites edge and leaves the request open", p.returncode == 0 and request["state"] == "open" and "request req:2 open" in requests()
          and any(e["from"].endswith("/plan/p.md#S1") and e["to"] == "req:2" and e["type"] == "cites" for e in state["edges"]), str(request))

    p = rec({"msgs": {"policy01.00000003": [{"text": "parent request"}]}})
    p2 = rec({"msgs": {"policy01.00000004": [{"ref": "req:3", "record": "accepted"}]}})
    nodes = {n["id"]: n for n in graph()["nodes"] if n["id"].startswith("req:")}
    check("ref req:3 + record: the decision is the message's; req:3 stays open, no new request, no decides edge", p.returncode == 0 and p2.returncode == 0 and nodes["req:3"]["state"] == "open"
          and "req:4" not in nodes and [d["record"] for d in nodes["req:3"].get("decisions") or []] == ["accepted"] and not any(e["type"] == "decides" for e in graph()["edges"]), str(nodes))
    before = ledger.read_bytes()
    p = rec({"close": {"req:3": "done"}})
    check("parent request done close without own evidence -> refused", p.returncode == 2 and ledger.read_bytes() == before, p.stderr)
    plan.write_text(plan.read_text(encoding="utf-8").replace("Manual record (req:2).", "Manual record (req:2). Reference req:3."), encoding="utf-8")
    p = rec({"close": {"req:3": "done"}})
    check("parent req:3 stays open until its own work is closed", p.returncode == 0 and "x req:3 closed" in p.stdout and "request req:3 open" not in requests(), p.stdout + p.stderr)


def docs_similar_leg(tmp: Path) -> None:
    """Similar requests before a new one (req303 S8 item 3): tokenizer, refusal naming the near request (English; CJK + English), `new` stored, a decision refused, closed requests compared, refs and split parts not compared, recency-only listing."""
    print("\nsimilar requests: tokenizer, refusal, new, closed, ref and split parts")
    root = tmp / "similar-proj"
    new_project(root)
    private = root / "docs" / PRIVATE
    plan = private / "plan" / "p.md"
    plan.parent.mkdir(parents=True, exist_ok=True)
    plan.write_text("---\nkind: plan\nstatus: live\n---\n# P\n\n## S1 Main\nBody\n", encoding="utf-8")
    (private / ".project-docs").write_text("", encoding="utf-8")
    ledger = private / ".ledger.jsonl"
    ledger.write_text(json.dumps({"t": "optin", "ts": "2026-12-01T00:00:00.000Z", "session": None}) + "\n", encoding="utf-8")
    session = "simtest0-session"  # recency candidates read this session's rows; the key prefix matches it, so the seeded transcript is its own
    env = {**{k: v for k, v in os.environ.items() if k not in SESSION_ENVS}, SESSION_ENVS[0]: session}
    cjk = "\u8d26\u672c\u8bf7\u6c42\u8bf4\u660e\u6587\u6863"  # 账本请求说明文档 (the ledger request note doc)

    def rec(payload: object) -> subprocess.CompletedProcess:
        return bounded(["uv", "run", str(TOOLS / "docs_state.py"), "rec"], root, json.dumps(payload), env=env)

    def rows() -> list[dict]:
        return [json.loads(ln) for ln in ledger.read_text(encoding="utf-8").splitlines()]

    def reqs() -> list[dict]:
        return [r for r in rows() if r.get("t") == "req"]

    # five open requests with distinct words: shared words get idf above zero
    for i, text in enumerate(["fix the parser follow-ups in the ledger", cjk, "release the plugin to the marketplace", "ledger request dedupe for the reviewer", "rotate the signing key next week"], 1):
        p = rec({"msgs": {f"simtest0.0000000{i}": [{"text": text}]}})
        check(f"base request {i} recorded as req:{i}", p.returncode == 0 and f"+ req:{i} " in p.stdout, p.stdout + p.stderr)

    code = ("import sys; sys.path.insert(0, " + repr(str(TOOLS)) + ")\n"
            "import docs_state as ds, json\n"
            "print(json.dumps([ds._tokens('the parser follow-ups for the ledger, 2026.12 x'), ds._tokens('\\u8d26\\u672c\\u8bf7\\u6c42'), ds._tokens('\\u8d26')]))\n")
    p = bounded([sys.executable, "-c", code], root)
    want = [["parser", "follow", "ledger", "2026.1"], ["\u8d26\u672c", "\u672c\u8bf7", "\u8bf7\u6c42"], ["\u8d26"]]  # stopwords and tokens under 3 chars dropped; CJK bigrams; a single char as itself
    check("tokenizer: Latin stem and filter, CJK bigrams, single CJK char", p.returncode == 0 and json.loads(p.stdout) == want, p.stdout + p.stderr)

    before = ledger.read_bytes()
    p = rec({"msgs": {"simtest0.00000011": [{"text": "parser follow-ups in the ledger for the reviewer"}]}})
    check("English near-duplicate refused, naming req:1 with its score and both ways on; nothing written",
          p.returncode == 2 and "near req:1 (open, lexical " in p.stderr and '"ref"' in p.stderr and '"new"' in p.stderr and ledger.read_bytes() == before, p.stderr)
    p = rec({"msgs": {"simtest0.00000012": [{"text": "\u8d26\u672c\u8bf7\u6c42 \u8bf4\u660e the ledger"}]}})  # 账本请求 说明 the ledger: CJK bigrams + one English word
    check("CJK + English near-duplicate refused, naming req:2", p.returncode == 2 and "near req:2 (open, lexical " in p.stderr and ledger.read_bytes() == before, p.stderr)
    p = rec({"msgs": {"simtest0.00000013": [{"text": "accept option B", "record": "B: smaller ledger"}]}})
    check("a new request with a record is a decision: refused without `new`, nothing written", p.returncode == 2 and "makes it a decision" in p.stderr and ledger.read_bytes() == before, p.stderr)

    p = rec({"msgs": {"simtest0.00000014": [{"text": "parser follow-ups in the ledger for the reviewer", "new": "the reviewer's own copy, a separate need"}]}})
    last = reqs()[-1]
    check("`new` accepts the near request: the reason is on its row, the candidates print (req:1 first, best score)",
          p.returncode == 0 and last["id"] == "req:6" and last.get("new") == "the reviewer's own copy, a separate need" and "? req:6 near req:1 0." in p.stdout and "? req:6 near req:4 0." in p.stdout, p.stdout + p.stderr)

    p = rec({"close": {"req:1": "dropped"}})
    check("req:1 closed for the closed-request check", p.returncode == 0, p.stdout + p.stderr)
    before = ledger.read_bytes()
    p = rec({"msgs": {"simtest0.00000015": [{"text": "fix the parser follow-ups in the ledger"}]}})
    check("a closed request is compared too: identical text refused, req:1 named as closed", p.returncode == 2 and "near req:1 (closed, lexical " in p.stderr and ledger.read_bytes() == before, p.stderr)

    p = rec({"msgs": {"simtest0.00000016": [{"text": "vacation photos of the garden"}]}})
    qs = [ln for ln in p.stdout.splitlines() if ln.startswith("? ")]
    check("an unrelated request is accepted; its `?` lines are recency candidates only", p.returncode == 0 and qs and all(" recent " in ln for ln in qs), p.stdout + p.stderr)
    p = rec({"msgs": {"simtest0.00000017": [{"ref": "req:2"}]}})
    check("a ref item is not compared: a question about req:2 is accepted", p.returncode == 0, p.stdout + p.stderr)
    p = rec({"msgs": {"simtest0.00000018": [{"text": "fix the parser follow-ups in the ledger", "from": "req:5"}, {"text": "fix the parser follow-ups in the ledger", "from": "req:5"}]}})
    check("split parts are not compared: two parts identical to the closed req:1 are accepted, with no `?` line",
          p.returncode == 0 and "x req:5 split into" in p.stdout and not any(ln.startswith("? ") for ln in p.stdout.splitlines()), p.stdout + p.stderr)


def requests_as_items(root: Path, P: str, N: str, rec, rows, snapshot, py, commit) -> None:
    """dispatch-only I3 (mode-free): decision recorded `at` a request, `rec close req:<n>`, context ids judged by kind, a request with a running dispatch not closed by landing.
    Continues docs_request_leg's project: req:4..7 open, src/x.py defines `run`."""
    ledger = root / "docs" / PRIVATE / ".ledger.jsonl"
    state = ("import docs_state as ds, json\nfrom docs_links import ROOT\nfrom _project import code_root\n"
             "g, gs, rows = ds.load_state(code_root(ROOT, None))\n"
             "print(json.dumps({'req': {k: [n['state'], n.get('closed_by')] for k, n in g.nodes.items() if n['type'] == 'request'}, 'anomalies': ds.ledger_anomalies(g, rows)}))\n")

    def append(*new: dict) -> None:
        with open(ledger, "a", encoding="utf-8") as f:
            f.write("".join(json.dumps(r) + "\n" for r in new))

    # --- an `at` naming a request is refused, with or without record: the decision is `ref` + `record`
    before = snapshot()
    for name, item in (("with record", {"text": "use option B", "at": "req:4", "record": "B: smaller ledger"}), ("without record", {"text": "x", "at": "req:4"})):
        p = rec({"msgs": {"a1b2c3d4.00000050": [item]}})
        check(f"`at` a request {name} -> refused with the ref hint, nothing written", p.returncode == 2 and 'use {"ref": "req:<m>", "record": ...}' in p.stderr and snapshot() == before, p.stderr)

    # --- I3 bullet 2: context ids judged by kind
    (root / "docs" / "guide.md").write_text("# User guide\n", encoding="utf-8")
    append({"t": "dispatch", "id": "d-ctx", "role": "researcher", "task": "ctx",
            "nodes": ["req:5", "src/x.py", "src/x.py#run", "src/x.py#nope", "src/missing.py", "docs/guide.md", f"{P}#S1", f"{P}#Z9", "req:99", "freeform"]})  # running: only a dispatch without a report row has its context judged
    got = json.loads(py(state).stdout)["anomalies"]
    check("I3 context ids by kind: symbol not found, missing file, unknown section and request flagged; existing file + symbol, user doc, section, plain word pass",
          sorted(got) == [f"req:5: dispatch d-ctx src/x.py#nope: symbol not found; src/missing.py: names no file of the code root; {P}#Z9: names no id'd section or request; req:99: names no id'd section or request (clear: rec {{\"resolve\": {{\"d-ctx\": \"<reason>\"}}}})"], str(got))
    append({"t": "report", "id": "d-ctx", "status": "completed"})
    check("I3 the same dispatch handed back: its unresolved context ids are no longer judged", json.loads(py(state).stdout)["anomalies"] == [], str(json.loads(py(state).stdout)["anomalies"]))

    # --- I3 bullet 4: `rec close req:<n>` -> close row, request closed, its running dispatches end
    append({"t": "dispatch", "id": "d-r6", "role": "researcher", "task": "r6", "nodes": ["req:6"]})
    n = len(rows())
    p = rec({"close": {"req:5": "answered: no change needed", "req:6": "dropped"}})
    new = [{k: v for k, v in r.items() if k not in ("ts", "session")} for r in rows()[n:]]
    check("I3 rec close req: close rows + a closed report for the running dispatch; output lines",
          p.returncode == 0 and new == [{"t": "close", "node": "req:5", "reason": "answered: no change needed"}, {"t": "close", "node": "req:6", "reason": "dropped"},
                                        {"t": "report", "id": "d-r6", "status": "closed", "reason": "dropped"}]
          and "x req:5 closed: answered: no change needed" in p.stdout and "x d-r6 closed: dropped" in p.stdout, p.stdout + p.stderr + str(new))
    got = json.loads(py(state).stdout)["req"]
    check("I3 rec close req: graph state closed, closed_by close", got["req:5"] == ["closed", "close"] and got["req:6"] == ["closed", "close"], str(got))
    for name, key, want in (("already closed", "req:5", "already closed"), ("unknown", "req:99", "no such request")):
        before = snapshot()
        p = rec({"close": {key: "again"}})
        check(f"I3 rec close req {name} -> refused, nothing written", p.returncode == 2 and want in p.stderr and snapshot() == before, p.stderr)

    # --- message links: a pure question is null; a later confirmation opens a request and pulls the question in (`also`), `ref` links to an existing one
    q, yes, more = "a1b2c3d4.00000060", "a1b2c3d4.00000061", "a1b2c3d4.00000062"
    p = rec({"msgs": {q: None}})
    check("question -> `msg` row reqs null, no `req` row", p.returncode == 0 and p.stdout.splitlines()[0] == f"= {q} null" and (rows()[-1]["t"], rows()[-1]["key"], rows()[-1]["reqs"]) == ("msg", q, None), p.stdout + p.stderr)
    n = len(rows())
    p = rec({"msgs": {yes: [{"text": "fix both follow-ups", "also": [q]}, {"ref": "req:4"}]}})
    new = [(r["t"], r.get("key") or r.get("id"), r.get("reqs")) for r in rows()[n:]]
    made = next((i for t, i, _ in new if t == "req"), None)
    check("confirmation: one new request + one ref -> its row names both, the earlier null key gets a further row with the new one only (append-only)",
          p.returncode == 0 and made and new == [("req", made, None), ("msg", yes, [made, "req:4"]), ("msg", q, [made])]
          and p.stdout.splitlines()[:3] == [f'+ {made} {yes} "fix both follow-ups" open', f"+ {yes} -> req:4", f"+ {q} -> {made}"], p.stdout + p.stderr + str(new))
    n = len(rows())
    p = rec({"msgs": {more: [{"ref": "req:4", "also": [q]}]}})
    new = [(r["t"], r.get("key"), r.get("reqs")) for r in rows()[n:]]
    check("ref only -> no `req` row; `also` adds the link to the earlier key", p.returncode == 0 and new == [("msg", more, ["req:4"]), ("msg", q, ["req:4"])], p.stdout + p.stderr + str(new))
    p = tool("docs_graph.py", "around", "req:4", cwd=root)
    got = [ln.split()[1] for ln in p.stdout.splitlines() if ln.startswith("msg ")]
    opener = next(r["msg"] for r in rows() if r.get("id") == "req:4")  # whichever concurrent rec won the lock
    check("around req:4 lists every linked key once: the opening one, then ref / also links", got == [opener, yes, more, q], p.stdout + p.stderr)
    p = tool("docs_graph.py", "around", made or "req:0", cwd=root)
    check("around the confirmed request: the confirmation and the question", [ln.split()[1] for ln in p.stdout.splitlines() if ln.startswith("msg ")] == [yes, q], p.stdout + p.stderr)
    # --- decisions: `ref` + `record` keeps req:4 open and stores the record on the msg row; `at` a section + `ref` cites `(on req:4)`, never closes; fold
    p = rec({"msgs": {"a1b2c3d4.00000050": [{"ref": "req:4", "record": "B: smaller ledger"}]}})
    new = rows()[-1]
    check("ref req:4 + record: output `+ req:4 decided`, msg row carries records {req:4: line}, no req row",
          p.returncode == 0 and "+ req:4 decided: B: smaller ledger" in p.stdout.splitlines() and new.get("t") == "msg" and new.get("key") == "a1b2c3d4.00000050"
          and new.get("reqs") == ["req:4"] and new.get("records") == {"req:4": "B: smaller ledger"}, p.stdout + p.stderr + str(new))
    prompt = "= req:4 stays open: close {req:4} if answered, state queued if work follows"
    check("decision on a request with no item state: one close-or-queue prompt", p.stdout.splitlines().count(prompt) == 1, p.stdout)

    def request_lines() -> dict[str, str]:
        return {ln.split()[1]: ln for ln in tool("docs_state.py", "show", "--filter", "request", cwd=root).stdout.splitlines() if ln.startswith("request ")}

    got = request_lines()
    nodes = {n["id"]: n for n in json.loads(tool("docs_graph.py", "json", cwd=root).stdout)["nodes"]}
    check("show: a decided request reads `decided <date> \"<record>\"`, an undecided one stays `open \"<text>\"`; graph JSON carries `decided` on the decided one only",
          got.get("req:4") == f'request req:4 decided {new.get("ts", "")[:10]} "B: smaller ledger"' and got.get(made, "").startswith(f'request {made} open "')
          and nodes["req:4"]["decided"]["record"] == "B: smaller ledger" and "decided" not in nodes[made], str(got))
    p = rec({"msgs": {"a1b2c3d4.00000055": [{"ref": "req:4", "record": "B2: smallest ledger"}]}, "state": {"req:4": "queued"}})
    check("decision with an item state set in the same call: no prompt", p.returncode == 0 and "stays open" not in p.stdout, p.stdout + p.stderr)
    p = rec({"msgs": {"a1b2c3d4.00000056": [{"ref": "req:4", "record": "B3: keep the ledger"}]}})
    check("decision on a request that already has an item state: no prompt", p.returncode == 0 and "stays open" not in p.stdout, p.stdout + p.stderr)
    p = rec({"state": {"req:4": None}})
    check("item state cleared: the request is listed again with its latest decision", p.returncode == 0 and request_lines().get("req:4", "").endswith('"B3: keep the ledger"'), p.stdout + p.stderr)
    p = tool("docs_graph.py", "around", "req:4", cwd=root)
    check("ref req:4 + record: `around req:4` prints the decision line", " a1b2c3d4.00000050 B: smaller ledger" in p.stdout, p.stdout + p.stderr)
    doc = root / "docs" / PRIVATE / P
    p = rec({"msgs": {"a1b2c3d4.00000052": [{"ref": "req:4", "record": "C: keep the D6 note", "at": f"{P}#D6"}]}})
    new = rows()[-1]
    check("ref + at a section: the section line cites `(on req:4)`, the msg row holds no records, req:4 stays open",
          p.returncode == 0 and doc.read_text(encoding="utf-8").count("C: keep the D6 note (on req:4)") == 1 and "records" not in new
          and json.loads(py(state).stdout)["req"]["req:4"] == ["open", None], p.stdout + p.stderr + str(new))
    p = rec({"msgs": {"a1b2c3d4.00000053": [{"text": "duplicate of req:4"}]}})
    dup = p.stdout.split()[1]
    p = rec({"fold": {dup: "req:4"}})
    nodes = {n["id"]: n for n in json.loads(tool("docs_graph.py", "json", cwd=root).stdout)["nodes"]}
    check("fold: the duplicate closes into req:4 (`x <dup> folded into req:4`), its messages move to req:4; close row carries into",
          p.returncode == 0 and f"x {dup} folded into req:4" in p.stdout.splitlines() and (rows()[-1]["t"], rows()[-1].get("node"), rows()[-1].get("into")) == ("close", dup, "req:4")
          and nodes[dup]["state"] == "closed" and nodes[dup]["closed_by"] == "fold" and "a1b2c3d4.00000053" in nodes["req:4"]["msgs"], p.stdout + p.stderr)
    before = snapshot()
    p = rec({"msgs": {"a1b2c3d4.00000054": [{"text": "fix both follow-ups"}]}})  # the folded request is among this session's recent ones
    check("a near-duplicate right after a fold: refused with the near request named, no traceback", p.returncode == 2 and made in p.stderr and "Traceback" not in p.stderr and snapshot() == before, p.stdout + p.stderr)
    for name, payload in (("again (already folded)", {dup: "req:4"}), ("unknown", {"req:99": "req:4"}), ("into itself", {"req:4": "req:4"})):
        before = snapshot()
        p = rec({"fold": payload})
        check(f"fold refused: {name} -> exit 2, nothing written", p.returncode == 2 and snapshot() == before, p.stderr)
    p = rec({"fold": {"req:5": "req:4"}})  # req:5 is closed by its close row: a fold still closes it (closed_by fold)
    nodes = {n["id"]: n for n in json.loads(tool("docs_graph.py", "json", cwd=root).stdout)["nodes"]}
    check("fold of a request closed by a close row: accepted, closed_by fold", p.returncode == 0 and "x req:5 folded into req:4" in p.stdout.splitlines()
          and nodes["req:5"]["closed_by"] == "fold", p.stdout + p.stderr)
    closed = {k: json.loads(py(state).stdout)["req"][k] for k in ("req:2", "req:5", dup)}  # req:5, dup: closed by fold
    n = len(rows())
    p = rec({"msgs": {"a1b2c3d4.00000064": [{"ref": k} for k in ("req:2", "req:5", dup)]}})
    got = json.loads(py(state).stdout)["req"]
    check("ref to closed requests (landing, close row, fold) -> one `msg` row, still closed",
          p.returncode == 0 and [(r["t"], r.get("reqs")) for r in rows()[n:]] == [("msg", ["req:2", "req:5", dup])]
          and all(closed[k][0] == "closed" and got[k] == closed[k] for k in ("req:2", "req:5", dup)), p.stdout + p.stderr + str(got))
    for name, item, want in (("unknown", {"ref": "req:99"}, "no such request"),
                             ("`also` an unrecorded key", {"ref": "req:4", "also": ["a1b2c3d4.000000ff"]}, "`also`"), ("ref and from", {"ref": "req:4", "from": "req:4", "text": "x"}, "in one item")):
        before = snapshot()
        p = rec({"msgs": {"a1b2c3d4.00000063": [{"text": "valid part"}, item]}})
        check(f"refused link: {name} -> exit 2, nothing written", p.returncode == 2 and want in p.stderr and snapshot() == before, f"rc={p.returncode} {p.stderr}")

    # --- I3 bullet 5: split request (two dispatches) closes by landing only when every dispatch is done
    run(["git", "checkout", "-qb", "s1", "main"], root, check=True)
    commit("s1.txt")
    run(["git", "checkout", "-q", "main"], root, check=True)
    run(["git", "merge", "-q", "--no-ff", "-m", "merge s1", "s1"], root, check=True)
    sha = run(["git", "rev-parse", "s1"], root, check=True).stdout.strip()
    append({"t": "dispatch", "id": "d-s1", "role": "implementer", "task": "s1", "nodes": ["req:7"]},
           {"t": "commit", "node": "req:7", "sha": sha})
    got = json.loads(py(state).stdout)["req"]["req:7"]
    check("I3 landed commit row, a dispatch still running -> request stays open", got == ["open", None], str(got))
    append({"t": "report", "id": "d-s1", "status": "completed"})
    got = json.loads(py(state).stdout)["req"]["req:7"]
    check("I3 every dispatch handed back, commit row landed -> request closed by landing", got == ["closed", sha], str(got))


def docs_show_leg(tmp: Path) -> None:
    """G3d gate: `docs_state.py show` -- every group's line shape, per-plan / total / report caps with their `(+N: ...)` lines, `--filter` / `--plan` / `--max-chars` / `--json`, and `--clean` exit codes."""
    print("\nshow: groups, caps, overflow lines, --clean")
    root = tmp / "show-proj"
    agent = root / "docs" / PRIVATE
    (agent / "plan" / "topic").mkdir(parents=True)
    (agent / "report").mkdir()
    (root / "pyproject.toml").write_text('[project]\nname = "demo"\n', encoding="utf-8")
    for cmd in (["git", "init", "-q", "-b", "main", "."], ["git", "config", "user.email", "t@example.com"], ["git", "config", "user.name", "t"]):
        run(cmd, root, check=True)

    def commit(name: str, text: str | None = None) -> str:
        (root / name).write_text(text or name, encoding="utf-8")
        run(["git", "add", name], root, check=True)
        run(["git", "commit", "-qm", name], root, check=True)
        return run(["git", "rev-parse", "HEAD"], root, check=True).stdout.strip()

    main_sha = commit("base")
    run(["git", "checkout", "-qb", "feat"], root, check=True)
    feat_sha = commit("feat")
    run(["git", "checkout", "-q", "main"], root, check=True)
    run(["git", "worktree", "add", "-q", str(tmp / "wt-feat"), "feat"], root, check=True)
    run(["git", "worktree", "add", "-q", "-b", "done", str(tmp / "wt-done"), "main"], root, check=True)

    P = "plan/topic/p.md"
    N = f"{PRIVATE}/{P}"
    plan_lines = ["---", "kind: plan", "one_line: demo plan", "status: live", "---", "", "# P", ""]
    for sid, title, body in (("S1", "First", "State: queued"), ("S2", "Second", "State: queued"), ("S10", "Tenth", "State: queued"), ("S3", "Held", "State: held waiting for X"),
                             ("S4", "Ask", "State: ask which option?"), ("S5", "Manager", "State: manager approve the merge"), ("S8", "Landed", "State: queued"),
                             ("S9", "Held with commit", "State: held review owed"), ("S11", "Review", "body"), ("S12", "Gone", "body"), ("S13", "Thirteenth", "State: queued"),
                             ("D1", "Decision", "! AWAY 2026-12-01: chose A -- manager away -- test\nCites (req:3) and `req:99`.")):  # citations are references only; req:3 is closed by a ledger row below
        plan_lines += [f"## {sid} {title}", body, ""]
    (agent / P).write_text("\n".join(plan_lines), encoding="utf-8")
    cite_line = "\n".join(plan_lines).split("\n").index("Cites (req:3) and `req:99`.") + 1
    for name, titles, extra in (("q", ["Q1", "Q2", "Q3", "Q4", "Q5"], ["relations:", "  - {type: after, to: r.md}"]), ("r", ["T1", "T2", "T3", "T4"], [])):
        body = ["---", "kind: plan", f"one_line: plan {name}", "status: live", *extra, "---", "", f"# {name}", ""]
        for t in titles:
            body += [f"## {t} Item {t}", "State: queued", ""]
        (agent / "plan" / "topic" / f"{name}.md").write_text("\n".join(body), encoding="utf-8")
    for n in range(1, 8):  # kind derived from report/; R1 is queued (older than the 5 newest: the report cap would hide it), the rest have no State yet
        state = "State: queued\n" if n == 1 else ""
        (agent / "report" / f"R{n}.md").write_text(f"---\none_line: finding {n}\n---\n\n## R{n} finding\n{state}", encoding="utf-8")
    (agent / "report" / "R0.md").write_text("---\none_line: closed one\n---\n\n## R0 closed\nState: dropped 2026-12-01 fixed\n", encoding="utf-8")  # closed State: not listed
    (agent / "archive" / "report").mkdir(parents=True)
    (agent / "archive" / "report" / "R9.md").write_text("---\none_line: done one\n---\n\n## R9 done\n", encoding="utf-8")  # done = archived: not listed
    (agent / "report" / "R8.md").write_text("---\none_line: asked finding\n---\n\n## R8 asked\nState: ask which way?\n", encoding="utf-8")  # open State listed in ask: not again in report

    gone = "0" * 40
    ledger_rows = [
        {"t": "optin", "ts": "2026-01-01T00:00:00.000Z", "session": None},
        {"t": "req", "id": "req:1", "text": "review me", "msg": "a1b2c3d4.00000001"},
        {"t": "req", "id": "req:2", "text": "open one", "msg": "a1b2c3d4.00000001", "at": f"{N}#D1"},
        {"t": "req", "id": "req:3", "text": "closed by ledger", "msg": "a1b2c3d4.00000001"},
        {"t": "close", "node": "req:3", "reason": "done"},
        {"t": "msg", "key": "a1b2c3d4.00000001", "reqs": ["req:1", "req:2", "req:3"]},
        {"t": "dispatch", "id": "agent-run", "role": "implementer", "nodes": [f"{P}#S2"], "task": "build thing", "model": "sonnet"},
        {"t": "dispatch", "id": "agent-nonode", "task": "no nodes"},
        {"t": "dispatch", "id": "agent-done", "role": "implementer", "nodes": [f"{P}#S11"], "task": "t"},
        {"t": "dispatch", "id": "agent-bad", "role": "implementer", "nodes": [f"{P}#S13"], "task": "t"},
        {"t": "report", "id": "agent-done", "status": "completed"},
        {"t": "report", "id": "agent-bad", "status": "completed"},
        {"t": "commit", "node": f"{N}#S8", "sha": main_sha},
        {"t": "commit", "node": f"{N}#S9", "sha": feat_sha},
        {"t": "commit", "node": f"{N}#S11", "sha": feat_sha},
        {"t": "commit", "node": f"{N}#S12", "sha": gone},
        {"t": "commit", "node": "req:1", "sha": feat_sha},
    ]
    (agent / ".ledger.jsonl").write_text("".join(json.dumps(r) + "\n" for r in ledger_rows), encoding="utf-8")
    seed_marks(agent.parent, ts=OLD_TS)

    f7 = feat_sha[:7]
    expected = [
        f"! {N}#S12: recorded commit {gone} is not in the repository",
        f"! {N}#S8: state `queued` but commit {main_sha} is on main",
        "! -: dispatch agent-nonode brief has no `Nodes:` line (clear: rec {\"resolve\": {\"agent-nonode\": \"<reason>\"}})",
        f"! {N}#S13: dispatch agent-bad implementer report has no recorded commit (clear: rec {{\"resolve\": {{\"agent-bad\": \"<reason>\"}}}})",
        f"! {N}:{cite_line}: cites `req:99`: no such request in the ledger",
        f"running {P}#S2 implementer agent-run build thing sonnet",
        "running - implementer agent-nonode no nodes",
        f"review {P}#S11 {f7} feat",
        f"review req:1 {f7} feat",
        f'request req:2 open @{P}#D1 "open one"',
        f"held {P}#S3 waiting for X",
        f"held {P}#S9 review owed ({f7} on feat)",
        f"ask {P}#S4 which option?",
        "ask report/R8.md#R8 which way?",
        f"manager {P}#S5 approve the merge",
        f"away {P}#D1 2026-12-01 chose A -- manager away -- test",
        f"next {P}#S1 First", f"next {P}#S10 Tenth", f"next {P}#S13 Thirteenth",
        "next plan/topic/r.md#T1 Item T1", "next plan/topic/r.md#T2 Item T2", "next plan/topic/r.md#T3 Item T3",
        "next plan/topic/q.md#Q1 Item Q1", "next plan/topic/q.md#Q2 Item Q2",
        "(+5: docs_state.py show --filter next)",
        "report report/R7.md finding 7", "report report/R6.md finding 6", "report report/R5.md finding 5", "report report/R4.md finding 4", "report report/R3.md finding 3",
        "(+1: docs_state.py show --filter report)",
    ]
    p = tool("docs_state.py", "show", cwd=root)
    got = p.stdout.splitlines()
    worktrees = got[len(expected):]
    check("show: every group in order -- anomaly (gone sha, queued+landed, no Nodes, implementer w/o commit, unknown req:), running, review, request, held, ask, manager, away, "
          "next (3 per plan, 8 in all, plan order by `after`, the heading after its id), report (5 newest; no State or an open one no other group shows; dropped, archived, held/ask/manager and queued excluded) with `(+N: ...)` lines", p.returncode == 0 and got[:len(expected)] == expected, "\n".join(got) + p.stderr)
    check("show: git group lists the linked worktrees (unmerged branch, removable merged one), not the main one",
          sorted((w.split()[2], w.split()[-1]) for w in worktrees) == [("done", "removable"), ("feat", "unmerged")] and all(w.startswith("git worktree ") for w in worktrees), str(worktrees))  # git's list order is its own
    check("show: default output fits 6000 chars", len(p.stdout) <= 6000, str(len(p.stdout)))

    p = tool("docs_state.py", "show", "--filter", "request", "--filter", "next", cwd=root)
    out = p.stdout.splitlines()
    check("--filter: only the named groups, uncapped (3 + 4 + 5 plan items + 1 queued report = 13 `next` lines, no overflow line)",
          out[0].startswith("request req:2") and [ln.split()[0] for ln in out[1:]] == ["next"] * 13 and "(+" not in p.stdout, p.stdout)
    # A queued item homed in report/ (no fitting plan) is queue, not a finding: under the report group's 5-newest cap, 24 of them were listed nowhere in one migration.
    check("--filter next: a queued report older than the 5 newest is listed in `next`, after the plans, never in `report`",
          out[-1] == "next report/R1.md#R1 finding" and "report/R1.md" not in tool("docs_state.py", "show", "--filter", "report", cwd=root).stdout, p.stdout)
    p = tool("docs_state.py", "show", "--plan", "plan/topic/q.md", cwd=root)
    check("--plan: that doc's items only, capped as usual, no git / report", p.stdout.splitlines() == [
        "next plan/topic/q.md#Q1 Item Q1", "next plan/topic/q.md#Q2 Item Q2", "next plan/topic/q.md#Q3 Item Q3", "(+2: docs_state.py show --filter next)"], p.stdout + p.stderr)

    # --max-chars: the tail goes first and every cut line is counted into its group's overflow line (shown + hidden is conserved)
    def totals(out: str) -> int:
        lines = out.splitlines()
        return sum(not ln.startswith("(+") for ln in lines) + sum(int(m.group(1)) for ln in lines if (m := re.match(r"\(\+(\d+): ", ln)))

    p = tool("docs_state.py", "show", "--max-chars", "700", cwd=root)
    last_group = p.stdout.splitlines()[-1]
    check("--max-chars 700: output within the bound, the tail group cut into `(+N: ...)`, lines + hidden conserved",
          len(p.stdout) <= 700 and last_group.startswith("(+") and "--filter" in last_group and totals(p.stdout) == totals("\n".join(got) + "\n"), f"{len(p.stdout)}\n{p.stdout}")
    p = tool("docs_state.py", "show", "--json", "--filter", "ask", cwd=root)
    check("--json: groups + hidden + git_runner", json.loads(p.stdout) == {"groups": {"ask": [f"ask {P}#S4 which option?", "ask report/R8.md#R8 which way?"]}, "hidden": {"ask": 0}, "git_runner": "host"}, p.stdout + p.stderr)

    # --clean: clean / unrecorded message / merge in progress, each shown to fire
    p = tool("docs_state.py", "show", "--clean", "--session", "sess-me", "--messages", "a1b2c3d4.00000001", cwd=root)
    check("--clean, every message recorded -> `clean`, exit 0", p.returncode == 0 and p.stdout.strip() == "clean", p.stdout + p.stderr)
    p = tool("docs_state.py", "show", "--clean", cwd=root)
    check("--clean without --messages or --session -> exit 0 and says both checks were not made", p.returncode == 0 and p.stdout.startswith("clean (routing and hand-backs not checked: pass --session ID; manager messages not checked"), p.stdout + p.stderr)
    p = tool("docs_state.py", "show", "--clean", "--messages", "a1b2c3d4.00000001", "a1b2c3d4.00000002", cwd=root)
    check("--clean, message a1b2c3d4.00000002 has no ledger `msg` row -> exit 1 naming it", p.returncode == 1 and p.stdout.strip() == "unrecorded manager messages: a1b2c3d4.00000002 (record with docs_state.py rec)", p.stdout + p.stderr)
    p = tool("docs_state.py", "show", "--clean", "--messages", "m2", cwd=root)
    check("--clean, malformed key -> exit 2", p.returncode == 2, p.stdout + p.stderr)
    run(["git", "checkout", "-qb", "c1"], root, check=True)
    commit("x.txt", "one")
    run(["git", "checkout", "-qb", "c2", "main"], root, check=True)
    commit("x.txt", "two")
    run(["git", "checkout", "-q", "c1"], root, check=True)
    merge = run(["git", "merge", "c2"], root)
    p = tool("docs_state.py", "show", "--clean", "--messages", "a1b2c3d4.00000001", cwd=root)
    shown = tool("docs_state.py", "show", "--filter", "git", cwd=root)
    check("--clean, merge in progress (conflicted `git merge`) -> exit 1 naming MERGE_HEAD; the git group lists it first",
          merge.returncode != 0 and p.returncode == 1 and p.stdout.strip() == "git operation in progress in the code root: MERGE_HEAD" and shown.stdout.splitlines()[0] == "git in-progress MERGE_HEAD",
          p.stdout + p.stderr + shown.stdout)
    run(["git", "merge", "--abort"], root, check=True)
    p = tool("docs_state.py", "show", "--clean", "--session", "sess-me", "--messages", "a1b2c3d4.00000001", cwd=root)
    check("--clean after the merge is aborted -> `clean`, exit 0", p.returncode == 0 and p.stdout.strip() == "clean", p.stdout + p.stderr)


def owed_leg(tmp: Path) -> None:
    """S3 gate: a landing lists the open requests its section cites (`rec` output and `show` group owed) until a ledger row names the request; a cite outside any id'd section lists nothing; archive candidates (one derivation) are held by an open item or a running dispatch and never an archived doc."""
    print("\nowed: dependents of a landing, archive candidates")
    root = tmp / "owed-proj"
    topic = root / "docs" / PRIVATE / "plan" / "topic"
    topic.mkdir(parents=True)
    (root / "pyproject.toml").write_text('[project]\nname = "demo"\n', encoding="utf-8")
    for cmd in (["git", "init", "-q", "-b", "main", "."], ["git", "config", "user.email", "t@example.com"], ["git", "config", "user.name", "t"]):
        run(cmd, root, check=True)
    (root / "docs" / PRIVATE / ".project-docs").write_text("", encoding="utf-8")
    ledger = root / "docs" / PRIVATE / ".ledger.jsonl"

    def rec(payload: object) -> subprocess.CompletedProcess:
        return bounded(["uv", "run", str(TOOLS / "docs_state.py"), "rec"], root, json.dumps(payload))

    def owed() -> list[str]:
        out = tool("docs_state.py", "show", "--filter", "owed", cwd=root).stdout.splitlines()
        return [] if out == ["no open state"] else out

    (root / "base").write_text("base", encoding="utf-8")
    run(["git", "add", "base"], root, check=True)
    run(["git", "commit", "-qm", "base"], root, check=True)
    sha = run(["git", "rev-parse", "HEAD"], root, check=True).stdout.strip()
    p = rec({"msgs": {"a1b2c3d4.00000001": [{"text": "waits on the first section"}, {"text": "cited outside any section"}]}})
    check("owed: setup requests", p.returncode == 0, p.stdout + p.stderr)
    P, N = "plan/topic/p.md", f"{PRIVATE}/plan/topic/p.md"
    (topic / "p.md").write_text("---\nkind: plan\none_line: p\n---\n\n# Plan\n\nIntro cites req:2 outside any section.\n\n## S1 First\nUnblocks req:1.\n\n## S2 Second\nbody\n", encoding="utf-8")
    (root / "docs" / PRIVATE / "archive" / "plan" / "topic").mkdir(parents=True)
    (root / "docs" / PRIVATE / "archive" / "plan" / "topic" / "old.md").write_text("---\nkind: plan\none_line: old\n---\n\n# Old\n\n## A1 Done\nbody\n", encoding="utf-8")
    p = rec({"state": {f"{P}#S2": "queued"}, "commits": {f"{P}#S1": sha[:7]}})
    lines = p.stdout.splitlines()
    check("owed: rec landing S1 lists the open request it cites, then the count", f"owed req:1: {P}#S1 landed {sha[:7]}" in lines and lines[-1] == "owed: 1 (docs_state.py show --filter owed)"
          and not any("req:2" in ln and ln.startswith("owed ") for ln in lines), p.stdout + p.stderr)
    check("owed: show lists the same line; a plan with an open item (S2 queued) and an archived doc are no candidate", owed() == [f"owed req:1: {P}#S1 landed {sha[:7]}"], str(owed()))
    p = rec({"state": {"req:1": "queued"}})
    check("owed: a state row on the request clears it", p.returncode == 0 and owed() == [] and "owed:" not in p.stdout, p.stdout + p.stderr + str(owed()))
    p = rec({"state": {f"{P}#S2": None}})
    check("owed: nothing open in the plan -> `archive?` candidate", owed() == [f"archive? {N}: docs_move.py --archive {N}"], p.stdout + p.stderr + str(owed()))
    with ledger.open("a", encoding="utf-8") as f:
        f.write(json.dumps({"t": "dispatch", "id": "d1", "nodes": [f"{N}#S2"], "task": "t", "role": "implementer", "ts": "2999-01-01T00:00:00.000Z"}) + "\n")
    check("owed: a running dispatch on one of its nodes holds the plan", owed() == [], str(owed()))
    with ledger.open("a", encoding="utf-8") as f:
        f.write(json.dumps({"t": "report", "id": "d1", "status": "completed", "ts": "2999-01-01T00:00:01.000Z"}) + "\n")
    check("owed: the dispatch handed back -> candidate again", owed() == [f"archive? {N}: docs_move.py --archive {N}"], str(owed()))
    drift = tool("docs_drift.py", "--only", "plan-closed", cwd=root).stdout
    check("owed: drift plan-closed names the same candidate, not the archived doc", f"{N}: candidate" in drift and "old.md" not in drift, drift)
    (topic / "README.md").write_text("---\nkind: plan\none_line: topic index\n---\n\n# Topic\n", encoding="utf-8")
    (topic / "parent.md").write_text("---\nkind: plan\none_line: parent\n---\n\n# Parent\n", encoding="utf-8")
    (topic / "child.md").write_text("---\nkind: plan\nparent: parent.md\none_line: child\n---\n\n# Child\n\n## C1 Open\nbody\n", encoding="utf-8")
    (topic / "done.md").write_text("---\nkind: plan\none_line: done\n---\n\n# Done\n\n## D1 Done\nbody\n", encoding="utf-8")
    p = rec({"state": {"plan/topic/child.md#C1": "queued", "plan/topic/done.md#D1": "dropped 2026-12-01 superseded"}})
    check("owed: setup child/done state", p.returncode == 0, p.stdout + p.stderr)
    with ledger.open("a", encoding="utf-8") as f:
        f.write(json.dumps({"t": "req", "id": "req:9", "text": "anchored on p", "at": f"{N}#S1", "ts": "2999-01-01T00:00:02.000Z"}) + "\n")
    got = owed()
    check("owed: README with open child, parent with open child, and doc with open @req stay off; true candidate stays on",
          f"archive? {PRIVATE}/plan/topic/done.md: docs_move.py --archive {PRIVATE}/plan/topic/done.md" in got
          and all(f"{PRIVATE}/plan/topic/{name}" not in ln for name in ("README.md", "parent.md", "child.md", "p.md") for ln in got), str(got))
    drift2 = tool("docs_drift.py", "--only", "plan-closed", cwd=root).stdout
    check("owed: drift plan-closed matches the same filtered candidates",
          f"{PRIVATE}/plan/topic/done.md: candidate" in drift2
          and all(f"{PRIVATE}/plan/topic/{name}: candidate" not in drift2 for name in ("README.md", "parent.md", "p.md")), drift2)


def derived_landing_leg(tmp: Path) -> None:
    """V8b-2: landed judged from `commit` rows only (a dispatch's worktree branch derives nothing), `in use` worktrees, `Nodes:` comma normalisation, the undefined-node anomaly,
    and the landed-under-open-State anomaly gated on the State line's last write (docs repo commit time) vs the merge time. All times are fixed commit dates."""
    print("\nshow: commit-row landing, in-use worktrees, Nodes normalisation, State-write gate")
    root = tmp / "derived-proj"
    agent = root / "docs" / PRIVATE
    (agent / "plan" / "t").mkdir(parents=True)
    (root / "pyproject.toml").write_text('[project]\nname = "demo"\n', encoding="utf-8")
    (root / ".gitignore").write_text(f"docs/{PRIVATE}/\n", encoding="utf-8")
    D_TIP, D_WRITE0, D_MERGE, D_WRITE1 = "2026-01-01T00:00:00Z", "2026-01-01T12:00:00Z", "2026-01-02T00:00:00Z", "2026-01-03T00:00:00Z"  # tip < first State write < merge < rewrite

    def git_at(when: str, args: list[str], cwd: Path) -> str:
        env = {**os.environ, "GIT_AUTHOR_DATE": when, "GIT_COMMITTER_DATE": when}
        p = bounded(["git", *args], cwd, env=env)
        if p.returncode != 0:
            raise SystemExit(f"setup command failed: git {args}\n{p.stderr}")
        return p.stdout.strip()

    for repo_dir in (root, agent):
        for cmd in (["init", "-q", "-b", "main", "."], ["config", "user.email", "t@example.com"], ["config", "user.name", "t"]):
            git_at(D_TIP, cmd, repo_dir)
    git_at(D_TIP, ["add", ".gitignore", "pyproject.toml"], root)
    git_at(D_TIP, ["commit", "-qm", "base"], root)
    base = git_at(D_TIP, ["rev-parse", "HEAD"], root)
    tips = {}
    for b in ("wa", "wb", "wc", "wd"):  # one commit each, dated before every State write
        git_at(D_TIP, ["checkout", "-qb", b, base], root)
        (root / f"{b}.txt").write_text(b, encoding="utf-8")
        git_at(D_TIP, ["add", f"{b}.txt"], root)
        git_at(D_TIP, ["commit", "-qm", b], root)
        tips[b] = git_at(D_TIP, ["rev-parse", "HEAD"], root)
    git_at(D_TIP, ["checkout", "-q", "main"], root)
    for b in ("wa", "wb"):
        git_at(D_MERGE, ["merge", "-q", "--no-ff", "-m", f"merge {b}", b], root)
    # dispatch rows record the worktrees through a directory link, `worktree list` prints the resolved path: CI's temp dirs differ the same way
    # (macOS /var -> /private/var, Windows RUNNER~1), and a normpath compare missed every one there while a local run passed
    real, alias = tmp / "dl-real", tmp / "dl-alias"
    real.mkdir()
    made = run(["cmd", "/c", "mklink", "/J", str(alias), str(real)], tmp) if os.name == "nt" else None
    if os.name != "nt":
        os.symlink(real, alias, target_is_directory=True)
    check("the worktree dir link exists", alias.is_dir() and os.path.realpath(alias) != os.path.normpath(alias), "" if made is None else made.stdout + made.stderr)
    wt_c, wt_e, wt_f = real / "dl-wt-c", real / "dl-wt-e", real / "dl-wt-f"
    git_at(D_MERGE, ["worktree", "add", "-q", str(wt_c), "wc"], root)
    git_at(D_MERGE, ["worktree", "add", "-q", "-b", "we", str(wt_e), "main"], root)  # fresh worktree of a running worker: clean, at main's HEAD
    git_at(D_MERGE, ["worktree", "add", "-q", "-b", "wf", str(wt_f), "main"], root)  # same shape, no dispatch: removable

    P = "plan/t/p.md"
    N = f"{PRIVATE}/{P}"

    def write_plan(a2_state: str) -> None:
        lines = ["---", "kind: plan", "one_line: derived landing plan", "status: live", "---", "", "# P", ""]
        for sid, state in (("A1", "manager verify on hardware"), ("A2", a2_state), ("A3", "queued"), ("A4", "queued"), ("A5", "queued")):
            lines += [f"## {sid} Item {sid}", f"State: {state}", ""]
        (agent / P).write_text("\n".join(lines), encoding="utf-8")

    write_plan("manager verify the release")
    git_at(D_WRITE0, ["add", P], agent)
    git_at(D_WRITE0, ["commit", "-qm", "plan"], agent)
    wt = lambda path: {"path": str(alias / path.relative_to(real)) if path.is_relative_to(real) else str(path)}  # noqa: E731
    ledger_rows = [
        {"t": "optin", "ts": "2026-01-01T00:00:00.000Z", "session": None},
        {"t": "dispatch", "id": "dA", "role": "implementer", "nodes": [f"{P}#A1"], "task": "a", "worktrees": [wt(root / "gone-a")]},
        {"t": "dispatch", "id": "dB", "role": "implementer", "nodes": [f"{P}#A2"], "task": "b", "worktrees": [wt(root / "gone-b")]},
        {"t": "dispatch", "id": "dC", "role": "implementer", "nodes": [f"{P}#A3"], "task": "c", "worktrees": [wt(wt_c)]},
        {"t": "dispatch", "id": "dD", "role": "implementer", "nodes": [f"{P}#A4"], "task": "d", "worktrees": [wt(root / "gone-d")]},
        {"t": "dispatch", "id": "dE", "role": "implementer", "nodes": [f"{P}#A5,", f"{P}#A1"], "task": "e", "worktrees": [wt(wt_e)]},  # pre-split row: trailing comma
        {"t": "dispatch", "id": "dF", "role": "researcher", "nodes": [f"{P}#Z9"], "task": "f"},
        {"t": "report", "id": "dA", "status": "completed"},
        {"t": "report", "id": "dB", "status": "completed"},
        {"t": "report", "id": "dD", "status": "completed"},
        *({"t": "commit", "node": f"{N}#{sid}", "sha": tips[b]} for sid, b in (("A1", "wa"), ("A2", "wb"))),
    ]
    (agent / ".project-docs").write_text("", encoding="utf-8")  # opted in: `rec` needs the marker
    (agent / ".ledger.jsonl").write_text("".join(json.dumps(r) + "\n" for r in ledger_rows), encoding="utf-8")

    def show() -> list[str]:
        seed_marks(agent.parent)  # the ledger is rewritten between calls: re-seed; a row's ts = the line's docs-repo commit time, as the migration writes it
        p = tool("docs_state.py", "show", "--max-chars", "0", cwd=root)
        if p.returncode != 0:
            check("show runs", False, p.stderr)
        return p.stdout.splitlines()

    out = show()
    a1 = f"! {N}#A1: state `manager` but commit {tips['wa']} is on main"
    a2 = f"! {N}#A2: state `manager` but commit {tips['wb']} is on main"
    check("commit row of a merged branch -> landed: open State written before the merge -> anomaly (merge time judged, not the earlier tip time)", a1 in out and a2 in out, "\n".join(out))
    check("reported implementer with no commit row -> anomaly, merged-or-not branch alike; one with a row -> none",
          [ln for ln in out if "has no recorded commit" in ln] == [f"! {N}#A4: dispatch dD implementer report has no recorded commit (clear: rec {{\"resolve\": {{\"dD\": \"<reason>\"}}}})"], "\n".join(out))
    check("dispatch branch with a commit, unmerged, running -> `running`, no review line", f"running {P}#A3 implementer dC c" in out and not any(ln.startswith(f"review {P}#A3") for ln in out), "\n".join(out))
    check("dispatch branch with a commit, unmerged, reported, no commit row -> no review line", not any(ln.startswith("review ") for ln in out), "\n".join(out))
    check("landed / running items are not `next`; the reported item with no commit row still is", [ln.split()[1] for ln in out if ln.startswith("next ")] == [f"{P}#A4"], "\n".join(out))
    check("pre-split ledger row `#A5,` -> normalised on read: running line names A5, no undefined-node anomaly for it", f"running {P}#A5 implementer dE e" in out and not any("#A5," in ln for ln in out), "\n".join(out))
    check("dispatch node no doc defines -> `!` anomaly naming node and dispatch", f"! {P}#Z9: dispatch dF names no id'd section or request (clear: rec {{\"resolve\": {{\"dF\": \"<reason>\"}}}})" in out, "\n".join(out))
    labels = {Path(ln.split()[3]).name: ln.split(" ", 4)[-1] for ln in out if ln.startswith("git worktree ")}
    check("worktree of a running dispatch -> `in use` (fresh at main's HEAD and unmerged alike); same shape with no dispatch -> removable",
          labels == {"dl-wt-c": "in use", "dl-wt-e": "in use", "dl-wt-f": "removable"}, str(labels))

    write_plan("manager verify the release on hardware")  # A2's State rewritten after the merge
    git_at(D_WRITE1, ["commit", "-qam", "revisit A2"], agent)
    out = show()
    check("State line rewritten after the landing -> its anomaly clears; the untouched one stays", a1 in out and a2 not in out, "\n".join(out))
    (agent / ".ledger.jsonl").write_text("".join(json.dumps(r) + "\n" for r in [*ledger_rows, {"t": "report", "id": "dE", "status": "completed"}]), encoding="utf-8")
    out = show()
    labels = {Path(ln.split()[3]).name: ln.split(" ", 4)[-1] for ln in out if ln.startswith("git worktree ")}
    check("dispatch reported -> its worktree is no longer `in use` (clean, at main -> removable)", labels.get("dl-wt-e") == "removable", str(labels))

    # F12: T3 delegate_task returns before T3 adds the worktree -> the row (ledger 2026-12-06, task L3a-docs-review) holds isolation but no `worktrees`
    t3_row = {"ts": "2026-12-06T19:51:26.079Z", "t": "dispatch", "tool": "delegate_task", "id": "dG", "task": "L3a-docs-review", "role": "researcher",
              "nodes": [f"{P}#A3"], "model": "claude-haiku-5-5", "isolation": "worktree"}
    done_rows = [*ledger_rows, {"t": "report", "id": "dE", "status": "completed"}]

    def labels_with(*extra: dict) -> dict[str, str]:
        (agent / ".ledger.jsonl").write_text("".join(json.dumps(r) + "\n" for r in [*done_rows, *extra]), encoding="utf-8")
        return {Path(ln.split()[3]).name: ln.split(" ", 4)[-1] for ln in show() if ln.startswith("git worktree ")}
    labels = labels_with(t3_row)
    check("running worktree-isolated dispatch with no recorded worktree (T3 row, `ts` only) -> unrecorded worktrees born after it `in use`; one a dispatch row records (dE, reported) stays removable",
          labels == {"dl-wt-c": "in use", "dl-wt-e": "removable", "dl-wt-f": "in use"}, str(labels))
    labels = labels_with({**t3_row, "since": "2999-01-01T00:00:00.000Z"})  # `since` wins over `ts`: every worktree here was born before it
    check("worktrees born before the dispatch's `since` -> not claimed by it (dl-wt-f removable)", labels.get("dl-wt-f") == "removable", str(labels))
    labels = labels_with(t3_row, {"t": "report", "id": "dG", "status": "cancelled"})
    check("the T3 dispatch cancelled -> its worktree is judged like any other (removable)", labels.get("dl-wt-f") == "removable", str(labels))
    labels = labels_with({**t3_row, "isolation": "shared"})
    check("running dispatch without worktree isolation -> claims no worktree", labels.get("dl-wt-f") == "removable", str(labels))
    (agent / ".ledger.jsonl").write_text("".join(json.dumps(r) + "\n" for r in done_rows), encoding="utf-8")

    # R10: a cancelled / closed dispatch ends without a hand-back -- not running, no review, no missing-commit anomaly; its worktree is judged like any other
    running_ids = lambda lines: [ln.split()[3] for ln in lines if ln.startswith("running ")]  # noqa: E731
    ended = [{"t": "report", "id": "dC", "status": "cancelled", "reason": "wrong account"}, {"t": "report", "id": "dE", "status": "killed"}]
    (agent / ".ledger.jsonl").write_text("".join(json.dumps(r) + "\n" for r in [*ledger_rows, *ended]), encoding="utf-8")
    out = show()
    labels = {Path(ln.split()[3]).name: ln.split(" ", 4)[-1] for ln in out if ln.startswith("git worktree ")}
    check("cancelled / killed dispatch -> not running, no `no recorded commit` anomaly for it (dD's stays)",
          running_ids(out) == ["dF"] and [ln for ln in out if "has no recorded commit" in ln] == [f"! {N}#A4: dispatch dD implementer report has no recorded commit (clear: rec {{\"resolve\": {{\"dD\": \"<reason>\"}}}})"], "\n".join(out))
    check("cancelled dispatch's worktrees: clean at main -> removable; a commit not merged -> unmerged", labels == {"dl-wt-c": "unmerged", "dl-wt-e": "removable", "dl-wt-f": "removable"}, str(labels))

    (agent / ".ledger.jsonl").write_text("".join(json.dumps(r) + "\n" for r in ledger_rows), encoding="utf-8")
    rec = lambda payload: bounded(["uv", "run", str(TOOLS / "docs_state.py"), "rec"], root, json.dumps(payload))  # noqa: E731
    p = rec({"close": {"dX": "lost"}})
    check("rec close: an id no running dispatch has -> refused, nothing written", p.returncode == 2 and "close 'dX': no running dispatch" in p.stderr and len((agent / ".ledger.jsonl").read_text(encoding="utf-8").splitlines()) == len(ledger_rows), p.stdout + p.stderr)
    p = rec({"close": {"dA": "done already"}})
    check("rec close: a reported dispatch -> refused", p.returncode == 2 and "close 'dA': no running dispatch" in p.stderr, p.stdout + p.stderr)
    p = rec({"close": {"dC": ""}})
    check("rec close: empty reason -> refused", p.returncode == 2 and "close 'dC': the reason must be one non-empty line" in p.stderr, p.stdout + p.stderr)
    p = rec({"close": {"dC": "thread stopped", f"{P}#A5": "session gone"}})
    new = [json.loads(ln) for ln in (agent / ".ledger.jsonl").read_text(encoding="utf-8").splitlines()[len(ledger_rows):]]
    check("rec close by id and by item -> one `closed` report row each with the reason; output names both",
          p.returncode == 0 and [(r["t"], r["id"], r["status"], r["reason"]) for r in new] == [("report", "dC", "closed", "thread stopped"), ("report", "dE", "closed", "session gone")]
          and "x dC closed: thread stopped" in p.stdout and "x dE closed: session gone" in p.stdout, p.stdout + p.stderr + str(new))
    out = show()
    labels = {Path(ln.split()[3]).name: ln.split(" ", 4)[-1] for ln in out if ln.startswith("git worktree ")}
    check("after rec close: only the untouched dF running, dl-wt-e removable", running_ids(out) == ["dF"] and labels.get("dl-wt-e") == "removable", "\n".join(out) + str(labels))

    # parallel dispatches in one window record several worktrees: every one stays in use
    (agent / P).write_text((agent / P).read_text(encoding="utf-8") + "\n## A6 Item A6\nState: queued\n", encoding="utf-8")
    git_at(D_WRITE0, ["commit", "-qam", "A6"], agent)
    text = (agent / P).read_text(encoding="utf-8").replace("State: manager verify on hardware\n", "State: manager verify on hardware again\n")  # A1 rewritten, not committed yet
    (agent / P).write_text(text, encoding="utf-8")
    parallel = {"t": "dispatch", "id": "dG", "role": "implementer", "nodes": [f"{P}#A6"], "task": "g", "worktrees": [wt(wt_f), wt(root / "gone-a")]}
    (agent / ".ledger.jsonl").write_text("".join(json.dumps(r) + "\n" for r in [*ledger_rows, {"t": "report", "id": "dE", "status": "completed"}, parallel]), encoding="utf-8")
    out = show()
    labels = {Path(ln.split()[3]).name: ln.split(" ", 4)[-1] for ln in out if ln.startswith("git worktree ")}
    check("several worktrees on one running dispatch -> each `in use`", labels.get("dl-wt-f") == "in use" and f"running {P}#A6 implementer dG g" in out, str(labels) + "\n" + "\n".join(out))
    check("State line changed since the last docs commit counts as written now -> the anomaly clears", a1 not in out, "\n".join(out))


def docs_drift_leak_leg(tmp: Path) -> None:
    """leak: a public doc citing docs/.agent/ by link, backticked path or private-only section id; never the reverse. visibility: the private half reachable by git."""
    print("\ndocs_drift: leak and visibility")
    root = tmp / "leak-proj"
    root.mkdir()
    new_project(root)
    docs = root / "docs"
    (docs / ".agent" / "plan").mkdir(parents=True)
    (docs / ".agent" / "STATUS.md").write_text("# Status\n", encoding="utf-8")
    (docs / ".agent" / "plan" / "x.md").write_text(
        "---\nkind: plan\n---\n\n## M3 private finding\n\n## R2 shared id\n\nPublic side: [guide](../../link.md), `docs/link.md`, R2. Own side: `docs/.agent/STATUS.md`, M3.\n", encoding="utf-8")
    ref = "---\nkind: reference\n---\n\n"
    (docs / "link.md").write_text(ref + "## R2 public id\n\nSee [the plan](.agent/plan/x.md).\n", encoding="utf-8")
    (docs / "tick.md").write_text(ref + "Status: `docs/.agent/STATUS.md`.\n", encoding="utf-8")
    (docs / "cite.md").write_text(ref + "Measured in M3; R2 is public.\n", encoding="utf-8")

    def drift(check_name: str, *extra: str) -> tuple[str, int]:
        p = tool("docs_drift.py", "--only", check_name, *extra, cwd=root)
        return p.stdout + p.stderr, p.returncode

    text, _ = drift("leak")
    check("public doc linking .agent/plan/x.md -> leak", "link.md:7: cites private `.agent/plan/x.md`" in text, text)
    check("public doc backticking the private STATUS.md path -> leak", "tick.md:5: cites private `docs/.agent/STATUS.md`" in text, text)
    check("public doc citing an id defined only privately -> leak; one defined publicly too is not", "cite.md:5: cites private `M3`" in text and "`R2`" not in text, text)
    check("private doc linking public -> no leak", "x.md:" not in text, text)
    # The callers skip private docs too; the predicate must hold the direction on its own (lint_public and future callers rely on it).
    own = private_refs("`docs/.agent/STATUS.md`, [p](../plan/x.md), M3\n", ".agent/plan/x.md", frozenset({"M3"}))
    check("private_refs on a private doc -> []", own == [], str(own))
    check("exactly those three leaks", "=== leak: 3 ===" in text, text)

    def visibility() -> tuple[str, int]:
        text, _ = drift("visibility")
        found = text.split("=== visibility: ", 1)[1].split(" ", 1)[0] if "=== visibility: " in text else "?"
        return text, int(found) if found.isdigit() else -1

    text, n = visibility()
    check("docs/.agent not gitignored -> visibility 1", n == 1 and "docs/.agent/: not gitignored" in text, text)
    (root / ".gitignore").write_text("/docs/.agent/\n", encoding="utf-8")
    text, n = visibility()
    check("docs/.agent gitignored -> visibility 0", n == 0, text)
    run(["git", "add", "-f", "docs/.agent/STATUS.md"], root, check=True)
    text, n = visibility()
    check("tracked private file -> visibility 1", n == 1 and "docs/.agent/STATUS.md: private file is tracked" in text, text)
    run(["git", "rm", "-q", "--cached", "docs/.agent/STATUS.md"], root, check=True)
    (docs / "plan.md").write_text("---\nkind: plan\n---\n\nA plan outside .agent.\n", encoding="utf-8")
    text, n = visibility()
    check("`kind: plan` outside .agent/ -> visibility 1", n == 1 and "plan.md: kind `plan` outside .agent/" in text, text)
    (docs / "plan.md").unlink()
    private = docs / ".agent"
    run(["git", "init", "-q", "."], private, check=True)
    run(["git", "-c", "user.email=t@example.com", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "base"], private, check=True)
    run(["git", "add", "-f", "docs/.agent"], root, check=True)
    text, n = visibility()
    check("`git add -f docs/.agent` (gitlink) -> visibility 1", n == 1 and "docs/.agent: staged or tracked as a gitlink" in text, text)
    run(["git", "rm", "-q", "-f", "--cached", "docs/.agent"], root, check=True)
    text, code = drift("leak", "--staged")
    check("--staged with nothing staged -> 0 findings, exit 0", code == 0 and "=== leak: 0 ===" in text, text)


def pre_commit_leak_leg(root: Path) -> None:
    """The installed gate refuses a staged leak, judged on the index blob, not the work tree."""
    print("\npre-commit: leak")
    guide = root / "docs" / "guide.md"
    guide.write_text("See [the plan](.agent/plan/x.md).\n", encoding="utf-8")
    run(["git", "add", "docs/guide.md"], root, check=True)
    refused = run(["git", "commit", "-q", "-m", "leak"], root)
    check("staged leak -> pre-commit exit 1", refused.returncode != 0 and "cites private `.agent/plan/x.md`" in refused.stdout + refused.stderr,
          refused.stdout + refused.stderr)
    guide.write_text("See the plan.\n", encoding="utf-8")  # fixed in the tree, not re-staged
    still = run(["git", "commit", "-q", "-m", "leak"], root)
    check("the staged blob is judged, not the fixed work tree",
          still.returncode != 0 and "guide.md:1: cites private" in still.stdout + still.stderr, still.stdout + still.stderr)
    run(["git", "add", "docs/guide.md"], root, check=True)
    landed = run(["git", "commit", "-q", "-m", "public guide"], root)
    check("the fixed doc commits", landed.returncode == 0, landed.stdout + landed.stderr)
    run(["git", "rm", "-q", "docs/guide.md"], root, check=True)
    run(["git", "commit", "-q", "-m", "drop guide"], root, check=True)


def docs_drift_index_unknown_leg(tmp: Path) -> None:
    """index-vs-file, UNKNOWN branch: a live index row on a file whose head marks `! UNKNOWN`. SUPERSEDED is tried first and absent here."""
    print("\ndocs_drift: index-vs-file, `! UNKNOWN` head")
    root = tmp / "unknown-proj"
    root.mkdir()
    new_project(root)
    docs = root / "docs"
    docs.mkdir()
    (docs / "README.md").write_text(
        "# Index\n\n| Doc | Status |\n|---|---|\n| `held.md` | active |\n| `plain.md` | active |\n", encoding="utf-8")
    (docs / "held.md").write_text("---\nkind: plan\n---\n\n! UNKNOWN 2026-12-01 -- figure wrong\n\nBody.\n", encoding="utf-8")
    (docs / "plain.md").write_text("---\nkind: plan\n---\n\nBody.\n", encoding="utf-8")
    p = tool("docs_drift.py", "--only", "index-vs-file", cwd=root)
    expected = ("=== index-vs-file: 1 ===\n"
                "  docs/README.md: calls `held.md` live; the file marks a claim `! UNKNOWN` (known bad)\n")
    check("live row on a `! UNKNOWN` head -> that one finding, the UNKNOWN text; live plain file -> none", expected in p.stdout, p.stdout + p.stderr)


def repo_root_leg(tmp: Path) -> None:
    """docs/.agent holds its own .git; a cwd inside it must still resolve to the project above, not to the private repo."""
    print("\n_project: the private corpus is not a project root")
    root = tmp / "root-proj"
    (root / "docs" / NOTES).mkdir(parents=True)
    (root / "docs" / ".agent" / "plan" / "topic").mkdir(parents=True)
    run(["git", "init", "-q", "."], root / "docs" / ".agent", check=True)
    for cwd in (root / "docs" / ".agent" / "plan" / "topic", root / "docs" / ".agent"):
        probe = bounded([sys.executable, "-c", "import _project; print(_project.repo_root())"], cwd, env={**os.environ, "PYTHONPATH": str(TOOLS)})
        check(f"cwd {cwd.relative_to(root).as_posix()} resolves to the project root",
              probe.returncode == 0 and Path(probe.stdout.strip()).resolve() == root.resolve(), probe.stdout + probe.stderr)


def shared_corpus_leg(tmp: Path) -> None:
    """P2b: the corpus belongs to the repo. From a real linked worktree (no docs/.agent of its own) every tool resolves the main checkout's corpus;
    two checkouts writing requests at once share one ledger and one req:<n> sequence; a worktree's own docs/.agent is refused, never read."""
    print("\nshared corpus: a linked worktree reads the main checkout's docs/.agent")
    main, wt = git_repo(tmp / "sc-main"), tmp / "sc-wt"
    (main / ".gitignore").write_text("/docs/.agent/\n", encoding="utf-8")
    run(["git", "add", "-A"], main, check=True)
    run(["git", "commit", "-qm", "base"], main, check=True)
    plan = main / "docs" / PRIVATE / "plan"
    plan.mkdir(parents=True)
    (plan / "p.md").write_text("# Plan\n\n## P2 Shared item\nState: queued\n\nbody\n", encoding="utf-8")
    (main / "docs" / PRIVATE / ".project-docs").write_text("", encoding="utf-8")  # opt in from the main checkout
    run(["git", "worktree", "add", "-q", str(wt), "-b", "feat"], main, check=True)
    (wt / "src").mkdir()
    probe = bounded([sys.executable, "-c", "import _project; print(_project.repo_root())"], wt / "src", env={**os.environ, "PYTHONPATH": str(TOOLS)})
    check("repo_root from the worktree's src/ = the main checkout", probe.returncode == 0 and Path(probe.stdout.strip()).resolve() == main.resolve(), probe.stdout + probe.stderr)
    around = tool("docs_graph.py", "around", "plan/p.md#P2", cwd=wt / "src")
    check("docs_graph around from the worktree finds the main corpus's node", around.returncode == 0 and "P2" in around.stdout and "No node" not in around.stdout + around.stderr,
          around.stdout + around.stderr)
    procs = together([(cwd, json.dumps({"msgs": {f"{s}.00000001": [{"text": f"from {s}"}]}})) for cwd, s in ((main, "aaaaaaaa"), (wt, "bbbbbbbb"))])
    outs = [(p.stdout, p.stderr) for p in procs]
    ids = sorted(re.findall(r"^\+ (req:\d+) ", "".join(o for o, _ in outs), re.M))
    check("rec from both checkouts at once -> req:1 and req:2, no collision", all(p.returncode == 0 for p in procs) and ids == ["req:1", "req:2"], str(outs))
    rows = [json.loads(ln) for ln in (main / "docs" / PRIVATE / ".ledger.jsonl").read_text(encoding="utf-8").splitlines()]
    check("one ledger holds both checkouts' rows", sorted(r["text"] for r in rows if r["t"] == "req") == ["from aaaaaaaa", "from bbbbbbbb"], str(rows))
    check("the worktree grew no corpus of its own", not (wt / "docs" / PRIVATE).exists())
    (wt / "docs" / PRIVATE).mkdir(parents=True)
    stray = tool("docs_state.py", "show", cwd=wt)
    check("a worktree's own docs/.agent is refused", stray.returncode != 0 and "is in a linked worktree" in stray.stderr, stray.stdout + stray.stderr)
    (wt / "docs" / PRIVATE).rmdir()


def docs_readme_leg(tmp: Path) -> None:
    """The public index never names docs/.agent; the private index names its own tree and never a .git dir."""
    print("\ndocs_readme: public and private listings")
    root = tmp / "readme-proj"
    marker = "<!-- index:begin -->\n<!-- index:end -->\n"
    (root / "docs" / "reference" / "topic").mkdir(parents=True)
    (root / "docs" / ".agent" / "plan" / "p1").mkdir(parents=True)
    (root / "docs" / ".agent" / ".git").mkdir()
    (root / "pyproject.toml").write_text('[project]\nname = "readme"\n', encoding="utf-8")
    (root / "docs" / "README.md").write_text("# Public\n\n" + marker, encoding="utf-8")
    (root / "docs" / ".agent" / "README.md").write_text("# Private\n\n" + marker, encoding="utf-8")
    (root / "docs" / "reference" / "topic" / "README.md").write_text(
        "---\nkind: reference\none_line: Public topic\n---\n\n" + marker, encoding="utf-8")
    (root / "docs" / ".agent" / "plan" / "README.md").write_text("# Plans\n\n" + marker, encoding="utf-8")
    (root / "docs" / ".agent" / "plan" / "p1" / "README.md").write_text(
        "---\nkind: plan\none_line: Private plan\n---\n\n" + marker, encoding="utf-8")
    out = tool("docs_readme.py", "--write", cwd=root)
    public = (root / "docs" / "README.md").read_text(encoding="utf-8")
    private = (root / "docs" / ".agent" / "README.md").read_text(encoding="utf-8")
    check("the public index names its public section", "reference/" in public, public)
    check("the public index never names .agent", ".agent" not in public, public)
    check("the private index names its own section", "plan/" in private and "reference/" not in private, private)
    check("no listing names a .git dir", ".git" not in public + private, out.stdout + out.stderr)


def docs_data_leg(tmp: Path) -> None:
    """Generated data tables: regenerate between markers (cols/where, csv + jsonl), one refusal per cause, drift `data-table`, graph data nodes + STALE."""
    print("\ndocs_data: generated tables, refusals, data-table, graph")
    root = tmp / "data-proj"
    plan = root / "docs" / ".agent" / "plan" / "p"
    (plan / "evidence").mkdir(parents=True)
    (root / "pyproject.toml").write_text('[project]\nname = "data"\n', encoding="utf-8")
    (plan / "evidence" / "runs.csv").write_text("# uv run bench.py --arms a,b\narm,host,ms\na,h1,12.5\nb,h1,9.1\nb,h2,8.7\n", encoding="utf-8")
    (plan / "evidence" / "ev.jsonl").write_text('{"k": "x", "n": 1}\n{"k": "y", "n": 2, "extra": [1]}\n', encoding="utf-8")
    (plan / "evidence" / "ev.cmd").write_text("uv run ev.py\n", encoding="utf-8")
    good = ("# P\n\n## S1 Runs\n\n<!-- data:begin evidence/runs.csv cols=host,ms where=arm=b -->\n| stale | hand |\n<!-- data:end -->\n\n"
            "## S2 Events\n\nSee [raw](evidence/ev.jsonl).\n\n<!-- data:begin evidence/ev.jsonl -->\n<!-- data:end -->\n\n"
            "## S3 Hand\n\n| arm | ms | n |\n| --- | --- | --- |\n| a | 12.5 ms | 3 |\n| b | 9.1 ms | 3 |\n")
    (plan / "x.md").write_text(good, encoding="utf-8")
    dry = tool("docs_data.py", cwd=root)
    check("docs_data dry run: plans the doc, changes nothing", dry.returncode == 0 and "plan/p/x.md: regenerate" in dry.stdout
          and (plan / "x.md").read_text(encoding="utf-8") == good, dry.stdout + dry.stderr)
    tool("docs_data.py", "--write", cwd=root)
    text = (plan / "x.md").read_text(encoding="utf-8")
    check("csv: cols= and where= select, hand rows overwritten", "| host | ms |\n| --- | --- |\n| h1 | 9.1 |\n| h2 | 8.7 |\n<!-- data:end -->" in text and "stale" not in text, text)
    check("jsonl: keys in first-seen order, non-scalars as JSON", "| k | n | extra |" in text and '| y | 2 | [1] |' in text, text)
    again = tool("docs_data.py", cwd=root)
    check("regenerated doc is a fixed point", "0 doc(s) to regenerate, 0 refused" in again.stdout, again.stdout)

    (plan / "evidence" / "bare.csv").write_text("a,b\n1,2\n", encoding="utf-8")
    (plan / "evidence" / "bad.jsonl").write_text('{"a": 1}\nnot json\n', encoding="utf-8")
    (plan / "evidence" / "bad.cmd").write_text("uv run bad.py\n", encoding="utf-8")
    refusals = {
        "no provenance": ("evidence/bare.csv", "no provenance"),
        "missing file": ("evidence/none.csv", "no such file"),
        "unknown column": ("evidence/runs.csv cols=host,nope", "no column nope"),
        "unknown arg": ("evidence/runs.csv sort=ms", "expected one of"),
        "where without value": ("evidence/runs.csv where=arm", "where= needs col=value"),
        "outside docs/": ("../../../../x.csv", "outside docs/"),
        "unknown suffix": ("evidence/x.tsv", "suffix not one of"),
        "malformed jsonl": ("evidence/bad.jsonl", "not JSON"),
    }
    for i, (name, (spec, why)) in enumerate(refusals.items()):
        body = f"# R\n\n<!-- data:begin {spec} -->\n| keep |\n<!-- data:end -->\n"
        (plan / f"r{i}.md").write_text(body, encoding="utf-8")
        out = tool("docs_data.py", "--write", f".agent/plan/p/r{i}.md", cwd=root)
        check(f"refused, doc untouched: {name}", out.returncode == 1 and "REFUSED" in out.stdout and why in out.stdout
              and (plan / f"r{i}.md").read_text(encoding="utf-8") == body, out.stdout + out.stderr)
    (plan / "open.md").write_text("# O\n\n<!-- data:begin evidence/runs.csv -->\n| keep |\n", encoding="utf-8")
    out = tool("docs_data.py", "--write", ".agent/plan/p/open.md", cwd=root)
    check("refused: data:begin with no data:end", out.returncode == 1 and "no `data:end`" in out.stdout, out.stdout)
    for i in range(len(refusals)):
        (plan / f"r{i}.md").unlink()
    (plan / "open.md").unlink()

    drift = tool("docs_drift.py", "--only", "data-table", cwd=root).stdout
    check("drift data-table: the hand numeric table, not the generated ones", "=== data-table: 1 ===" in drift and "plan/p/x.md:" in drift, drift)

    data = plan / "evidence" / "runs.csv"
    st = (plan / "x.md").stat().st_mtime
    os.utime(data, (st - 100, st - 100))
    graph = lambda: json.loads(tool("docs_graph.py", "json", cwd=root).stdout)  # noqa: E731
    edges = [e for e in graph()["edges"] if e["to"] == ".agent/plan/p/evidence/runs.csv"]
    check("graph: data node, cites edge from the marker's section, OK when older", len(edges) == 1 and edges[0]["from"] == ".agent/plan/p/x.md#S1"
          and edges[0]["type"] == "cites" and edges[0].get("state") == "OK", str(edges))
    check("graph: a prose link to .jsonl is a cites edge too", sum(e["to"].endswith("ev.jsonl") for e in graph()["edges"]) == 2)
    os.utime(data, (st + 100, st + 100))
    edges = [e for e in graph()["edges"] if e["to"] == ".agent/plan/p/evidence/runs.csv"]
    check("graph: data changed after the doc -> STALE", [e.get("state") for e in edges] == ["STALE"], str(edges))


def drain_leg(tmp: Path) -> None:
    """S5 drain (req:111): `migration-drain: on` with `migration: incremental` -> `show` names the module with the most commits in 30 d that is not migrated
    (reference doc past its stub, no legacy doc mapped to it); a legacy doc mapped to a module keeps it open; the switch off -> no line."""
    print("\ndrain: next module by commits, migrated modules skipped, switch off = no line")
    root = tmp / "drain-proj"
    agent = root / "docs" / PRIVATE
    for d in ("report", "plan/u", "reference"):
        (agent / d).mkdir(parents=True)
    new_project(root)
    def put(rel: str, text: str) -> None:
        (agent / rel).parent.mkdir(parents=True, exist_ok=True)
        (agent / rel).write_text(text, encoding="utf-8")
        seed_marks(agent.parent)

    for d in ("t", "u", "v"):
        (root / d).mkdir()
        (root / d / "x.py").write_text("X = 1\n", encoding="utf-8")
    run(["git", "add", "t", "u", "v"], root, check=True)  # not pyproject.toml: a root commit would tie u/ at 1 and win by label
    run(["git", "commit", "-qm", "code 1"], root, check=True)
    for d, value in (("v", 2), ("t", 2), ("t", 3)):  # commits in 30 d: t 3, v 2, u 1
        (root / d / "x.py").write_text(f"X = {value}\n", encoding="utf-8")
        run(["git", "commit", "-qam", f"{d} {value}"], root, check=True)
    put("report/R1.md", "---\nkind: plan\none_line: kind contradicts the path\n---\n\n# R1\n")  # legacy, maps to no module
    put("plan/u/b.md", "# b\n\n### P1 cites v\nState: queued\n\nSee `v/x.py`.\n")  # legacy (no one_line), maps to v/ through its citation; an open item, so not plan-closed
    opt = agent / ".project-docs"
    opt.write_bytes(b"owner: pm-a\r\nmigration: incremental\r\n")

    def drain() -> list[str]:
        p = tool("docs_state.py", "show", cwd=root)
        return [line for line in (p.stdout + p.stderr).splitlines() if line.startswith("drain")]

    check("switch absent: no drain line", drain() == [], str(drain()))
    opt.write_bytes(b"owner: pm-a\r\nmigration: incremental\r\nmigration-drain: on\r\n")
    check("switch on: t/ first (3 commits, no reference doc, no legacy doc)", drain() == ["drain next: t/ (0 legacy doc(s), 3 commits 30 d)"], str(drain()))
    put("reference/t/README.md", "---\none_line: t module\n---\n\n# t\n")
    check("reference doc past its stub: t/ skipped, v/ next (2 commits), its legacy doc counted",
          drain() == ["drain next: v/ (1 legacy doc(s), 2 commits 30 d)"], str(drain()))
    put("reference/v/README.md", "---\none_line: v module\n---\n\n# v\n")
    check("a legacy doc mapped to v/ keeps it open despite its reference doc", drain() == ["drain next: v/ (1 legacy doc(s), 2 commits 30 d)"], str(drain()))
    put("plan/u/b.md", "---\nkind: plan\none_line: plan of u, cites v\n---\n\n# b\n\n### P1 cites v\nState: queued\n\nSee `v/x.py`.\n")
    check("legacy doc migrated: v/ skipped, u/ next (1 commit)", drain() == ["drain next: u/ (0 legacy doc(s), 1 commits 30 d)"], str(drain()))
    opt.write_bytes(b"owner: pm-a\r\nmigration: incremental\r\nmigration-drain: off\r\n")
    check("switch off: no drain line", drain() == [], str(drain()))
    opt.write_bytes(b"owner: pm-a\r\nmigration: incremental\r\nmigration-drain: on\r\n")
    put("report/R1.md", "---\none_line: fixed in its task\n---\n\n# R1\n")  # no legacy doc left, u/ still open
    head = [line for line in tool("docs_state.py", "show", cwd=root).stdout.splitlines() if line.startswith("migration")]
    check("no legacy doc left, u/ open: show says the flag stays", len(head) == 1 and head[0].startswith("migration incremental: no legacy doc left, modules still to migrate"), str(head))

    def rec(key: str) -> subprocess.CompletedProcess:
        return bounded(["uv", "run", str(TOOLS / "docs_state.py"), "rec"], root, json.dumps({"msgs": {key: None}}))

    check("rec keeps the flag while u/ is open", rec("a1b2c3d4.00000003").returncode == 0 and b"migration: incremental" in opt.read_bytes(), str(opt.read_bytes()))
    put("reference/u/README.md", "---\none_line: u module\n---\n\n# u\n")
    put("reference/README.md", "---\none_line: root module\n---\n\n# root\n")
    check("every module migrated: rec removes the flag", rec("a1b2c3d4.00000004").returncode == 0 and b"migration:" not in opt.read_bytes(), str(opt.read_bytes()))


def incremental_migration_leg(tmp: Path) -> None:
    """L11: `migration: incremental` in .project-docs -> `show` carries one line with the legacy docs left (derived, never stored), lists them under
    `--filter migration`, reports zero read-only; the next `rec` removes the flag line (the rest of the file byte for byte), a rerun is a no-op."""
    print("\nincremental migration: derived progress, flag removed by rec at zero")
    root = tmp / "incr-proj"
    agent = root / "docs" / PRIVATE
    for d in ("report", "plan/t"):
        (agent / d).mkdir(parents=True)
    new_project(root)
    put = lambda rel, text: ((agent / rel).write_text(text, encoding="utf-8"), seed_marks(agent.parent))  # noqa: E731  fixture State: lines -> ledger rows
    put("report/R1.md", "---\none_line: clean, kind from the path\n---\n\n# R1\n")
    (root / "t").mkdir()  # plan/t/ mirrors code dir t/ (plan-path) and each plan holds an open item (plan-closed): neither is legacy here
    (root / "t" / "x.py").write_text("X = 1\n", encoding="utf-8")
    run(["git", "add", "t"], root, check=True)
    run(["git", "commit", "-qm", "code"], root, check=True)
    put("plan/t/README.md", "---\nkind: plan\none_line: clean working-set README\n---\n\n# t\n\n## S1 Open\nState: queued\n")
    put("report/R1.md", "---\nkind: plan\none_line: kind contradicts the path\n---\n\n# R1\n")  # legacy 1: kind
    put("plan/t/a.md", "# no frontmatter at all\n\n## S1 Open\nState: queued\n")                                            # legacy 2: no one_line
    put("plan/t/b.md", "---\none_line: no kind in a working set\n---\n\n# b\n\n## S1 Open\nState: queued\n")                # legacy 3: no kind
    (agent / "archive" / "plan" / "t").mkdir(parents=True)
    (agent / "archive" / "legacy").mkdir()
    put("archive/plan/t/old.md", "---\nkind: working-state\none_line: archived as-is, kind kept\nstatus: done\n---\n\n# old\n")  # history: not legacy
    put("archive/legacy/HANDOFF.md", "---\nkind: archive\n---\n\n# Handoff\n")  # older layout, never re-sorted: not legacy
    opt = agent / ".project-docs"
    opt.write_bytes(b"owner: pm-a\r\nplan/ pm-a\r\nmigration: incremental\r\n")

    def migration_lines(*extra: str) -> list[str]:
        p = tool("docs_state.py", "show", *extra, cwd=root)
        return [line for line in (p.stdout + p.stderr).splitlines() if line.startswith("migration")]

    head = migration_lines()
    check("show: one line naming the mode and the 3 legacy docs left",
          len(head) == 1 and head[0].startswith("migration incremental: 3 legacy doc(s) left") and "--filter migration" in head[0], str(head))
    listed = migration_lines("--filter", "migration")
    check("show --filter migration: one line per legacy doc with its reason",
          len(listed) == 4 and f"migration {PRIVATE}/report/R1.md kind `plan` contradicts its path (`unscheduled-finding`)" in listed
          and f"migration {PRIVATE}/plan/t/a.md no `one_line`" in listed and f"migration {PRIVATE}/plan/t/b.md no `kind` (its path states none)" in listed, str(listed))
    check("show leaves the flag while legacy docs remain", opt.read_bytes().endswith(b"migration: incremental\r\n"))
    put("report/R1.md", "---\none_line: kind dropped\n---\n\n# R1\n")
    put("plan/t/a.md", "---\nkind: state\none_line: migrated in its task\n---\n\n# a\n\n## S1 Open\nState: queued\n")
    put("plan/t/b.md", "---\nkind: evidence\none_line: migrated in its task\n---\n\n# b\n\n## S1 Open\nState: queued\n")
    (agent / "reference" / "t").mkdir(parents=True)  # the root and t/ modules migrated too: the flag waits for every module (S5)
    put("reference/README.md", "---\none_line: root module\n---\n\n# root\n")
    put("reference/t/README.md", "---\none_line: t module\n---\n\n# t\n")
    flagged = b"owner: pm-a\r\nplan/ pm-a\r\nmigration: incremental\r\n"
    done = migration_lines()
    check("show at zero: says the migration is done and that the next rec removes the line; the file byte-identical (show is read-only)",
          done == [f"migration incremental done: no legacy doc left and no module open; the next `rec` removes the `migration:` line from docs/{PRIVATE}/.project-docs"]
          and opt.read_bytes() == flagged, f"{done} {opt.read_bytes()!r}")

    def rec_lines(key: str) -> tuple[int, list[str]]:
        p = bounded(["uv", "run", str(TOOLS / "docs_state.py"), "rec"], root, json.dumps({"msgs": {key: None}}))
        return p.returncode, [line for line in (p.stdout + p.stderr).splitlines() if line.startswith("migration")]

    code, cleared = rec_lines("a1b2c3d4.00000001")
    check("rec at zero: removes the flag line once and says so, the rest kept byte for byte",
          code == 0 and cleared == [f"migration incremental done: no legacy doc left and no module open; removed the `migration:` line from docs/{PRIVATE}/.project-docs"]
          and opt.read_bytes() == b"owner: pm-a\r\nplan/ pm-a\r\n", f"{code} {cleared} {opt.read_bytes()!r}")
    code, again = rec_lines("a1b2c3d4.00000002")
    check("rec rerun: no-op, no migration line", code == 0 and again == [] and opt.read_bytes() == b"owner: pm-a\r\nplan/ pm-a\r\n", f"{code} {again}")
    check("show without the flag: no migration line", migration_lines() == [])


def routing_audit_leg(tmp: Path) -> None:
    """`show` carries one `routing` line naming the open routing attempts (dispatch rows with no outcome) of <home>/.agent-pm-kit/routing/log.jsonl, this project's only: another project's and project-less (older) rows are not listed; none open -> no line."""
    print("\nrouting: open attempts in show")
    root = tmp / "routing-proj"
    (root / "docs" / PRIVATE / "plan").mkdir(parents=True)
    new_project(root)
    log = Path(os.environ["HOME"]) / ".agent-pm-kit" / "routing" / "log.jsonl"
    log.parent.mkdir(parents=True, exist_ok=True)
    c1 = {"model": "haiku", "effort": "max", "harness": "claude-code", "budget": "aaa"}
    c2 = {"model": "opus", "effort": "low", "harness": "claude-code", "budget": "aaa"}
    here = run(["git", "rev-parse", "--path-format=absolute", "--show-toplevel"], root, check=True).stdout.strip()  # main checkout: toplevel = common dir's parent
    pr = {"project": here}
    ME, OTHER = "sess-me", "sess-other"  # the PM session under test; another PM session of this project
    disp = lambda t, task, c, p=pr, s=ME: {"v": 1, "type": "dispatch", "t": t, "task": task, "kind": "bounded", "x": {"files": None, "root_cause": None},  # noqa: E731
                                           "chain": [c], "candidate": c, "rank": None, "score": None, "best": None, "tie": None, "session": s, "src": "hook", "id": f"d-{task}-{t}", **p}
    rows = [disp(1.0, "alpha", c1), disp(2.0, "beta", c1), disp(3.0, "beta", c2, s=OTHER), disp(3.5, "other", c1, {"project": "C:/elsewhere"}), disp(3.6, "legacy", c1, {}),
            {"v": 1, "type": "outcome", "t": 4.0, "task": "beta", "candidate": c1, "outcome": "fail", **pr}]
    log.write_text("".join(json.dumps(r) + "\n" for r in rows), encoding="utf-8")

    def routing() -> list[str]:
        p = tool("docs_state.py", "show", cwd=root)
        return [line for line in (p.stdout + p.stderr).splitlines() if line.startswith("routing")]

    got = routing()
    check("show: one routing line, 2 open attempts of this project (alpha; beta's opus round; not `other`'s project, not project-less `legacy`), the oldest named, route.py audit named",
          len(got) == 1 and got[0] == "routing 2 open attempt(s), this project; oldest: alpha, beta (route.py audit)", str(got))
    clean = tool("docs_state.py", "show", "--clean", cwd=root)
    check("--clean without --session: routing attempts not checked -> exit 0, the output says so", clean.returncode == 0 and clean.stdout.startswith("clean (routing and hand-backs not checked: pass --session ID"), clean.stdout + clean.stderr)
    ledger = root / "docs" / PRIVATE / ".ledger.jsonl"
    with ledger.open("a", encoding="utf-8") as f:
        f.write(json.dumps({"t": "dispatch", "id": "d-alpha-1.0", "ts": "2026-12-10T00:00:00.000Z", "session": ME}) + "\n")
    clean = tool("docs_state.py", "show", "--clean", "--session", ME, cwd=root)
    check("--clean --session: alpha's worker still running (ledger dispatch row, no report row) does not block", clean.returncode == 0 and clean.stdout.strip() == "clean (manager messages not checked: pass --messages KEY...)", clean.stdout + clean.stderr)
    with ledger.open("a", encoding="utf-8") as f:
        f.write(json.dumps({"t": "report", "id": "d-alpha-1.0", "status": "cancelled"}) + "\n")
    clean = tool("docs_state.py", "show", "--clean", "--session", ME, cwd=root)
    check("--clean --session: alpha's worker ended (report row, status cancelled: any status counts) with no outcome -> blocks on alpha only, not the other session's (beta's opus round)", clean.returncode == 1 and clean.stdout.strip() == "open routing attempts: 1 (route.py audit)", clean.stdout + clean.stderr)
    clean = tool("docs_state.py", "show", "--clean", "--session", "sess-new", cwd=root)
    check("--clean --session of a session with no open rows -> exit 0: other sessions' open attempts never block", clean.returncode == 0 and clean.stdout.strip() == "clean (manager messages not checked: pass --messages KEY...)", clean.stdout + clean.stderr)
    with log.open("a", encoding="utf-8") as f:
        for task, c in (("alpha", c1), ("beta", c2)):
            f.write(json.dumps({"v": 1, "type": "outcome", "t": 5.0, "task": task, "candidate": c, "outcome": "done", **pr}) + "\n")
    check("show: every attempt of this project closed -> no routing line (other projects' still open)", routing() == [], str(routing()))
    log.unlink()
    log.write_text("".join(json.dumps(r) + "\n" for r in [disp(1.0, "alpha", c1), disp(3.0, "beta", c2), disp(5.0, "gamma", c1), disp(6.0, "delta", c1)]), encoding="utf-8")
    check("show: 4 open attempts -> count 4, the 3 oldest named by open time",
          routing() == ["routing 4 open attempt(s), this project; oldest: alpha, beta, gamma (route.py audit)"], str(routing()))
    notes = log.parent.parent / "state-notes" / re.sub(r"[^A-Za-z0-9]", "-", os.path.abspath(here))
    notes.mkdir(parents=True)
    for task in ("alpha", "stray"):
        (notes / f"{task}.md").write_text("x", encoding="utf-8")
    check("show: a state note whose task has no open attempt and no running dispatch is a leftover with its remove command; an open task's is not",
          routing()[1:] == ["routing 1 leftover state note(s): stray (no outcome); remove those no continuation will read: route.py note --remove stray"], str(routing()))
    shutil.rmtree(notes)
    log.unlink()
    private = root / "docs" / PRIVATE
    plan = private / "plan" / "p.md"
    plan.parent.mkdir(parents=True, exist_ok=True)
    plan.write_text("---\nkind: plan\n---\n# P\n\n## S1 Item\n", encoding="utf-8")
    (private / ".project-docs").write_text("", encoding="utf-8")
    ledger = private / ".ledger.jsonl"
    ledger.write_text("".join(json.dumps(r) + "\n" for r in [
        {"t": "optin", "ts": "2026-01-01T00:00:00.000Z", "session": None},
        {"t": "dispatch", "id": "impl-handback", "ts": "2026-12-08T00:00:00.000Z", "role": "implementer", "nodes": [f"{PRIVATE}/plan/p.md#S1"], "session": ME},
        {"t": "report", "id": "impl-handback", "status": "completed"},
        {"t": "resolve", "id": "impl-handback", "reason": "checked by hand"}]), encoding="utf-8")
    with ledger.open("a", encoding="utf-8") as f:
        f.write("".join(json.dumps(r) + "\n" for r in [
            {"t": "dispatch", "id": "impl-open", "ts": "2026-12-08T00:00:00.000Z", "role": "implementer", "nodes": [f"{PRIVATE}/plan/p.md#S1"], "session": ME},
            {"t": "report", "id": "impl-open", "status": "completed"},
            {"t": "dispatch", "id": "impl-nodes-done", "ts": "2026-12-08T00:00:00.000Z", "role": "implementer", "nodes": [], "session": OTHER},
            {"t": "report", "id": "impl-nodes-done", "status": "completed"},
            {"t": "resolve", "id": "impl-nodes-done", "reason": "checked by hand"},
            {"t": "dispatch", "id": "impl-nodes-open", "ts": "2026-12-08T00:00:00.000Z", "role": "implementer", "nodes": [], "session": OTHER},
            {"t": "report", "id": "impl-nodes-open", "status": "completed"}]))
    clean = tool("docs_state.py", "show", "--clean", cwd=root)
    check("--clean without --session: hand-backs not checked -> exit 0 (the commit-less ones stay visible in plain show)", clean.returncode == 0 and clean.stdout.startswith("clean (routing and hand-backs not checked"), clean.stdout + clean.stderr)
    clean = tool("docs_state.py", "show", "--clean", "--session", ME, cwd=root)
    check("--clean --session: a resolved commit-less hand-back does not block; this session's unresolved one does; the other session's does not", clean.returncode == 1
          and "implementer hand-back impl-open has no commit row" in clean.stdout and "impl-handback" not in clean.stdout and "impl-nodes" not in clean.stdout, clean.stdout + clean.stderr)
    clean = tool("docs_state.py", "show", "--clean", "--session", OTHER, cwd=root)
    check("--clean --session OTHER: its resolved hand-back without a Nodes item does not block; its unresolved one does", clean.returncode == 1
          and "implementer hand-back impl-nodes-open has no Nodes item or commit row" in clean.stdout and "impl-nodes-done" not in clean.stdout and "impl-open" not in clean.stdout, clean.stdout + clean.stderr)


def clean_continuation_leg(tmp: Path) -> None:
    """`show --clean --session`: an ended routing attempt or commit-less implementer hand-back does not block while a later-started dispatch of the same task is still running; blocks on no continuation, ended continuation, another task, earlier/same-time running dispatch, or missing task name on either side."""
    print("\nclean: continuation of a capped worker")
    import docs_state as ds

    root = tmp / "clean-cont"
    private = root / "docs" / PRIVATE
    (private / "plan").mkdir(parents=True)
    new_project(root)
    (private / "plan" / "p.md").write_text("---\nkind: plan\n---\n# P\n\n## S1 Item\n", encoding="utf-8")
    (private / ".project-docs").write_text("", encoding="utf-8")
    here = run(["git", "rev-parse", "--path-format=absolute", "--show-toplevel"], root, check=True).stdout.strip()
    log = Path(os.environ["HOME"]) / ".agent-pm-kit" / "routing" / "log.jsonl"
    log.parent.mkdir(parents=True, exist_ok=True)
    ledger = private / ".ledger.jsonl"
    ME, OTHER = "sess-me", "sess-other"
    NODE = f"{PRIVATE}/plan/p.md#S1"
    c1 = {"model": "haiku", "effort": "max", "harness": "claude-code", "budget": "aaa"}
    optin = {"t": "optin", "ts": "2026-01-01T00:00:00.000Z", "session": None}
    rdisp = lambda t, task, rid, s=ME: {"v": 1, "type": "dispatch", "t": t, "task": task, "kind": "bounded", "x": {"files": None, "root_cause": None}, "chain": [c1], "candidate": c1, "rank": None, "score": None, "best": None, "tie": None, "session": s, "src": "hook", "id": rid, "project": here}  # noqa: E731
    ldisp = lambda rid, ts, task, s=ME: {"t": "dispatch", "id": rid, "ts": ts, "role": "implementer", "nodes": [NODE], "session": s, **({"task": task} if task is not None else {})}  # noqa: E731
    rep = lambda rid, status="completed": {"t": "report", "id": rid, "status": status}  # noqa: E731
    ended_r = [rdisp(1.0, "cap-task", "d1")]
    ended_l = [ldisp("d1", "2026-12-10T01:00:00.000Z", "cap-task"), rep("d1")]

    def run_clean(route_rows: list[dict], ledger_rows: list[dict]) -> subprocess.CompletedProcess:
        log.write_text("".join(json.dumps(r) + "\n" for r in route_rows), encoding="utf-8")
        ledger.write_text("".join(json.dumps(r) + "\n" for r in [optin, *ledger_rows]), encoding="utf-8")
        return tool("docs_state.py", "show", "--clean", "--session", ME, cwd=root)

    p = run_clean(ended_r, [*ended_l, ldisp("d2", "2026-12-10T02:00:00.000Z", "cap-task")])
    check("clean_continuation_pass: later running continuation of same task clears ended routing attempt and commit-less implementer hand-back",
          p.returncode == 0 and p.stdout.strip() == "clean (manager messages not checked: pass --messages KEY...)", p.stdout + p.stderr)

    p = run_clean(ended_r, [*ended_l, ldisp("d2", "2026-12-10T02:00:00.000Z", "cap-task", s=OTHER)])
    check("clean_continuation_pass_other_session: later running continuation from another session of this project also clears both checks",
          p.returncode == 0 and p.stdout.strip() == "clean (manager messages not checked: pass --messages KEY...)", p.stdout + p.stderr)

    p = run_clean(ended_r, ended_l)
    check("clean_continuation_block_none: no continuation blocks on both open routing attempt and commit-less implementer hand-back",
          p.returncode == 1 and "open routing attempts: 1 (route.py audit)" in p.stdout and "implementer hand-back d1 has no commit row" in p.stdout, p.stdout + p.stderr)

    p = run_clean(ended_r, [*ended_l, ldisp("d2", "2026-12-10T02:00:00.000Z", "cap-task"), rep("d2", "cancelled")])
    check("clean_continuation_block_ended: continuation that has ended too blocks on both checks",
          p.returncode == 1 and "open routing attempts: 1 (route.py audit)" in p.stdout and "implementer hand-back d1 has no commit row" in p.stdout, p.stdout + p.stderr)

    p = run_clean(ended_r, [*ended_l, ldisp("d2", "2026-12-10T02:00:00.000Z", "other-task")])
    check("clean_continuation_block_other_task: running worker of another task blocks on both checks",
          p.returncode == 1 and "open routing attempts: 1 (route.py audit)" in p.stdout and "implementer hand-back d1 has no commit row" in p.stdout, p.stdout + p.stderr)

    p = run_clean(ended_r, [ldisp("d0", "2026-12-10T00:30:00.000Z", "cap-task"), *ended_l])
    check("clean_continuation_block_earlier: running dispatch started before the ended one blocks on both checks",
          p.returncode == 1 and "open routing attempts: 1 (route.py audit)" in p.stdout and "implementer hand-back d1 has no commit row" in p.stdout, p.stdout + p.stderr)

    p = run_clean(ended_r, [*ended_l, ldisp("d2", "2026-12-10T01:00:00.000Z", "cap-task")])
    check("clean_continuation_block_same_time: running dispatch with same start timestamp as the ended one blocks on both checks",
          p.returncode == 1 and "open routing attempts: 1 (route.py audit)" in p.stdout and "implementer hand-back d1 has no commit row" in p.stdout, p.stdout + p.stderr)

    p = run_clean(ended_r, [*ended_l, ldisp("d2", "2026-12-10T02:00:00.000Z", None)])
    check("clean_continuation_block_running_missing_task: running dispatch with missing task name blocks on both checks",
          p.returncode == 1 and "open routing attempts: 1 (route.py audit)" in p.stdout and "implementer hand-back d1 has no commit row" in p.stdout, p.stdout + p.stderr)

    p = run_clean([], [ldisp("d1", "2026-12-10T01:00:00.000Z", None), rep("d1"), ldisp("d2", "2026-12-10T02:00:00.000Z", None), ldisp("d3", "2026-12-10T02:00:00.000Z", "cap-task")])
    check("clean_continuation_block_ended_handback_missing_task: ended hand-back with missing task name blocks even with later running dispatches",
          p.returncode == 1 and "implementer hand-back d1 has no commit row" in p.stdout, p.stdout + p.stderr)

    empty_g, empty_gs = ds.Graph(), {"in_progress": []}
    direct_rows = [optin, ldisp("d1", "2026-12-10T01:00:00.000Z", None), rep("d1"), ldisp("d2", "2026-12-10T02:00:00.000Z", None), ldisp("d3", "2026-12-10T02:00:00.000Z", "cap-task")]
    direct_reasons = ds.clean_reasons(empty_g, empty_gs, direct_rows, [], [{"task": None, "dispatch": {"id": "d1", "session": ME}}], ME)
    check("clean_continuation_block_attempt_missing_task: routing attempt with missing task name blocks even with later running dispatches",
          "open routing attempts: 1 (route.py audit)" in direct_reasons, str(direct_reasons))


def routing_landing_leg(tmp: Path) -> None:
    """A landing closes the sole handed-back, non-running implementer attempt on its item as done; a running sibling is skipped silently; two handed-back siblings stay open with `!` instructions; a review hand-back closes nothing; a second rec writes nothing."""
    print("\nrouting: a landing closes its item's attempts as done")
    root = tmp / "landing-proj"
    topic = root / "docs" / PRIVATE / "plan" / "topic"
    topic.mkdir(parents=True)
    (root / "pyproject.toml").write_text('[project]\nname = "demo"\n', encoding="utf-8")
    for cmd in (["git", "init", "-q", "-b", "main", "."], ["git", "config", "user.email", "t@example.com"], ["git", "config", "user.name", "t"]):
        run(cmd, root, check=True)

    def commit(name: str) -> str:
        (root / name).write_text(name, encoding="utf-8")
        run(["git", "add", name], root, check=True)
        run(["git", "commit", "-qm", name], root, check=True)
        return run(["git", "rev-parse", "HEAD"], root, check=True).stdout.strip()

    main_sha = commit("base")
    main_sha2 = commit("second")
    run(["git", "checkout", "-qb", "feat"], root, check=True)
    feat_sha = commit("feat")
    run(["git", "checkout", "-q", "main"], root, check=True)
    P = "plan/topic/p.md"
    (topic / "p.md").write_text("# Plan\n\n## S1 First\ntext one\n\n## S2 Second\ntext two\n", encoding="utf-8")
    (root / "docs" / PRIVATE / ".project-docs").write_text("", encoding="utf-8")  # the opt-in marker: rec refuses without it
    ledger = root / "docs" / PRIVATE / ".ledger.jsonl"
    ledger.write_text("".join(json.dumps(r) + "\n" for r in [
        {"t": "dispatch", "id": "d-a", "task": "land-a", "role": "implementer", "nodes": [f"{P}#S1"]},
        {"t": "report", "id": "d-a", "status": "completed"},
        {"t": "dispatch", "id": "d-run", "task": "land-run", "role": "implementer", "nodes": [f"{P}#S1"]},  # still running on S1
        {"t": "dispatch", "id": "d-b", "task": "land-b", "role": "implementer", "nodes": [f"{P}#S2"]},
        {"t": "report", "id": "d-b", "status": "completed"},
        {"t": "dispatch", "id": "d-c", "task": "land-c", "role": "implementer", "nodes": [f"{P}#S2"]},
        {"t": "report", "id": "d-c", "status": "completed"}]), encoding="utf-8")
    here = run(["git", "rev-parse", "--path-format=absolute", "--show-toplevel"], root, check=True).stdout.strip()  # the project key, as routing_audit_leg
    log = Path(os.environ["HOME"]) / ".agent-pm-kit" / "routing" / "log.jsonl"
    log.parent.mkdir(parents=True, exist_ok=True)
    cand = {"model": "haiku", "effort": "max", "harness": "claude-code", "budget": "aaa"}
    dispatch = lambda t, task: {"v": 1, "type": "dispatch", "t": t, "task": task, "kind": "bounded", "chain": [cand], "candidate": cand, "rank": None, "score": None, "best": None, "tie": None, "session": None, "src": "hook", "project": here}  # noqa: E731
    log.write_text("".join(json.dumps(r) + "\n" for r in [dispatch(1.0, "land-a"), dispatch(2.0, "land-run"), dispatch(3.0, "land-b"), dispatch(4.0, "land-c")]), encoding="utf-8")

    def rec(payload: object) -> subprocess.CompletedProcess:
        return bounded(["uv", "run", str(TOOLS / "docs_state.py"), "rec"], root, json.dumps(payload))

    def routing() -> list[str]:
        p = tool("docs_state.py", "show", cwd=root)
        return [line for line in (p.stdout + p.stderr).splitlines() if line.startswith("routing")]

    def done_rows() -> list[tuple]:
        rows = [json.loads(ln) for ln in log.read_text(encoding="utf-8").splitlines()]
        return [(r["task"], r["outcome"], r.get("project")) for r in rows if r["type"] == "outcome"]

    p = rec({"commits": {f"{P}#S1": feat_sha[:7]}})  # a review hand-back: judged review, closes nothing
    check("rec of a review hand-back closes no attempt", p.returncode == 0 and not [ln for ln in p.stdout.splitlines() if "routing" in ln] and done_rows() == [], p.stdout + p.stderr)
    p = rec({"commits": {f"{P}#S1": main_sha[:7]}})  # landed on main: land-a closes, running sibling land-run is skipped silently
    closes = [ln for ln in p.stdout.splitlines() if ln.startswith("x ")]
    warns = [ln for ln in p.stdout.splitlines() if ln.startswith("! ") and "routing:" in ln]
    check("rec of the landed commit closes only the handed-back attempt and skips the running sibling silently", p.returncode == 0 and len(closes) == 1 and closes[0].startswith("x land-a routing closed: done ") and not warns and done_rows() == [("land-a", "done", here)], p.stdout + p.stderr)
    got = routing()
    check("running sibling and other item's attempts stay open", got == ["routing 3 open attempt(s), this project; oldest: land-run, land-b, land-c (route.py audit)"], str(got))
    p = rec({"commits": {f"{P}#S1": main_sha[:7]}})  # again: nothing open for land-a, land-run still skipped
    check("a second rec of the landed commit writes no outcome row", p.returncode == 0 and not [ln for ln in p.stdout.splitlines() if ln.startswith("x ")] and done_rows() == [("land-a", "done", here)], p.stdout + p.stderr)
    p = rec({"commits": {f"{P}#S2": main_sha2[:7]}})  # two handed-back tasks on S2: close neither, emit `!` instructions for both
    closes2 = [ln for ln in p.stdout.splitlines() if ln.startswith("x ")]
    warns2 = [ln for ln in p.stdout.splitlines() if ln.startswith("! ") and "routing:" in ln]
    check("two handed-back tasks on one item close neither and emit record instructions",
          p.returncode == 0 and not closes2 and done_rows() == [("land-a", "done", here)]
          and warns2 == ["! land-b routing: several open tasks: record done or fail --cause", "! land-c routing: several open tasks: record done or fail --cause"], p.stdout + p.stderr)


def docs_resolve_leg(tmp: Path) -> None:
    """`rec` `resolve` clears one dispatch's `show` line: a unique id suffix is accepted, an ambiguous one is refused with its candidates and nothing is written,
    a second resolve writes nothing; `close` takes a unique suffix too."""
    print("\ndocs_resolve: resolve clears a dispatch line; suffix keys")
    root = tmp / "resolve-proj"
    root.mkdir(parents=True)
    new_project(root)
    (root / "docs" / PRIVATE).mkdir(parents=True)
    (root / "docs" / PRIVATE / ".project-docs").write_text("", encoding="utf-8")  # the opt-in marker: full project, no init
    ledger = root / "docs" / PRIVATE / ".ledger.jsonl"
    rows = [
        {"t": "optin", "ts": "2026-01-01T00:00:00.000Z", "session": None},
        {"t": "dispatch", "id": "dx-one", "role": "researcher", "nodes": ["plan/missing.md#Q9", "docs/none.md"], "task": "one"},
        {"t": "dispatch", "id": "dx-two", "role": "implementer", "nodes": ["plan/missing.md#Q8"], "task": "two"},
        {"t": "dispatch", "id": "ab-cd", "role": "researcher", "task": "three"},
        {"t": "dispatch", "id": "xb-cd", "role": "researcher", "task": "four"},
        {"t": "dispatch", "id": "run-go", "role": "researcher", "nodes": ["plan/missing.md#Q7"], "task": "five"},
    ]
    ledger.write_text("".join(json.dumps(r) + "\n" for r in rows), encoding="utf-8")

    def rec(payload: dict) -> subprocess.CompletedProcess:
        return bounded(["uv", "run", str(TOOLS / "docs_state.py"), "rec"], root, json.dumps(payload))

    def bangs() -> list[str]:
        return [ln for ln in tool("docs_state.py", "show", cwd=root).stdout.splitlines() if ln.startswith("! ") and " dispatch " in ln]  # other `!` lines (no default branch in this repo) are not this leg's

    def resolves() -> list[str]:
        return [r["id"] for r in (json.loads(x) for x in ledger.read_text(encoding="utf-8").splitlines() if x.strip()) if r.get("t") == "resolve"]

    names = ("dx-one", "dx-two", "ab-cd", "xb-cd", "run-go")
    check("five dispatches with problems -> one `!` line each", len(bangs()) == 5 and all(any(f"dispatch {d} " in ln for ln in bangs()) for d in names), "\n".join(bangs()))
    p = rec({"resolve": {"one": "checked by hand"}})
    check("resolve by unique suffix -> `+ dx-one resolved: ...`, exit 0", p.returncode == 0 and "+ dx-one resolved: checked by hand" in p.stdout.splitlines(), p.stdout + p.stderr)
    check("the resolved dispatch's line is gone from show, the others stay", len(bangs()) == 4 and not any("dispatch dx-one " in ln for ln in bangs()), "\n".join(bangs()))
    p = rec({"resolve": {"dx-one": "again"}})
    check("second resolve -> `= dx-one resolved`, no second row", p.returncode == 0 and "= dx-one resolved" in p.stdout.splitlines() and resolves() == ["dx-one"], p.stdout + p.stderr)
    before = ledger.read_bytes()
    p = rec({"resolve": {"cd": "dup"}})
    check("ambiguous suffix -> exit 2 naming both ids, nothing written", p.returncode == 2 and "ab-cd" in p.stdout + p.stderr and "xb-cd" in p.stdout + p.stderr and ledger.read_bytes() == before, p.stdout + p.stderr)
    p = rec({"close": {"go": "lost worker"}})
    check("close by unique suffix -> `x run-go closed: lost worker`, exit 0", p.returncode == 0 and "x run-go closed: lost worker" in p.stdout.splitlines(), p.stdout + p.stderr)
    with ledger.open("a", encoding="utf-8") as f:
        f.write("".join(json.dumps(r) + "\n" for r in [
            {"t": "req", "id": "req:900", "ts": "2026-01-02T00:00:00.000Z", "msg": "m9test01.00000001", "text": "resolution reason"},
            {"t": "dispatch", "id": "post-optin", "ts": "2026-01-02T00:00:00.000Z", "role": "researcher", "nodes": ["req:900"]}]))
    before = ledger.read_bytes()
    p = rec({"resolve": {"post-optin": "checked by hand"}})
    check("post-opt-in resolve without manager request -> refused, ledger unchanged", p.returncode == 2 and "manager, req:<n>" in p.stderr and ledger.read_bytes() == before, p.stdout + p.stderr)
    p = rec({"resolve": {"post-optin": "manager, req:900: accepted"}})
    check("post-opt-in resolve naming a manager request -> recorded", p.returncode == 0 and "+ post-optin resolved" in p.stdout, p.stdout + p.stderr)


def own_docs_leg(tmp: Path) -> None:
    """L12: an `.external-roots` line inside docs/ declares the project's own docs read-only: drift neither walks nor judges them, they stay citable
    (relative link and root-relative name), the move and frontmatter tools refuse them; a line inside docs/.agent is a finding."""
    print("\nown docs: declared read-only via .external-roots")
    root = tmp / "own-proj"
    plan = root / "docs" / PRIVATE / "plan" / "t"
    site = root / "docs" / "site"
    plan.mkdir(parents=True)
    site.mkdir(parents=True)
    new_project(root)
    # Human-written: a private kind in public docs/ (visibility), a dangling link, a repeated id, no README (uncovered), nothing cites other.md (orphan).
    (site / "guide.md").write_text("---\nkind: plan\n---\n\n# Guide\n\n[gone](nowhere.md)\n\n## S1 one\n\n## S1 again\n", encoding="utf-8")
    (site / "other.md").write_text("# Other\n", encoding="utf-8")
    (plan / "README.md").write_text("---\nkind: plan\none_line: set\n---\n\n# t\n\n[a](a.md)\n", encoding="utf-8")
    (plan / "a.md").write_text("---\nkind: plan\none_line: cites the own docs\n---\n\n# A\n\nSee [guide](../../../site/guide.md) and `other.md`.\n", encoding="utf-8")
    only = [a for c in ("dangling", "orphan", "uncovered", "visibility", "duplicate-id", "kind", "graph") for a in ("--only", c)]

    def drift() -> str:
        p = tool("docs_drift.py", *only, cwd=root)
        return p.stdout + p.stderr

    bare = drift()
    check("undeclared, the human docs are judged like ours (control)",
          "site/guide.md: links to `nowhere.md`" in bare and "site/guide.md: kind `plan` outside" in bare and "site/guide.md: section id `S1`" in bare
          and "site/other.md" in bare, bare)
    (root / "docs" / PRIVATE / ".external-roots").write_text("# the project's own docs site\ndocs/site\n", encoding="utf-8")
    declared = drift()
    check("declared: no finding about the own docs, the checks still ran", "=== dangling:" in declared and "site/" not in declared, declared)
    check("declared: a relative link and a root-relative name into them still resolve",
          "links to `../../../site/guide.md`" not in declared and "`other.md`" not in declared, declared)
    (root / "docs" / PRIVATE / ".external-roots").write_text("docs/site\ndocs/.agent/plan\n", encoding="utf-8")
    inside = drift()
    check("a root at or inside docs/.agent is a finding, not an own-docs root", "external root `docs/.agent/plan` is inside docs/.agent" in inside, inside)
    p = tool("docs_move.py", f"{PRIVATE}/plan/t/a.md", "site/a.md", cwd=root)
    check("docs_move refuses a move into the own docs", p.returncode != 0 and "read-only" in p.stdout + p.stderr and (plan / "a.md").is_file(), p.stdout + p.stderr)
    data = tmp / "own-front.json"
    data.write_text(json.dumps({"site/guide.md": {"one_line": "x"}}), encoding="utf-8")
    p = tool("docs_frontmatter.py", str(data), "--write", cwd=root)
    check("docs_frontmatter refuses an own doc and leaves it as written",
          p.returncode != 0 and "read-only" in p.stdout and (site / "guide.md").read_text(encoding="utf-8").startswith("---\nkind: plan\n---"), p.stdout + p.stderr)


def generated_stale_leg(tmp: Path) -> None:
    """Drift `generated-stale`: one stale + one fresh index block, one stale + one fresh data block, one refused data block, archive exempt."""
    print("\ndocs_drift: generated-stale")
    root = tmp / "gen-proj"
    docs = root / "docs"
    plan = docs / ".agent" / "plan" / "p"
    (plan / "evidence").mkdir(parents=True)
    (docs / ".agent" / "archive" / "plan").mkdir(parents=True)
    (docs / "reference" / "a").mkdir(parents=True)
    (root / "pyproject.toml").write_text('[project]\nname = "gen"\n', encoding="utf-8")
    marker = "<!-- index:begin -->\n<!-- index:end -->\n"
    (docs / "reference" / "a" / "README.md").write_text("---\nkind: reference\none_line: A\n---\n\n" + marker, encoding="utf-8")
    (docs / "reference" / "a" / "n.md").write_text("---\none_line: N\n---\n\n# N\n", encoding="utf-8")
    (docs / "reference" / "README.md").write_text("# Ref\n\n" + marker, encoding="utf-8")
    (plan / "evidence" / "runs.csv").write_text("# uv run bench.py\narm,ms\na,1\n", encoding="utf-8")
    block = "<!-- data:begin evidence/runs.csv -->\n{}\n<!-- data:end -->\n"
    (plan / "stale.md").write_text("# S\n\n" + block.format("| old |"), encoding="utf-8")
    (plan / "fresh.md").write_text("# F\n\n" + block.format("| arm | ms |\n| --- | --- |\n| a | 1 |"), encoding="utf-8")
    (plan / "refused.md").write_text("# R\n\n<!-- data:begin evidence/none.csv -->\n| keep |\n<!-- data:end -->\n", encoding="utf-8")
    (docs / ".agent" / "archive" / "plan" / "old.md").write_text("# O\n\n<!-- data:begin x.csv -->\n| keep |\n<!-- data:end -->\n", encoding="utf-8")
    tool("docs_readme.py", "--write", "reference", cwd=root)  # fresh index; reference/a stays stale
    drift = lambda: tool("docs_drift.py", "--only", "generated-stale", cwd=root).stdout  # noqa: E731
    out = drift()
    check("generated-stale: stale index block found", "reference/a/README.md: index block stale" in out, out)
    check("generated-stale: fresh index block not reported", "reference/README.md:" not in out, out)
    check("generated-stale: stale data block found", ".agent/plan/p/stale.md: data block stale" in out, out)
    check("generated-stale: fresh data block not reported", "fresh.md" not in out, out)
    check("generated-stale: refused data block is its own finding", ".agent/plan/p/refused.md:3:" in out and "data block refused" in out, out)
    check("generated-stale: archive exempt, exactly three findings", "=== generated-stale: 3 ===" in out and "archive" not in out, out)
    tool("docs_readme.py", "--write", cwd=root)
    tool("docs_data.py", "--write", ".agent/plan/p/stale.md", cwd=root)
    out = drift()
    check("generated-stale: --write clears the stale findings, the refusal stays", "=== generated-stale: 1 ===" in out and "refused.md" in out, out)


# Literals of the gate block: the selftest states what the hook must hold; it does not import the text it tests.
BEGIN_LINE = "# >>> project-docs pre-commit >>>"
END_LINE = "# <<< project-docs pre-commit <<<"
LAUNCH_LINE = 'node "$HOME/.agent-pm-kit/launch.mjs" pre-commit "$@" || exit $?'
# The whole-file shim of 0.1.17 and older, byte for byte: the fixture the migration converts.
LEGACY_SHIM = r"""#!/bin/sh
# project-docs:pre-commit-shim -- installed by `git_hooks.py --init`; do not edit. `git commit --no-verify` skips the gate for one commit.
c="$(dirname "$0")/pre-commit.project-docs-chained"; if [ -f "$c" ]; then "$c" "$@" || exit $?; fi
[ -f "$HOME/.agent-pm-kit/launch.mjs" ] || { echo 'project-docs gate: $HOME/.agent-pm-kit/launch.mjs missing; enable agent-pm-kit in a Claude session, or delete .git/hooks/pre-commit' >&2; exit 1; }
exec node "$HOME/.agent-pm-kit/launch.mjs" pre-commit "$@"
"""
CHAINED_NAME = "pre-commit.project-docs-chained"
MIGRATION = "0.1.18_precommit_block"
MIGRATE = TOOLS.parents[2] / "tools" / "migrate.py"


def migrate(root: Path, *args: str) -> tuple[int, object]:
    """tools/migrate.py <args> --project root -> (exit code, parsed stdout)."""
    p = run([sys.executable, str(MIGRATE), *args, "--project", str(root)], root)
    return p.returncode, json.loads(p.stdout)


def git_repo(root: Path) -> Path:
    """A fresh repository with an identity; returns its root."""
    root.mkdir()
    for args in (["init", "-q", "."], ["config", "user.email", "t@example.com"], ["config", "user.name", "t"]):
        run(["git", *args], root, check=True)
    return root


def req_citation_migration_leg(tmp: Path) -> None:
    """0.1.22_req_citations through migrate.py: a bare-cited open request gets one migrated `close` row, an uncited one stays open, a `(req:n)` record needs no row, a rerun writes nothing."""
    REQ_MIG = "0.1.22_req_citations"
    print("\nmigration 0.1.22_req_citations")
    repo = git_repo(tmp / "req-citations")
    agent = repo / "docs" / ".agent"
    agent.mkdir(parents=True)
    (agent / ".project-docs").write_text("", encoding="utf-8")
    ledger = agent / ".ledger.jsonl"
    stamp = "2026-01-02T00:00:00.000Z"
    rows = [{"t": "optin", "ts": "2026-01-01T00:00:00.000Z", "session": None}] + [
        {"t": "req", "id": f"req:{n}", "ts": stamp, "session": None, "msg": None, "text": text}
        for n, text in ((1, "bare cited"), (2, "uncited"), (3, "recorded"))]
    ledger.write_text("".join(json.dumps(r) + "\n" for r in rows), encoding="utf-8")
    (repo / "docs" / "notes").mkdir()
    (repo / "docs" / "notes" / "a.md").write_text("# A\n\nThe rule is in req:1 only.\n\n- 2026-01-03 [user] keep it (req:3)\n", encoding="utf-8")

    def close_rows() -> list[dict]:
        return [r for r in (json.loads(x) for x in ledger.read_text(encoding="utf-8").splitlines()) if r.get("t") == "close"]

    rc, plans = migrate(repo, "plan", REQ_MIG)
    lines = plans[0]["lines"] if rc == 0 else []
    check("plan names the one bare-cited open request and writes nothing",
          rc == 0 and plans[0]["pending"] and len(lines) == 1 and "close req:1" in lines[0] and "notes/a.md" in lines[0] and close_rows() == [], str(plans))
    check("the migration is listed while pending", REQ_MIG in [m["id"] for m in migrate(repo, "list")[1]])
    rc, out = migrate(repo, "apply", REQ_MIG)
    check("apply succeeds", rc == 0 and out == {"applied": [REQ_MIG]}, str(out))
    got = close_rows()
    check("one migrated close row for req:1, naming the citing doc; no row for the uncited or the recorded request",
          [(r["node"], r["reason"], r["session"]) for r in got] == [("req:1", "migrated: cited as req:1 in notes/a.md", None)], str(got))
    graph = json.loads(tool("docs_graph.py", "json", cwd=repo).stdout)
    state = {n["id"]: n.get("state") for n in graph["nodes"] if n.get("type") == "request"}
    check("graph: req:1 closed by 0.1.22, the uncited req:2 open, the parenthesized req:3 stays open until 0.1.33 runs", state == {"req:1": "closed", "req:2": "open", "req:3": "open"}, str(state))
    before = ledger.read_bytes()
    rc, out = migrate(repo, "apply", REQ_MIG)
    check("a second apply writes nothing and nothing is pending", rc == 0 and ledger.read_bytes() == before and migrate(repo, "plan", REQ_MIG)[1][0]["lines"] == [], str(out))


def migration_leg(tmp: Path) -> None:
    """tools/migrate.py on the real registry: the old shim and the chained layout convert; a refused one is left as it was."""
    print("\nmigration 0.1.18_precommit_block")
    foreign = "#!/bin/sh\necho ran > foreign.log\nexit ${FOREIGN_RC:-0}\n"

    repo = git_repo(tmp / "mig-shim")
    (repo / "docs" / ".agent").mkdir(parents=True)
    (repo / "docs" / ".agent" / ".project-docs").write_text("", encoding="utf-8")  # layout on: corpus migrations are offered only then
    (repo / "docs" / ".agent" / ".ledger.jsonl").write_text(json.dumps({"t": "optin", "ts": "2026-01-01T00:00:00.000Z", "session": None}) + "\n", encoding="utf-8")  # opted in past 0.1.22: its optin row exists, so only this migration is owed
    (repo / ".gitignore").write_text("/docs/.agent/\n", encoding="utf-8")  # private corpus ignored: the gate's visibility check refuses otherwise
    hook = repo / ".git" / "hooks" / "pre-commit"
    hook.write_text(LEGACY_SHIM, encoding="utf-8", newline="\n")
    check("the old shim is pending", MIGRATION in [m["id"] for m in migrate(repo, "list")[1]])
    rc, plans = migrate(repo, "plan", MIGRATION)
    check("plan describes the change and writes nothing",
          rc == 0 and plans[0]["pending"] and bool(plans[0]["lines"]) and hook.read_text(encoding="utf-8") == LEGACY_SHIM, str(plans))
    rc, out = migrate(repo, "apply", MIGRATION)
    check("apply converts the shim", rc == 0 and out == {"applied": [MIGRATION]}, str(out))
    text = hook.read_text(encoding="utf-8")
    check("the shim is gone and the file is shell + block",
          text.startswith(f"#!/bin/sh\n{BEGIN_LINE}\n") and "pre-commit-shim" not in text and "exec" not in text, text)
    check("it is not pending afterwards", MIGRATION not in [m["id"] for m in migrate(repo, "list")[1]])
    (repo / "a.txt").write_text("x\n", encoding="utf-8")
    run(["git", "add", "a.txt"], repo, check=True)
    _p = run(["git", "commit", "-q", "-m", "clean"], repo); check("the converted gate lets a clean commit land", _p.returncode == 0, _p.stdout + _p.stderr)

    repo = git_repo(tmp / "mig-chained")
    (repo / "docs" / ".agent").mkdir(parents=True)
    (repo / "docs" / ".agent" / ".project-docs").write_text("", encoding="utf-8")  # layout on: corpus migrations are offered only then
    (repo / ".gitignore").write_text("/docs/.agent/\n", encoding="utf-8")  # private corpus ignored: the gate's visibility check refuses otherwise
    hook = repo / ".git" / "hooks" / "pre-commit"
    chained = hook.with_name(CHAINED_NAME)
    hook.write_text(LEGACY_SHIM, encoding="utf-8", newline="\n")
    chained.write_text(foreign, encoding="utf-8", newline="\n")
    rc, out = migrate(repo, "apply", MIGRATION)
    check("apply folds the chained hook into the file", rc == 0 and out == {"applied": [MIGRATION]}, str(out))
    text = hook.read_text(encoding="utf-8")
    check("the chained file is gone and its body sits above the block",
          not chained.exists() and text.index("echo ran") < text.index(BEGIN_LINE), text)
    (repo / "a.txt").write_text("x\n", encoding="utf-8")
    run(["git", "add", "a.txt"], repo, check=True)
    os.environ["FOREIGN_RC"] = "3"
    try:
        failed = run(["git", "commit", "-q", "-m", "folded fails"], repo)
    finally:
        del os.environ["FOREIGN_RC"]
    check("the folded hook still blocks a commit when it fails", failed.returncode != 0)
    _p = run(["git", "commit", "-q", "-m", "folded passes"], repo); check("and lets it through when it passes", _p.returncode == 0, _p.stdout + _p.stderr)
    check("--uninstall returns the folded hook byte for byte",
          tool("git_hooks.py", "--uninstall", cwd=repo).returncode == 0 and hook.read_text(encoding="utf-8") == foreign)

    repo = git_repo(tmp / "mig-python")
    (repo / "docs" / ".agent").mkdir(parents=True)
    (repo / "docs" / ".agent" / ".project-docs").write_text("", encoding="utf-8")  # layout on: corpus migrations are offered only then
    (repo / ".gitignore").write_text("/docs/.agent/\n", encoding="utf-8")  # private corpus ignored: the gate's visibility check refuses otherwise
    hook = repo / ".git" / "hooks" / "pre-commit"
    chained = hook.with_name(CHAINED_NAME)
    hook.write_text(LEGACY_SHIM, encoding="utf-8", newline="\n")
    chained.write_text("#!/usr/bin/env python3\nprint('not shell')\n", encoding="utf-8", newline="\n")
    before = (hook.read_bytes(), chained.read_bytes())
    rc, out = migrate(repo, "apply", MIGRATION)
    check("a chained non-shell hook refuses the migration: exit 1, cause named",
          rc == 1 and out.get("failed") == MIGRATION and "not a shell script" in out.get("error", ""), str(out))
    check("both files are left as they were", (hook.read_bytes(), chained.read_bytes()) == before)
    check("it stays pending", MIGRATION in [m["id"] for m in migrate(repo, "list")[1]])


def ignore_leg(tmp: Path) -> None:
    """--init's ignore line: /docs/.agent/ appended to info/exclude unless git already ignores the corpus; .gitignore never written; a second --init changes nothing."""
    print("\nignore (info/exclude)")
    block = b"# Private project-docs corpus (agent-facing): never shipped.\n/docs/.agent/\n"
    cases = [  # (name, seed .gitignore bytes or None, line appended?)
        ("fresh repo", None, True),
        ("docs/ already ignores the corpus", b"docs/\n", False),
        ("only the old hidden-note line", b"docs/.agent/hidden-note/\n", True),
    ]
    for i, (name, seed, appended) in enumerate(cases):
        repo = git_repo(tmp / f"ignore-{i}")
        exclude = repo / ".git" / "info" / "exclude"
        before = exclude.read_bytes() if exclude.is_file() else b""
        if seed is not None:
            (repo / ".gitignore").write_bytes(seed)
        tool("git_hooks.py", "--init", cwd=repo)
        after = exclude.read_bytes() if exclude.is_file() else b""
        lead = b"" if not before or before.endswith(b"\n") else b"\n"
        check(f"{name}: --init {'appends one /docs/.agent/ line to info/exclude' if appended else 'writes nothing'}",
              after == (before + lead + block if appended else before), repr(after))
        check(f"{name}: .gitignore untouched", (repo / ".gitignore").read_bytes() == seed if seed is not None else not (repo / ".gitignore").exists())
        check(f"{name}: git ignores docs/.agent/", run(["git", "check-ignore", "-q", "docs/.agent/x"], repo).returncode == 0)
        tool("git_hooks.py", "--init", cwd=repo)
        check(f"{name}: a second --init changes nothing", (exclude.read_bytes() if exclude.is_file() else b"") == after)
    # A worktree shares the common dir: its line lands in the main checkout's info/exclude and covers both.
    main = git_repo(tmp / "ignore-wt")
    (main / "f").write_text("x\n", encoding="utf-8")
    run(["git", "add", "f"], main, check=True)
    run(["git", "commit", "-q", "-m", "c"], main, check=True)
    wt = tmp / "ignore-wt-2"
    run(["git", "worktree", "add", "-q", str(wt)], main, check=True)
    tool("git_hooks.py", "--init", cwd=wt)
    check("worktree: --init writes the common info/exclude, both checkouts ignore docs/.agent/",
          b"/docs/.agent/" in (main / ".git" / "info" / "exclude").read_bytes()
          and all(run(["git", "check-ignore", "-q", "docs/.agent/x"], r).returncode == 0 for r in (main, wt)))


def init_leg(tmp: Path) -> None:
    """`docs_state.py init`: an empty git project -> a checked private corpus (drift runs, `rec` accepted, docs-snap commits); --gate installs the gate, without it none;
    refusals write nothing; a failure after the first write restores the project."""
    print("\ninit: empty project -> private corpus")
    ident = {"GIT_AUTHOR_NAME": "t", "GIT_AUTHOR_EMAIL": "t@example.com", "GIT_COMMITTER_NAME": "t", "GIT_COMMITTER_EMAIL": "t@example.com"}

    def init(repo: Path, *extra: str) -> subprocess.CompletedProcess:
        return tool("docs_state.py", "init", *extra, cwd=repo)

    def files(repo: Path) -> list[str]:
        return sorted(p.relative_to(repo).as_posix() for p in repo.rglob("*") if ".git" not in p.relative_to(repo).parts)

    saved = {k: os.environ.get(k) for k in ident}
    os.environ.update(ident)
    try:
        # Failure after the marker and exclude line are written: docs/.agent/.git is a file git cannot read, so the corpus repo step fails.
        repo = git_repo(tmp / "init-fail")
        (repo / ".gitignore").write_bytes(b"build/\r\n")
        (repo / "docs" / PRIVATE).mkdir(parents=True)
        (repo / "docs" / PRIVATE / ".git").write_text("not a gitdir\n", encoding="utf-8")
        excl = (repo / ".git" / "info" / "exclude").read_bytes()
        p = init(repo)
        check("init: a failing step (the corpus repo) -> exit 2, `restored, nothing changed`",
              p.returncode == 2 and "restored, nothing changed" in p.stderr, p.stdout + p.stderr)
        check("init: after the failure marker, ledger and corpus .gitignore are gone, .gitignore and info/exclude hold their old bytes",
              files(repo) == [".gitignore", "docs", f"docs/{PRIVATE}"] and (repo / ".gitignore").read_bytes() == b"build/\r\n"
              and (repo / ".git" / "info" / "exclude").read_bytes() == excl, str(files(repo)))

        # Refusals: nothing written.
        repo = git_repo(tmp / "init-old")
        (repo / "docs" / "plan").mkdir(parents=True)
        (repo / "docs" / "plan" / "a.md").write_text("# A\n", encoding="utf-8")
        before = files(repo)
        p = init(repo)
        check("init: a pre-0.1.18 layout (docs/plan in public docs/) -> refused naming migration 0.1.18_docs_private, nothing written",
              p.returncode == 2 and "0.1.18_docs_private" in p.stderr and files(repo) == before, p.stdout + p.stderr)
        repo = git_repo(tmp / "init-pyhook")
        hook = repo / ".git" / "hooks" / "pre-commit"
        hook.write_text("#!/usr/bin/env python3\nprint('x')\n", encoding="utf-8", newline="\n")
        p = init(repo, "--gate")
        check("init --gate: a non-shell pre-commit -> refused before any write",
              p.returncode == 2 and "not a shell script" in p.stderr and not (repo / "docs").exists() and not (repo / ".gitignore").exists()
              and hook.read_text(encoding="utf-8") == "#!/usr/bin/env python3\nprint('x')\n", p.stdout + p.stderr)

        # No: the manager said yes to project-docs, no to the gate.
        repo = git_repo(tmp / "init-no")
        priv = repo / "docs" / PRIVATE
        # A key seeds its transcript record once, stamped now: the pre-init call uses its own key, or the record it seeds (before the opt-in) would be the one after init reads.
        rec = lambda key="abcd1234.0123abcd": run_in(["uv", "run", str(TOOLS / "docs_state.py"), "rec"], repo, json.dumps({"msgs": {key: None}}))  # noqa: E731
        check("before init, `rec` refuses", rec("abcd1234.0bef0001").returncode == 2)
        p = init(repo)
        check("init: exit 0", p.returncode == 0, p.stdout + p.stderr)
        ledger_rows = [json.loads(x) for x in (priv / ".ledger.jsonl").read_text(encoding="utf-8").splitlines()]
        check("init: opt-in marker and one `optin` ledger row (the instant)", (priv / ".project-docs").is_file() and [r["t"] for r in ledger_rows] == ["optin"] and ledger_rows[0]["ts"].endswith("Z"), str(ledger_rows))
        check("init: /docs/.agent/ in info/exclude, no .gitignore, git ignores the corpus",
              "/docs/.agent/" in (repo / ".git" / "info" / "exclude").read_text(encoding="utf-8") and not (repo / ".gitignore").exists()
              and run(["git", "check-ignore", "-q", "docs/.agent/x"], repo).returncode == 0)
        log = run(["git", "log", "--format=%s", "--name-only"], priv).stdout
        check("init: docs/.agent is its own repo, baseline holds marker, .gitignore",
              all(n in log for n in (".project-docs", ".gitignore")) and "docs_state.py init" in log, log)
        check("init: the product repo sees nothing", run(["git", "status", "--porcelain", "--untracked-files=all"], repo).stdout == "",
              run(["git", "status", "--porcelain"], repo).stdout)
        before_rows = (priv / ".ledger.jsonl").read_bytes()
        again = init(repo)  # run again: changes nothing it finds done
        check("init again: exit 0, the ledger unchanged", again.returncode == 0 and (priv / ".ledger.jsonl").read_bytes() == before_rows, again.stdout + again.stderr)
        check("init without --gate: no pre-commit installed", not (repo / ".git" / "hooks" / "pre-commit").exists())
        p = tool("docs_drift.py", "--only", "visibility", cwd=repo)
        check("drift runs on the new corpus: visibility 0", p.returncode == 0 and "=== visibility: 0 ===" in p.stdout, p.stdout + p.stderr)
        p = rec()
        check("after init, `rec` is accepted", p.returncode == 0, p.stdout + p.stderr)
        (priv / "report").mkdir()
        (priv / "report" / "R1.md").write_text("---\none_line: first finding\n---\n# R1\n", encoding="utf-8")
        snap = run_in(["node", str(TOOLS.parents[2] / "hooks" / "docs-snap.mjs"), "--platform", "claude"], repo, json.dumps({"cwd": str(repo), "session_id": "init-leg", "hook_event_name": "Stop"}))
        subjects = run(["git", "log", "--format=%s"], priv).stdout.splitlines()
        check("docs-snap commits the new corpus on Stop", snap.returncode == 0 and subjects[0].startswith("docs(snap): init-leg") and len(subjects) == 2,
              str(subjects) + snap.stderr)
        state = (files(repo), (repo / ".git" / "info" / "exclude").read_bytes(), len(subjects))
        p = init(repo)
        check("init again: exit 0, nothing changed", p.returncode == 0 and (files(repo), (repo / ".git" / "info" / "exclude").read_bytes(),
              len(run(["git", "log", "--format=%s"], priv).stdout.splitlines())) == state, p.stdout + p.stderr)

        # Yes to the gate.
        repo = git_repo(tmp / "init-yes")
        p = init(repo, "--gate")
        check("init --gate: exit 0, gate installed and checked ok",
              p.returncode == 0 and BEGIN_LINE in (repo / ".git" / "hooks" / "pre-commit").read_text(encoding="utf-8")
              and tool("git_hooks.py", "--check", cwd=repo).returncode == 0, p.stdout + p.stderr)

        # Dispatch-only (I6/I7): --layout off.
        repo = git_repo(tmp / "init-off")
        p = init(repo, "--layout", "off", "--gate")
        check("init --layout off --gate: refused, nothing written", p.returncode == 2 and "--gate" in p.stderr and not (repo / "docs").exists(), p.stdout + p.stderr)
        p = init(repo, "--layout", "off")
        priv = repo / "docs" / PRIVATE
        check("init --layout off: marker `layout: off`, one `optin` ledger row, docs/.agent repo, info/exclude line, no gate, product repo clean",
              p.returncode == 0 and (priv / ".project-docs").read_text(encoding="utf-8") == "layout: off\n"
              and [json.loads(x)["t"] for x in (priv / ".ledger.jsonl").read_text(encoding="utf-8").splitlines()] == ["optin"]
              and (priv / ".git").is_dir() and "/docs/.agent/" in (repo / ".git" / "info" / "exclude").read_text(encoding="utf-8")
              and not (repo / ".git" / "hooks" / "pre-commit").exists()
              and run(["git", "status", "--porcelain", "--untracked-files=all"], repo).stdout == "", p.stdout + p.stderr)
        check("init --layout off again: nothing changed", init(repo, "--layout", "off").returncode == 0
              and (priv / ".project-docs").read_text(encoding="utf-8") == "layout: off\n")
        p = init(repo)
        check("init on dispatch-only -> full: `layout: off` removed, `docs` in .external-roots",
              p.returncode == 0 and "layout" not in (priv / ".project-docs").read_text(encoding="utf-8")
              and (priv / ".external-roots").read_text(encoding="utf-8") == "docs\n"
             , p.stdout + p.stderr)
        (priv / "plan").mkdir()
        (priv / "plan" / "a.md").write_text("# A\n", encoding="utf-8")
        before = (priv / ".project-docs").read_bytes()
        p = init(repo, "--layout", "off")
        check("init --layout off on full with a live corpus: refused naming the doc, marker unchanged",
              p.returncode == 2 and "plan/a.md" in p.stderr and (priv / ".project-docs").read_bytes() == before, p.stdout + p.stderr)
        (priv / "archive").mkdir()
        (priv / "plan" / "a.md").rename(priv / "archive" / "a.md")
        p = init(repo, "--layout", "off")
        check("init --layout off on full, corpus archived: `layout: off` added",
              p.returncode == 0 and "layout: off" in (priv / ".project-docs").read_text(encoding="utf-8"), p.stdout + p.stderr)
    finally:
        for k, v in saved.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v


def run_in(args: list[str], cwd: Path, stdin: str) -> subprocess.CompletedProcess:
    """run() with stdin text instead of an empty stdin."""
    return bounded(args, cwd, stdin)


def module_mirror_leg(tmp: Path) -> None:
    """Layout v3 S1: path binding + Q2 exclusions, the six I5 drift checks, `around path#Symbol` span, `modules` preview + stubs, `.project-docs` area rewrite."""
    print("\nmodule mirror (layout v3): binding, I5 checks, preview, stubs, area rewrite")
    from _project import Module, module_exclusion, module_of_doc

    check("binding: README = dir subtree, <stem>.md = stem group, evidence/ none",
          module_of_doc(f"{PRIVATE}/reference/a/b/README.md") == Module("a/b") and module_of_doc(f"{PRIVATE}/reference/a/route.md") == Module("a", "route")
          and module_of_doc(f"{PRIVATE}/reference/README.md") == Module("") and module_of_doc(f"{PRIVATE}/reference/a/evidence/x.md") is None
          and module_of_doc(f"{PRIVATE}/plan/a.md") is None)
    m = Module("a", "route")
    check("stem group covers route.* and route_*.*, not routes.py or a sub-dir", m.covers("a/route.py") and m.covers("a/route_log.py")
          and not m.covers("a/routes.py") and not m.covers("a/b/route.py") and Module("a").covers("a/b/c.py") and not Module("a").covers("ab/c.py"))
    check("Q2 exclusions: tests, vendored, generated, setting; a git attribute overrides the name rules",
          module_exclusion("a/tests/x.py", "", {}, []) == "test" and module_exclusion("a/test_x.py", "", {}, []) == "test"
          and module_exclusion("a/x.test.mjs", "", {}, []) == "test" and module_exclusion("a/vendor/u.js", "", {}, []) == "vendored"
          and module_exclusion("a/g.go", "// Code generated by x. DO NOT EDIT.", {}, []) == "generated"
          and module_exclusion("a/strings/en.py", "", {}, ["a/strings/"]) == "setting a/strings/"
          and module_exclusion("a/vendor/u.js", "", {"linguist-vendored": "false"}, []) is None
          and module_exclusion("a/m.py", "", {"linguist-generated": "set"}, []) == "generated" and module_exclusion("a/m.py", "", {}, []) is None)

    root = tmp / "mirror-proj"
    root.mkdir()
    new_project(root)
    code = {"pkg/route.py": "def run():\n    return 1\n", "pkg/route_model.py": "X = '" + "y" * 500 + "'\n", "pkg/other.py": "Z = 1\n",
            "pkg/tests/test_route.py": "def test(): pass\n", "pkg/vendor/lib.js": "var v;\n", "pkg/gen.py": "# Code generated by g. DO NOT EDIT.\nG = 1\n",
            "pkg/strings/en.py": "T = {}\n", "old/thing.py": "def thing():\n    pass\n", "run.py": "R = 1\n", ".github/ci.yml": "on: push\n"}
    for rel, text in code.items():
        (root / rel).parent.mkdir(parents=True, exist_ok=True)
        (root / rel).write_text(text, encoding="utf-8")
    run(["git", "add", "-A"], root, check=True)
    run(["git", "commit", "-qm", "code"], root, check=True)
    run(["git", "mv", "old", "newdir"], root, check=True)
    run(["git", "commit", "-qm", "move old"], root, check=True)
    agent = root / "docs" / PRIVATE
    docs = {
        ".project-docs": "module-exclude: pkg/strings/\nowner: pm-a\n.agent/plan/topic/ pm-c  # topic area\ndocs/.agent/plan/pkg pm-b\n",
        "reference/pkg/route.md": "---\none_line: route\n---\n\n# route\n",
        "reference/pkg/other.md": "---\none_line: other\nmeasured: 2026-12-07\n---\n\n# other\n\n" + "words " * 20 + "\n",
        "reference/pkg/evidence/runs.md": "---\nkind: evidence\none_line: runs\nmeasured: 2026-12-07\n---\n\n# runs\n",
        "reference/old/README.md": "---\none_line: old\n---\n\n# old\n",
        "plan/pkg/a.md": "---\nkind: plan\none_line: a\n---\n\n# a\n\n## S1 Open item\nState: queued\n\nEdit [run](pkg/route.py#run) and [m](pkg/other.py).\n",
        "plan/pkg/landed.md": "---\nkind: plan\none_line: landed\n---\n\n# landed\n\n## S1 Landed item\n",
        "plan/pkg/empty.md": "---\nkind: plan\none_line: empty\n---\n\n# empty\n",
        "plan/topic/b.md": "---\nkind: plan\none_line: b\n---\n\n# b\n\n## S1 Dropped item\nState: dropped 2026-12-01 superseded\n",
        "plan/topic/no-state.md": "---\nkind: plan\none_line: no state\n---\n\n# no state\n\n## S1 Unknown item\n",
        "plan/pkg/c.md": "---\nkind: plan\none_line: c\n---\n\n# c\n\n## S1 CI only\nState: dropped 2026-12-01 x\n\nSee `.github/ci.yml` and `docs/x.md`.\n\n"
                         "## S2 CI and code\nState: dropped 2026-12-01 x\n\nSee `.github/ci.yml` and `pkg/other.py`.\n\n## S3 Root file\nState: dropped 2026-12-01 x\n\nSee [r](run.py).\n",
        "archive/legacy/old.md": "---\none_line: legacy\n---\n\n# legacy\n\n## S1 Old\n\nSee `pkg/route.py`.\n",
    }
    for rel, text in docs.items():
        (agent / rel).parent.mkdir(parents=True, exist_ok=True)
        (agent / rel).write_text(text, encoding="utf-8")
        seed_marks(agent.parent)
    ledger = agent / ".ledger.jsonl"
    sha = run(["git", "rev-parse", "HEAD"], root, check=True).stdout.strip()
    with ledger.open("a", encoding="utf-8") as f:
        f.write(json.dumps({"t": "commit", "node": f"{PRIVATE}/plan/pkg/landed.md#S1", "sha": sha, "session": None}) + "\n")
    archive = tool("docs_state.py", "show", "--filter", "owed", cwd=root).stdout.splitlines()
    check("owed lists archive candidates: landed, empty, dropped and itemless plans; a plan with an open item stays off; no line left in `next`",
          all(f"archive? {PRIVATE}/plan/{d}: docs_move.py --archive {PRIVATE}/plan/{d}" in archive for d in ("pkg/landed.md", "pkg/empty.md", "topic/b.md", "pkg/c.md", "topic/no-state.md"))
          and not any(f"{PRIVATE}/plan/pkg/a.md" in ln for ln in archive)
          and not any(ln.startswith("archive ") for ln in tool("docs_state.py", "show", "--filter", "next", cwd=root).stdout.splitlines()), "\n".join(archive))
    drift = tool("docs_drift.py", *[a for c in ("module-size", "module-data", "module-path", "plan-path", "plan-closed") for a in ("--only", c)], cwd=root).stdout
    r = f"{PRIVATE}/reference/pkg"
    check("module-size: doc longer than its counted code (excluded files not counted); a doc within its bound is silent",
          f"{r}/other.md: " in drift and "> 6 chars of its code `pkg/other*`" in drift and f"{r}/route.md" not in drift.split("=== module-data")[0], drift)
    check("module-data: `measured:` in a module doc; evidence/ exempt", f"{r}/other.md: `measured:` field" in drift and "runs.md" not in drift, drift)
    check("module-path: moved code -> target + docs_move pair", f"{PRIVATE}/reference/old/README.md: code `old/` moved to `newdir/`" in drift
          and f"docs_move.py {PRIVATE}/reference/old/README.md {PRIVATE}/reference/newdir/README.md" in drift, drift)
    check("plan-path: a topic dir is a finding, a code dir is not", f"{PRIVATE}/plan/topic/b.md: `topic/` is no code path" in drift
          and f"{PRIVATE}/plan/pkg/a.md: `" not in drift, drift)
    check("plan-closed: nothing open -> archive candidate (the `owed` derivation); an open item keeps the plan", f"{PRIVATE}/plan/topic/b.md: candidate" in drift
          and f"{PRIVATE}/plan/pkg/a.md: candidate" not in drift, drift)

    p = tool("docs_graph.py", "around", "pkg/route.py#run", cwd=root)
    check("around path#Symbol (cited): its line span", p.stdout.splitlines()[:1] == ["node pkg/route.py#run code L1-2"], p.stdout + p.stderr)
    p = tool("docs_graph.py", "around", "newdir/thing.py#thing", cwd=root)
    check("around path#Symbol (uncited): its line span", p.stdout.splitlines()[:1] == ["node newdir/thing.py#thing code L1-2"], p.stdout + p.stderr)

    p = tool("docs_graph.py", "modules", "--no-candidates", cwd=root)
    out = p.stdout.splitlines()
    check("modules: summary first, exclusions by class, stem groups of a flat dir, section map, items, closed plans",
          p.returncode == 0 and out[0].startswith("modules: ") and f"generated {len(code['pkg/gen.py'])}" in out[0] and "setting 7" in out[0] and "test 17" in out[0] and "vendored 7" in out[0]
          and any(ln.startswith(f"module pkg/route* {len(code['pkg/route.py']) + len(code['pkg/route_model.py'])} chars 2 file(s) doc") for ln in out) and any(ln.startswith("module pkg/ ") for ln in out)
          and f"map plan/pkg/a.md#S1 -> pkg/ mixed (pkg/other*, pkg/route*)" in out and "item plan/pkg/a.md#S1 open" in out
          and "closed plan/topic/b.md" in out, p.stdout + p.stderr)
    check("modules: a citation under no counted file (.github/, docs/) maps to no module, not the root; a root file maps to ./",
          "map plan/pkg/c.md#S1 unmapped" in out and "map plan/pkg/c.md#S2 -> pkg/other*" in out and "map plan/pkg/c.md#S3 -> run*" in out, p.stdout + p.stderr)
    check("modules: archive/legacy/ docs are no mapping units", not any("archive/" in ln for ln in out if ln.startswith("map ")), p.stdout + p.stderr)
    p = tool("docs_graph.py", "modules", "pkg", "--no-candidates", "--write-stubs", cwd=root)
    readme = agent / "reference" / "pkg" / "README.md"
    check("--write-stubs: absent docs get a stub (README: index markers, regenerated), existing docs untouched",
          readme.is_file() and "<!-- index:begin -->" in readme.read_text(encoding="utf-8") and "route.md" in readme.read_text(encoding="utf-8")
          and (agent / "reference" / "pkg" / "other.md").read_text(encoding="utf-8") == docs["reference/pkg/other.md"]
          and not (agent / "reference" / "newdir" / "README.md").exists(), p.stdout + p.stderr)

    p = tool("docs_move.py", f"{PRIVATE}/plan/topic", f"{PRIVATE}/plan/pkg/topic", "--write", cwd=root)
    check("docs_move rewrites `.project-docs` area prefixes at or under a moved path, form kept; keyed lines and other areas untouched",
          (agent / ".project-docs").read_text(encoding="utf-8") == "module-exclude: pkg/strings/\nowner: pm-a\n.agent/plan/pkg/topic/ pm-c  # topic area\ndocs/.agent/plan/pkg pm-b\n",
          p.stdout + p.stderr + (agent / ".project-docs").read_text(encoding="utf-8"))

    # req:107: stem size floor + markdown files have no stem
    from _project import CodeFile, module_stem_min
    from docs_graph import module_tree

    files = [CodeFile("d/big.py", 300, None), CodeFile("d/big_x.py", 100, None), CodeFile("d/small.py", 50, None), CodeFile("d/SKILL.md", 999, None)]
    t0, t1 = module_tree(files), module_tree(files, 400)
    check("module_tree: floor 0 = every stem group; a group under the floor folds into its README; a .md file never is a stem",
          Module("d", "small") in t0 and Module("d", "big") in t0 and Module("d", "SKILL") not in t0
          and Module("d", "small") not in t1 and t1.get(Module("d", "big")) == (400, 2) and t1[Module("d")] == (1449, 4), str(t0) + str(t1))
    check("module-stem-min: unset -> 0", module_stem_min(root / "docs") == 0)
    (root / "pkg" / "SKILL.md").write_text("# skill\n" + "s" * 1000, encoding="utf-8")
    with (agent / ".project-docs").open("a", encoding="utf-8") as fh:
        fh.write("module-stem-min: 100\n")
    p = tool("docs_graph.py", "modules", "--no-candidates", cwd=root)
    out = p.stdout.splitlines()
    check("modules: floor drops a small stem group (pkg/other*, 6 chars), keeps one over it; SKILL.md gets no stem module",
          module_stem_min(root / "docs") == 100 and not any(ln.startswith("module pkg/other*") for ln in out)
          and any(ln.startswith("module pkg/route*") for ln in out) and not any(ln.startswith("module pkg/SKILL*") for ln in out), p.stdout + p.stderr)
    drift = tool("docs_drift.py", "--only", "module-size", cwd=root).stdout
    check("module-size: a stem doc under the floor -> fold it into the README", f"{r}/other.md: stem group `pkg/other*` 6 chars < module-stem-min 100" in drift, drift)


def time_bounds_leg(tmp: Path) -> None:
    """The suite's own guards, each made to fire: a command past its bound, a leg past its bound, a leg that raises, a stale temp dir."""
    global LEG_TIMEOUT_S
    print("\ntime bounds: hung command, hung leg, leftover temp dirs")
    work = tmp / "bounds"
    work.mkdir()
    (work / "beat.py").write_text("import time\nwhile True:\n    open('beat', 'a').write('x')\n    time.sleep(0.1)\n", encoding="utf-8")
    (work / "spawn.py").write_text("import subprocess, sys\nsubprocess.run([sys.executable, 'beat.py'])\n", encoding="utf-8")
    bound = 10  # long enough for two interpreters to start on a loaded host
    try:
        bounded([sys.executable, "spawn.py"], work, timeout=bound)
        line = ""
    except subprocess.TimeoutExpired as e:
        line = hung("leg x", e)
    check("a command past its bound -> a failure naming the leg and the command", line.startswith(f"leg x: timeout after {bound} s: ") and "spawn.py" in line, line)
    beat = work / "beat"
    size = beat.stat().st_size if beat.is_file() else 0
    time.sleep(1)
    check("and its grandchild is dead", size > 0 and beat.stat().st_size == size, f"{size}")

    home = work / "home"
    home.mkdir()
    pool = LegPool.__new__(LegPool)  # one leg through the runner, no pool of all of them
    pool.tmp, pool.home, pool.env = work, home, dict(os.environ)
    real, LEG_TIMEOUT_S = LEG_TIMEOUT_S, 0.01  # shorter than any interpreter start
    try:
        _, failed = pool._one("own_docs")
    finally:
        LEG_TIMEOUT_S = real
    check("a leg past its bound -> a failure naming it and its last command",
          len(failed) == 1 and failed[0].startswith("leg own_docs: timeout after 0.01 s, last command: "), str(failed))  # the kill itself takes time: the leg may have started one
    pool.env = {**pool.env, "PATH": ""}  # no git: the leg raises on its first command
    _, failed = pool._one("same_stem")
    check("a leg that raises is a failure, not a silent pass", len(failed) == 1 and failed[0].startswith("leg same_stem died (rc 1): "), str(failed))

    old, fresh, other = (work / n for n in (TMP_PREFIX + "old", TMP_PREFIX + "fresh", "other-old"))
    for d in (old, fresh, other):
        d.mkdir()
        (d / "object").write_text("x", encoding="utf-8")
        (d / "object").chmod(0o400)  # as git writes its objects
    past = time.time() - STALE_TMP_S - 60
    for d in (old, other):
        os.utime(d, (past, past))
    sweep_stale(work)
    check("the sweep removes an old selftest dir with read-only files, keeps a fresh one and other names",
          [d.exists() for d in (old, fresh, other)] == [False, True, True], str([d.exists() for d in (old, fresh, other)]))


DEFAULT_JOBS = max(1, (os.cpu_count() or 2) // 2)

def legacy_marker_leg(tmp: Path) -> None:
    """One derived marker (docs_drift.legacy_marks) wherever a doc is listed, only under `migration: incremental`: `docs_graph.py around` node / up / down lines,
    `docs_readme.py` index rows, `docs_state.py show` item lines, `docs_drift.py --legacy` (the dispatch hook's filter)."""
    print("\nlegacy marker: one rule, every listing, off when the flag is off")
    root = tmp / "marker-proj"
    agent = root / "docs" / PRIVATE
    (agent / "plan" / "t").mkdir(parents=True)
    new_project(root)
    (root / "t").mkdir()  # plan/t/ mirrors code dir t/: not a plan-path finding
    (root / "t" / "x.py").write_text("X = 1\n", encoding="utf-8")
    run(["git", "add", "t"], root, check=True)
    run(["git", "commit", "-qm", "code"], root, check=True)
    put = lambda rel, text: ((agent / rel).write_text(text, encoding="utf-8"), seed_marks(agent.parent))  # noqa: E731  fixture State: lines -> ledger rows
    put("plan/t/README.md", "---\nkind: plan\none_line: clean working-set README\n---\n\n# t\n\n<!-- index:begin -->\n<!-- index:end -->\n\n## S1 Open\nState: queued\n")
    put("plan/t/a.md", "---\nkind: plan\n---\n\n# a\n\n## S1 Open\nState: queued\n")  # legacy: no one_line
    put("plan/t/b.md", "---\nkind: plan\none_line: migrated\n---\n\n# b\n\n## S1 Open\nState: queued\n")  # clean
    opt = agent / ".project-docs"
    opt.write_bytes(b"owner: pm-a\r\nmigration: incremental\r\n")
    why = "no `one_line`"
    lines = lambda *a: tool(*a, cwd=root).stdout.splitlines()  # noqa: E731

    around = lines("docs_graph.py", "around", f"{PRIVATE}/plan/t/a.md")
    check("around, legacy doc: its node line ends with the reason", around[0].startswith("node plan/t/a.md ") and around[0].endswith(f" legacy ({why})"), str(around))
    check("around, legacy doc: its clean parent README is not marked", "up plan/t/README.md" in around, str(around))
    section = lines("docs_graph.py", "around", f"{PRIVATE}/plan/t/a.md#S1")
    check("around, a section of a legacy doc: the section line and its `up <doc>` line are marked",
          section[0].startswith("node plan/t/a.md#S1 ") and section[0].endswith(f" legacy ({why})") and f"up plan/t/a.md legacy ({why})" in section, str(section))
    parent = lines("docs_graph.py", "around", f"{PRIVATE}/plan/t/README.md")
    check("around, a clean doc: its node line is clean, its `down` lines mark the legacy child only",
          f"down plan/t/a.md legacy ({why})" in parent and "down plan/t/b.md" in parent and "legacy" not in parent[0], str(parent))

    tool("docs_readme.py", "--write", cwd=root)
    index = (agent / "plan" / "t" / "README.md").read_text(encoding="utf-8")
    check("readme index: the legacy doc's row carries `legacy` after its name, the migrated doc's row does not",
          "| [`a.md`](a.md) legacy |" in index and "| [`b.md`](b.md) |" in index, index)

    nxt = [x for x in lines("docs_state.py", "show") if x.startswith("next ")]
    check("show: `next` items of the legacy doc carry `legacy`, the migrated doc's do not",
          "next plan/t/a.md#S1 legacy Open" in nxt and "next plan/t/b.md#S1 Open" in nxt, str(nxt))

    hook = lines("docs_drift.py", "--legacy", "plan/t/a.md#S1", "docs/.agent/plan/t/a.md", "plan/t/b.md", "t/x.py", "req:7")
    check("drift --legacy: only the nodes whose doc is legacy, in any spelling, with the reason", hook == [f"plan/t/a.md#S1 {why}", f"docs/.agent/plan/t/a.md {why}"], str(hook))
    none = lines("docs_drift.py", "--legacy", "t/x.py", "req:7", "plan/t/b.md")
    check("drift --legacy, no node legacy: no output at all (the hook reads every line as a node)", none == [], str(none))

    opt.write_bytes(b"owner: pm-a\r\n")
    off = lines("docs_drift.py", "--legacy", "plan/t/a.md#S1")
    check("drift --legacy, migration off: no output at all", off == [], str(off))
    quiet = [*lines("docs_graph.py", "around", f"{PRIVATE}/plan/t/README.md"), *lines("docs_state.py", "show"), *lines("docs_drift.py", "--legacy", "plan/t/a.md")]
    tool("docs_readme.py", "--write", cwd=root)
    check("flag off: no listing is marked", not any("legacy" in x for x in quiet) and "legacy" not in (agent / "plan" / "t" / "README.md").read_text(encoding="utf-8"), str(quiet))


def symbol_intake_leg(tmp: Path) -> None:
    """Symbol intake (req272 D3): the read line, same-file callees (an ambiguous name lists every match, a class's members out), over-cap class per member and function in parts, a callee block over the cap as names, a stale id with the outline (exit 0), a doc section's read line."""
    print("\ndocs_graph symbol intake: read line, callees, caps, stale id")
    root = tmp / "intake-proj"
    root.mkdir()
    new_project(root)
    (root / "pkg").mkdir()
    code = ("def helper(x):\n    \"\"\"Double x: a helper.\"\"\"\n    return x * 2\n\n\n"  # 1-3
            "def main(a):\n    \"\"\"Entry point.\"\"\"\n    return helper(a) + helper(a) + Box.run(a) + Other.run(a)\n\n\n"  # 6-8
            "class Box:\n    \"\"\"Holds a value.\"\"\"\n\n    def run(self, a):\n        \"\"\"Box run.\"\"\"\n        return a\n\n"  # 11-16
            "    def size(self):\n        return 1\n\n\n"  # 18-19
            "class Other:\n    def run(self, a):\n        return a\n")  # 22-24
    (root / "pkg" / "intake.py").write_text(code, encoding="utf-8")
    (root / "pkg" / "big.py").write_text("class Big:\n    \"\"\"Many members.\"\"\"\n" + "".join(f"    def m{i}(self):\n        return {i}\n" for i in range(80)), encoding="utf-8")
    (root / "pkg" / "long.py").write_text("def big_fn():\n" + "    x = 1\n" * 319, encoding="utf-8")  # 1-320
    (root / "pkg" / "many.py").write_text("".join(f"def f{i}():\n    return {i}\n" for i in range(150))  # f0 1-2 .. f149 299-300
                                          + "def gather():\n    return " + " + ".join(f"f{i}()" for i in range(150)) + "\n", encoding="utf-8")  # 301-302
    run(["git", "add", "-A"], root, check=True)
    run(["git", "commit", "-qm", "code"], root, check=True)
    topic = root / "docs" / PRIVATE / "plan" / "topic"
    topic.mkdir(parents=True)
    (topic / "b.md").write_text("---\nkind: plan\none_line: b\n---\n\n# b\n\n## S1 First\n\ntext\n\n## S2 Second\n\nmore\n", encoding="utf-8")  # S1 L8-11 (ends before S2, blank line included)

    p = tool("docs_graph.py", "around", "pkg/intake.py#main", cwd=root)
    out = p.stdout.splitlines()
    check("intake: node line, then the read line with offset and limit of the span", out[:2] == ["node pkg/intake.py#main code L6-8", "read: Read pkg/intake.py offset=6 limit=3"], p.stdout + p.stderr)
    at = out.index("calls (same file):") if "calls (same file):" in out else -1
    check("intake: same-file callees, headers joined to one line, first doc line; an ambiguous name lists both matches",
          at == 2 and out[at + 1:at + 6] == ["  L1-1 def helper(x): -- Double x: a helper.", "  L11-11 class Box: -- Holds a value.", "  L14-14 def run(self, a): -- Box run.",
                                              "  L22-22 class Other:", "  L23-23 def run(self, a):"], p.stdout + p.stderr)
    p = tool("docs_graph.py", "around", "pkg/intake.py#Box", cwd=root)
    # Box's `run` / `size` are its own defs: their names drop from its identifiers, so Other.run is not a callee of Box.
    out = p.stdout.splitlines()
    check("intake: a class's own members, and the names they define, are not its callees; its span is one read",
          out == ["node pkg/intake.py#Box code L11-19", "read: Read pkg/intake.py offset=11 limit=9", "up pkg/intake.py"], p.stdout + p.stderr)
    (root / "pkg" / "attr.py").write_text("LIMIT = 3\ndef use():\n    return LIMIT\n", encoding="utf-8")  # LIMIT: attribute, not a callee
    p = tool("docs_graph.py", "around", "pkg/attr.py#use", cwd=root)
    check("intake: an attribute (a constant) named in a span is not a callee", p.stdout.splitlines() == ["node pkg/attr.py#use code L2-3", "read: Read pkg/attr.py offset=2 limit=2", "up pkg/attr.py"], p.stdout + p.stderr)

    p = tool("docs_graph.py", "around", "pkg/big.py#Big", cwd=root)
    out = p.stdout.splitlines()
    check("intake: a class over the cap reads per member, one line each, `L.. name`",
          out[0] == "node pkg/big.py#Big code L1-162" and out[1] == "read: Read pkg/big.py offset=3 limit=2  L3-4 Big.m0"
          and out[80] == "read: Read pkg/big.py offset=161 limit=2  L161-162 Big.m79" and out[81] == "up pkg/big.py", p.stdout + p.stderr)
    p = tool("docs_graph.py", "around", "pkg/long.py#big_fn", cwd=root)
    check("intake: a function over the cap reads in parts of <= 150 lines",
          p.stdout.splitlines()[:5] == ["node pkg/long.py#big_fn code L1-320", "read: in parts of <= 150 lines", "read: Read pkg/long.py offset=1 limit=150",
                                        "read: Read pkg/long.py offset=151 limit=150", "read: Read pkg/long.py offset=301 limit=20"], p.stdout + p.stderr)
    p = tool("docs_graph.py", "around", "pkg/many.py#gather", cwd=root)
    out = p.stdout.splitlines()
    # Room for callees = N - read line - calls line = 148; one of them is the `+k more` line, so 147 print in full.
    check("intake: callees past the cap: the first that fit in full, then `+k more callees:` with the rest's names on one line",
          out[2] == "calls (same file):" and out[3] == "  L1-1 def f0():" and out[149] == "  L293-293 def f146():"
          and out[150] == "+3 more callees: f147, f148, f149" and out[151].startswith("up "), p.stdout + p.stderr)

    p = tool("docs_graph.py", "around", "pkg/intake.py#helpe", cwd=root)
    outline = ["outline pkg/intake.py:", "L1-3 helper", "L6-8 main", "L11-19 Box", "L14-16 Box.run", "L18-19 Box.size", "L22-24 Other", "L23-24 Other.run"]
    check("stale id: the did-you-mean, then the file's outline (top-level and class members), exit 0",
          p.returncode == 0 and p.stdout.splitlines() == ["`pkg/intake.py#helpe`: symbol not found; did you mean helper", *outline], p.stdout + p.stderr)

    p = tool("docs_graph.py", "around", f"{PRIVATE}/plan/topic/b.md#S1", cwd=root)
    check("intake: a doc section's read line, same rule (the doc is read from docs/); the section runs to the line before S2",
          p.stdout.splitlines()[:2] == ["node plan/topic/b.md#S1 section L8-11", f"read: Read docs/{PRIVATE}/plan/topic/b.md offset=8 limit=4"], p.stdout + p.stderr)
    p = tool("docs_graph.py", "around", f"{PRIVATE}/plan/topic/b.md#S2", cwd=root)
    check("intake: a section running to EOF ends on the file's last line (no phantom line): its read limit stops there",
          p.stdout.splitlines()[:2] == ["node plan/topic/b.md#S2 section L12-14", f"read: Read docs/{PRIVATE}/plan/topic/b.md offset=12 limit=3"], p.stdout + p.stderr)


WHOLE_NODE_REQUEST = """import json, sys
sys.path.insert(0, sys.argv[1])
import docs_graph as dg
g = dg.Graph()
g.node("req:7", "request")
g.node("w.md#P1", "section", doc="w.md", line=8, end=15)
g.node("pkg/intake.py#helper", "code", line=1, end=3)
g.edge("w.md#P1", "req:7", "cites")  # the section cites the request
g.edge("w.md", "pkg/intake.py#helper", "cites", line=10)  # a line inside the section cites the code
print(json.dumps(dg.symbol_intake(g, "req:7", None)))
"""


def whole_node_intake_leg(tmp: Path) -> None:
    """Whole-node intake (R73 fix 1): a doc's id'd sections (nested ones left out), a `##` fallback, a small code file as one read, a big one as top-level spans
    within SYMBOL_READ_MAX lines with the rest named, a doc section that overflows the budget named, a request's citing section and the code it cites."""
    print("\ndocs_graph whole-node intake: doc sections, file read or spans, request candidates, budget")
    root = tmp / "whole-node-proj"
    root.mkdir()
    new_project(root)
    (root / "pkg").mkdir()
    (root / "pkg" / "small.py").write_text("def a():\n    return 1\n", encoding="utf-8")
    (root / "pkg" / "tops.py").write_text("".join(f"def f{i}():\n    x = {i}\n    return x\n" for i in range(80)), encoding="utf-8")  # f_i = 3i+1 .. 3i+3; 240 lines
    run(["git", "add", "-A"], root, check=True)
    run(["git", "commit", "-qm", "code"], root, check=True)
    topic = root / "docs" / PRIVATE / "plan" / "topic"
    topic.mkdir(parents=True)
    # Nested: C1 (L12-15) sits inside P1 (L8-15), so P1's read covers it; Q1 is L16-18 (EOF).
    (topic / "w.md").write_text("---\nkind: plan\none_line: w\n---\n\n# W\n\n## P1 Parent\n\ntext\n\n### C1 Child\n\nchild\n\n## Q1 Other\n\nmore\n", encoding="utf-8")
    # Budget: A1 is L3-102 (100 lines), B2 is L103-182 (80 lines); 100 + 80 > 150, so B2 is named, not read.
    (topic / "big.md").write_text("# Big\n\n## A1 One\n" + "x\n" * 99 + "## B2 Two\n" + "y\n" * 79, encoding="utf-8")
    # No id'd section: the `##` headings. Scope L3-10 (ends before Plan), Plan L11-13 (EOF).
    (topic / "h2.md").write_text("# H\n\n## Scope\n\nbody\n\n### Deep\n\nx\n\n## Plan\n\ny\n", encoding="utf-8")

    p = tool("docs_graph.py", "around", f"{PRIVATE}/plan/topic/w.md", cwd=root)
    out = p.stdout.splitlines()
    check("whole doc: its id'd sections' reads in order, a nested section inside a printed one left out",
          [x for x in out if x.startswith("read:")] == [f"read: Read docs/{PRIVATE}/plan/topic/w.md offset=8 limit=8  L8-15 P1",
                                                       f"read: Read docs/{PRIVATE}/plan/topic/w.md offset=16 limit=3  L16-18 Q1"], p.stdout + p.stderr)
    p = tool("docs_graph.py", "around", f"{PRIVATE}/plan/topic/big.md", cwd=root)
    out = p.stdout.splitlines()
    check("whole doc over the budget: sections that fit are read, the first that does not is named and the rest with it",
          [x for x in out if x.startswith("read:") or x.startswith("+")] == [f"read: Read docs/{PRIVATE}/plan/topic/big.md offset=3 limit=100  L3-102 A1", "+1 more: B2"], p.stdout + p.stderr)
    p = tool("docs_graph.py", "around", f"{PRIVATE}/plan/topic/h2.md", cwd=root)
    check("whole doc with no id'd section: its `##` sections, each to the line before the next `##`",
          [x for x in p.stdout.splitlines() if x.startswith("read:")] == [f"read: Read docs/{PRIVATE}/plan/topic/h2.md offset=3 limit=8  L3-10 Scope",
                                                                         f"read: Read docs/{PRIVATE}/plan/topic/h2.md offset=11 limit=3  L11-13 Plan"], p.stdout + p.stderr)

    p = tool("docs_graph.py", "around", "pkg/small.py", cwd=root)
    check("whole code file within SYMBOL_READ_MAX lines: one `read: Read <path>` line",
          [x for x in p.stdout.splitlines() if x.startswith("read:")] == ["read: Read pkg/small.py"], p.stdout + p.stderr)
    p = tool("docs_graph.py", "around", "pkg/tops.py", cwd=root)
    out = p.stdout.splitlines()
    reads = [x for x in out if x.startswith("read:")]
    check("whole code file over the cap: top-level spans in file order up to 150 lines (f0..f49), the rest named by one `+k more` line",
          len(reads) == 50 and reads[0] == "read: Read pkg/tops.py offset=1 limit=3  L1-3 f0" and reads[-1] == "read: Read pkg/tops.py offset=148 limit=3  L148-150 f49"
          and [x for x in out if x.startswith("+")] == ["+30 more: " + ", ".join(f"f{i}" for i in range(50, 80))], p.stdout + p.stderr)

    # A request has no ledger in this fixture: the graph is built in the child (the citing section and its code edge, no resolution).
    p = subprocess.run([sys.executable, "-c", WHOLE_NODE_REQUEST, str(TOOLS)], capture_output=True, text=True, cwd=root)
    check("request: the section citing it (its span), then the code that section cites (its span)",
          p.returncode == 0 and json.loads(p.stdout) == ["read: Read docs/w.md offset=8 limit=8  L8-15 w.md#P1",
                                                       "read: Read pkg/intake.py offset=1 limit=3  L1-3 pkg/intake.py#helper"], p.stdout + p.stderr)


JS_SHAPES = """#!/usr/bin/env node
/** @@ file note */
import { join } from "node:path";

/** @@ helper note */
export function helper(x) {
    return join("a", String(x));
}

export class Box {
    /** @@ run note */
    run(a) {
        return a;
    }
    get size() {
        return 1;
    }
    set size(v) {}
}

export function dup() {
    return 1;
}
export function dup() {
    return 2;
}

/** @@ unreadable */ function broken(@) {
    return 3;
}

/** @@ body damage */ export function tolerant(a) {
    @;
    return a;
}

/** @@ twice note */
export const twice = (x) => helper(x) + helper(x);

export default function () {
    return 4;
}
"""
JS_SHAPES_KEYS = ["helper", "Box", "Box.run", "Box.size[get]", "Box.size[set]", "dup", "dup[2]", "tolerant", "twice", "default"]
JS_SHAPES_STRIPPED = (JS_SHAPES.replace("/** @@ file note */\n", "").replace("/** @@ helper note */\n", "").replace("    /** @@ run note */\n", "")
                      .replace("/** @@ body damage */ ", "").replace("/** @@ twice note */\n", ""))
JS_LEGACY = """'use strict';
/** @@ crlf note */
exports.read = function read(p) {
    return p;
};
module.exports.write = function write(p, v) {};
function Thing(v) { this.v = v; }
Thing.prototype.get = function () { return this.v; };
module.exports.Thing = Thing;
module.exports = function (x) { return x; };
"""
JS_LEGACY_KEYS = ["read", "write", "Thing", "Thing[2]", "Thing.get", "exports"]
JS_LEGACY_STRIPPED = JS_LEGACY.replace("/** @@ crlf note */\n", "")


def js_leg(tmp: Path) -> None:
    """JavaScript hidden notes and graph intake share declaration keys and exact source spans: ESM and CommonJS, CRLF, shebang, repeated names, a damaged declaration beside good ones."""
    root = git_repo(tmp / "js-proj")
    (root / "docs" / PRIVATE).mkdir(parents=True)
    (root / "src").mkdir()
    shapes, legacy = root / "src" / "shapes.mjs", root / "src" / "legacy.cjs"
    shapes.write_bytes(JS_SHAPES.encode())
    legacy.write_bytes(JS_LEGACY.replace("\n", "\r\n").encode())
    around = [("src/shapes.mjs#helper", 6, 8), ("src/shapes.mjs#Box.run", 12, 14), ("src/shapes.mjs#Box.size[get]", 15, 17), ("src/shapes.mjs#Box.size[set]", 18, 18),
              ("src/shapes.mjs#dup", 21, 23), ("src/shapes.mjs#dup[2]", 24, 26), ("src/shapes.mjs#tolerant", 32, 35), ("src/shapes.mjs#twice", 38, 38),
              ("src/shapes.mjs#default", 40, 42), ("src/legacy.cjs#read", 3, 5), ("src/legacy.cjs#write", 6, 6), ("src/legacy.cjs#Thing", 7, 7),
              ("src/legacy.cjs#Thing[2]", 9, 9), ("src/legacy.cjs#Thing.get", 8, 8), ("src/legacy.cjs#exports", 10, 10)]
    for key, first, last in around:
        p = tool("docs_graph.py", "around", key, cwd=root)
        path = key.partition("#")[0]
        want = [f"node {key} code L{first}-{last}", f"read: Read {path} offset={first} limit={last - first + 1}"]
        check(f"JS intake: {key} spans L{first}-{last}", p.stdout.splitlines()[:2] == want, p.stdout + p.stderr)
    p = tool("docs_graph.py", "around", "src/shapes.mjs#broken", cwd=root)
    check("JS intake: a damaged declaration beside good ones is not a symbol; the id is stale, exit 0", p.returncode == 0 and "symbol not found" in p.stdout.splitlines()[0], p.stdout + p.stderr)
    result = tool("notes.py", "extract", "--write", cwd=root)
    check("JS extraction writes both stores", result.returncode == 0 and "wrote 2 .note files" in result.stdout, result.stdout + result.stderr)
    check("JS strip keeps the shebang and every undocumented byte", shapes.read_bytes() == JS_SHAPES_STRIPPED.encode())
    check("JS strip preserves CRLF in a CommonJS file", legacy.read_bytes() == JS_LEGACY_STRIPPED.replace("\n", "\r\n").encode())
    notes = tool("notes.py", "query", "--all", cwd=root)
    for key, body in [("src/shapes.mjs", "file note"), ("src/shapes.mjs#helper", "helper note"), ("src/shapes.mjs#Box.run", "run note"), ("src/shapes.mjs#tolerant", "body damage"),
                      ("src/shapes.mjs#twice", "twice note"), ("src/legacy.cjs#read", "crlf note")]:
        check(f"JS note under {key}", f"=== {key} ===\n{body}\n" in notes.stdout, notes.stdout + notes.stderr)
    check("JS marker on a damaged declaration attaches to nothing", "unreadable" not in notes.stdout, notes.stdout + notes.stderr)
    stale = tool("notes.py", "stale", cwd=root)
    check("JS stale reports only the damaged declaration's lines, in the stripped file (28-30 minus the 3 note lines above it)", "PARTIAL src/shapes.mjs\n        unparsed lines, no keys there: 25-27\n" in stale.stdout, stale.stdout + stale.stderr)


TS_SHAPES = """/** @@ ts file note */
import type { Opts } from "./types.js";

/** @@ iface note */
export interface Config {
    host: string;
    connect(timeout: number): Promise<void>;
}

export type Mode = "fast" | "safe";

export enum Color {
    Red,
    Green = 1,
}

export namespace Ns {
    export function helper(): number {
        return 1;
    }
}

export module Mod {
    export const version = 2;
}

export abstract class Base {
    abstract run(): void;
    abstract label: string;
    /** @@ method note */
    concrete(x: number): number {
        return x;
    }
}

/** @@ overload note */
export function parse(x: string): string;
export function parse(x: number): number;
export function parse(x: string | number): string | number {
    return x;
}

export class Formatter {
    fmt(x: string): string;
    fmt(x: number): string;
    fmt(x: string | number): string {
        return String(x);
    }
}

/** @@ unreadable ts */ function broken(@) {
    return 3;
}

/** @@ ts body damage */ export function tolerant(a: number): number {
    @;
    return a;
}
"""
TS_SHAPES_KEYS = [
    "Config", "Config.host", "Config.connect", "Mode", "Color", "Color.Red", "Color.Green",
    "Ns", "Ns.helper", "Mod", "Mod.version", "Base", "Base.run", "Base.label", "Base.concrete",
    "parse", "Formatter", "Formatter.fmt", "tolerant",
]
TS_SHAPES_STRIPPED = (TS_SHAPES.replace("/** @@ ts file note */\n", "").replace("/** @@ iface note */\n", "")
                      .replace("    /** @@ method note */\n", "").replace("/** @@ overload note */\n", "")
                      .replace("/** @@ ts body damage */ ", ""))
TS_DTS = """/** @@ dts note */
export declare function ext(x: string): void;
export declare class Client {
    ping(): void;
}
export interface Opts {
    retry: boolean;
}
"""
TS_DTS_KEYS = ["ext", "Client", "Client.ping", "Opts", "Opts.retry"]
TS_DTS_STRIPPED = TS_DTS.replace("/** @@ dts note */\n", "")
TS_TSX = """/** @@ tsx note */
export function Badge(props: { label: string }) {
    return <span>{props.label}</span>;
}
"""
TS_TSX_KEYS = ["Badge"]
TS_TSX_STRIPPED = TS_TSX.replace("/** @@ tsx note */\n", "")
NO_TS = NO_JAVA.replace("tree_sitter_java", "tree_sitter_typescript")


def ts_leg(tmp: Path) -> None:
    """TypeScript hidden notes and graph intake: TS-only declarations, overload deduplication, .d.ts, .tsx, partial errors, and missing grammar refusal."""
    root = git_repo(tmp / "ts-proj")
    (root / "docs" / PRIVATE).mkdir(parents=True)
    (root / "src").mkdir()
    shapes, dts, tsx = root / "src" / "shapes.ts", root / "src" / "types.d.ts", root / "src" / "comp.tsx"
    shapes.write_bytes(TS_SHAPES.encode())
    dts.write_bytes(TS_DTS.encode())
    tsx.write_bytes(TS_TSX.encode())
    around = [("src/shapes.ts#Config", 5, 8), ("src/shapes.ts#Mode", 10, 10), ("src/shapes.ts#Color", 12, 15),
              ("src/shapes.ts#Ns.helper", 18, 20), ("src/shapes.ts#Mod.version", 24, 24), ("src/shapes.ts#Base.run", 28, 28),
              ("src/shapes.ts#Base.concrete", 31, 33), ("src/shapes.ts#parse", 39, 41), ("src/shapes.ts#Formatter.fmt", 46, 48),
              ("src/types.d.ts#ext", 2, 2), ("src/types.d.ts#Client.ping", 4, 4), ("src/comp.tsx#Badge", 2, 4)]
    for key, first, last in around:
        p = tool("docs_graph.py", "around", key, cwd=root)
        path = key.partition("#")[0]
        want = [f"node {key} code L{first}-{last}", f"read: Read {path} offset={first} limit={last - first + 1}"]
        check(f"TS intake: {key} spans L{first}-{last}", p.stdout.splitlines()[:2] == want, p.stdout + p.stderr)
    p = tool("docs_graph.py", "around", "src/shapes.ts#broken", cwd=root)
    check("TS intake: a damaged declaration beside good ones is not a symbol", p.returncode == 0 and "symbol not found" in p.stdout.splitlines()[0], p.stdout + p.stderr)
    result = tool("notes.py", "extract", "--write", cwd=root)
    check("TS extraction writes all three stores", result.returncode == 0 and "wrote 3 .note files" in result.stdout, result.stdout + result.stderr)
    check("TS strip keeps every undocumented byte", shapes.read_bytes() == TS_SHAPES_STRIPPED.encode() and dts.read_bytes() == TS_DTS_STRIPPED.encode() and tsx.read_bytes() == TS_TSX_STRIPPED.encode())
    notes = tool("notes.py", "query", "--all", cwd=root)
    for key, body in [("src/shapes.ts", "ts file note"), ("src/shapes.ts#Config", "iface note"), ("src/shapes.ts#Base.concrete", "method note"),
                      ("src/shapes.ts#parse", "overload note"), ("src/shapes.ts#tolerant", "ts body damage"), ("src/types.d.ts#ext", "dts note"), ("src/comp.tsx#Badge", "tsx note")]:
        check(f"TS note under {key}", f"=== {key} ===\n{body}\n" in notes.stdout, notes.stdout + notes.stderr)
    check("TS marker on a damaged declaration attaches to nothing", "unreadable ts" not in notes.stdout, notes.stdout + notes.stderr)
    stale = tool("notes.py", "stale", cwd=root)
    check("TS stale reports only the damaged declaration's lines", "PARTIAL src/shapes.ts\n        unparsed lines, no keys there: 47-49\n" in stale.stdout, stale.stdout + stale.stderr)
    hub = root / "docs" / NOTES
    before = [(hub / n).read_bytes() for n in (".notes-index.json", ".notes-hashes.json")]
    script = (tmp / "no_ts.py").resolve()
    script.write_text(NO_TS, encoding="utf-8")
    done = run(["uv", "run", "--no-project", "--with-requirements", str(TOOLS / "notes.py"), "python", str(script), str(TOOLS), "stale"], root)
    check("TS missing grammar refuses the run and touches nothing", done.returncode != 0 and "its grammar does not import" in done.stderr and [(hub / n).read_bytes() for n in (".notes-index.json", ".notes-hashes.json")] == before, done.stdout + done.stderr)


LEGS = ("time_bounds", "code_root","plain_worktree", "worktree_gate", "grammar", "index_rename", "whole_file_move", "piped_utf8", "same_stem", "c", "js", "ts", "citation_keys", "note_store", "docs_move", "docs_archive", "sparse_papers", "docs_drift_external", "docs_index_code_root", "docs_drift_links", "docs_drift_archive", "docs_layout",
        "migration_tools", "req_citation_migration", "docs_drift_orphan", "docs_landed", "migration_fixes", "docs_links", "docs_graph", "docs_candidates", "docs_state", "git_state", "docs_request", "seat", "docs_message_gate", "docs_around_words", "docs_request_policy", "docs_similar",
        "docs_show", "owed", "derived_landing", "docs_drift_leak", "docs_drift_index_unknown", "repo_root", "shared_corpus", "docs_readme", "docs_data", "generated_stale",
        "incremental_migration", "legacy_marker", "drain", "module_mirror", "symbol_intake", "whole_node_intake", "routing_audit", "clean_continuation", "routing_landing", "docs_resolve", "own_docs", "migration", "ignore", "init", "coprocess", "around_spawns", "around_scoped_states", "change_times", "stale_direct", "registry_cache")
# Legs build their own `tmp / <name>` dirs and need nothing from the main project (`root`): each runs as a `--leg <name>` child beside the main sequence.
# A leg is latency-bound (one `uv run` or hook-driven `git commit` after another, 0.5-1.5 s each), so concurrent legs overlap their waits; alone a leg costs what it cost in sequence.


AROUND_SPAWNS_COUNT = """import runpy, subprocess, sys
tools, tool, *rest = sys.argv[1:]
sys.path.insert(0, tools)
import docs_links
spawns = [0]
resolved = []
real_resolve = docs_links.resolve
real_run = subprocess.run
def tracked_resolve(code, docs, *a, **k):
    resolved.extend(docs)
    return real_resolve(code, docs, *a, **k)
def counted(*a, **k):
    spawns[0] += 1
    return real_run(*a, **k)
docs_links.resolve = tracked_resolve
subprocess.run = counted
sys.argv = [tool, *rest]
try:
    runpy.run_path(tool, run_name="__main__")
finally:
    print(f"spawns={spawns[0]} resolved_docs={','.join(sorted(set(resolved)))}", file=sys.stderr)
"""


def around_spawns_leg(tmp: Path) -> None:
    """`docs_graph around` spawns git per repo and pathspec chunk, not per data file: 3 and 40 csv files cited by one doc in a private repo of its own
    spawn the same count, and the 40-file run judges them (one edited, so the dirty path runs too)."""
    print("\naround: git spawns do not grow with the data files it judges")
    counts: dict[int, int] = {}
    outs: dict[int, str] = {}
    for n in (3, 40):
        root = tmp / f"around-{n}"
        new_project(root)
        docs = root / "docs" / PRIVATE
        (docs / "report" / "evidence").mkdir(parents=True)
        (docs / "report" / "R1.md").write_text("# R1\n\n" + "".join(f"- [d{i}](evidence/d{i}.csv)\n" for i in range(1, n + 1)), encoding="utf-8")
        for i in range(1, n + 1):
            (docs / "report" / "evidence" / f"d{i}.csv").write_text("a,b\n1,2\n", encoding="utf-8")
        run(["git", "init", "-q", "."], docs, check=True)
        run(["git", "config", "user.email", "t@example.com"], docs, check=True)
        run(["git", "config", "user.name", "t"], docs, check=True)
        run(["git", "add", "-A"], docs, check=True)
        run(["git", "commit", "-q", "-m", "docs"], docs, check=True)
        (docs / "report" / "evidence" / "d1.csv").write_text("a,b\n3,4\n", encoding="utf-8")
        p = subprocess.run([sys.executable, "-c", AROUND_SPAWNS_COUNT, str(TOOLS), str(TOOLS / "docs_graph.py"), "around", "report/R1.md"],
                           cwd=root, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=CALL_TIMEOUT_S)
        found = re.search(r"spawns=(\d+)", p.stderr)
        counts[n] = int(found.group(1)) if found else -1
        outs[n] = p.stdout
    check("around: git spawn count is the same with 3 and with 40 data files", counts[3] == counts[40] and counts[40] > 0, str(counts))
    check("around: the 40-file run prints its data edges", "d40" in outs[40], outs[40][:300])


def around_scoped_states_leg(tmp: Path) -> None:
    """`around` must not resolve a far doc's deleted code citation while printing an unrelated node."""
    print("\naround: unrelated citations stay outside state resolution")
    root = tmp / "around-scoped-states"
    new_project(root)
    gone = root / "src" / "gone.c"
    gone.write_text("int gone;\n", encoding="utf-8")
    run(["git", "add", "src/gone.c", "pyproject.toml"], root, check=True)
    run(["git", "commit", "-qm", "add cited file"], root, check=True)
    gone.unlink()
    run(["git", "add", "-u", "src/gone.c"], root, check=True)
    run(["git", "commit", "-qm", "remove cited file"], root, check=True)
    docs = root / "docs" / PRIVATE / "report"
    docs.mkdir(parents=True)
    (docs / "R1.md").write_text("# R1\n", encoding="utf-8")
    (docs / "R2.md").write_text("# R2\n\nSee [gone](src/gone.c).\n", encoding="utf-8")
    p = subprocess.run([sys.executable, "-c", AROUND_SPAWNS_COUNT, str(TOOLS), str(TOOLS / "docs_graph.py"), "around", "report/R1.md"],
                       cwd=root, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=CALL_TIMEOUT_S)
    seen = re.search(r"resolved_docs=(.*)", p.stderr)
    check("around one node does not resolve the unrelated GONE citation", p.returncode == 0 and seen is not None and "R2.md" not in seen.group(1)
          and "GONE" not in p.stdout and "R2.md" not in p.stdout, p.stdout + p.stderr)


def change_times_leg(tmp: Path) -> None:
    """change_times: a file's time is its newest commit touching it; a merge resolved by hand (differs from both parents) counts, plain `log` lists no file for it."""
    print("\nchange_times: last commit per file, a hand-resolved merge included")
    root = tmp / "merge-times"
    root.mkdir()
    env = {**os.environ, "GIT_AUTHOR_NAME": "t", "GIT_AUTHOR_EMAIL": "t@example.com", "GIT_COMMITTER_NAME": "t", "GIT_COMMITTER_EMAIL": "t@example.com"}

    def git_on(day: int, *args: str) -> subprocess.CompletedProcess:
        when = f"2026-01-{day:02d}T00:00:00Z"
        return subprocess.run(["git", *args], cwd=root, env={**env, "GIT_AUTHOR_DATE": when, "GIT_COMMITTER_DATE": when}, capture_output=True, text=True, check=False)

    def epoch(day: int) -> float:
        return datetime(2026, 1, day, tzinfo=timezone.utc).timestamp()

    git_on(1, "init", "-q", "-b", "main", ".")
    (root / "data.csv").write_text("a\n", encoding="utf-8")
    (root / "other.txt").write_text("x\n", encoding="utf-8")
    git_on(1, "add", "-A")
    git_on(1, "commit", "-q", "-m", "base")
    git_on(2, "checkout", "-q", "-b", "feat")
    (root / "data.csv").write_text("feat\n", encoding="utf-8")
    git_on(2, "commit", "-qam", "feat")
    git_on(3, "checkout", "-q", "main")
    (root / "data.csv").write_text("main\n", encoding="utf-8")
    git_on(3, "commit", "-qam", "main")
    git_on(4, "merge", "-q", "feat")  # conflicts on data.csv: resolved by hand below
    (root / "data.csv").write_text("resolved\n", encoding="utf-8")
    git_on(4, "add", "data.csv")
    git_on(4, "commit", "-q", "-m", "merge resolved")
    import docs_data as dd
    when = dd.change_times([root / "data.csv", root / "other.txt"])
    check("change_times: the hand-resolved merge is the last change of data.csv (its day 4, not main's day 3)",
          when[root / "data.csv"] == epoch(4), f"{when[root / 'data.csv']} != {epoch(4)}")
    check("change_times: a file no merge touched keeps its base commit's time", when[root / "other.txt"] == epoch(1), str(when))


STALE_DIRECT_COUNT = """import sys
tools = sys.argv[1]
sys.path.insert(0, tools)
import _project, notes
reg_calls = [0]
walk_calls = [0]
real_reg = notes._registry
real_cf = _project.code_files
def counted_reg(*a, **k):
    reg_calls[0] += 1
    return real_reg(*a, **k)
def counted_cf(*a, **k):
    walk_calls[0] += 1
    return real_cf(*a, **k)
notes._registry = counted_reg
_project.code_files = counted_cf
notes.code_files = counted_cf
sys.argv = [str(notes.__file__), *sys.argv[2:]]
try:
    rc = notes.main()
finally:
    print(f"registry_calls={reg_calls[0]} code_files_calls={walk_calls[0]}", file=sys.stderr)
raise SystemExit(rc)
"""


def stale_direct_leg(tmp: Path) -> None:
    """`notes.py stale` resolves each `.note` key directly without calling `_registry()` or `code_files()`, while still detecting stale, lost and stranded notes across project and `@code/` trees."""
    print("\nstale: direct key resolution without _registry or code_files")
    proj, code = tmp / "sd-proj", tmp / "sd-code"
    (proj / "docs" / PRIVATE).mkdir(parents=True)
    (proj / "docs" / PRIVATE / ".code-root").write_text(f"{code}\n", encoding="utf-8")
    git_repo(code)
    (proj / "src").mkdir()
    (proj / "src" / "keep.py").write_text('def f():\n    """@@ note f"""\n    return 1\n\ndef g():\n    """@@ note g"""\n    return 2\n', encoding="utf-8")
    (proj / "src" / "gone.py").write_text('def h():\n    """@@ note h"""\n    return 3\n', encoding="utf-8")
    (proj / "archive" / "unrelated").mkdir(parents=True)
    (proj / "archive" / "unrelated" / "junk.py").write_text("x = 1\n", encoding="utf-8")
    (code / "src").mkdir()
    (code / "src" / "remote.py").write_text('def r():\n    """@@ note r"""\n    return 4\n', encoding="utf-8")
    ext = tool("notes.py", "extract", "--write", cwd=proj)
    check("stale_direct: extract seeds notes across project and @code/", ext.returncode == 0, ext.stdout + ext.stderr)

    def run_counted(*args: str) -> tuple[subprocess.CompletedProcess, int, int]:
        p = run(["uv", "run", "--no-project", "--with-requirements", str(TOOLS / "notes.py"), "python", "-c", STALE_DIRECT_COUNT, str(TOOLS), *args], proj)
        rm = re.search(r"registry_calls=(\d+)", p.stderr)
        cm = re.search(r"code_files_calls=(\d+)", p.stderr)
        return p, (int(rm.group(1)) if rm else -1), (int(cm.group(1)) if cm else -1)

    hub = proj / "docs" / NOTES
    (hub / ".notes-index.json").unlink()  # force _publish_index on the stale path too
    clean, rc_reg, rc_cf = run_counted("stale")
    check("stale_direct: clean stale + index rebuild skips _registry and code_files",
          clean.returncode == 0 and "0 stale, 0 lost, 0 stranded" in clean.stdout and rc_reg == 0 and rc_cf == 0 and (hub / ".notes-index.json").is_file(),
          f"reg={rc_reg} cf={rc_cf}\n{clean.stdout}{clean.stderr}")

    (proj / "src" / "keep.py").write_text("def f():\n    return 10\n\ndef g():\n    return 2\n", encoding="utf-8")
    (code / "src" / "remote.py").write_text("def r():\n    return 40\n", encoding="utf-8")
    stale, rc_reg, rc_cf = run_counted("stale")
    check("stale_direct: detects STALE in project and @code/ without _registry or code_files",
          stale.returncode == 0 and "STALE   src/keep.py#f" in stale.stdout and "STALE   @code/src/remote.py#r" in stale.stdout
          and "2 stale, 0 lost, 0 stranded" in stale.stdout and rc_reg == 0 and rc_cf == 0,
          f"reg={rc_reg} cf={rc_cf}\n{stale.stdout}{stale.stderr}")

    (proj / "src" / "keep.py").write_text("def f():\n    return 10\n", encoding="utf-8")
    (proj / "src" / "gone.py").unlink()
    lost = tool("notes.py", "stale", cwd=proj)
    check("stale_direct: detects STALE, LOST and STRANDED",
          lost.returncode == 0 and "STALE   src/keep.py#f" in lost.stdout and "LOST    src/keep.py#g" in lost.stdout
          and "STRANDED src/gone.py" in lost.stdout and "2 stale, 1 lost, 1 stranded" in lost.stdout,
          lost.stdout + lost.stderr)


REGISTRY_CACHE_COUNT = """import sys
tools = sys.argv[1]
sys.path.insert(0, tools)
import _project, notes
sys.argv = [str(notes.__file__), *sys.argv[2:]]
try:
    rc = notes.main()
finally:
    cd = _project._common_dir.cache_info()
    cr = _project._code_root_of.cache_info()
    nc = _project._nearest_checkout_dir.cache_info()
    print(f"common_misses={cd.misses} code_root_misses={cr.misses} nearest_hits={nc.hits}", file=sys.stderr)
raise SystemExit(rc)
"""


def registry_cache_leg(tmp: Path) -> None:
    """Whole-tree `_registry()` memoizes `_common_dir`, `_code_root_of` and `_nearest_checkout_dir` per directory rather than probing disk per file."""
    print("\nregistry: per-directory memoization of _common_dir, _code_root_of and _nearest_checkout_dir")
    # Probe counts are compared across tree sizes, never against a fixed number: path forms (8.3 names, /var -> /private/var) add misses per host.
    runs: dict[int, tuple[subprocess.CompletedProcess, tuple[int, int, int]]] = {}
    for n in (6, 30):
        proj, code = tmp / f"rc-proj-{n}", tmp / f"rc-code-{n}"
        (proj / "docs" / PRIVATE).mkdir(parents=True)
        (proj / "docs" / PRIVATE / ".code-root").write_text(f"{code}\n", encoding="utf-8")
        git_repo(code)
        (proj / "archive").mkdir()
        nested = git_repo(proj / "archive" / "nested")
        (proj / "src").mkdir()
        for i in range(n):
            (proj / "src" / f"p{i}.py").write_text(f"def p{i}():\n    return {i}\n", encoding="utf-8")
        (proj / "src" / "p0.py").write_text('def p0():\n    """@@ proj marker"""\n    return 0\n', encoding="utf-8")
        for i in range(n):
            (nested / f"n{i}.py").write_text(f"def n{i}():\n    return {i}\n", encoding="utf-8")
        (code / "src").mkdir()
        for i in range(n):
            (code / "src" / f"c{i}.py").write_text(f"def c{i}():\n    return {i}\n", encoding="utf-8")
        (code / "src" / "c0.py").write_text('def c0():\n    """@@ code marker"""\n    return 0\n', encoding="utf-8")
        p = run(["uv", "run", "--no-project", "--with-requirements", str(TOOLS / "notes.py"), "python", "-c", REGISTRY_CACHE_COUNT, str(TOOLS), "pending"], proj)
        cm = re.search(r"common_misses=(\d+) code_root_misses=(\d+) nearest_hits=(\d+)", p.stderr)
        runs[n] = (p, tuple(int(cm.group(i)) for i in (1, 2, 3)) if cm else (-1, -1, -1))
    (small, vs), (big, vb) = runs[6], runs[30]
    check("registry_cache: pending finds project and @code/ markers; checkout and .code-root probes do not grow with the file count",
          all(p.returncode == 1 and "src/p0.py#p0" in p.stdout and "@code/src/c0.py#c0" in p.stdout for p in (small, big))
          and vs[0] > 0 and vs[:2] == vb[:2] and vb[2] > vs[2],
          f"6 files: {vs}\n30 files: {vb}\n{big.stdout}{big.stderr}")


def _leg_call(name: str, tmp: Path) -> None:
    fn = globals()[f"{name}_leg"]
    fn() if name == "coprocess" else fn(tmp)


class LegPool:
    """Runs LEGS as child interpreters, `jobs` at a time. Each child gets its own copy of the scratch HOME (legs write the routing log, registries and hooks under it), the env as it is at construction (the main sequence sets and deletes variables later), and reports its failures as JSON."""

    def __init__(self, tmp: Path, home: Path, jobs: int):
        from concurrent.futures import ThreadPoolExecutor
        self.tmp, self.home, self.env = tmp, home, dict(os.environ)
        self.pool = ThreadPoolExecutor(max_workers=max(1, jobs))
        self.futures = {n: self.pool.submit(self._one, n) for n in LEGS}

    def _one(self, name: str) -> tuple[str, list[str]]:
        home = self.tmp / f"home-{name}"
        shutil.copytree(self.home, home)
        result = self.tmp / f"result-{name}.json"
        env = {**self.env, "HOME": str(home), "USERPROFILE": str(home)}
        t0 = time.monotonic()
        rc, stdout, stderr = run_no_pipes([sys.executable, "-u", str(Path(__file__).resolve()), "--leg", name, "--tmp", str(self.tmp), "--result", str(result), *(["-v"] if VERBOSE else [])],
                                          LEG_TIMEOUT_S, env=env)  # -u: a killed leg still shows how far it got
        remove_tree(home)
        out = f"\n[{name}] {time.monotonic() - t0:.1f} s\n{stdout}{stderr}".replace("\r\n", "\n")
        failed = json.loads(result.read_text(encoding="utf-8")) if result.is_file() else []
        if rc is None:
            running = result.with_suffix(".running")
            last = running.read_text(encoding="utf-8") if running.is_file() else "none"
            failed.append(f"leg {name}: timeout after {LEG_TIMEOUT_S:g} s, last command: {last}")
            out += f"  FAIL  {failed[-1]}\n"
        elif rc != 0 or not result.is_file():  # rc too: leg_main's `finally` writes the result of a leg that raised
            failed.append(f"leg {name} died (rc {rc}): {(stderr or stdout)[-300:]}")
        return out, failed

    def finish(self) -> None:
        """Print each leg's output in LEGS order, add its failures to FAILURES."""
        for n in LEGS:
            out, failed = self.futures[n].result()
            print(out, end="")
            FAILURES.extend(failed)
        self.pool.shutdown()


def remove_tree(path: Path) -> None:
    """rmtree that also removes git's read-only object files (Windows refuses to unlink them: every run used to leave its temp dir behind)."""
    def writable(func, p, _):
        try:
            os.chmod(p, 0o700)
            func(p)
        except OSError:
            pass  # still held or already gone: leave it for a later sweep
    shutil.rmtree(path, **{"onexc" if sys.version_info >= (3, 12) else "onerror": writable})


def sweep_stale(temp: Path) -> None:
    """Removes selftest temp dirs in `temp` that no live run can own."""
    for d in temp.glob(TMP_PREFIX + "*"):
        try:
            stale = d.is_dir() and not d.is_symlink() and time.time() - d.stat().st_mtime > STALE_TMP_S
        except OSError:
            continue  # another run removed it
        if stale:
            remove_tree(d)


def leg_main(name: str, tmp: Path, result: Path) -> int:
    global RUNNING
    RUNNING = result.with_suffix(".running")
    try:
        _leg_call(name, tmp)
    except subprocess.TimeoutExpired as e:
        FAILURES.append(hung(f"leg {name}", e))
        print(f"  FAIL  {FAILURES[-1]}")
    finally:
        result.write_text(json.dumps(FAILURES), encoding="utf-8")
    return 0


def main() -> int:
    global VERBOSE
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("-v", "--verbose", action="store_true", help="echo each command")
    ap.add_argument("--keep", action="store_true", help="leave the temp project in place")
    ap.add_argument("-j", "--jobs", type=int, default=DEFAULT_JOBS, help="legs run concurrently (default %(default)s)")
    ap.add_argument("--leg", choices=LEGS, help=argparse.SUPPRESS)  # child mode: run one leg of LEGS in --tmp, write its failures to --result
    ap.add_argument("--tmp", type=Path, help=argparse.SUPPRESS)
    ap.add_argument("--result", type=Path, help=argparse.SUPPRESS)
    args = ap.parse_args()
    VERBOSE = args.verbose
    os.environ.pop("CLAUDE_CONFIG_DIR", None)  # the caller's session dir: local_roots reads it beside the throwaway home
    if args.leg:
        if not Path(os.environ.get("USERPROFILE") or os.environ.get("HOME") or "/").is_relative_to(args.tmp):  # a leg started by hand, not by LegPool: seed_test_messages would write into the real home
            (args.tmp / "home").mkdir(parents=True, exist_ok=True)
            os.environ["HOME"] = os.environ["USERPROFILE"] = str(args.tmp / "home")
        return leg_main(args.leg, args.tmp, args.result)

    sweep_stale(Path(tempfile.gettempdir()))
    tmp = Path(tempfile.mkdtemp(prefix=TMP_PREFIX))
    root = tmp / "proj"
    root.mkdir()
    pool = None
    try:
        # The shim execs the plugin launcher in $HOME/.agent-pm-kit, which a session start fills. A throwaway home filled the same way keeps the gate runnable here and the real home untouched.
        home = tmp / "home"
        home.mkdir()
        os.environ["HOME"] = os.environ["USERPROFILE"] = str(home)
        run(["node", str(TOOLS.parents[2] / "hooks" / "bootstrap.mjs"), "--platform", "claude"], tmp, check=True)
        pool = LegPool(tmp, home, args.jobs)
        new_project(root)
        (root / "src" / "demo" / "thing.py").write_text(SOURCE, encoding="utf-8")
        (root / "src" / "demo" / "cli.py").write_text(TOOL_SOURCE, encoding="utf-8")

        print("\ninstall")
        out = tool("git_hooks.py", "--init", cwd=root).stdout
        hook = root / ".git" / "hooks" / "pre-commit"
        text = hook.read_text(encoding="utf-8")
        check("a new repo gets a shell hook holding the marked block",
              text.startswith(f"#!/bin/sh\n{BEGIN_LINE}\n") and text.endswith(f"{END_LINE}\n"), text)
        # Not a copy, and no exec: exec ends the hook, so whatever another tool appends after it never runs.
        check("the block calls the launcher and never execs", LAUNCH_LINE in text and "exec" not in text, text)
        # A fresh project has no reason to ignore a directory it has never seen, and the notes
        # tree is the agent-facing half in full -- committing it defeats the entire mechanism.
        check("the private corpus is gitignored", run(["git", "check-ignore", "-q", f"docs/{PRIVATE}/x"], root).returncode == 0, out)
        check("state reports ok", "ok" in tool("git_hooks.py", cwd=root).stdout)

        print("\nthe gate")
        run(["git", "add", "-A"], root, check=True)
        commit = run(["git", "commit", "-m", "with notes"], root)
        check("a commit carrying an unextracted note is refused", commit.returncode != 0)
        check("HEAD did not move", run(["git", "log", "--oneline"], root).returncode != 0)
        amend = run(["git", "commit", "-a", "-m", "via -a"], root)
        check("`git commit -a` is refused too", amend.returncode != 0)
        bypass = run(["git", "commit", "-m", "bypass", "--no-verify"], root)
        check("`--no-verify` bypasses, as documented", bypass.returncode == 0)
        run(["git", "reset", "-q", "--hard", "HEAD~1"], root)
        (root / "src" / "demo" / "thing.py").write_text(SOURCE, encoding="utf-8")
        (root / "src" / "demo" / "cli.py").write_text(TOOL_SOURCE, encoding="utf-8")

        print("\nextraction")
        extract = tool("notes.py", "extract", cwd=root)
        seen = sum(1 for line in extract.stdout.splitlines() if line.startswith("append"))
        # Every marker, not just the first in each docstring: reading only the first left the
        # rest inside its text as a literal `@@`, and 9 of 25 notes were lost that way.
        check("every marker in a docstring is seen", seen == 9, f"saw {seen} of 9\n{extract.stdout}")
        written = tool("notes.py", "extract", "--write", cwd=root)
        check("extraction writes", written.returncode == 0 and "wrote 2 .note files" in written.stdout, written.stdout + written.stderr)

        note_dir = root / "docs" / NOTES / "src" / "demo"
        note_path = note_dir / "thing.py.note"
        check("the tree mirrors the repository", note_path.is_file() and (note_dir / "cli.py.note").is_file(),
              str(list((root / "docs").rglob("*"))))
        note = note_path.read_text(encoding="utf-8") if note_path.is_file() else ""
        # Every kind of symbol keys its note under its own heading, in source order; two markers in one docstring are one note.
        check("every symbol kind keys its note, in source order", note == (
            "## <module>\nmodule-level note: measured 41.2 ms on the reference host\n\n"
            "## WINDOW\nattribute note\n\n"
            "## widen\nfirst note about widen\n\nsecond note about widen\n\n"
            "## _private\na note on a private symbol\n\n"
            "## Reader.read\na note on a method\n\n"
            "## Reader.size\na note on a property\n\n"
            "## Config.flag\na note on a defaulted field\n"), note)
        check("the store holds notes only, no code", "def " not in note and "return" not in note, note)

        source = (root / "src" / "demo" / "thing.py").read_text(encoding="utf-8")
        check("the source keeps its human docstrings", "Return the widened value." in source)
        check("the source keeps no notes", "@@" not in source, source)
        tool_src = (root / "src" / "demo" / "cli.py").read_text(encoding="utf-8")
        # The strip removes the note's lines; the declaration sits after it and must survive,
        # or a tool silently loses the one line that says whether running it is safe.
        check("a tool's `Default:` survives the strip", "Default: dry-run" in tool_src, tool_src)
        check("the inventory still passes",
              tool("tool_inventory.py", "--check", cwd=root).returncode == 0)

        print("\nafter extraction")
        check("nothing is pending", tool("notes.py", "pending", cwd=root).returncode == 0)
        run(["git", "add", "-A"], root, check=True)
        clean = run(["git", "commit", "-m", "clean"], root)
        check("a commit without notes is allowed", clean.returncode == 0,
              clean.stdout + clean.stderr)
        tracked = run(["git", "ls-files"], root).stdout.split()
        check("the notes tree is not tracked",
              not any(t.startswith("docs/") for t in tracked), str(tracked))
        grep = run(["git", "grep", "-q", "module-level note", "HEAD"], root)
        check("no note text reached the repository", grep.returncode != 0)

        pre_commit_leak_leg(root)
        java_leg(root)
        rust_leg(root)

        print("\nthe instruction file's flags")
        # Two ways to name a flag that no tool has, and only one of them is drift: the entry
        # for `cli.py` claims `--imaginary`, while the preamble quotes ripgrep's own `--files`.
        # A check that cannot tell them apart reports the whole document and gets switched off.
        (root / "CLAUDE.md").write_text(
            "# Demo\n\n## Script inventory\n\n"
            "Search it first (`rg --hidden --files scripts`) before writing a command.\n\n"
            "- `cli.py` - demo tool. `--execute` runs it; `--imaginary` narrows it.\n\n"
            "`--gone` was deleted in stage 2 and must not come back.\n\n"
            "## Something else\n\n`--elsewhere` belongs to pytest, not to a tool.\n",
            encoding="utf-8")
        drift = tool("tool_inventory.py", "--check", cwd=root)
        check("a flag no tool defines is reported", "--imaginary" in drift.stdout, drift.stdout)
        check("it exits 1 so a gate can use it", drift.returncode == 1, drift.stdout)
        check("a flag the tool really has is not reported",
              "--execute" not in drift.stdout, drift.stdout)
        check("another command's flag is not read as a claim",
              "--files" not in drift.stdout, drift.stdout)
        check("a flag the prose says was deleted is believed",
              "--gone" not in drift.stdout, drift.stdout)
        check("a flag outside the inventory section is out of scope",
              "--elsewhere" not in drift.stdout, drift.stdout)
        staged_drift = tool("tool_inventory.py", "--check", "--staged", cwd=root)
        check("--staged skips the document entirely",
              "--imaginary" not in staged_drift.stdout, staged_drift.stdout)
        # The dangling check also reads the root CLAUDE.md, a path outside docs/: every per-path
        # helper it reaches must take such a path, or drift dies and the Stop gate goes silent.
        root_drift = tool("docs_drift.py", cwd=root)
        check("docs_drift runs with a root CLAUDE.md present",
              "Traceback" not in root_drift.stderr, root_drift.stderr[-600:])
        (root / "CLAUDE.md").unlink()

        print("\nwhat counts as source")
        # Name rules alone swept gitignored data: 212 of 223 inventoried "tools" on one repo were copies under `private/`.
        with (root / ".gitignore").open("a", encoding="utf-8") as ignore:
            ignore.write("\nprivate/\n.agents/\n")
        tool_text = TOOL_SOURCE.replace("@@ a trap about this tool\n\n", "")
        for rel in ("private/run-01/copy.py", ".agents/skills/query/probe.py"):
            (root / rel).parent.mkdir(parents=True, exist_ok=True)
            (root / rel).write_text(tool_text, encoding="utf-8")
        listed = tool("tool_inventory.py", "--json", cwd=root)
        paths = [row["path"] for row in json.loads(listed.stdout or "[]")]
        check("gitignored data is not inventoried", not any(p.startswith("private/") for p in paths), str(paths))
        check("an ignored .agents/skills tree still is", ".agents/skills/query/probe.py" in paths, str(paths) + listed.stderr)
        sys.path.insert(0, str(TOOLS))
        from _project import code_files, git_checkout
        from _lang import source_suffixes
        py_side = sorted(p.relative_to(root).as_posix() for p in code_files(root, suffixes=source_suffixes()))
        js = run(["node", str(TOOLS.parent / "hooks" / "notes-stop.mjs"), "--code-files", str(root)], root)
        js_side = sorted(json.loads(js.stdout or "null") or [])
        check("the hook's walker agrees with code_files", py_side == js_side, f"py {py_side}\njs {js_side}\n{js.stderr}")
        # The probe must be able to see the difference: outside git (no .git at all) the name-rule walk sweeps it.
        bare = tmp / "bare"
        (bare / "private" / "run-01").mkdir(parents=True)
        (bare / "private" / "run-01" / "copy.py").write_text(tool_text, encoding="utf-8")
        os.environ["GIT_DIR"] = str(tmp / "no-such-git-dir")
        try:
            outside = [p.relative_to(bare).as_posix() for p in code_files(bare)]
        finally:
            del os.environ["GIT_DIR"]
        check("outside git the data copy would be swept", "private/run-01/copy.py" in outside, str(outside))
        shutil.rmtree(root / "private")
        shutil.rmtree(root / ".agents")

        print("\na checkout git cannot read is an error, not a walk")
        # .git points nowhere: git refuses it, so the walk must not stand in for git (it would find lib.rs).
        broken = tmp / "broken"
        broken.mkdir()
        (broken / ".git").write_text("gitdir: /nonexistent\n", encoding="utf-8")
        (broken / "lib.rs").write_text("fn main() {}\n", encoding="utf-8")
        try:
            found = code_files(broken, suffixes=(".rs",))
            outcome = f"walked {[p.name for p in found]}"
        except SystemExit as e:
            outcome = f"raised: {e}"
        check("code_files raises on a .git git cannot read", outcome.startswith("raised"), outcome)
        try:
            outcome = f"answered {git_checkout(broken, 'ls-files')!r}"
        except SystemExit as e:
            outcome = f"raised: {e}"
        check("git_checkout raises on the same checkout", outcome.startswith("raised"), outcome)
        hooked = run(["node", str(TOOLS.parent / "hooks" / "notes-stop.mjs"), "--code-files", str(broken)], broken)
        check("the hook's walker refuses it too", hooked.returncode != 0 and "git cannot read" in hooked.stderr,
              f"rc {hooked.returncode}\n{hooked.stdout}{hooked.stderr}")

        print("\nforeign hook: the block joins it, in the same file")
        # Another tool's shell hook ending in `exit`: the block goes above that exit, or it never runs.
        foreign = "#!/bin/sh\necho ran > foreign.log\nexit ${FOREIGN_RC:-0}\n"
        hook.write_text(foreign, encoding="utf-8", newline="\n")
        check("a foreign hook is reported", "foreign" in tool("git_hooks.py", cwd=root).stdout)
        check("--init adds the block to it", tool("git_hooks.py", "--init", cwd=root).returncode == 0
              and "ok" in tool("git_hooks.py", cwd=root).stdout)
        grown = hook.read_text(encoding="utf-8")
        check("both kept: the foreign body, then the block, then its exit",
              grown.startswith("#!/bin/sh\necho ran > foreign.log\n\n" + BEGIN_LINE + "\n")
              and grown.endswith("\n" + END_LINE + "\nexit ${FOREIGN_RC:-0}\n"), grown)
        (root / "src" / "demo" / "thing.py").write_text("x = 1\n", encoding="utf-8")  # no marker: the gate passes
        run(["git", "add", "src"], root, check=True)
        os.environ["FOREIGN_RC"] = "3"
        try:
            failed = run(["git", "commit", "-q", "-m", "foreign fails"], root)
        finally:
            del os.environ["FOREIGN_RC"]
        check("a failing foreign hook blocks the commit", failed.returncode != 0 and (root / "foreign.log").is_file())
        (root / "foreign.log").unlink(missing_ok=True)
        passed = run(["git", "commit", "-q", "-m", "both pass"], root)
        check("both pass -> the commit lands, the foreign hook ran", passed.returncode == 0 and (root / "foreign.log").is_file(), passed.stderr)
        (root / "foreign.log").unlink(missing_ok=True)

        print("\nthe block's own gate")
        marked = root / "src" / "demo" / "marked.py"
        marked.write_text(SOURCE, encoding="utf-8")  # unextracted markers: the block's gate refuses; the foreign hook passes
        run(["git", "add", "src/demo/marked.py"], root, check=True)
        gate = run(["git", "commit", "-q", "-m", "block fails"], root)
        check("a failing block stops the commit although the foreign hook passes",
              gate.returncode != 0 and (root / "foreign.log").is_file(), gate.stdout + gate.stderr)
        run(["git", "reset", "-q", "--", "src/demo/marked.py"], root, check=True)
        marked.unlink()
        (root / "foreign.log").unlink(missing_ok=True)

        before = hook.read_bytes()
        check("--init again changes nothing", tool("git_hooks.py", "--init", cwd=root).returncode == 0 and hook.read_bytes() == before)
        hook.write_bytes(before.replace(LAUNCH_LINE.encode(), (LAUNCH_LINE + " # edited").encode()))
        check("an edited block is reported stale", "stale" in tool("git_hooks.py", cwd=root).stdout)
        check("--init rewrites the block to its shipped text",
              tool("git_hooks.py", "--init", cwd=root).returncode == 0 and hook.read_bytes() == before)
        check("--uninstall leaves the foreign hook byte for byte", tool("git_hooks.py", "--uninstall", cwd=root).returncode == 0
              and hook.read_bytes() == foreign.encode())
        check("--uninstall refuses a hook without the block", tool("git_hooks.py", "--uninstall", cwd=root).returncode != 0
              and hook.read_bytes() == foreign.encode())
        python_hook = "#!/usr/bin/env python3\nprint('not ours')\n"
        hook.write_text(python_hook, encoding="utf-8", newline="\n")
        refused = tool("git_hooks.py", "--init", cwd=root)
        check("a non-shell pre-commit is refused and left alone",
              refused.returncode != 0 and "refusing" in refused.stdout and hook.read_text(encoding="utf-8") == python_hook,
              refused.stdout + refused.stderr)

        print("\nforeign hook with no exit")
        # Its last command's status is the hook's status. Appended after it, the block must keep that status or the failure passes.
        implicit = '#!/bin/sh\necho ran > foreign.log\n[ "${FOREIGN_RC:-0}" -eq 0 ]\n'
        hook.write_text(implicit, encoding="utf-8", newline="\n")
        tool("git_hooks.py", "--init", cwd=root)
        (root / "src" / "demo" / "implicit.py").write_text("z = 3\n", encoding="utf-8")
        run(["git", "add", "src/demo/implicit.py"], root, check=True)
        os.environ["FOREIGN_RC"] = "3"
        try:
            implicit_fail = run(["git", "commit", "-q", "-m", "implicit fails"], root)
        finally:
            del os.environ["FOREIGN_RC"]
        check("a failing hook with no exit still blocks the commit", implicit_fail.returncode != 0)
        implicit_pass = run(["git", "commit", "-q", "-m", "implicit passes"], root)
        check("and the commit lands when it passes", implicit_pass.returncode == 0, implicit_pass.stderr)
        check("--uninstall returns that hook byte for byte",
              tool("git_hooks.py", "--uninstall", cwd=root).returncode == 0 and hook.read_text(encoding="utf-8") == implicit)
        tool("git_hooks.py", "--init", cwd=root)
        (root / ".git" / "info" / "exclude").write_text("", encoding="utf-8")  # --init's ignore line lives there
        check("an unignored notes tree is reported as leaky",
              "leaky" in tool("git_hooks.py", cwd=root).stdout)

        pool.finish()
    except subprocess.TimeoutExpired as e:
        FAILURES.append(hung("main sequence", e))
        pool and pool.finish()  # the legs' verdicts still count
    finally:
        if pool:
            pool.pool.shutdown(wait=True, cancel_futures=True)  # children still running would lose their tmp
        if args.keep:
            print(f"\nkept: {root}")
        else:
            remove_tree(tmp)

    print(f"\n{'FAILED' if FAILURES else 'OK'} -- {len(FAILURES)} failure(s)")
    for line in FAILURES:
        print(f"  {line}")
    return 1 if FAILURES else 0


if __name__ == "__main__":
    os.environ.setdefault("GIT_TERMINAL_PROMPT", "0")
    for k in SESSION_ENVS:
        os.environ.pop(k, None)  # the legs pin the legacy stamp; seat_leg sets the env for its own calls
    sys.exit(main())
