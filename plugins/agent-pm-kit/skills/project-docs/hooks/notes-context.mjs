import "../../../chunks/chunk-JLRO7XXL.mjs";
import {
  PM,
  WORKER,
  addContext,
  role,
  sticky
} from "../../../chunks/chunk-77LYFTOV.mjs";
import {
  hookError
} from "../../../chunks/chunk-XFH2R724.mjs";
import {
  SOURCE_SUFFIXES,
  canonPath,
  docsPaths,
  indexKey,
  layoutOn,
  notesProject,
  projectRoot
} from "../../../chunks/chunk-5OSVYZTX.mjs";

// plugins/agent-pm-kit/skills/project-docs/hooks/notes-context.mjs
import { appendFileSync, existsSync, readFileSync, renameSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
var TEXT_CAP = 9500;
var LOG_ROTATE = 1024 * 1024;
var SEP = "\n\n";
var lede = (key, event) => event === "PreToolUse" ? `Hidden notes for ${key} -- read before changing it; one may record why the obvious change was already tried and reverted.` : `Hidden notes for ${key}.`;
function keyOf(project, file) {
  const k = indexKey(project, file);
  if (typeof k === "object") return k;
  return { outcome: k === "unreadable-gitdir" ? "error:gitdir" : "unmapped" };
}
function notesOf(indexPath, key) {
  const index = JSON.parse(readFileSync(indexPath, "utf8"));
  if (typeof index !== "object" || index === null || Array.isArray(index)) throw new TypeError("index is not an object");
  const notes = index[key];
  if (notes === void 0) return [];
  if (typeof notes !== "object" || notes === null || Array.isArray(notes)) throw new TypeError(`notes of ${key} are not an object`);
  return Object.entries(notes).map(([name, text]) => [name, text.trim()]);
}
function record(file, cwd) {
  if (!SOURCE_SUFFIXES.some((s) => file.endsWith(s))) return null;
  const { project, cwdProject, unreadable } = notesProject(file, cwd);
  const logTo = project ?? cwdProject;
  if (!logTo || !layoutOn(logTo)) return null;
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
var EDIT_TOOLS = /* @__PURE__ */ new Set(["Edit", "Write", "MultiEdit"]);
function docRecord(file) {
  if (!file.endsWith(".md")) return null;
  const root = projectRoot(dirname(file));
  if (!root || !layoutOn(root)) return null;
  if (!canonPath(file).startsWith(`${canonPath(docsPaths(root).docs)}/`)) return null;
  return { file, project: root, key: null, checkout: null, outcome: "doc", entries: [] };
}
function pack(recs, event) {
  const units = [];
  for (const r of recs) {
    r.entries.forEach(([name, text], i) => units.push({ r, name, text: `${i ? "" : lede(r.key, event) + SEP}--- ${name}
${text}` }));
  }
  const at = [0];
  units.forEach((u, i) => at.push(at[i] + (i ? SEP.length : 0) + u.text.length));
  for (let k = units.length; ; k--) {
    const cut = units.slice(k);
    const footer = cut.length ? `Not shown, over the ${TEXT_CAP}-char cap: ${cut.map((u) => u.name).join("; ")}` : "";
    const total = at[k] + (at[k] && footer ? SEP.length : 0) + footer.length;
    if (total <= TEXT_CAP || k === 0) {
      const body = units.slice(0, k).map((u) => u.text).join(SEP);
      return { text: [body, footer].filter(Boolean).join(SEP).slice(0, TEXT_CAP), cut };
    }
  }
}
function logOutcome(project, row) {
  const dp = docsPaths(project);
  if (!layoutOn(project)) return;
  const log = dp.hookLog;
  try {
    if (existsSync(log) && statSync(log).size >= LOG_ROTATE) renameSync(log, `${log}.1`);
    appendFileSync(log, `${JSON.stringify(row)}
`);
  } catch (e) {
    hookError("notes-context.log", e);
  }
}
function hiddenContext(files, event, cwd, session = null, tool = null, transcript = null) {
  const recs = [];
  for (const file of files) {
    try {
      const r = record(file, cwd) ?? (EDIT_TOOLS.has(tool) ? docRecord(file) : null);
      if (r) recs.push(r);
    } catch (e) {
      hookError("notes-context", e);
    }
  }
  const { text, cut } = pack(recs, event);
  for (const u of cut) u.r.outcome = "truncated";
  const time = (/* @__PURE__ */ new Date()).toISOString();
  for (const r of recs) logOutcome(r.project, { time, session: session ?? null, transcript: transcript ?? null, event: event ?? null, tool: tool ?? null, file: r.file, checkout: r.checkout, outcome: r.outcome });
  return text;
}
function main() {
  let raw = "";
  process.stdin.on("data", (c) => raw += c);
  process.stdin.on("end", () => {
    try {
      const ev = JSON.parse(raw);
      const file = ev?.tool_input?.file_path;
      const text = file ? hiddenContext([file], ev.hook_event_name, ev.cwd, ev.session_id, ev.tool_name, ev.transcript_path) : "";
      if (text) addContext(ev.hook_event_name, sticky("notes-context", role(ev) === PM ? PM : WORKER, text));
    } catch (e) {
      hookError("notes-context", e);
    }
    process.exit(0);
  });
}
main();
export {
  hiddenContext
};
//# sourceMappingURL=notes-context.mjs.map
