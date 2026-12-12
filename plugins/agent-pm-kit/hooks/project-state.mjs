// SPDX-License-Identifier: MIT
// PM-state hooks of a project whose docs/.agent exists (README graph-state Q2, Q4, Q8); workers get nothing (no manager messages, no project state to carry).
// session-start (SessionStart startup|resume|clear|compact): injects `docs_state.py show` + `context_usage.py --state` + the PM's transcript path (the argument of `pending`); the project's state is derived, never a file the PM keeps. No ledger needed: a project without one shows what `show` can derive.
// pre-compact (PreCompact): guidance text for the compaction summary (thread only; state is re-derived after it).
// Manager-request gate, projects with the state marker only (otherwise no output, no block):
// stop (Stop): blocks once per manager message key since the opt-in instant (the ledger's `optin` row) that has no ledger `msg` row (sticky.managerMessages minus recorded keys), naming the keys not blocked before; a key blocked once never blocks again (req:95: its record may wait on a manager decision, a repeat only burns turns). It stays visible: `pending` / `docs_state.py show --clean --session <id> --messages` and the prompt hint.
// prompt (UserPromptSubmit): no state store in a git project -> the per-project question (I6, offer), once per project (project-docs-asked.json). Else injects the current message's key as additionalContext, found by the same managerMessages the Stop gate uses (sticky.promptMessage), so the PM can record in the same turn. A typed prompt is keyed by its promptId = payload prompt_id, so its hint needs no written record; an unwritten steer / not a manager message -> no hint, Stop blocks once per key.
// pending <transcript> (CLI): the unrecorded keys, one per line, for `docs_state.py show --clean --session <id> --messages <keys>` (the PM's clean-point check, no hook payload). Run from inside the project.
// Failure policy: any error in a hook mode -> exit 0, logged (lib/hook-errors.mjs): the gate fails open, visibly; a compaction is never blocked.
// Usage: node project-state.mjs session-start|pre-compact|stop|prompt < hook-payload.json ; node project-state.mjs pending <transcript.jsonl>
import { spawnSync } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { hookError } from "../lib/hook-errors.ts";
import { DOCS_TABLE, docsPaths, optInAt, projectRoot, stateOn, stateRoot } from "../lib/paths.ts";
import { runTool } from "../lib/run-tool.mjs";
import { readLedger } from "../lib/dispatch-log.mjs";
import { PM, addContext, block, isDelegatedThread, managerMessages, promptMessage, readPayload, role, sticky } from "../lib/sticky.ts";
import { paceBand, resetPromptState } from "../lib/pace.mjs";

const SELF = fileURLToPath(import.meta.url);
const STATE_PY = fileURLToPath(new URL("../skills/project-docs/tools/docs_state.py", import.meta.url));
const USAGE_PY = fileURLToPath(new URL("../skills/delegation-orchestrator/scripts/context_usage.py", import.meta.url));
// Each tool's output is bounded by the tool itself (docs_state show --max-chars 6000, context_usage ~3000), so header + both stay under the 10,000-character hook output cap; the two timeouts sum under hooks.json's 45 s.
const TOOL_TIMEOUT_MS = 20_000;
const SESSION_BLOCK_DIFF_LIMIT = 0.7;
const SESSION_BLOCK_RETENTION_MS = 30 * 24 * 60 * 60 * 1000; // Expiry costs one full block; this bounds disk use without changing correctness.
// PreCompact stdout becomes summary instructions (10,000-character cap per hook).
const GUIDANCE =
  "PM: project state (open items, manager requests, running workers, merges owed, worktrees) is derived from docs/.agent by `docs_state.py show` and from the session by `context_usage.py --state`, and re-injected after this compaction by the SessionStart hook; no file carries it. " +
  "The summary carries the current conversation thread only (what the Manager asked last, in their words; what is half-done in this turn). Do not copy worker lists, land queues, quota or disk state into it.";
const REASON_TEXT_CHARS = 80; // enough to recognise the message in the block reason, not to restate it
const REC_SHAPE = '{"msgs": {"<key>": null | [{"text"?: "<request>", "ref"?: "req:<n>", "from"?: "req:<k>", "at"?: "<section>", "record"?: "<decision>", "new"?: "<why>", "also"?: ["<key>"]}]}, "fold"?: {"req:<k>": "req:<m>"}}';

/** {rows, since} of the project at cwd when its state marker exists and its ledger holds an `optin` row, else null: `since` = the opt-in instant (`optInAt`), the first message the gate checks. No row (a pre-0.1.22 project): nothing is gated until migration 0.1.22_optin_row writes it. */
export function adoption(cwd) {
  const root = projectRoot(cwd);
  if (root === null || !stateOn(root)) return null;
  const rows = readLedger(docsPaths(root).ledger);
  const since = optInAt(rows);
  return since === null ? null : { rows, since };
}

/** Manager messages since `since` whose key has no ledger `msg` row, in transcript order. */
export function unrecorded(transcriptPath, rows, since) {
  const recorded = new Set(rows.filter((r) => r.t === "msg").map((r) => r.key));
  return managerMessages(transcriptPath, since).filter((m) => !recorded.has(m.key));
}

/** Keys the Stop gate has blocked on, ever (one block per key). Per OS user: message keys are session-scoped, so one file serves every project. */
export const blockedFile = () => join(stateRoot(), "project-state-blocked.json");

/** The missing messages not blocked on before; records them as blocked. Unreadable state -> treated as empty (a repeat block, never a lost one). */
function firstBlocks(missing) {
  let seen = [];
  try { seen = JSON.parse(readFileSync(blockedFile(), "utf8")); } catch { /* absent or unreadable */ }
  const fresh = missing.filter((m) => !seen.includes(m.key));
  if (fresh.length) {
    mkdirSync(dirname(blockedFile()), { recursive: true });
    writeFileSync(blockedFile(), JSON.stringify([...seen, ...fresh.map((m) => m.key)]));
  }
  return fresh;
}

/** The Stop block reason: the missing keys with the start of each message, and the `rec` input shape. */
export function blockReason(missing) {
  const list = missing.map((m) => `${m.key} ${JSON.stringify(m.text.replace(/\s+/g, " ").slice(0, REASON_TEXT_CHARS))}`).join("; ");
  return `unrecorded manager messages: ${list}. Record them now with one docs_state.py rec call (stdin JSON; null = opens and decides nothing, a pure question answered this turn too; approve or pick, option answers too = ref + record; item = text (new ask, one request per ask; refused near an earlier request or with record, unless new = why) | ref (existing: + text = reword, alone = question or repeat, opens nothing) | from (split part, two or more per request); at only with record; fold = duplicate; also = earlier keys of the same request): ${REC_SHAPE}`;
}

// Stop gate, T3 PM session (context_usage.t3_thread): at the land or stop band with no /compact queued since the last compaction, block once per band per compaction with that band's exact-call text. The band is the one pace.mjs stored (context_usage's own text; no python here).
const BAND_NAME = /(?:^|: )(land|stop): /; // band texts start with their name (context_usage BANDS, T3_RULES)
const TAIL_BYTES = 4 << 20; // a hook never reads a whole transcript; a queued /compact and the last compaction sit in its tail

/** The PM's own thread id in a T3 PM session, else "" (context_usage.t3_thread in JS): T3CODE_THREAD_ID set, not a delegated thread, unless setup.json records t3: false. */
export function t3Thread(env = process.env) {
  const thread = env.T3CODE_THREAD_ID ?? "";
  if (!thread || isDelegatedThread(env)) return "";
  let setup = {};
  try { setup = JSON.parse(readFileSync(join(stateRoot(), "setup.json"), "utf8").replace(/^﻿/, "")); } catch { /* absent: the T3 default */ }
  return setup.t3 === false ? "" : thread;
}

/** The transcript's last TAIL_BYTES as lines; the first may be cut (JSON.parse skips it). */
function tailLines(path) {
  const size = statSync(path).size;
  const len = Math.min(size, TAIL_BYTES);
  const buf = Buffer.alloc(len);
  const fd = openSync(path, "r");
  try { readSync(fd, buf, 0, len, size - len); } finally { closeSync(fd); }
  return buf.toString("utf8").split("\n");
}

const parseLine = (line) => { try { return JSON.parse(line); } catch { return null; } };

/** Scan back from the end; the first of: this thread's own t3_thread_send tool_use with message /compact (queued), or the last main-thread compact_boundary ({stamp, epoch}). Neither -> nothing queued, no boundary. */
export function compactState(path, thread) {
  const lines = tailLines(path);
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    if (line.includes('"compact_boundary"')) {
      const o = parseLine(line);
      if (o?.subtype === "compact_boundary" && !o.isSidechain) return { queued: false, boundary: { stamp: o.timestamp ?? "?", epoch: Date.parse(o.timestamp) / 1000 } };
    } else if (line.includes('"/compact"') && line.includes("t3_thread_send")) {
      const content = parseLine(line)?.message?.content;
      if (Array.isArray(content) && content.some((c) => c?.type === "tool_use" && /t3_thread_send$/.test(c.name ?? "") && c.input?.threadId === thread && String(c.input?.message ?? "").trim() === "/compact")) return { queued: true, boundary: null };
    }
  }
  return { queued: false, boundary: null };
}

/** The Stop gate's block reason for a T3 PM session at the land or stop band with no /compact queued since the last compaction; "" when silent: not T3, no transcript or measure, another band, the measure older than the last compaction, queued, or blocked before for this band and compaction. */
export function compactBlock(p, env = process.env) {
  const thread = t3Thread(env);
  if (!thread || !p.transcript_path) return "";
  const m = paceBand(p.session_id);
  if (!m || typeof m.band !== "string" || !BAND_NAME.test(m.band)) return "";
  const { queued, boundary } = compactState(p.transcript_path, thread);
  if (queued || (boundary && boundary.epoch > m.t)) return "";
  if (!firstBlocks([{ key: `compact:${p.session_id}:${m.band.split(":")[0]}:${boundary?.stamp ?? "none"}` }]).length) return "";
  return `no /compact queued since the last compaction, at the band: ${m.band}. Or, when the work in flight needs more room, extend this session instead: \`context_usage.py --extend K --session ${p.session_id}\` (K in thousand tokens), stating the size and reason.`;
}

/** Projects already asked (I6), keyed by repo root; in the plugin state root, never in the project. Value {v, date}; a bare date string = asked with the pre-I6 text. */
export const askedFile = () => join(stateRoot(), "project-docs-asked.json");
const ASK_VERSION = 2; // Q5 (req:130): a root asked with an older text gets the I6 text once more, then holds this version -> never again
const DOCS_SITE = [/^mkdocs\.ya?ml$/, /^docusaurus\.config\./]; // + docs/conf.py (Sphinx), checked by path
const DOCS_STATE_PY = fileURLToPath(new URL("../skills/project-docs/tools/docs_state.py", import.meta.url));

/** Does the project keep its own docs: Markdown tracked under docs/ (outside docs/.agent) or a docs-site config? -> recommend dispatch-only. */
function ownDocs(root) {
  if (existsSync(join(root, "docs", "conf.py"))) return true;
  try { if (readdirSync(root).some((n) => DOCS_SITE.some((re) => re.test(n)))) return true; } catch { /* unreadable root: no evidence */ }
  const r = spawnSync("git", ["ls-files", "-z", "--", "docs"], { cwd: root, encoding: "utf8", windowsHide: true, timeout: 5000 });
  return (r.stdout ?? "").split("\0").some((f) => f.endsWith(".md") && !f.startsWith(`docs/${DOCS_TABLE.PRIVATE}/`));
}

/** I6 text; `full` first unless the project keeps its own docs. */
export function offerText(dispatchFirst) {
  const full = `full: request ledger and item state plus project-docs (a private docs corpus in \`docs/.agent/\`, drift checks, hidden notes; optional pre-commit gate)`;
  const disp = "dispatch-only: request ledger, item state and the Stop gate only, in `docs/.agent/` (git-ignored, no Markdown); your `docs/` and docs tooling are never read as ours or written";
  const [a, b] = dispatchFirst ? [`${disp} (recommended: this project keeps its own docs)`, full] : [`${full} (recommended)`, disp];
  const cmd = (o) => (o === full ? `\`uv run "${DOCS_STATE_PY}" init\` (+ \`--gate\` on a yes to the gate)` : `\`uv run "${DOCS_STATE_PY}" init --layout off\``);
  return "agent-pm-kit: this project has no project state yet (no `docs/.agent/.project-docs`), so no request ledger, item state or Stop gate on unrecorded messages runs here. "
    + `The manager picks one; ask in this turn's closing message: (1) ${a}; (2) ${b}; (3) neither. On (1): ${cmd(dispatchFirst ? disp : full)}; on (2): ${cmd(dispatchFirst ? full : disp)}. `
    + "Nothing is created without the answer. Asked once per project.";
}

/** The I6 notice for a git project with no marker, once per project (ASK_VERSION); else undefined. Cheapest test first. */
export function offer(cwd) {
  const root = projectRoot(resolve(cwd ?? process.cwd()));
  if (root === null || stateOn(root) || !existsSync(join(root, ".git"))) return undefined;
  let asked = {};
  try { asked = JSON.parse(readFileSync(askedFile(), "utf8")); } catch { /* absent or unreadable: nothing asked yet */ }
  if (asked[root]?.v >= ASK_VERSION) return undefined;
  mkdirSync(stateRoot(), { recursive: true });
  writeFileSync(askedFile(), JSON.stringify({ ...asked, [root]: { v: ASK_VERSION, date: new Date().toISOString().slice(0, 10) } }));
  return offerText(ownDocs(root));
}

/** Root of the project at cwd when its state store is on (stateOn), else null. */
function storeRoot(cwd) {
  const root = projectRoot(resolve(cwd ?? process.cwd()));
  return root !== null && stateOn(root) ? root : null;
}

/** stdout of a project tool run at root, or the reason it did not produce any (fails open: the reason is the text). */
function tool(name, script, args, root) {
  const r = runTool(script, args, { cwd: root, encoding: "utf8", timeout: TOOL_TIMEOUT_MS, windowsHide: true });
  if (r.error) return `${name} not run: ${r.error.code ?? r.error.message}`;
  if (r.status !== 0) return `${name} failed (rc=${r.status}): ${(r.stderr ?? "").trim().split("\n").pop()}`;
  return r.stdout.trim();
}

function blockChanges(previous, current) {
  const unmatched = (lines, other) => {
    const counts = new Map();
    for (const line of other) counts.set(line, (counts.get(line) ?? 0) + 1);
    return lines.filter((line) => {
      const n = counts.get(line) ?? 0;
      if (n) { counts.set(line, n - 1); return false; }
      return true;
    });
  };
  const oldLines = previous.split(/\r?\n/), newLines = current.split(/\r?\n/);
  const added = unmatched(newLines, oldLines), gone = unmatched(oldLines, newLines);
  if (!added.length && !gone.length) return "Project state: unchanged since the previous SessionStart.";
  const changes = ["Project state changes since the previous SessionStart:", ...added.map((line) => `+ ${line}`), ...gone.map((line) => `gone: ${line}`)].join("\n");
  return changes.length > current.length * SESSION_BLOCK_DIFF_LIMIT ? current : changes;
}

/** One per-session block; resume emits only its diff when that is shorter than the full block. */
export function sessionBlock(sessionId, source, current) {
  const valid = /^[0-9a-f-]{36}$/.test(sessionId ?? "");
  const dir = join(stateRoot(), "cache", "project-state");
  const file = valid ? join(dir, `${sessionId}.json`) : null;
  let previous = null;
  if (file) {
    try {
      const state = JSON.parse(readFileSync(file, "utf8"));
      if (typeof state?.block === "string") previous = state.block;
    } catch { /* missing or broken state means the full block */ }
  }
  const output = source === "resume" && previous !== null ? blockChanges(previous, current) : current;
  if (file) {
    try {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, JSON.stringify({ block: current }));
    } catch { /* state failure must not silence the derived block */ }
  }
  cleanSessionBlocks(dir, valid ? sessionId : null, Date.now());
  return output;
}

function cleanSessionBlocks(dir, currentSessionId, now) {
  let names;
  try { names = readdirSync(dir); } catch { return; }
  for (const name of names) {
    if (!/^[0-9a-f-]{36}\.json$/.test(name)) continue;
    if (name === `${currentSessionId}.json`) continue;
    const file = join(dir, name);
    try {
      if (now - statSync(file).mtimeMs > SESSION_BLOCK_RETENTION_MS) unlinkSync(file);
    } catch { /* stale cleanup is best effort */ }
  }
}

/** SessionStart: project state and the transcript path used by the clean-point check. */
export function sessionStart(p, root, runProjectTool = tool) {
  if (p.source !== "resume") resetPromptState(p.session_id);
  const sid = /^[0-9a-f-]{36}$/.test(p.session_id ?? "") ? ["--session", p.session_id] : [];
  const lead = p.source === "compact"
    ? "Post-compaction state for the PM. The summary is not a state carrier; this is. Before acting on anything the summary lists as pending, check it against this block, and read every worker thread's status if the summary mentions a Manager interrupt."
    : "Project state for the PM, derived from the docs graph, git and the ledger.";
  const parts = [lead, `$ docs_state.py show` + "\n" + runProjectTool("docs_state", STATE_PY, ["show"], root), `$ context_usage.py --state` + "\n" + runProjectTool("context_usage", USAGE_PY, ["--state", "--cwd", root, ...sid], root)];
  if (p.transcript_path) parts.push(`This session's transcript, input of the clean-point check (unrecorded manager message keys for docs_state.py show --clean --session ${p.session_id ?? "<session id>"} --messages): node "${SELF}" pending "${p.transcript_path}"`);
  return sticky("project-state", PM, sessionBlock(p.session_id, p.source, parts.join("\n\n")));
}

function handle(mode, p) {
  if (role(p) !== PM) return;
  if (mode === "session-start" || mode === "pre-compact") {
    const root = storeRoot(p.cwd);
    if (root === null) return;
    if (mode === "session-start") addContext("SessionStart", sessionStart(p, root));
    else process.stdout.write(sticky("project-state", PM, GUIDANCE));
    return;
  }
  const a = adoption(p.cwd ?? process.cwd());
  if (mode === "stop") {
    const fresh = a ? firstBlocks(unrecorded(p.transcript_path, a.rows, a.since)) : [];
    const reasons = [compactBlock(p), fresh.length ? blockReason(fresh) : ""].filter(Boolean);
    if (reasons.length) block(reasons.join(" "));
    return;
  }
  if (!a) {
    const text = mode === "prompt" ? offer(p.cwd) : undefined;
    if (text) addContext("UserPromptSubmit", sticky("project-state", PM, text));
    return;
  }
  const m = promptMessage(p.transcript_path, a.since, p);
  if (m) addContext("UserPromptSubmit", sticky("project-state", PM, `manager message key ${m.key}: record it with docs_state.py rec in this turn (an unrecorded key blocks one Stop).`));
}

function pending(transcript) {
  if (!transcript) throw new Error("usage: project-state.mjs pending <transcript.jsonl>");
  const a = adoption(process.cwd());
  if (a) process.stdout.write(unrecorded(transcript, a.rows, a.since).map((m) => `${m.key}\n`).join(""));
}

// Entry body, run at load (this file is the entry; nothing imports it).
function main() {
  const [mode, arg] = process.argv.slice(2);
  try {
    if (mode === "pending") pending(arg);
    else if (["session-start", "pre-compact", "stop", "prompt"].includes(mode)) handle(mode, readPayload());
    else throw new Error(`unknown mode ${mode}`);
  } catch (e) {
    hookError(`project-state ${mode}`, e);
    if (mode === "pending") process.exitCode = 1; // a CLI reports its failure; a hook never fails the session
  }
}

main();
