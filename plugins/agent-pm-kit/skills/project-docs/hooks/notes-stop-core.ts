// Three checks after a turn: @@ markers out of source comments and into the notes store, the docs corpus against what is true,
// and a reminder to re-check the one_line of a doc or module this turn grew (oneLineCheck). One hook, deliberately.
// Worker session: blocking stale check + pending markers (no missing-gate message) + drift + one_line at Stop. PM session: blocking stale check and pending markers / missing gate sweep (stored in state for the next prompt) at Stop; stored notices (pending markers / missing gate, still-open blocked notes), drift and one_line at the next UserPromptSubmit (`notes-stop.mjs prompt`), see notesStop.
//
// Stop is the right checkpoint rather than PostToolUse on Edit: a bulk rename or a `sed -i`
// run through Bash produces no Edit event at all, so a per-edit hook would miss exactly the
// case it most needs to catch. Stop sees the filesystem after everything has settled.
//
// ! **not two hooks.** Two independent Stop hooks would block twice, cap at six interruptions
// instead of three, and keep two state files neither of which knows the other blocked. So
// there is one block channel, one loop guard, and at most one JSON object on stdout per
// invocation -- a second write is not "two reports", it is malformed output. Notes go first
// because they can lose data (a stranded .note file holds the only copy of a note); drift findings
// are always re-derivable, so they wait for the next turn.
//
// Cost control: each half is skipped unless its own tree exists (drift: the docs/.project-docs opt-in marker), and each has a cheap gate
// ahead of it -- a substring sweep for notes, an mtime fingerprint for drift. Turns that
// touched neither pay a few stats.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { runBounded, runInWorker, type WorkerResult } from "../../../lib/run-tool-core.ts";
import { PLUGIN_ROOT } from "../../../lib/plugin-root.ts";
import { ACTIVE_SECS, PM, WORKER, role, sticky } from "../../../lib/sticky.ts";
import { canonPath, CODE_KEY, DOCS_TABLE, docsPaths, findRoot, indexKey, KEYED_LINE, keyPath, layoutOn, nodeRun, optInLines, projectRoot, projectStateRoot, SOURCE_SUFFIXES } from "../../../lib/paths.ts";
import { hookError } from "../../../lib/hook-errors.ts";
import type { CheckName } from "../../../lib/project-docs/drift.ts";
import { classify, type GateStatus } from "../../../lib/project-docs/gate-block.ts";
import { platformTools, callEvent, renderHookOutput } from "../../../lib/platform/index.ts";
import type { HookCall } from "../../../lib/platform/types.ts";
import { PLATFORM_NAMES, type HookEvent, type PlatformName } from "../../../lib/platform/types.ts";

type ContextOutcome = { kind: "context"; message: string };
type NoticeOutcome = { kind: "notice"; message: string };
type BlockOutcome = { kind: "block"; reason: string };
type MessageOutcome = ContextOutcome | NoticeOutcome;
type Outcome = ContextOutcome | NoticeOutcome | BlockOutcome;
type StopContext = { prefix: string; deadline: number; prompt: boolean; worker: boolean; held: () => Set<string>; own: () => Set<string> };
type EditLogRow = { tool: any; file: any; session: any; transcript: any };
type OneLineSnapshot = { sig: string; one: string | null; parts: string[] };
type StopState = {
  fingerprint?: string;
  checks?: string;
  baseline?: string[];
  failed?: Record<string, { inputs: string; text: string }>;
  blocked?: string[];
  notices?: string[];
  prompt?: { session: string; seen: string[] };
  oneLine?: Record<string, OneLineSnapshot>;
  oneLineSkip?: string;
  [key: string]: any;
};
type Area = { area: string; owner: string };
type NoteStat = { rel: string; size: number; mtimeMs: number };
type DocStat = { p: string; sig: string };

// From the plugin root: it moves per version, so no home-relative path.
const TOOLS = join(PLUGIN_ROOT, "skills", "project-docs", "tools");
const NOTES_TOOL = join(TOOLS, "notes.mjs");
const GATE_TOOL = join(TOOLS, "git_hooks.mjs");

// `data-table` blocks like the rest: a new numeric table without a data file is new drift; the baseline holds the existing ones.
// `module-size` / `module-data` block too (layout v3 Q3): a module doc larger than its code, or holding data, is new drift.
const DRIFT_CHECKS: readonly CheckName[] = ["dangling", "orphan", "uncovered", "paper-source", "duplicate-id", "stale-date", "generated-stale", "data-table", "module-size", "module-data", "kind"];

// Project root and its markers: lib/paths.ts (projectRoot, DOCS_TABLE.ROOT_MARKERS), the same walk as project.ts requireRoot.

// A plain substring sweep, no parser: a false hit (`@@` in a string, a pasted diff) only names one file too many; notes.mjs decides what is really a marker.
// Where annotated code lives. `src/` is the package; `scripts/` is the agent tooling, which
// carries traps worth exactly as much and used to be swept by nothing. A project with neither
// is walked from its root.
// ! **dot-directories stay skipped, by allow-list rather than deny-list.** The junk is
// project-specific and enormous -- measured here: `.venv` 15,516 `.py`, `.uv-python` 1,492,
// `.backup` 550, against 28,546 in the tree -- so a global skill cannot enumerate what to
// exclude, and dropping the dot rule outright would walk all of it on every Stop. It can
// enumerate what to *include*: `.agent` is the house location for agent tools, not a project
// quirk. Skipping it silently is the same defect ripgrep and ruff hit.
// Same rule as `project.ts codeFiles` (codeFiles below), and it has to stay the same: two walkers disagreeing
// about which files are annotatable is how a marker gets written in a place nothing sweeps.
// Subtractive by design -- no tree is named, because naming `src/` is what made the agent
// tooling invisible. `docs/` is pruned because the notes tree lives inside it.
const DOT_DIRS_KEPT = new Set<string>([".agents"]);
const PRUNED = new Set<string>(["__pycache__", "docs"]);

// Git's common dir, where config and hooks live. `.git` is a directory, or a file in a linked worktree (`gitdir: <dir>`); that dir's `commondir`
// names the common dir (a submodule's gitdir has none: it is the common dir). null: no .git at all. A .git that is present but is no gitdir pointer throws:
// null would read as "not a git project" and the gate check would go quiet on a checkout git cannot read.
function commonGitDir(root: string): string | null {
  const dotgit = join(root, ".git");
  if (!existsSync(dotgit)) return null;
  if (statSync(dotgit).isDirectory()) return dotgit;
  const m = readFileSync(dotgit, "utf8").match(/^gitdir:\s*(.+)$/m);
  if (!m) throw new Error(`git cannot read the checkout ${root}: ${dotgit} is a file, not a gitdir pointer`);
  const gitdir = resolve(root, m[1]!.trim());
  const commondir = join(gitdir, "commondir");
  return existsSync(commondir) ? resolve(gitdir, readFileSync(commondir, "utf8").trim()) : gitdir;
}

// Is the pre-commit gate actually installed? Git hooks are per-clone, never committed, and
// gone after a fresh clone -- so the one thing standing between an agent-facing note and the
// repository is also the easiest thing to be silently absent. Nothing else would report it.
//
// Two file reads and no process: this runs on every Stop. `core.hooksPath` is read straight out
// of the config file for the same reason -- spawning `git config` on every turn to learn a
// setting almost nobody sets is the wrong trade.
function gateStatus(root: string): GateStatus | null {
  const common = commonGitDir(root);
  if (!common) return null; // no .git at all: not a git project, nothing to report
  let dir = join(common, "hooks");
  try {
    const cfg = readFileSync(join(common, "config"), "utf8");
    const m = cfg.match(/^\s*hooksPath\s*=\s*(.+)$/m);
    if (m) {
      const p = m[1]!.trim();
      dir = p.match(/^([A-Za-z]:)?[\\/]/) ? p : join(root, p);
    }
  } catch {
    return null;
  }
  let text: string | null = null;
  try {
    text = readFileSync(join(dir, "pre-commit"), "latin1");
  } catch {
    /* no hook */
  }
  return classify(text);
}

function gateMessage(root: string): string | undefined {
  const s = gateStatus(root);
  if (s === null || s === "ok") return undefined;
  const why = s === "missing" ? "no pre-commit hook is installed" : s === "stale" ? "the project-docs gate in pre-commit is out of date" : "the pre-commit hook has no project-docs gate, so the gate may not run";
  return `project-docs: ${why}. An unextracted \`@@\` note may get committed. Install it: \`${nodeRun(GATE_TOOL, "--init")}\``;
}

const keptParts = (parts: string[]): boolean => !parts.some((p) => PRUNED.has(p) || (p.startsWith(".") && !DOT_DIRS_KEPT.has(p)));

// Name-rule walk: the whole rule outside git, and the walk of an ignored kept-dot-dir tree inside it.
function walkFiles(root: string, dir: string, out: string[]): void {
  const stack = [dir];
  while (stack.length) {
    const d = stack.pop()!;
    let entries;
    try {
      entries = readdirSync(d, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      const p = join(d, e.name);
      if (e.isDirectory()) {
        if (keptParts([e.name])) stack.push(p);
      } else {
        out.push(p.slice(root.length + 1).replaceAll("\\", "/"));
      }
    }
  }
}

// Same rule as project.ts codeFiles, which carries the reasoning: in a git work tree, what git considers the project plus
// ignored trees with a kept dot-dir in their own path (`.agents/`); gitignored data (`private/`) is never source.
// Measured on one repo: name rules alone swept 5,484 .py, 5,441 of them under `private/`. ~0.05 s per git call.
// `safe.directory` per call: a UNC checkout is owned by the distro user, and git refuses it without its own path listed.
// A .git that git cannot read throws instead of walking (project.ts): the walk would sweep what git excludes.
// A synchronous git holds this handler's thread, and with it the hook process, past every other bound: its own limit ends it. A quarter of the checks' budget, so a check still has time after one stuck call.
const GIT_TIMEOUT_MS = 30_000;
function gitLs(root: string, args: string[]): string[] | null {
  const done = spawnSync("git", ["-C", root, "-c", `safe.directory=${root}`, "ls-files", "-z", ...args], { encoding: "utf8", windowsHide: true, timeout: GIT_TIMEOUT_MS, maxBuffer: 256 * 1024 * 1024 });
  if (done.status === 0) return done.stdout.split("\0").filter(Boolean);
  if (existsSync(join(root, ".git"))) throw new Error(`git cannot read the checkout ${root}: ${(done.stderr || done.error?.message || "").trim()}`);
  return null; // no .git: not a checkout, so codeFiles walks by name rules
}

function codeFiles(root: string): string[] {
  let rel = gitLs(root, ["--cached", "--others", "--exclude-standard"]);
  if (rel === null) {
    rel = [];
    walkFiles(root, root, rel);
  } else {
    for (const ignored of gitLs(root, ["--others", "--ignored", "--exclude-standard", "--directory"]) || []) {
      const dir = ignored.replace(/\/$/, "");
      if (ignored.endsWith("/") && dir.split("/").some((p) => DOT_DIRS_KEPT.has(p))) walkFiles(root, join(root, dir), rel);
    }
  }
  return rel.filter((p) => SOURCE_SUFFIXES.some((s) => p.endsWith(s)) && keptParts(p.split("/").slice(0, -1)));
}

// Project files: the full sweep, as before. A byte-level test: notes.mjs decides what is really a marker.
function hasMarker(abs: string): boolean {
  try {
    return readFileSync(abs, "utf8").includes("@@");
  } catch {
    return false; // --cached lists a file deleted in the work tree
  }
}

function markedFiles(root: string): string[] {
  return codeFiles(root).filter((p) => hasMarker(join(root, p)));
}

const ALL_EDIT_TOOLS: ReadonlySet<string> = new Set(PLATFORM_NAMES.flatMap((p) => platformTools(p).edit));
const ALL_EDIT_MARKERS: readonly string[] = [...ALL_EDIT_TOOLS].map((t) => JSON.stringify(t));

// Edit-tool rows of the notes-context log (docs/.agent/.hook-log), oldest first. Both generations: a rotation can split one session's rows.
// keep: a substring test before the parse (most rows are Reads, or another session's).
function editRows(root: string, editTools: ReadonlySet<string>, keep: (line: string) => boolean): EditLogRow[] {
  const rows: EditLogRow[] = [];
  const log = docsPaths(root).hookLog;
  for (const name of [`${log}.1`, log]) {
    let text;
    try {
      text = readFileSync(name, "utf8");
    } catch {
      continue;
    }
    for (const line of text.split("\n")) {
      if (!keep(line)) continue;
      let row;
      try {
        row = JSON.parse(line);
      } catch {
        continue; // a torn line from a concurrent append
      }
      if (editTools.has(row.tool)) rows.push(row);
    }
  }
  return rows;
}

// Code-root files (P-c): never swept. A walk of a code root is a UNC walk (841 files ~11 s, A§1), and the only code-root markers this session can have
// written sit in its own Edit/Write targets, which the outcome log names.
function sessionEdits(root: string, sid: string | null | undefined, platform: PlatformName): Set<string> {
  return new Set<string>(
    editRows(root, new Set(platformTools(platform).edit), (l) => l.includes(sid as string))
      .filter((r) => r.session === sid)
      .map((r) => r.file),
  );
}

// Root-relative paths this session wrote (Edit/Write targets under root; a worktree session's corpus edits land in its own docs/.agent member).
function ownFiles(root: string, sid: string | null | undefined, platform: PlatformName): Set<string> {
  const base = `${canonPath(root)}/`;
  return new Set(
    [...(sid ? sessionEdits(root, sid, platform) : [])]
      .filter((f) => typeof f === "string")
      .map(canonPath)
      .filter((f) => f.startsWith(base))
      .map((f) => f.slice(base.length)),
  );
}

const liveAt = (transcript: string, now: number): boolean => {
  try {
    return now - statSync(transcript).mtimeMs < ACTIVE_SECS * 1000;
  } catch {
    return false;
  }
};

// Root-relative paths (`docs/.agent/plan/x.md`, `src/m.py`) whose latest logged writer is another live session: their drift findings and one_line
// reminders are that session's, delivered at its own Stop. Filtered by all platforms' edit tools (not by event name: Antigravity logs edits at PostToolUse,
// and a stopping session may share a corpus with a live writer on another platform). A row without session or transcript (older rows), a writer gone quiet,
// and a file no session logged (a Bash write) stay with whoever stops.
export function heldFiles(root: string, sid: string | null | undefined): Set<string> {
  const base = `${canonPath(root)}/`;
  const latest = new Map<string, EditLogRow>();
  for (const row of editRows(root, ALL_EDIT_TOOLS, (l) => ALL_EDIT_MARKERS.some((m) => l.includes(m)))) {
    const f = typeof row.file === "string" ? canonPath(row.file) : "";
    if (f.startsWith(base)) latest.set(f.slice(base.length), row);
  }
  const now = Date.now(),
    live = new Map<string, boolean>(),
    held = new Set<string>();
  for (const [rel, row] of latest) {
    if (!row.session || row.session === sid || !row.transcript) continue;
    if (!live.has(row.transcript)) live.set(row.transcript, liveAt(row.transcript, now));
    if (live.get(row.transcript)) held.add(rel);
  }
  return held;
}

// One `@code/<rel>` label per notes key that holds a marker (a worktree copy and the primary share their key). Files outside the code root are the sweep's.
function markedCodeFiles(root: string, sid: string | null | undefined, platform: PlatformName): string[] {
  if (!sid) return [];
  const keys = new Set<string>();
  for (const file of sessionEdits(root, sid, platform)) {
    let m;
    try {
      m = indexKey(root, file);
    } catch (e) {
      hookError("notes-stop.code", e); // one unreadable gitdir costs this file, not the sweep
      continue;
    }
    if (typeof m === "object" && m.key.startsWith(CODE_KEY) && hasMarker(file)) keys.add(m.key);
  }
  return [...keys];
}

// The cwd's own checkout when it is a linked worktree of the project or its code root: a worker writes its markers there, not in `root`.
// A code-root worktree on a UNC share is not walked (P-c): its session edits cover it (markedCodeFiles).
function worktreeMarked(root: string, cwd: string | null | undefined): { dir: string | null; keys: string[] } {
  const none: { dir: string | null; keys: string[] } = { dir: null, keys: [] };
  try {
    const dir = cwd ? findRoot(cwd, [DOCS_TABLE.ROOT_MARKERS[1]]) : null;
    if (!dir || !statSync(join(dir, ".git")).isFile()) return none;
    const probe = indexKey(root, join(dir, "_.py"));
    if (typeof probe !== "object" || probe.checkout !== canonPath(dir) || probe.checkout === canonPath(root)) return none;
    if (probe.key.startsWith(CODE_KEY) && probe.checkout.startsWith("//")) return none;
    return {
      dir,
      keys: markedFiles(dir)
        .map((rel) => indexKey(root, join(dir, rel)))
        .filter((k) => typeof k === "object")
        .map((k) => k.key),
    };
  } catch (e) {
    hookError("notes-stop.worktree", e); // an unreadable worktree costs its own sweep, not the stale check
    return none;
  }
}

// The index is untracked: a clone, a checkout or pull of the corpus, or a delete leaves it missing or behind the `.note` files (= #outdated in lib/project-docs/notes.ts),
// and the read hook then serves nothing or old text. A `stale` run rebuilds it.
function noteStats(root: string): NoteStat[] {
  const { notes } = docsPaths(root);
  const rels: string[] = [];
  walkFiles(notes, notes, rels);
  return rels
    .filter((r) => r.endsWith(".note"))
    .sort()
    .map((r) => ({ rel: r, ...statSync(join(notes, r)) }));
}

function indexOutdated(root: string): boolean {
  const stats = noteStats(root);
  if (!stats.length) return false;
  try {
    const index = statSync(docsPaths(root).notesIndex).mtimeMs;
    return stats.some((s) => s.mtimeMs > index);
  } catch {
    return true;
  }
}

// Could any note be stale? Answered from the file-level digests alone, so the common case
// costs a few file reads instead of a `stale` run. Only a file whose bytes moved is worth
// the precise per-symbol comparison, and only annotated files are looked at at all.
// Keys resolve through keyPath, so a `@code/` entry reads the code-root file it names. Before, it read a path that never exists and always said "moved".
function annotatedFilesMoved(root: string): boolean {
  const p = docsPaths(root).notesHashes;
  if (!existsSync(p)) return false;
  const { files = {} } = JSON.parse(readFileSync(p, "utf8")) as { files?: Record<string, string> };
  return Object.entries(files).some(([key, digest]) => {
    const abs = keyPath(root, key);
    if (abs === null || !existsSync(abs)) return true; // no code root, or the file is gone: `stale` says which
    return createHash("sha1").update(readFileSync(abs)).digest("hex").slice(0, 16) !== digest;
  });
}

// Outcomes, not writes. The CLI or an adapter serialises the first one exactly once (see the entry
// block at the bottom); Claude's event-shaped notice is applied there and nowhere else.
// notice -> top-level systemMessage: the user's screen only (hooks docs); the model never sees it.
// context -> Stop hookSpecificOutput.additionalContext: reaches the model and continues the turn once (same loop guards as a block);
// only for a message owed once by state (a one-shot drift line) -- a condition that persists would re-continue every Stop.
function tell(message: string): ContextOutcome {
  return { kind: "context", message };
}

function say(message: string): NoticeOutcome {
  return { kind: "notice", message };
}

// First outcome or undefined. Importable by other agent adapters.
// statePrefix: basename prefix for hook-owned stamps ("" = Claude names; "codex-" -> .codex-notes-stop-state, .codex-drift-state).
// mode: "stop" | "prompt". PM Stop runs the stale check and sweeps pending markers / missing gate into state (with any still-open blocked note); PM "prompt" (UserPromptSubmit context riding the manager's next turn) delivers those stored notices (no file sweep, no git) plus drift and one_line: at Stop notices cannot show on Antigravity and drift/one_line started an extra model turn. A worker gets one prompt (its brief) -> its checks stay at Stop, without missing-gate. Blocking stale checks stay at Stop for both: they can lose data.
export async function notesStop(ev: HookEvent, { statePrefix = "", mode = "stop" }: { statePrefix?: string; mode?: "stop" | "prompt" } = {}): Promise<Outcome | undefined> {
  const root = projectRoot(ev.cwd || process.cwd());
  if (!root) return undefined;
  const pm = pmSession(ev);
  if (mode === "prompt" && !pm) return undefined;
  let held: Set<string> | undefined, own: Set<string> | undefined;
  const ctx: StopContext = {
    prefix: statePrefix,
    deadline: Date.now() + CHECKS_TIMEOUT_MS,
    prompt: mode === "prompt",
    worker: !pm,
    held: () => (held ??= heldFiles(root, ev.sessionId)),
    own: () => (own ??= ownFiles(root, ev.sessionId, ev.platform)),
  };
  if (mode === "prompt") {
    const parts = [notesPrompt(root, ev, ctx), await driftCheck(root, ev, ctx), await oneLineCheck(root, ctx)].filter(Boolean).map((o) => (o as MessageOutcome).message);
    return parts.length ? tell(parts.join("\n\n")) : undefined;
  }
  // Notes first: they are the half that can lose data. A drift finding is recomputed from the
  // corpus on the next turn; a stranded .note file holding the only copy of a note is not.
  const notes = await notesCheck(root, ev, ctx);
  if (pm || notes?.kind === "block") return notes;
  const notesMessage = notes as MessageOutcome | undefined;
  // A worker's notes notice does not skip its drift check (a standing notice, e.g. a missing gate, would skip it at every Stop): a block wins and carries the notice.
  const drift = await driftCheck(root, ev, ctx);
  if (drift?.kind === "block") return notesMessage ? { kind: "block", reason: `${drift.reason}\n\n${notesMessage.message}` } : drift;
  const base = notesMessage && drift ? say(`${notesMessage.message}\n\n${drift.message}`) : (notesMessage ?? drift);
  // The one_line reminder outranks a notice (one object per invocation): its snapshot advances only when it is delivered, so a block above
  // just defers it; a notice it displaces is appended, never dropped (the drift warn is one-shot).
  const nudge = await oneLineCheck(root, ctx);
  if (!nudge) return base;
  return base ? tell(`${(nudge as MessageOutcome).message}\n\n${(base as MessageOutcome).message}`) : nudge;
}

// **This hook no longer extracts.** It used to run `extract --write` at every Stop, and that
// cost more than it bought: extraction strips the marker out of the source, which is an
// external write, so the next edit of that file has to re-read it first -- ~2,000 tokens for
// the median file here and ~70,000 for the largest, paid on a file you had just finished
// editing yourself.
//
// Deferring loses nothing. **An unextracted marker is already the note**, sitting in the
// source where anyone reading the file sees it -- more visible than the store, not less. The
// only thing waiting on extraction is automatic injection when the file is next read.
//
// So extraction moves to boundaries where the write is free or already paid: before a
// compact (the context is being discarded anyway), before a commit, or whenever the work
// reaches a stopping point. This reports; it does not act.
//
// ! do not defer indefinitely. A marker sits in a human-facing doc block (docstring, Javadoc) and is one `--no-verify` from shipping. A session is fine; a month is not.
function pendingMarkersMessage(root: string, ev: HookEvent): string | undefined {
  // Pending markers: a plain substring sweep, no write. Never blocks. Project files: the full sweep; code-root files: this session's edits only.
  const own = worktreeMarked(root, ev.cwd);
  const marked = [...new Set([...markedFiles(root), ...own.keys, ...markedCodeFiles(root, ev.sessionId, ev.platform)])];
  if (!marked.length) return undefined;
  const shown = marked.slice(0, 3).join(", ");
  const worktree = own.keys.length ? ` In this worktree (${own.dir}): run it from there.` : marked.some((m) => m.startsWith(CODE_KEY)) ? " A code-root file in a worktree: `--checkout <worktree>`." : "";
  return `project-docs: ${marked.length} file(s) carry unextracted \`@@\` notes (${shown}${marked.length > 3 ? `, +${marked.length - 3}` : ""}). They are still readable in the source. Run \`${nodeRun(NOTES_TOOL, "extract --write")}\` at a stopping point -- before a commit or a compact.${worktree}`;
}

// PM prompt-side notes: still-open blocked notice from Stop, plus pending markers or missing gate. Each distinct text is delivered once per session (no stale check at prompt).
function notesPrompt(root: string, ev: HookEvent, ctx: StopContext): ContextOutcome | undefined {
  if (!layoutOn(root) || !existsSync(docsPaths(root).notes)) return undefined;
  const stamp = stampPath(root, ctx.prefix);
  const state = existsSync(stamp) ? readStamp(stamp) : {};
  const candidates = (Array.isArray(state.notices) ? state.notices : []).filter((s): s is string => typeof s === "string" && s.length > 0);
  if (!candidates.length) return undefined;

  const sid = ev.sessionId || "_";
  const nextSeen = state.prompt?.session === sid ? [...state.prompt.seen] : [];
  const fresh: string[] = [];
  for (const text of candidates) {
    const id = createHash("sha1").update(text).digest("hex").slice(0, 16);
    if (!nextSeen.includes(id)) {
      nextSeen.push(id);
      fresh.push(text);
    }
  }
  if (fresh.length) writeFileSync(stamp, JSON.stringify({ ...state, prompt: { session: sid, seen: nextSeen } }));
  return fresh.length ? tell(fresh.join("\n\n")) : undefined;
}

async function notesCheck(root: string, ev: HookEvent, ctx: StopContext): Promise<Outcome | undefined> {
  if (!layoutOn(root) || !existsSync(docsPaths(root).notes)) return undefined;

  // Drift in notes that already exist is the half that loses data, so it still blocks, and it
  // goes first: only one JSON object may reach stdout, and a stranded .note file outranks a
  // reminder.
  let openNotice: string | undefined;
  if (annotatedFilesMoved(root) || indexOutdated(root)) {
    const { out: report, failure } = await runCheck(root, ctx, { id: "stale", label: "notes.mjs stale", run: async (ms) => ran(await runInWorker("lib/project-docs/notes.ts", "staleReport", [root], ms)), inputs: () => staleInputs(root) });
    // A run that fails checks nothing, so it is a notes state to repair, never silence.
    let staleOutcome: Outcome | undefined;
    if (failure) {
      staleOutcome = blockOnce(root, failure, `project-docs: \`notes.mjs stale\` failed, so no note is being checked. Repair what it names.\n\n${failure}`, ctx);
    } else if (/^(STALE|STRANDED|LOST)/m.test(report)) {
      // Three losses, one report. STRANDED: a renamed or deleted file leaves its .note file holding
      // the only copy of every note in it. LOST: a symbol renamed in place, which is neither
      // stale nor stranded.
      // A note describing code that no longer exists is worse than no note, and an
      // unreachable one is worse still -- and blocking the stop is the only channel that
      // carries text back. Once per distinct report, so one you choose not to fix cannot
      // trap the turn in a loop.
      staleOutcome = blockOnce(root, report, `project-docs: notes need attention.\n\n${report}`, ctx);
    }
    if (staleOutcome) {
      if (staleOutcome.kind === "block" || ctx.worker) return staleOutcome;
      openNotice = staleOutcome.message;
    }
  }

  if (!ctx.worker) {
    const notices = [openNotice, pendingMarkersMessage(root, ev) ?? gateMessage(root)].filter((s): s is string => typeof s === "string" && s.length > 0);
    const stamp = stampPath(root, ctx.prefix);
    const state = existsSync(stamp) ? readStamp(stamp) : {};
    if (notices.length) {
      writeFileSync(stamp, JSON.stringify({ ...state, notices }));
    } else if (state.notices !== undefined) {
      const { notices: _, ...rest } = state;
      writeFileSync(stamp, JSON.stringify(rest));
    }
    return undefined;
  }

  // Worker at Stop: pending markers only (a worker may not install hooks).
  const msg = pendingMarkersMessage(root, ev);
  return msg ? say(msg) : undefined;
}

// What a `stale` run reads, as a signature: note and source file sets, the code root, the annotated files. A failed run repeats until one of them changes.
function staleInputs(root: string): string {
  const dp = docsPaths(root);
  const sig = (p: string) => {
    try {
      const s = statSync(p);
      return `${s.size}:${s.mtimeMs}`;
    } catch {
      return "-";
    }
  };
  const read = (p: string) => {
    try {
      return readFileSync(p, "utf8");
    } catch {
      return "";
    }
  };
  const hashes = read(dp.notesHashes);
  let annotated: string[] = [];
  try {
    annotated = Object.keys(JSON.parse(hashes).files ?? {});
  } catch {
    /* absent or malformed: the text itself is in the signature */
  }
  const code = keyPath(root, CODE_KEY);
  const walked = code !== null && canonPath(code) !== canonPath(root) && !canonPath(code).startsWith("//") && existsSync(code) ? codeFiles(code) : [];
  return createHash("sha1")
    .update(JSON.stringify([noteStats(root).map((s) => `${s.rel}:${s.size}:${s.mtimeMs}`), hashes, sig(dp.notesIndex), read(join(dp.docs, DOCS_TABLE.CODE_ROOT)), code !== null && existsSync(code), codeFiles(root), walked, annotated.map((key) => sig(keyPath(root, key) ?? ""))]))
    .digest("hex");
}

// One bound for all checks of one invocation, below the hook's own 130 s (lib/hook-handlers.ts): past that the dispatcher ends the handler and nothing is reported.
const CHECKS_TIMEOUT_MS = 120_000;

// err: what the reader gets; cause: its one line for the error log.
type Ran = { ok: true; out: string } | { ok: false; why: string; err: string; cause: string };

/** A check's answer from its worker thread: no process start. A refusal names what to repair; an error comes as its stack, cause first. */
function ran(r: WorkerResult<{ report: string } | { refused: string }>): Ran {
  if (!r.ok) return { ok: false, why: r.failure, err: r.error.slice(0, 2000), cause: r.error.split("\n", 1)[0]! };
  if ("refused" in r.value) return { ok: false, why: "refused", err: r.value.refused, cause: r.value.refused };
  return { ok: true, out: r.value.report.trim() };
}

// The one way this hook runs a check -> {out} | {out: "", failure, repeated}. A failure is logged once and remembered with its inputs:
// the same inputs start no second run and return repeated: true. inputs() is read again after a failed run: `stale` writes files it also reads.
type Check = { id: string; label: string; run: (timeoutMs: number) => Promise<Ran>; inputs: () => string };
async function runCheck(root: string, ctx: StopContext, { id, label, run, inputs }: Check): Promise<{ out: string; failure?: string; repeated?: boolean }> {
  const stamp = stampPath(root, ctx.prefix);
  const state = readStamp(stamp);
  const last = state.failed?.[id];
  if (last && last.inputs === inputs()) return { out: "", failure: last.text, repeated: true };
  const r = await run(Math.max(0, ctx.deadline - Date.now()));
  if (r.ok) {
    if (last) writeFileSync(stamp, JSON.stringify({ ...state, failed: { ...state.failed, [id]: undefined } }));
    return { out: r.out };
  }
  const text = `${label} failed (${r.why}): ${r.err}`;
  hookError(`notes-stop.${id}`, new Error(`${label} failed: ${r.cause}`));
  writeFileSync(stamp, JSON.stringify({ ...state, failed: { ...state.failed, [id]: { inputs: inputs(), text } } }));
  return { out: "", failure: text };
}

// The corpus can only change when a file does, so a Stop after a pure code turn must not pay
// for a scan. Path + size + mtime, never contents: this decides *whether* to look, and
// docs_drift decides what is true.
//
// ! it covers the corpus plus the instruction files drift judges (instructionFiles), not `scripts/`. `orphan` and
// `uncovered` also count a gate manifest or a script as a referrer, so a reference deleted
// *only* from `scripts/` is not noticed until the next document edit. Walking every project's
// `scripts/` on every Stop is the wrong trade for that; `docs_drift` run by hand is exact.
function docsFingerprint(root: string): string | null {
  const parts = docsStats(root).map(({ p, sig }) => `${p}:${sig}`);
  if (!parts.length) return null;
  for (const p of instructionFiles(root)) parts.push(`${p}:${sigOf(p)}`);
  return createHash("sha1").update(parts.sort().join("\n")).digest("hex").slice(0, 16);
}

// = project.ts instructionFiles: root CLAUDE.md / AGENTS.md, .agents/AGENTS.md, .agents/rules/*.md.
function instructionFiles(root: string): string[] {
  const rules = join(root, ".agents", "rules");
  let names: string[] = [];
  try {
    names = readdirSync(rules).filter((n) => n.endsWith(".md"));
  } catch {
    /* no private rules */
  }
  return [join(root, "CLAUDE.md"), join(root, "AGENTS.md"), join(root, ".agents", "AGENTS.md"), ...names.map((n) => join(rules, n))].filter((p) => statSync(p, { throwIfNoEntry: false })?.isFile());
}

// DOCS_TABLE.PAPER_SOURCE as a match on the `source` directory itself, docs-relative posix.
const PAPER_SOURCE_DIR = new RegExp(`^${DOCS_TABLE.PAPER_SOURCE.replace("/**", "").replaceAll(".", "\\.").replace("*", "[^/]+")}$`);

// Every docs/**/*.md (docs/.agent included, other dot-dirs and paper sources skipped, as project.ts corpusDocs) with its stat signature `size:mtime`.
function docsStats(root: string): DocStat[] {
  const out: DocStat[] = [];
  const { docs } = docsPaths(root);
  const stack: string[] = [docs];
  while (stack.length) {
    const dir = stack.pop()!;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      const p = join(dir, e.name);
      if (e.isDirectory()) {
        if (e.name.startsWith(".") && e.name !== DOCS_TABLE.PRIVATE) continue; // docs/.agent is corpus too; other dot-dirs (.git) are not
        if (!PAPER_SOURCE_DIR.test(p.slice(docs.length + 1).replaceAll("\\", "/"))) stack.push(p);
      } else if (e.name.endsWith(".md")) {
        const s = statSync(p);
        out.push({ p, sig: `${s.size}:${s.mtimeMs}` });
      }
    }
  }
  return out;
}

// Baseline key of a finding: its identity, not its wording -- file (line number dropped) + the message's first word (the kind: `links`, `names`,
// `table`, ...) + its backticked targets. A tool release that rewords a message (R16: "anywhere" -> "in the corpus or a declared root") re-fires
// nothing, nor does an edit that only shifts lines. Several findings may share a key (two numeric tables in one file): compared by count per key,
// so a second one is still new. When a key's count rises, every finding with that key is reported: which one is new is unknowable.
export const driftKey = (f: string): string => {
  const m = f.trim().match(/^(\S+?)(?::\d+)?:\s+(\S+)(.*)$/);
  if (!m) return f.trim();
  return [m[1]!, m[2]!.replace(/[`,]/g, ""), ...[...m[3]!.matchAll(/`([^`]*)`/g)].map((t) => t[1]!)].join(" | ");
};

export function freshFindings(findings: string[], baseline: string[]): string[] {
  const count = (list: string[]) => list.reduce((m, f) => m.set(driftKey(f), (m.get(driftKey(f)) || 0) + 1), new Map<string, number>());
  const was = count(baseline),
    now = count(findings);
  return findings.filter((f) => now.get(driftKey(f))! > (was.get(driftKey(f)) || 0));
}

// Opt-in marker: the drift half runs only where `docs/.agent/.project-docs` exists. The hook never writes it (the manager's decision, carried out by `docs_state.mjs init` or
// by hand); one stat decides, so a project that did not opt in gets no run and no file. Whether it is committed is the project's choice.
// Not docs/.drift-state (machine state, rewritten every docs change: unfit to commit) nor a CLAUDE.md field (often local, prose to parse).
const pmSession = (ev: HookEvent): boolean => role(ev) === PM;

async function driftCheck(root: string, ev: HookEvent, ctx: StopContext): Promise<Outcome | undefined> {
  if (!layoutOn(root)) return undefined; // no marker or dispatch-only: no drift (the opt-in question is project-state.mjs prompt)
  const fingerprint = docsFingerprint(root);
  if (!fingerprint) return undefined;

  const statePath = docsPaths(root, ctx.prefix).driftState;
  let state: StopState = { fingerprint: "", baseline: [] };
  try {
    if (existsSync(statePath)) state = JSON.parse(readFileSync(statePath, "utf8")) as StopState;
  } catch {
    /* unreadable state must not stop the check from working */
  }
  if (state.fingerprint === fingerprint) return undefined;

  // Generated blocks (index:, data:) are never written here: drift `generated-stale` reports them, the agent runs the tool's --write.
  const { out, failure, repeated } = await runCheck(root, ctx, { id: "drift", label: "docs_drift", run: async (ms) => ran(await runInWorker("lib/project-docs/drift.ts", "driftFindings", [root, DRIFT_CHECKS], ms)), inputs: () => fingerprint });
  // A check that cannot run must not be mistaken for a clean corpus, but it also must not trap the turn: one notice per input state, never a block.
  // The fingerprint stays put, so the next change to a document retries.
  if (failure) return repeated ? undefined : (ctx.prompt ? tell : say)(`project-docs: the docs check failed, so no document is being checked. It runs again after the next document change.\n\n${failure}`);
  const findings = out.split("\n").filter(Boolean);

  // **The baseline is what makes this a hook rather than a gate.** A project adopting the skill
  // has a standing residue, and blocking on it every turn forever is the failure this was
  // designed around -- so the first run adopts whatever is already there and blocks only on
  // what appears afterwards.
  // A changed check list re-seeds too: a newly added check's standing residue is not new drift.
  const checks = DRIFT_CHECKS.join(",");
  const seeding = !state.fingerprint || state.checks !== checks;
  // Per-file delivery: a finding on a file another live session wrote last is held back for that session's Stop. Its file keeps the old baseline
  // entries, and the fingerprint stays put while any held file's findings differ from them -- advancing it would make the writer's own Stop return
  // early above and lose the finding. A finding with no file goes to whoever stops.
  // A worker's Stop blocks only on files it wrote this session: every other file's findings are held for the PM's next prompt the same way.
  const held = seeding ? new Set<string>() : ctx.held();
  const own = seeding || !ctx.worker ? undefined : ctx.own();
  const isHeld = (f: string): boolean => {
    const p = findingPath(f);
    if (p === undefined) return false;
    const names = [`docs/${p}`, p]; // an instruction file's finding is root-relative (`.agents/rules/x.md`)
    return names.some((n) => held.has(n)) || (own !== undefined && !names.some((n) => own.has(n)));
  };
  const old: string[] = state.baseline || [];
  const heldNow = findings.filter(isHeld),
    heldOld = old.filter(isHeld);
  const holding = freshFindings(heldNow, heldOld).length > 0 || freshFindings(heldOld, heldNow).length > 0;
  const open = findings.filter((f) => !isHeld(f));
  const fresh = seeding
    ? []
    : freshFindings(
        open,
        old.filter((f) => !isHeld(f)),
      );

  // A fixed finding leaves the baseline; one raised and declined joins it, so it is reported
  // once instead of on every document edit. Nothing is stored that cannot be recomputed --
  // docs_drift is read-only and rebuilds the whole set from the corpus.
  // Area ownership: a finding in an area another session owns is that session's to fix -> warn, never block this Stop.
  // ! read the areas before the baseline write: a read that throws after it leaves the fresh findings baselined, never reported.
  const areas = parseAreas(readFileSync(docsPaths(root).optIn, "utf8"));
  // ...state: keeps the one_line snapshot (oneLineCheck)
  writeFileSync(statePath, JSON.stringify({ ...state, fingerprint: holding ? state.fingerprint : fingerprint, checks, baseline: [...open, ...heldOld] }));
  const me = ownerOf(ev.cwd ?? root);
  const theirs = fresh.filter((f) => {
    const o = areaOwner(areas, findingPath(f));
    return o && o !== me;
  });
  const mine = fresh.filter((f) => !theirs.includes(f));
  const warned = theirs.length ? (ctx.prompt ? tell : say)(`project-docs: ${theirs.length} new drift finding(s) in areas another session owns (docs/${DOCS_TABLE.OPT_IN}); not blocking, tell their owner.\n\n${theirs.join("\n")}`) : undefined;
  if (!mine.length) return warned;
  const report = mine.join("\n");
  const n = mine.length;
  const text = `project-docs: docs_drift reports ${n} new finding(s) since the last document change.\n\n${report}`;
  if (ctx.prompt) return tell(warned ? `${text}\n\n${warned.message}` : text); // reported once: the baseline above already holds it
  return blockOnce(root, report, text, ctx);
}

// --- write-time one_line check ---
// A doc or module whose one_line no longer states its whole content is cheapest to fix while that content is still in context, so the Stop
// after the change asks. A reminder (context to the model), never a block: there is no deterministic check an agent could clear, it judges.
// Triggers, each diffed against a per-file snapshot {sig, one, parts} kept under `oneLine` in .drift-state (already ignored by the corpus repo):
//   doc created (docs/**/*.md outside archive/; a new path whose one_line + headings equal a vanished one's is a move, silent);
//   a `##`/`###` heading added to a doc; a top-level def/class added to a .py file that carries a module docstring.
// Once per file per change: the snapshot advances only when the reminder is delivered (a block in front of it defers it). Opted-in projects only; the first run seeds silently.
// Bounded cost, no corpus read: docs = the stat walk the drift fingerprint already pays + one read per changed doc; code = two git calls
// (files differing from HEAD, untracked) + one `git show HEAD:` per changed file with no snapshot yet. Not a docs/.agent HEAD diff: docs-snap
// commits that repo in the same Stop, in parallel. Python only (the module docstring is what tool_inventory reads); a code root elsewhere (.code-root) is not diffed.
const ONE_LINE_FM = /^one_line:[ \t]*(.*?)[ \t]*$/m;
const SECTION_HEAD = /^(#{2,3})[ \t]+(.+?)[ \t]*$/;
const FENCE_MD = /^ {0,3}(`{3,}|~{3,})/;
const PY_SYMBOL = /^(?:async[ \t]+def|def|class)[ \t]+([A-Za-z_]\w*)/gm;
const PY_DOC_OPEN = /^[rRuUbB]{0,2}("""|'''|"|')/;
const SHOWN = 5; // names listed per file in the reminder; the rest as +N

// -> {one: frontmatter one_line | null, parts: ["## H", ...]} (fenced blocks skipped).
export function mdShape(text: string): { one: string | null; parts: string[] } {
  const t = text.replace(/\r\n/g, "\n");
  const end = t.startsWith("---\n") ? t.indexOf("\n---", 3) : -1;
  const parts = [];
  let fence = null;
  for (const ln of t.split("\n")) {
    const f = FENCE_MD.exec(ln);
    if (f) {
      if (!fence) fence = f[1]![0]!;
      else if (f[1]![0] === fence) fence = null;
      continue;
    }
    const h = fence ? null : SECTION_HEAD.exec(ln);
    if (h) parts.push(`${h[1]} ${h[2]}`);
  }
  return { one: end > 0 ? (ONE_LINE_FM.exec(t.slice(0, end))?.[1] ?? null) : null, parts };
}

// -> {one: module docstring first line | null (no docstring), parts: top-level def/class names}. Line-based: a module docstring is the
// first statement, so only blank and `#` lines (shebang, PEP 723 block) may precede it.
export function pyShape(text: string): { one: string | null; parts: string[] } {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  let i = 0;
  while (i < lines.length && (!lines[i]!.trim() || lines[i]!.startsWith("#"))) i++;
  const m = PY_DOC_OPEN.exec(lines[i] ?? "");
  let one = null;
  if (m) {
    const rest = lines[i]!.slice(m[0].length);
    const close = rest.indexOf(m[1]!);
    one = (close >= 0 ? rest.slice(0, close) : rest).trim();
    if (!one && close < 0) one = (lines.slice(i + 1).find((l) => l.trim()) ?? "").split(m[1]!)[0]!.trim();
  }
  return { one, parts: [...text.matchAll(PY_SYMBOL)].map((x) => x[1]!) };
}

// Asynchronous: the prompt event runs this check in the hook's main thread, beside the other handlers.
async function gitList(root: string, args: string[]): Promise<string[]> {
  const done = await runBounded(["git", "-C", root, "-c", `safe.directory=${root}`, ...args, "-z"], { timeoutMs: GIT_TIMEOUT_MS });
  return done.status === 0 ? done.stdout.split("\0").filter(Boolean) : [];
}

async function headText(root: string, rel: string): Promise<string> {
  const done = await runBounded(["git", "-C", root, "-c", `safe.directory=${root}`, "show", `HEAD:${rel}`], { timeoutMs: GIT_TIMEOUT_MS });
  return done.status === 0 ? done.stdout : ""; // untracked or no HEAD: every symbol is new
}

const named = (xs: string[]): string => xs.slice(0, SHOWN).join(", ") + (xs.length > SHOWN ? `, +${xs.length - SHOWN}` : "");
const sigOf = (abs: string): string => {
  const s = statSync(abs);
  return `${s.size}:${s.mtimeMs}`;
};

async function oneLineCheck(root: string, ctx: StopContext): Promise<Outcome | undefined> {
  const dp = docsPaths(root, ctx.prefix);
  if (!layoutOn(root)) return undefined;
  let state: StopState = {};
  try {
    state = JSON.parse(readFileSync(dp.driftState, "utf8")) as StopState;
  } catch {
    /* absent or unreadable: seed */
  }
  const seeding = !state.oneLine || state.oneLineSkip !== DOCS_TABLE.PAPER_SOURCE; // the walk's skip set changed: files new to the walk are not new files
  const old: Record<string, OneLineSnapshot> = state.oneLine ?? {};
  const held = seeding ? new Set<string>() : ctx.held(); // another live session's files keep their old snapshot: the reminder waits for that session's Stop
  const now: Record<string, OneLineSnapshot> = {};
  const hits: string[] = [];
  const created: string[] = [];
  const relOf = (abs: string): string => abs.slice(root.length + 1).replaceAll("\\", "/");

  for (const { p, sig } of docsStats(root)) {
    const rel = relOf(p);
    if (rel.split("/").includes("archive")) continue; // retired: moved there, never written there
    const prev = old[rel];
    if (prev?.sig === sig || held.has(rel)) {
      if (prev) now[rel] = prev;
      continue;
    }
    let shape;
    try {
      shape = mdShape(readFileSync(p, "utf8"));
    } catch {
      continue;
    }
    now[rel] = { sig, ...shape };
    if (!prev) created.push(rel);
    else {
      const added = shape.parts.filter((h) => !prev.parts.includes(h));
      if (added.length) hits.push(`${rel}: new section(s) ${named(added)}`);
    }
  }
  const same = (a: OneLineSnapshot, b: OneLineSnapshot): boolean => a.one === b.one && a.parts.join("\n") === b.parts.join("\n");
  const vanished = Object.entries(old)
    .filter(([rel]) => rel.endsWith(".md") && !(rel in now))
    .map(([, v]) => v);
  for (const rel of created) if (!vanished.some((v) => same(v, now[rel]!))) hits.push(`${rel}: created`);

  const changedPy = new Set((await Promise.all([gitList(root, ["diff", "--name-only", "HEAD"]), gitList(root, ["ls-files", "--others", "--exclude-standard"])])).flat());
  for (const rel of changedPy) {
    if (!rel.endsWith(".py") || !keptParts(rel.split("/").slice(0, -1))) continue;
    const abs = join(root, rel);
    let sig: string, text: string;
    try {
      sig = sigOf(abs);
      text = readFileSync(abs, "utf8");
    } catch {
      continue; // deleted in the work tree
    }
    const prev = old[rel];
    if (prev?.sig === sig || held.has(rel)) {
      if (prev) now[rel] = prev;
      continue;
    }
    const shape = pyShape(text);
    now[rel] = { sig, ...shape };
    const before = prev ? prev.parts : pyShape(await headText(root, rel)).parts;
    const added = shape.parts.filter((s) => !before.includes(s));
    if (shape.one !== null && added.length) hits.push(`${rel}: new symbol(s) ${named(added)}`);
  }

  if (seeding || JSON.stringify(now) !== JSON.stringify(old)) writeFileSync(dp.driftState, JSON.stringify({ ...state, oneLine: now, oneLineSkip: DOCS_TABLE.PAPER_SOURCE }));
  if (seeding || !hits.length) return undefined;
  return tell(
    "project-docs: this turn changed what these files hold. Does each one's `one_line` (for code: the module docstring's first line) " + "still state its whole content? Rewrite it, or split at a seam (skill project-docs). A reminder, nothing blocks; asked once per change.\n" + hits.map((h) => `- ${h}`).join("\n"),
  );
}

// docs/.agent/.project-docs body: one `<docs-relative path prefix> <owner>` per line, plus keyed settings (lib/paths.ts KEYED_LINE): `owner: <name> [<checkout>]` lines (one per checkout's PM, ownerOf)
// and `migration: incremental` (migrationMode); `#` comments and blank lines skipped. Empty file = opted in,
// nothing owned -> every finding is this session's. Longest prefix wins; `plan/` owns plan/x.md, `plan/x.md` owns that file alone.
const OWNER_LINE = /^owner:\s*(\S+)(?:\s+(.+?))?\s*$/i; // name, checkout (absolute or relative to the project root; none = the project root's checkout)
export function parseAreas(text: string): Area[] {
  return optInLines(text)
    .filter((l) => !KEYED_LINE.test(l))
    .map((l) => l.split(/\s+/))
    .filter((p) => p.length >= 2)
    .map((p) => {
      const [area, owner] = p as [string, string];
      return { area: area.replace(/^(\.\/)?(docs\/)?/, ""), owner };
    })
    .sort((a, b) => b.area.length - a.area.length);
}
export const areaOwner = (areas: Area[], rel: string | undefined): string | undefined => (rel === undefined ? undefined : areas.find((a) => rel === a.area || rel.startsWith(a.area.endsWith("/") ? a.area : `${a.area}/`))?.owner);
// Finding line "<path>: ..." -> docs-relative path; docs_drift prints some relative to the repo root (docs/x), some to docs/.
const findingPath = (f: string): string | undefined =>
  f
    .trim()
    .match(/^([^\s:`]+(?:\.\w+|\/)):/)?.[1]
    ?.replace(/^docs\//, "");
// This session's owner name: the first `owner:` line of the project's (shared) .project-docs whose checkout is the checkout at cwd. Per checkout -> per PM:
// each PM works in its own checkout, and the line names its checkout against the main checkout (projectStateRoot), also from a worktree's own corpus.
// Needs no env var (T3 threads cannot set one) and no session id the agent never sees. No matching line -> no identity: every owned area counts as another's (warn), unowned areas still block.
export function ownerOf(cwd: string | null | undefined): string | undefined {
  try {
    const dir = resolve(cwd ?? "");
    const root = projectRoot(dir);
    if (!root) return undefined;
    const checkout = (d: string): string => real(findRoot(d, [DOCS_TABLE.ROOT_MARKERS[1]]) ?? d); // the corpus's own .git is never a checkout (findRoot)
    const mine = checkout(dir);
    for (const l of optInLines(readFileSync(docsPaths(root).optIn, "utf8"))) {
      const m = OWNER_LINE.exec(l);
      if (m && checkout(resolve(projectStateRoot(root), m[2] ?? ".")) === mine) return m[1]!;
    }
    return undefined;
  } catch {
    return undefined;
  }
}
// Canonical real path (true case on Windows), the path itself when it does not exist.
const real = (p: string): string => {
  try {
    return canonPath(realpathSync.native(p));
  } catch {
    return canonPath(p);
  }
};

// One state file for both halves (notes + drift) = one block channel. `docs/.agent/hidden-note` when the project has a notes tree, `docs/.agent/` when it only has a corpus.
function stampPath(root: string, prefix: string): string {
  const dp = docsPaths(root);
  return join(existsSync(dp.notes) ? dp.notes : dp.privateDir, `.${prefix}notes-stop-state`);
}
function readStamp(stamp: string): StopState {
  try {
    return JSON.parse(readFileSync(stamp, "utf8")) as StopState;
  } catch {
    return {}; // absent or unreadable state must not stop the hook from working
  }
}

// Blocking the stop is what makes this a "tidy up before you stop" hook rather than a note for next session: the turn does not end, the reason lands in context, the model fixes it and stops again.
// Each finding blocks once, ever (manager rule req:95): a finding may wait on a manager decision that cannot be made at once, so a repeated block only burns turns.
// Keyed on the report text (sha1), across prompts, stop chains and sessions; a new report = new key = one block. Rounds stay possible: fixing one report can uncover the next.
// Never blocked again != dropped: worker repeats go as systemMessage, PM repeats wait in state for the next prompt; nothing lives in the block itself (unstripped @@ markers stay in the source, stranded .note files on disk, a digest is re-stamped only by an explicit affirmation).
function blockOnce(root: string, key: string, reason: string, ctx: StopContext): Outcome | undefined {
  const stamp = stampPath(root, ctx.prefix);
  const state = readStamp(stamp);
  const blocked = state.blocked ?? [];
  const id = createHash("sha1").update(key).digest("hex").slice(0, 16);
  if (blocked.includes(id)) {
    return say(`project-docs: ${key.split(/\r?\n/)[0]} (blocked once already; still open)`);
  }
  const { notices: _, ...rest } = state;
  writeFileSync(stamp, JSON.stringify({ ...rest, blocked: [...blocked, id] }));
  return { kind: "block", reason };
}

/** codeFiles as JSON, for `notes-stop.mjs --code-files ROOT`: tests/cli/test_docs_gate.mjs holds it and project.ts codeFiles to one list, so "the two walkers agree" is a gate instead of a comment. */
export const codeFilesJson = (root: string): string => JSON.stringify(codeFiles(resolve(root)));

/** Hook event -> one outcome -> one rendered response. args[0] = prompt, else stop. */
export async function main(call: HookCall): Promise<string> {
  try {
    const mode = call.args[0] === "prompt" ? "prompt" : "stop";
    const ev = callEvent(call);
    const outcome = await notesStop(ev, { mode });
    if (!outcome) return "";
    // Header on model-facing text only. A notice goes to the user's screen.
    const noted = (text: string): string => sticky("notes-stop", pmSession(ev) ? PM : WORKER, text);
    return renderHookOutput(call.platform, outcome.kind === "block" ? { kind: "block", reason: noted(outcome.reason) } : outcome.kind === "notice" ? outcome : { kind: "context", event: mode === "prompt" ? "UserPromptSubmit" : "Stop", text: noted(outcome.message) });
  } catch (e) {
    hookError("notes-stop", e); // a broken hook must never trap the turn
    return "";
  }
}
