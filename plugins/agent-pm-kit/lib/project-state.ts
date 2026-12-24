// SPDX-License-Identifier: MIT
// PM-state hooks of a project whose docs/.agent exists (README graph-state Q2, Q4, Q8); workers get nothing (no manager messages, no project state to carry).
// session-start (SessionStart startup|resume|clear|compact): injects `docs_state.py show` + `context_usage.py --state` + the PM's transcript path (the argument of `pending`); the project's state is derived, never a file the PM keeps. No ledger needed: a project without one shows what `show` can derive.
// pre-compact (PreCompact): guidance text for the compaction summary (thread only; state is re-derived after it).
// Manager-request gate, projects with the state marker only (otherwise no output, no block):
// stop (Stop): blocks once per manager message key since the opt-in instant (the ledger's `optin` row) that has no ledger `msg` row (sticky.managerMessages minus recorded keys), naming the keys not blocked before; a key blocked once never blocks again (req:95: its record may wait on a manager decision, a repeat only burns turns). It stays visible: `pending` / `docs_state.py show --clean --session <id> --messages` and the prompt hint.
// prompt (UserPromptSubmit): no state store in a git project -> the per-project question (I6, offer), once per project (project-docs-asked.json). Else injects the current message's key as additionalContext, found by the same managerMessages the Stop gate uses (sticky.promptMessage), so the PM can record in the same turn. A typed prompt is keyed by its promptId = payload prompt_id, so its hint needs no written record; an unwritten steer / not a manager message -> no hint, Stop blocks once per key.
// pending <transcript> (CLI): the unrecorded keys, one per line, for `docs_state.py show --clean --session <id> --messages <keys>` (the PM's clean-point check, no hook payload). Run from inside the project.
// Failure policy: any error in a hook mode -> exit 0, logged (lib/hook-errors.ts): the gate fails open, visibly; a compaction is never blocked.
// Usage: node project-state.mjs session-start|pre-compact|stop|prompt < hook-payload.json ; node project-state.mjs pending <transcript.jsonl>
import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { hookError } from "./hook-errors.ts";
import { DOCS_TABLE, docsPaths, optInAt, pluginTools, projectRoot, stateOn, stateRoot, uvRun } from "./paths.ts";
import { locked, writeFileAtomic } from "./lockfile.ts";
import { runTool } from "./run-tool.mjs";
import { readLedger } from "./dispatch-log.ts";
import { PM, addContext, block, isDelegatedThread, role, sticky } from "./sticky.ts";
import { paceBand, resetPromptState } from "./pace.ts";
import { pluginRoot } from "./plugin-root.ts";
import { platformAdapter, readHookEvent, renderHookOutput, transcriptPlatform } from "./platform/index.ts";
import type { HookEvent, ManagerMessage, PlatformName, Transcript } from "./platform/types.ts";

type EntryPaths = { self: string; docsStatePy: string; contextUsagePy: string };

function entryPaths(entryUrl: string): EntryPaths {
  const tools = pluginTools(pluginRoot(entryUrl));
  return {
    self: fileURLToPath(entryUrl).split(sep).join("/"),
    docsStatePy: tools.docsStatePy,
    contextUsagePy: tools.contextUsagePy,
  };
}
// Each tool's output is bounded by the tool itself (docs_state show --max-chars 6000, context_usage ~3000), so header + both stay under the 10,000-character hook output cap; the two timeouts sum under hooks.json's 45 s.
const TOOL_TIMEOUT_MS = 20_000;
const SESSION_BLOCK_DIFF_LIMIT = 0.7;
// Per-session state (state blocks, blocked keys) of a session idle this long goes: 30 days = Claude Code's default transcript retention (cleanupPeriodDays), after which the session cannot be resumed.
// A session resumed later all the same (longer setting, other platform) costs one full block or one repeated Stop block.
const SESSION_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
const BLOCKED_LOCK_WAIT_MS = 5000; // half the Stop hook's 10 s limit (hooks.json): a holder does one read + one write (ms), and the wait must end before the hook is killed
// PreCompact stdout becomes summary instructions (10,000-character cap per hook).
function guidance(paths: EntryPaths): string {
  return `PM: project state (open items, manager requests, running workers, merges owed, worktrees) is derived from docs/.agent by \`${uvRun(paths.docsStatePy, "show")}\` and from the session by \`${uvRun(paths.contextUsagePy, "--state")}\`, and re-injected after this compaction by the SessionStart hook; no file carries it. `
    + "The summary carries the current conversation thread only (what the Manager asked last, in their words; what is half-done in this turn). Do not copy worker lists, land queues, quota or disk state into it.";
}
const REASON_TEXT_CHARS = 80; // enough to recognise the message in the block reason, not to restate it
const REC_SHAPE = '{"msgs": {"<key>": null | [{"text"?: "<request>", "ref"?: "req:<n>", "from"?: "req:<k>", "at"?: "<section>", "record"?: "<decision>", "new"?: "<why>", "also"?: ["<key>"]}]}, "fold"?: {"req:<k>": "req:<m>"}}';

/** {rows, since} of the project at cwd when its state marker exists and its ledger holds an `optin` row, else null: `since` = the opt-in instant (`optInAt`), the first message the gate checks. No row (a pre-0.1.22 project): nothing is gated until migration 0.1.22_optin_row writes it. */
export function adoption(cwd: string): { rows: ReturnType<typeof readLedger>; since: NonNullable<ReturnType<typeof optInAt>> } | null {
  const root = projectRoot(cwd);
  if (root === null || !stateOn(root)) return null;
  const rows = readLedger(docsPaths(root).ledger);
  const since = optInAt(rows);
  return since === null ? null : { rows, since };
}

/** Manager messages since `since` whose key has no ledger `msg` row, in transcript order. */
export function unrecorded(transcript: Transcript | null, rows: ReturnType<typeof readLedger>, since: string): ManagerMessage[] {
  const recorded = new Set(rows.filter((r) => r.t === "msg").map((r) => r.key));
  return (transcript?.managerMessages(since) ?? []).filter((m) => !recorded.has(m.key));
}

/** Keys the Stop gate has blocked on (one block per key): {<session id>: {t: ms of its last block, keys}}. Per OS user: message keys are session-scoped, so one file serves every project. */
export const blockedFile = () => join(stateRoot(), "project-state-blocked.json");
type Blocked = Record<string, { t: number; keys: string[] } | undefined>;

/** The missing messages of session not blocked on before; records them as blocked and drops sessions whose last block is older than SESSION_RETENTION_MS. Unreadable state -> treated as empty (a repeat block, never a lost one).
 * Locked: every session's Stop hook rewrites this one file. Lock still busy after BLOCKED_LOCK_WAIT_MS -> throws, the gate fails open (failure policy above). */
function firstBlocks<T extends { key: string }>(session: string, missing: T[]): T[] {
  if (!missing.length) return missing;
  const file = blockedFile();
  mkdirSync(dirname(file), { recursive: true });
  return locked(`${file}.lock`, () => {
    let seen: Blocked = {};
    try { seen = JSON.parse(readFileSync(file, "utf8")) ?? {}; } catch { /* absent or unreadable */ }
    const before = seen[session]?.keys ?? [];
    const fresh = missing.filter((m) => !before.includes(m.key));
    if (fresh.length) {
      const now = Date.now();
      const live = Object.entries(seen).filter(([, s]) => s !== undefined && now - s.t <= SESSION_RETENTION_MS);
      writeFileAtomic(file, JSON.stringify({ ...Object.fromEntries(live), [session]: { t: now, keys: [...before, ...fresh.map((m) => m.key)] } }));
    }
    return fresh;
  }, BLOCKED_LOCK_WAIT_MS);
}

/** The Stop block reason: the missing keys with the start of each message, and the `rec` input shape. */
export function blockReason(missing: ReturnType<typeof unrecorded>, docsStatePy: string): string {
  const list = missing.map((m) => `${m.key} ${JSON.stringify(m.text.replace(/\s+/g, " ").slice(0, REASON_TEXT_CHARS))}`).join("; ");
  return `unrecorded manager messages: ${list}. Record them now with one \`${uvRun(docsStatePy, "rec")}\` call (stdin JSON; null = opens and decides nothing, a pure question answered this turn too; approve or pick, option answers too = ref + record; item = text (new ask, one request per ask; refused near an earlier request or with record, unless new = why) | ref (existing: + text = reword, alone = question or repeat, opens nothing) | from (split part, two or more per request); at only with record; fold = duplicate; also = earlier keys of the same request): ${REC_SHAPE}`;
}

// Stop gate, T3 PM session (context_usage.t3_thread): at the land or stop band with no /compact queued since the last compaction, block once per band per compaction with that band's exact-call text. The band is the one lib/pace.ts stored (context_usage's own text; no python here).
const BAND_NAME = /(?:^|: )(land|stop): /; // band texts start with their name (context_usage BANDS, T3_RULES)

/** The PM's own thread id in a T3 PM session, else "" (context_usage.t3_thread in JS): T3CODE_THREAD_ID set, not a delegated thread, unless setup.json records t3: false. */
export function t3Thread(env: NodeJS.ProcessEnv = process.env): string {
  const thread = env.T3CODE_THREAD_ID ?? "";
  if (!thread || isDelegatedThread(env)) return "";
  let setup: { t3?: boolean } = {};
  try { setup = JSON.parse(readFileSync(join(stateRoot(), "setup.json"), "utf8").replace(/^﻿/, "")); } catch { /* absent: the T3 default */ }
  return setup.t3 === false ? "" : thread;
}

/** The Stop gate's block reason for a T3 PM session at the land or stop band with no /compact queued since the last compaction; "" when silent: not T3, no transcript or measure, another band, the measure older than the last compaction, queued, or blocked before for this band and compaction. */
export function compactBlock(p: HookEvent, contextUsagePy: string, env: NodeJS.ProcessEnv = process.env): string {
  const thread = t3Thread(env);
  if (!thread || !p.transcript?.ref) return "";
  const m = paceBand(p.sessionId!);
  if (!m || typeof m.band !== "string" || !BAND_NAME.test(m.band)) return "";
  const { queued, boundary } = p.transcript.compactState(thread);
  if (queued || (boundary && boundary.epoch > m.t)) return "";
  if (!firstBlocks(p.sessionId ?? "", [{ key: `compact:${p.sessionId}:${m.band.split(":")[0]}:${boundary?.stamp ?? "none"}` }]).length) return "";
  return `no /compact queued since the last compaction, at the band: ${m.band}. Or, when the work in flight needs more room, extend this session instead: \`${uvRun(contextUsagePy, `--extend K --session ${p.sessionId}`)}\` (K in thousand tokens), stating the size and reason.`;
}

/** Projects already asked (I6), keyed by repo root; in the plugin state root, never in the project. Value {v, date}; a bare date string = asked with the pre-I6 text. */
export const askedFile = () => join(stateRoot(), "project-docs-asked.json");
const ASK_VERSION = 2; // Q5 (req:130): a root asked with an older text gets the I6 text once more, then holds this version -> never again
const DOCS_SITE = [/^mkdocs\.ya?ml$/, /^docusaurus\.config\./]; // + docs/conf.py (Sphinx), checked by path
/** Does the project keep its own docs: Markdown tracked under docs/ (outside docs/.agent) or a docs-site config? -> recommend dispatch-only. */
function ownDocs(root: string): boolean {
  if (existsSync(join(root, "docs", "conf.py"))) return true;
  try { if (readdirSync(root).some((n) => DOCS_SITE.some((re) => re.test(n)))) return true; } catch { /* unreadable root: no evidence */ }
  const r = spawnSync("git", ["ls-files", "-z", "--", "docs"], { cwd: root, encoding: "utf8", windowsHide: true, timeout: 5000 });
  return (r.stdout ?? "").split("\0").some((f) => f.endsWith(".md") && !f.startsWith(`docs/${DOCS_TABLE.PRIVATE}/`));
}

/** I6 text; `full` first unless the project keeps its own docs. */
export function offerText(dispatchFirst: boolean, docsStatePy: string): string {
  const full = `full: request ledger and item state plus project-docs (a private docs corpus in \`docs/.agent/\`, drift checks, hidden notes; optional pre-commit gate)`;
  const disp = "dispatch-only: request ledger, item state and the Stop gate only, in `docs/.agent/` (git-ignored, no Markdown); your `docs/` and docs tooling are never read as ours or written";
  const [a, b] = dispatchFirst ? [`${disp} (recommended: this project keeps its own docs)`, full] : [`${full} (recommended)`, disp];
  const cmd = (o: string) => (o === full ? `\`${uvRun(docsStatePy, "init")}\` (+ \`--gate\` on a yes to the gate)` : `\`${uvRun(docsStatePy, "init --layout off")}\``);
  return "agent-pm-kit: this project has no project state yet (no `docs/.agent/.project-docs`), so no request ledger, item state or Stop gate on unrecorded messages runs here. "
    + `The manager picks one; ask in this turn's closing message: (1) ${a}; (2) ${b}; (3) neither. On (1): ${cmd(dispatchFirst ? disp : full)}; on (2): ${cmd(dispatchFirst ? full : disp)}. `
    + "Nothing is created without the answer. Asked once per project.";
}

/** The I6 notice for a git project with no marker, once per project (ASK_VERSION); else undefined. Cheapest test first. */
export function offer(cwd: string | null | undefined, paths: EntryPaths): string | undefined {
  const root = projectRoot(resolve(cwd ?? process.cwd()));
  if (root === null || stateOn(root) || !existsSync(join(root, ".git"))) return undefined;
  let asked: Record<string, any> = {};
  try { asked = JSON.parse(readFileSync(askedFile(), "utf8")); } catch { /* absent or unreadable: nothing asked yet */ }
  if (asked[root]?.v >= ASK_VERSION) return undefined;
  mkdirSync(stateRoot(), { recursive: true });
  writeFileSync(askedFile(), JSON.stringify({ ...asked, [root]: { v: ASK_VERSION, date: new Date().toISOString().slice(0, 10) } }));
  return offerText(ownDocs(root), paths.docsStatePy);
}

/** Root of the project at cwd when its state store is on (stateOn), else null. */
function storeRoot(cwd: string | null | undefined): string | null {
  const root = projectRoot(resolve(cwd ?? process.cwd()));
  return root !== null && stateOn(root) ? root : null;
}

/** stdout of a project tool run at root, or the reason it did not produce any (fails open: the reason is the text). */
function tool(name: string, script: string, args: string[], root: string): string {
  const r = runTool(script, args, { cwd: root, encoding: "utf8", timeout: TOOL_TIMEOUT_MS, windowsHide: true }) as unknown as SpawnSyncReturns<string>;
  if (r.error) return `${name} not run: ${(r.error as NodeJS.ErrnoException).code ?? r.error.message}`;
  if (r.status !== 0) return `${name} failed (rc=${r.status}): ${(r.stderr ?? "").trim().split("\n").pop()}`;
  return r.stdout.trim();
}

function blockChanges(previous: string, current: string): string {
  const unmatched = (lines: string[], other: string[]): string[] => {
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
export function sessionBlock(sessionId: string | null | undefined, source: string | null | undefined, current: string): string {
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

function cleanSessionBlocks(dir: string, currentSessionId: string | null | undefined, now: number): void {
  let names;
  try { names = readdirSync(dir); } catch { return; }
  for (const name of names) {
    if (!/^[0-9a-f-]{36}\.json$/.test(name)) continue;
    if (name === `${currentSessionId}.json`) continue;
    const file = join(dir, name);
    try {
      if (now - statSync(file).mtimeMs > SESSION_RETENTION_MS) unlinkSync(file);
    } catch { /* stale cleanup is best effort */ }
  }
}

/** SessionStart: project state and the transcript path used by the clean-point check. */
export function sessionStart(p: HookEvent, root: string, paths: EntryPaths, runProjectTool: typeof tool = tool): string {
  if (p.source !== "resume") resetPromptState(p.sessionId!);
  const sid = /^[0-9a-f-]{36}$/.test(p.sessionId ?? "") ? ["--session", p.sessionId as string] : [];
  const lead = p.source === "compact"
    ? "Post-compaction state for the PM. The summary is not a state carrier; this is. Before acting on anything the summary lists as pending, check it against this block, and read every worker thread's status if the summary mentions a Manager interrupt."
    : "Project state for the PM, derived from the docs graph, git and the ledger.";
  const ctxArgs = p.platform === "claude"
    ? ["--state", "--cwd", root, ...sid]
    : ["--state", "--cwd", root, "--platform", p.platform, ...(p.transcript?.ref ? ["--transcript", p.transcript.ref] : []), ...sid];
  const parts = [lead, `$ ${uvRun(paths.docsStatePy, "show")}` + "\n" + runProjectTool("docs_state", paths.docsStatePy, ["show"], root), `$ ${uvRun(paths.contextUsagePy, "--state")}` + "\n" + runProjectTool("context_usage", paths.contextUsagePy, ctxArgs, root)];
  if (p.transcript?.ref) parts.push(`This session's transcript, input of the clean-point check (unrecorded manager message keys for \`${uvRun(paths.docsStatePy, `show --clean --session ${p.sessionId ?? "<session id>"} --messages`)}\`): node "${paths.self}" pending "${p.transcript.ref}"`);
  return sticky("project-state", PM, sessionBlock(p.sessionId, p.source, parts.join("\n\n")));
}

function handle(mode: string | undefined, p: HookEvent, paths: EntryPaths): void {
  if (role(p) !== PM) return;
  if (mode === "session-start" || mode === "pre-compact") {
    const root = storeRoot(p.cwd);
    if (root === null) return;
    if (mode === "session-start") addContext({ platform: p.platform, event: "SessionStart" }, sessionStart(p, root, paths));
    else process.stdout.write(renderHookOutput(p.platform, { kind: "text", text: sticky("project-state", PM, guidance(paths)) }));
    return;
  }
  const a = adoption(p.cwd ?? process.cwd());
  if (mode === "stop") {
    const fresh = a ? firstBlocks(p.sessionId ?? "", unrecorded(p.transcript, a.rows, a.since)) : [];
    const reasons = [compactBlock(p, paths.contextUsagePy), fresh.length ? blockReason(fresh, paths.docsStatePy) : ""].filter(Boolean);
    if (reasons.length) block(p, reasons.join(" "));
    return;
  }
  if (!a) {
    const text = mode === "prompt" ? offer(p.cwd, paths) : undefined;
    if (text) addContext({ platform: p.platform, event: "UserPromptSubmit" }, sticky("project-state", PM, text));
    return;
  }
  const m = p.transcript?.promptMessage(a.since, p.prompt);
  if (m) addContext({ platform: p.platform, event: "UserPromptSubmit" }, sticky("project-state", PM, `manager message key ${m.key}: record it with \`${uvRun(paths.docsStatePy, "rec")}\` in this turn (an unrecorded key blocks one Stop).`));
}

function pending(transcript: string | undefined): void {
  if (!transcript) throw new Error("usage: project-state.mjs pending <transcript.jsonl>");
  const a = adoption(process.cwd());
  if (a) process.stdout.write(unrecorded(platformAdapter(transcriptPlatform(transcript)).transcriptAt(transcript), a.rows, a.since).map((m) => `${m.key}\n`).join(""));
}

// Entry body, run by hooks/project-state.mjs (nothing imports the entry).
export function main(entryUrl: string, platform: PlatformName): void {
  const [mode, arg] = process.argv.slice(2);
  try {
    const paths = entryPaths(entryUrl);
    if (mode === "pending") pending(arg);
    else if (["session-start", "pre-compact", "stop", "prompt"].includes(mode as string)) handle(mode, readHookEvent(platform), paths);
    else throw new Error(`unknown mode ${mode}`);
  } catch (e) {
    hookError(`project-state ${mode}`, e);
    if (mode === "pending") process.exitCode = 1; // a CLI reports its failure; a hook never fails the session
  }
}
