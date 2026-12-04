// Surface a file's hidden notes at the moment they can still change what happens:
// PreToolUse on Edit/Write (before the change is written) and PostToolUse on Read.
//
// Reads only docs/.agent/hidden-note/.notes-index.json -- no uv, no Python, no griffe. This runs on every
// Read and every Edit, so anything slower than a small JSON read would cost more than the
// notes are worth. The index is rebuilt by notes.py on every write, so it cannot go stale
// relative to the stubs.
//
// Project = notesProject (lib/paths.mjs): the file's own corpus (a worktree maps to its main checkout), else the session's (ev.cwd) when its code root holds the file or the file is in its tree.
// A file of a code root's checkout (or a worktree of it) other than the project's own checkout is keyed @code/<rel>; a project file keeps its project-relative key.
// Each source file of a project with hidden-note/ appends one row to its .hook-log: outcome hit | no-notes | no-index | unmapped | truncated | error:<where>. A failure never blocks an edit: it is logged, and the output stays empty.
//
// Importable: hiddenContext(files, event, cwd, session) for other agent adapters.
// The stdin entry runs only when this file is the process entry point.

import { appendFileSync, existsSync, readFileSync, realpathSync, renameSync, statSync } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { addContext } from "../../../hooks/sticky.mjs";
import { hookError } from "../../../lib/hook-errors.mjs";
import { canonPath, codeKey, docsPaths, notesProject, SOURCE_SUFFIXES } from "../../../lib/paths.mjs";

const TEXT_CAP = 9_500; // injected text, chars; past it the cut symbols are listed and their files marked truncated
const LOG_ROTATE = 1024 * 1024; // .hook-log -> .hook-log.1 at 1 MiB; one rotation kept
const SEP = "\n\n";

const lede = (key, event) =>
  event === "PreToolUse"
    ? `Hidden notes for ${key} -- read before changing it; one may record why the obvious change was already tried and reverted.`
    : `Hidden notes for ${key}.`;

// Index key of file in project, and the checkout it sits in; {outcome} when it has none.
function keyOf(project, file) {
  const ck = codeKey(project, file);
  if (typeof ck === "object") {
    // the project's own checkout keeps project-relative keys; any other checkout of the code root (main or worktree) is @code/
    return ck.checkout === canonPath(project) ? { key: ck.rel, checkout: ck.checkout } : { key: `@code/${ck.rel}`, checkout: ck.checkout };
  }
  if (ck === "unreadable-gitdir") return { outcome: "error:gitdir" };
  // foreign | no-code-root: a file inside the project tree keeps its project-relative key; anywhere else it is not this project's
  const rel = relative(project, file);
  if (rel === "" || isAbsolute(rel) || rel.split(sep)[0] === "..") return { outcome: "unmapped" };
  return { key: rel.split(sep).join("/"), checkout: canonPath(project) };
}

// [symbol, text] pairs the index holds for key. Throws on an unreadable or malformed index (outcome error:index).
function notesOf(indexPath, key) {
  const index = JSON.parse(readFileSync(indexPath, "utf8"));
  if (typeof index !== "object" || index === null || Array.isArray(index)) throw new TypeError("index is not an object");
  const notes = index[key];
  if (notes === undefined) return [];
  if (typeof notes !== "object" || notes === null || Array.isArray(notes)) throw new TypeError(`notes of ${key} are not an object`);
  return Object.entries(notes).map(([name, text]) => [name, text.trim()]); // a non-string text throws here too
}

// One file's outcome and notes: {file, project, key, checkout, outcome, entries}. null: not a source file, or no project to log to.
function record(file, cwd) {
  if (!SOURCE_SUFFIXES.some((s) => file.endsWith(s))) return null;
  const { project, cwdProject, unreadable } = notesProject(file, cwd);
  const logTo = project ?? cwdProject; // unmapped and error rows land in the session's log
  if (!logTo) return null;
  const r = { file, project: logTo, key: null, checkout: null, outcome: null, entries: [] };
  if (project === null) return { ...r, outcome: unreadable ? "error:gitdir" : "unmapped" };
  let m;
  try {
    m = keyOf(project, file);
  } catch {
    return { ...r, outcome: "error:codeKey" };
  }
  if (m.outcome) return { ...r, outcome: m.outcome };
  Object.assign(r, { key: m.key, checkout: m.checkout });
  const index = docsPaths(project).notesIndex;
  if (!existsSync(index)) return { ...r, outcome: "no-index" };
  try {
    r.entries = notesOf(index, m.key);
  } catch {
    return { ...r, outcome: "error:index" };
  }
  return { ...r, outcome: r.entries.length ? "hit" : "no-notes" };
}

// Whole symbols in record order, the lede on each file's first. Keeps the longest prefix whose text plus cut list fits TEXT_CAP;
// the cut symbols are listed after it and their files marked truncated. Body lengths come from prefix sums; the cut list is rebuilt per candidate, cheap for a file's few hundred notes.
function pack(recs, event) {
  const units = [];
  for (const r of recs) {
    r.entries.forEach(([name, text], i) => units.push({ r, name, label: `${r.key} ${name}`, text: `${i ? "" : lede(r.key, event) + SEP}--- ${name}\n${text}` }));
  }
  const at = [0]; // at[k]: length of the first k units joined by SEP
  units.forEach((u, i) => at.push(at[i] + (i ? SEP.length : 0) + u.text.length));
  for (let k = units.length; ; k--) {
    const cut = units.slice(k);
    const footer = cut.length ? `Not shown, over the ${TEXT_CAP}-char cap: ${cut.map((u) => u.label).join("; ")}` : "";
    const total = at[k] + ((at[k] && footer) ? SEP.length : 0) + footer.length;
    if (total <= TEXT_CAP || k === 0) {
      const body = units.slice(0, k).map((u) => u.text).join(SEP);
      return { text: [body, footer].filter(Boolean).join(SEP).slice(0, TEXT_CAP), cut };
    }
  }
}

// One row per file: {time, session, event, file, checkout, outcome}. Only where the project keeps notes (hidden-note/ exists).
function logOutcome(project, row) {
  const dir = docsPaths(project).notes;
  if (!existsSync(dir)) return;
  const log = join(dir, ".hook-log");
  try {
    if (existsSync(log) && statSync(log).size >= LOG_ROTATE) renameSync(log, `${log}.1`);
    appendFileSync(log, `${JSON.stringify(row)}\n`);
  } catch (e) {
    hookError("notes-context.log", e); // the hook output is unaffected
  }
}

// Notes for the files, in order, within TEXT_CAP ("" when none). Each source file of a project logs one outcome row there.
export function hiddenContext(files, event, cwd, session = null) {
  const recs = [];
  for (const file of files) {
    try {
      const r = record(file, cwd);
      if (r) recs.push(r);
    } catch (e) {
      hookError("notes-context", e); // a bug, not a file state: one hook-errors row, the output is unaffected
    }
  }
  const { text, cut } = pack(recs, event);
  for (const u of cut) u.r.outcome = "truncated";
  const time = new Date().toISOString();
  for (const r of recs) logOutcome(r.project, { time, session: session ?? null, event: event ?? null, file: r.file, checkout: r.checkout, outcome: r.outcome });
  return text;
}

// Direct entry only (Claude hook): stdin JSON -> one file -> one envelope. Importing runs nothing.
if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  let raw = "";
  process.stdin.on("data", (c) => (raw += c));
  process.stdin.on("end", () => {
    try {
      const ev = JSON.parse(raw);
      const file = ev?.tool_input?.file_path;
      const text = file ? hiddenContext([file], ev.hook_event_name, ev.cwd, ev.session_id) : "";
      if (text) addContext(ev.hook_event_name, text);
    } catch (e) {
      hookError("notes-context", e); // silent to the turn, logged
    }
    process.exit(0);
  });
}
