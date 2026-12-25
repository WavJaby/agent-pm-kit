// Surface a file's hidden notes at the moment they can still change what happens:
// PreToolUse on Edit/Write (before the change is written) and PostToolUse on Read, Bash and PowerShell (their literal reads).
//
// Reads only docs/.agent/hidden-note/.notes-index.json -- no process start, no parser. This runs on every
// Read and every Edit, so anything slower than a small JSON read would cost more than the
// notes are worth. Its names are note keys, `<key path>#<symbol>`. The index is rebuilt by notes.mjs on every write, so it cannot go stale
// relative to the .note files.
//
// Project = notesProject (lib/paths.ts): the file's own corpus (a worktree maps to its main checkout), else the session's (ev.cwd) when its code root holds the file or the file is in its tree.
// Key = indexKey (lib/paths.ts): @code/<rel> for a checkout or worktree of a declared code root other than the project; project-relative for the project's own checkouts and worktrees.
// Each source file, and each corpus .md an Edit/Write/MultiEdit targets, appends one row to its project's docs/.agent/.hook-log (where docs/.agent exists):
// {time, session, transcript, event, tool, file, checkout, outcome}; outcome hit | no-notes | no-index | unmapped | truncated | error:<where> | doc (a corpus .md, no notes lookup).
// tool = the tool name (Edit, Write, MultiEdit, Read, Bash, PowerShell). notes-stop reads the edit rows: this session's, for the code-root files it must check for @@ markers (P-c);
// every session's, for the latest writer of a file -- a file another live session (transcript recently written) wrote is that session's to be reminded of.
// A failure never blocks an edit: it is logged, and the output stays empty.
//
// Importable: hiddenContext(files, event, cwd, session, tool, transcript) for other agent adapters.
// notes-context.mjs is the stdin entry; this module is import-safe.

import { appendFileSync, existsSync, readFileSync, renameSync, statSync } from "node:fs";
import { dirname } from "node:path";
import { PM, WORKER, contextOutput, role, sticky } from "../../../lib/sticky.ts";
import { hookError } from "../../../lib/hook-errors.ts";
import { platformTools, callEvent } from "../../../lib/platform/index.ts";
import type { HookCall, PlatformName } from "../../../lib/platform/types.ts";
import { canonPath, docsPaths, indexKey, layoutOn, notesProject, projectRoot, SOURCE_SUFFIXES } from "../../../lib/paths.ts";

const TEXT_CAP = 8_500; // injected text, chars: Claude Code moves a context text past 10,000 into a file, and the pace or dispatch text of the same event shares it; past it the cut symbols are listed and their files marked truncated
const LOG_ROTATE = 1024 * 1024; // .hook-log -> .hook-log.1 at 1 MiB; one rotation kept
const SEP = "\n\n";

type NoteEntry = [string, string];
type RecordResult = { file: string; project: string; key: string | null; checkout: string | null; outcome: string; entries: NoteEntry[] };
type RecordDraft = Omit<RecordResult, "outcome"> & { outcome: string | null };
type KeyResult = { key?: string; checkout?: string; outcome?: string };
type PackUnit = { r: RecordResult; name: string; text: string };
type OutcomeRow = { time: string; session: string | null; transcript: string | null; event: string | null; tool: string | null; file: string; checkout: string | null; outcome: string };

const lede = (key: string | null, event: string | null | undefined) => (event === "PreToolUse" ? `Hidden notes for ${key} -- read before changing it; one may record why the obvious change was already tried and reverted.` : `Hidden notes for ${key}.`);

// Index key of file in project, and the checkout it sits in; {outcome} when it has none. The rule is indexKey's (lib/paths.ts).
function keyOf(project: string, file: string): KeyResult {
  const k = indexKey(project, file);
  if (typeof k === "object") return k;
  return { outcome: k === "unreadable-gitdir" ? "error:gitdir" : "unmapped" };
}

// [symbol, text] pairs the index holds for key. Throws on an unreadable or malformed index (outcome error:index).
function notesOf(indexPath: string, key: string): NoteEntry[] {
  const index = JSON.parse(readFileSync(indexPath, "utf8"));
  if (typeof index !== "object" || index === null || Array.isArray(index)) throw new TypeError("index is not an object");
  const notes = index[key];
  if (notes === undefined) return [];
  if (typeof notes !== "object" || notes === null || Array.isArray(notes)) throw new TypeError(`notes of ${key} are not an object`);
  return Object.entries(notes as Record<string, string>).map(([name, text]): NoteEntry => [name, text.trim()]); // a non-string text throws here too
}

// One file's outcome and notes: {file, project, key, checkout, outcome, entries}. null: not a source file, or no project to log to.
function record(file: string, cwd: string | null | undefined): RecordResult | null {
  if (!SOURCE_SUFFIXES.some((s) => file.endsWith(s))) return null;
  const { project, cwdProject, unreadable } = notesProject(file, cwd);
  const logTo = project ?? cwdProject; // unmapped and error rows land in the session's log
  if (!logTo || !layoutOn(logTo)) return null; // layout off (dispatch-only) or no marker: no notes, no .hook-log row
  const r: RecordDraft = { file, project: logTo, key: null, checkout: null, outcome: null, entries: [] };
  if (project === null) return { ...r, outcome: unreadable ? "error:gitdir" : "unmapped" };
  let m;
  try {
    m = keyOf(project, file);
  } catch {
    return { ...r, outcome: "error:codeKey" };
  }
  if (m.outcome) return { ...r, outcome: m.outcome };
  Object.assign(r, { key: m.key!, checkout: m.checkout! });
  const index = docsPaths(project).notesIndex;
  if (!existsSync(index)) return { ...r, outcome: "no-index" };
  try {
    r.entries = notesOf(index, m.key!);
  } catch {
    return { ...r, outcome: "error:index" };
  }
  return { ...r, outcome: r.entries.length ? "hit" : "no-notes" };
}

// A corpus .md an edit targets: a doc row for the project whose docs/ holds it (its layout must be on). null: not .md, or outside every corpus's docs/.
// A worktree's own docs/ maps to the main checkout's project but is not under its docs/: no row (the Stop hook diffs the main checkout's corpus only).
function docRecord(file: string): RecordResult | null {
  if (!file.endsWith(".md")) return null;
  const root = projectRoot(dirname(file));
  if (!root || !layoutOn(root)) return null;
  if (!canonPath(file).startsWith(`${canonPath(docsPaths(root).docs)}/`)) return null;
  return { file, project: root, key: null, checkout: null, outcome: "doc", entries: [] };
}

// Whole symbols in record order, the lede on each file's first. Keeps the longest prefix whose text plus cut list fits TEXT_CAP;
// the cut symbols are listed after it and their files marked truncated. Body lengths come from prefix sums; the cut list is rebuilt per candidate, cheap for a file's few hundred notes.
function pack(recs: RecordResult[], event: string | null | undefined) {
  const units: PackUnit[] = [];
  for (const r of recs) {
    r.entries.forEach(([name, text], i) => units.push({ r, name, text: `${i ? "" : lede(r.key, event) + SEP}--- ${name}\n${text}` }));
  }
  const at = [0]; // at[k]: length of the first k units joined by SEP
  units.forEach((u, i) => at.push(at[i]! + (i ? SEP.length : 0) + u.text.length));
  for (let k = units.length; ; k--) {
    const cut = units.slice(k);
    const footer = cut.length ? `Not shown, over the ${TEXT_CAP}-char cap: ${cut.map((u) => u.name).join("; ")}` : "";
    const total = at[k]! + (at[k]! && footer ? SEP.length : 0) + footer.length;
    if (total <= TEXT_CAP || k === 0) {
      const body = units
        .slice(0, k)
        .map((u) => u.text)
        .join(SEP);
      return { text: [body, footer].filter(Boolean).join(SEP).slice(0, TEXT_CAP), cut };
    }
  }
}

// One row per file: {time, session, transcript, event, tool, file, checkout, outcome}. Only where the project's layout is on.
function logOutcome(project: string, row: OutcomeRow) {
  const dp = docsPaths(project);
  if (!layoutOn(project)) return;
  const log = dp.hookLog;
  try {
    if (existsSync(log) && statSync(log).size >= LOG_ROTATE) renameSync(log, `${log}.1`);
    appendFileSync(log, `${JSON.stringify(row)}\n`);
  } catch (e) {
    hookError("notes-context.log", e); // the hook output is unaffected
  }
}

// Notes for the files, in order, within TEXT_CAP ("" when none). Each source file of a project, and each corpus .md an edit tool targets, logs one row there.
export function hiddenContext(files: string[], event: string | undefined, cwd: string | null | undefined, session: string | null = null, tool: string | null = null, transcript: string | null = null, platform: PlatformName = "claude"): string {
  const isEdit = tool !== null && platformTools(platform).edit.includes(tool);
  const recs: RecordResult[] = [];
  for (const file of files) {
    try {
      const r = record(file, cwd) ?? (isEdit ? docRecord(file) : null);
      if (r) recs.push(r);
    } catch (e) {
      hookError("notes-context", e); // a bug, not a file state: one hook-errors row, the output is unaffected
    }
  }
  const { text, cut } = pack(recs, event);
  for (const u of cut) u.r.outcome = "truncated";
  const time = new Date().toISOString();
  for (const r of recs) logOutcome(r.project, { time, session: session ?? null, transcript: transcript ?? null, event: event ?? null, tool: tool ?? null, file: r.file, checkout: r.checkout, outcome: r.outcome });
  return text;
}

// The adapter's paths (ev.tool.paths) -> one envelope.
export function main(call: HookCall): string {
  try {
    const ev = callEvent(call);
    const files = [...(ev.tool?.paths ?? [])];
    const text = files.length ? hiddenContext(files, ev.event, ev.cwd, ev.sessionId, ev.tool?.name, ev.transcript?.ref, call.platform) : "";
    if (text) return contextOutput(ev, sticky("notes-context", role(ev) === PM ? PM : WORKER, text));
  } catch (e) {
    hookError("notes-context", e); // silent to the turn, logged
  }
  return "";
}
