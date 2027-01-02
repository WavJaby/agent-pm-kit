// SPDX-License-Identifier: MIT
// PM-state hooks of a project whose docs/.agent exists (README graph-state Q2, Q4, Q8); workers get nothing (no manager messages, no project state to carry).
// session-start (SessionStart startup|resume|clear|compact): injects `docs_state.mjs show` (a bounded worker thread: a hanging git must not hold the session start) + `context_usage --state`, both read in this process, + the clean-point check command with this session's id; the project's state is derived, never a file the PM keeps. No ledger needed: a project without one shows what `show` can derive.
// pre-compact (PreCompact): guidance text for the compaction summary (thread only; state is re-derived after it).
// Manager-request gate, projects with the state marker only (otherwise no output, no block):
// stop (Stop): blocks once per manager message key since the opt-in instant (the ledger's `optin` row) that has no ledger `msg` row (sticky.managerMessages minus recorded keys), naming the keys not blocked before; a key blocked once never blocks again (req:95: its record may wait on a manager decision, a repeat only burns turns). Claude Stop resumes the transcript from the last complete line (per-session cache file); show --clean and rec still read the whole file. It stays visible: `docs_state.mjs show --clean --session <id>` and the prompt hint.
// prompt (UserPromptSubmit): no state store in a git project -> the per-project question (I6, offer), once per project (project-docs-asked.json). Else injects the current message's key as additionalContext, found by the same managerMessages the Stop gate uses (sticky.promptMessage), so the PM can record in the same turn. A typed prompt is keyed by its promptId = payload prompt_id, so its hint needs no written record; an unwritten steer / not a manager message -> no hint, Stop blocks once per key.
// Failure policy: any error in a hook mode -> exit 0, logged (lib/hook-errors.ts): the gate fails open, visibly; a compaction is never blocked.
// Usage: node project-state.mjs session-start|pre-compact|stop|prompt < hook-payload.json
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { hookError } from "./hook-errors.ts";
import { DOCS_TABLE, docsPaths, nodeRun, optInAt, pluginTools, projectRoot, stateOn, stateRoot } from "./paths.ts";
import { locked, writeFileAtomic } from "./lockfile.ts";
import { runInWorker } from "./run-tool-core.ts";
import { Stop, stateLines, t3Thread } from "./context-usage.ts";
import { readLedger } from "./project-docs/project.ts";
import { PM, contextOutput, blockOutput, role, sticky } from "./sticky.ts";
import { paceBand, resetPromptState } from "./pace.ts";
import { PLUGIN_ROOT } from "./plugin-root.ts";
import { callEvent, renderHookOutput } from "./platform/index.ts";
import type { HookCall, HookEvent, ManagerMessage, Transcript } from "./platform/types.ts";

type EntryPaths = { docsStateMjs: string; contextUsageMjs: string };
// Each part's output is bounded by the tool itself (docs_state show --max-chars 6000, context_usage ~3000), so header + both stay under the 10,000-character hook output cap. The timeout leaves the rest of lib/hook-handlers.ts's 45 s to the in-process part.
const SHOW_TIMEOUT_MS = 20_000;
const SESSION_BLOCK_DIFF_LIMIT = 0.7;
// Per-session state (state blocks, blocked keys) of a session idle this long goes: 30 days = Claude Code's default transcript retention (cleanupPeriodDays), after which the session cannot be resumed.
// A session resumed later all the same (longer setting, other platform) costs one full block or one repeated Stop block.
const SESSION_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
const BLOCKED_LOCK_WAIT_MS = 5000; // half the Stop hook's 10 s limit (lib/hook-handlers.ts): a holder does one read + one write (ms), and the wait must end before the hook is killed
// PreCompact stdout becomes summary instructions (10,000-character cap per hook).
function guidance(paths: EntryPaths): string {
  return (
    `PM: project state (open items, manager requests, running workers, merges owed, worktrees) is derived from docs/.agent by \`${nodeRun(paths.docsStateMjs, "show")}\` and from the session by \`${nodeRun(paths.contextUsageMjs, "--state")}\`, and re-injected after this compaction by the SessionStart hook; no file carries it. ` +
    "The summary carries the current conversation thread only (what the Manager asked last, in their words; what is half-done in this turn). Do not copy worker lists, land queues, quota or disk state into it."
  );
}
const REASON_TEXT_CHARS = 80; // enough to recognise the message in the block reason, not to restate it
const REC_SHAPE = '{"msgs": {"<key>": null | [{"text"?: "<request>", "ref"?: "req:<n>", "from"?: "req:<k>", "at"?: "<section>", "record"?: "<decision>", "new"?: "<why>", "also"?: ["<key>"]}]}, "fold"?: {"req:<k>": "req:<m>"}}';

/** {rows, since} of the project at cwd when its state marker exists and its ledger holds an `optin` row, else null: `since` = the opt-in instant (`optInAt`), the first message the gate checks. No row: nothing is gated. */
export function adoption(cwd: string): { rows: ReturnType<typeof readLedger>; since: NonNullable<ReturnType<typeof optInAt>> } | null {
  const root = projectRoot(cwd);
  if (root === null || !stateOn(root)) return null;
  const rows = readLedger(docsPaths(root).ledger);
  const since = optInAt(rows);
  return since === null ? null : { rows, since };
}

const SESSION_ID = /^[0-9a-f-]{36}$/;
const sessionStateDir = () => join(stateRoot(), "cache", "project-state");
const sessionStateFile = (sessionId: string) => join(sessionStateDir(), `${sessionId}.json`);

function readSessionState(sessionId: string): Record<string, unknown> {
  try {
    const state = JSON.parse(readFileSync(sessionStateFile(sessionId), "utf8"));
    return state && typeof state === "object" && !Array.isArray(state) ? state : {};
  } catch {
    return {};
  }
}

function writeSessionState(sessionId: string, patch: Record<string, unknown>): void {
  mkdirSync(sessionStateDir(), { recursive: true });
  writeFileSync(sessionStateFile(sessionId), JSON.stringify({ ...readSessionState(sessionId), ...patch }));
}

/** Stored Stop offset for this session's transcript; 0 = no usable position (whole file). Path is kept so a reused session id on another file cannot skip that file's head. */
function storedStopFrom(sessionId: string | null | undefined, ref: string): number {
  if (!SESSION_ID.test(sessionId ?? "")) return 0;
  const state = readSessionState(sessionId as string);
  return state.stopRef === ref && typeof state.stopRead === "number" ? state.stopRead : 0;
}

function saveStopFrom(sessionId: string | null | undefined, ref: string, next: number): void {
  if (!SESSION_ID.test(sessionId ?? "")) return;
  try {
    writeSessionState(sessionId as string, { stopRead: next, stopRef: ref });
  } catch {
    /* next Stop reads the whole file */
  }
}

/** Messages whose key has no ledger `msg` row. */
function missingOf(messages: ManagerMessage[], rows: ReturnType<typeof readLedger>): ManagerMessage[] {
  const recorded = new Set(rows.filter((r) => r.t === "msg").map((r) => r.key));
  return messages.filter((m) => !recorded.has(m.key));
}

/** Manager messages since `since` whose key has no ledger `msg` row, in transcript order. */
export function unrecorded(transcript: Transcript | null, rows: ReturnType<typeof readLedger>, since: string): ManagerMessage[] {
  return missingOf(transcript?.managerMessages(since) ?? [], rows);
}

/** Stop gate: Claude resumes from the stored offset; other platforms read the whole transcript. `next` is saved only after `firstBlocks`. */
function stopMissing(sessionId: string | null | undefined, transcript: Transcript | null, rows: ReturnType<typeof readLedger>, since: string): { missing: ManagerMessage[]; next?: number; ref?: string } {
  if (transcript?.managerMessagesFrom) {
    const got = transcript.managerMessagesFrom(since, storedStopFrom(sessionId, transcript.ref));
    return { missing: missingOf(got.messages, rows), next: got.next, ref: transcript.ref };
  }
  return { missing: unrecorded(transcript, rows, since) };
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
  return locked(
    `${file}.lock`,
    () => {
      let seen: Blocked = {};
      try {
        seen = JSON.parse(readFileSync(file, "utf8")) ?? {};
      } catch {
        /* absent or unreadable */
      }
      const before = seen[session]?.keys ?? [];
      const fresh = missing.filter((m) => !before.includes(m.key));
      if (fresh.length) {
        const now = Date.now();
        const live = Object.entries(seen).filter(([, s]) => s !== undefined && now - s.t <= SESSION_RETENTION_MS);
        writeFileAtomic(file, JSON.stringify({ ...Object.fromEntries(live), [session]: { t: now, keys: [...before, ...fresh.map((m) => m.key)] } }));
      }
      return fresh;
    },
    BLOCKED_LOCK_WAIT_MS,
  );
}

/** The Stop block reason: the missing keys with the start of each message, and the `rec` input shape. */
export function blockReason(missing: ReturnType<typeof unrecorded>, docsStateMjs: string): string {
  const list = missing.map((m) => `${m.key} ${JSON.stringify(m.text.replace(/\s+/g, " ").slice(0, REASON_TEXT_CHARS))}`).join("; ");
  return `unrecorded manager messages: ${list}. Record them now with one \`${nodeRun(docsStateMjs, "rec")}\` call (stdin JSON; null = opens and decides nothing, a pure question answered this turn too; approve or pick, option answers too = ref + record; item = text (new ask, one request per ask; refused near an earlier request or with record, unless new = why) | ref (existing: + text = reword, alone = question or repeat, opens nothing) | from (split part, two or more per request); at only with record; fold = duplicate; also = earlier keys of the same request): ${REC_SHAPE}`;
}

// Stop gate, T3 PM session (t3Thread): at the land or stop band with no /compact queued since the last compaction, block once per band per compaction with that band's exact-call text. The band is the one lib/pace.ts stored (context-usage.ts's own text; nothing is measured here).
const BAND_NAME = /(?:^|: )(land|stop): /; // band texts start with their name (context-usage.ts RULES, T3_RULES)

/** The Stop gate's block reason for a T3 PM session at the land or stop band with no /compact queued since the last compaction; "" when silent: not T3, no transcript or measure, another band, the measure older than the last compaction, queued, or blocked before for this band and compaction. */
export function compactBlock(p: HookEvent, contextUsageMjs: string, env: NodeJS.ProcessEnv = process.env): string {
  const thread = t3Thread(env);
  if (!thread || !p.transcript?.ref) return "";
  const m = paceBand(p.sessionId!);
  if (!m || typeof m.band !== "string" || !BAND_NAME.test(m.band)) return "";
  const { queued, boundary } = p.transcript.compactState(thread);
  if (queued || (boundary && boundary.epoch > m.t)) return "";
  if (!firstBlocks(p.sessionId ?? "", [{ key: `compact:${p.sessionId}:${m.band.split(":")[0]}:${boundary?.stamp ?? "none"}` }]).length) return "";
  return `no /compact queued since the last compaction, at the band: ${m.band}. Or, when the work in flight needs more room, extend this session instead: \`${nodeRun(contextUsageMjs, `--extend K --session ${p.sessionId}`)}\` (K in thousand tokens), stating the size and reason.`;
}

/** Projects already asked (I6), keyed by repo root; in the plugin state root, never in the project. Value {v, date}; a bare date string = asked with the pre-I6 text. */
export const askedFile = () => join(stateRoot(), "project-docs-asked.json");
const ASK_VERSION = 2; // Q5 (req:130): a root asked with an older text gets the I6 text once more, then holds this version -> never again
const DOCS_SITE = [/^mkdocs\.ya?ml$/, /^docusaurus\.config\./]; // + docs/conf.py (Sphinx), checked by path
/** Does the project keep its own docs: Markdown tracked under docs/ (outside docs/.agent) or a docs-site config? -> recommend dispatch-only. */
function ownDocs(root: string): boolean {
  if (existsSync(join(root, "docs", "conf.py"))) return true;
  try {
    if (readdirSync(root).some((n) => DOCS_SITE.some((re) => re.test(n)))) return true;
  } catch {
    /* unreadable root: no evidence */
  }
  const r = spawnSync("git", ["ls-files", "-z", "--", "docs"], { cwd: root, encoding: "utf8", windowsHide: true, timeout: 5000 });
  return (r.stdout ?? "").split("\0").some((f) => f.endsWith(".md") && !f.startsWith(`docs/${DOCS_TABLE.PRIVATE}/`));
}

/** I6 text; `full` first unless the project keeps its own docs. */
export function offerText(dispatchFirst: boolean, docsStateMjs: string): string {
  const full = `full: request ledger and item state plus project-docs (a private docs corpus in \`docs/.agent/\`, drift checks, hidden notes; optional pre-commit gate)`;
  const disp = "dispatch-only: request ledger, item state and the Stop gate only, in `docs/.agent/` (git-ignored, no Markdown); your `docs/` and docs tooling are never read as ours or written";
  const [a, b] = dispatchFirst ? [`${disp} (recommended: this project keeps its own docs)`, full] : [`${full} (recommended)`, disp];
  const cmd = (o: string) => (o === full ? `\`${nodeRun(docsStateMjs, "init")}\` (+ \`--gate\` on a yes to the gate)` : `\`${nodeRun(docsStateMjs, "init --layout off")}\``);
  return (
    "agent-pm-kit: this project has no project state yet (no `docs/.agent/.project-docs`), so no request ledger, item state or Stop gate on unrecorded messages runs here. " +
    `The manager picks one; ask in this turn's closing message: (1) ${a}; (2) ${b}; (3) neither. On (1): ${cmd(dispatchFirst ? disp : full)}; on (2): ${cmd(dispatchFirst ? full : disp)}. ` +
    "Nothing is created without the answer. Asked once per project."
  );
}

/** The I6 notice for a git project with no marker, once per project (ASK_VERSION); else undefined. Cheapest test first. */
export function offer(cwd: string | null | undefined, paths: EntryPaths): string | undefined {
  const root = projectRoot(resolve(cwd ?? process.cwd()));
  if (root === null || stateOn(root) || !existsSync(join(root, ".git"))) return undefined;
  let asked: Record<string, any> = {};
  try {
    asked = JSON.parse(readFileSync(askedFile(), "utf8"));
  } catch {
    /* absent or unreadable: nothing asked yet */
  }
  if (asked[root]?.v >= ASK_VERSION) return undefined;
  mkdirSync(stateRoot(), { recursive: true });
  writeFileSync(askedFile(), JSON.stringify({ ...asked, [root]: { v: ASK_VERSION, date: new Date().toISOString().slice(0, 10) } }));
  return offerText(ownDocs(root), paths.docsStateMjs);
}

/** Root of the project at cwd when its state store is on (stateOn), else null. */
function storeRoot(cwd: string | null | undefined): string | null {
  const root = projectRoot(resolve(cwd ?? process.cwd()));
  return root !== null && stateOn(root) ? root : null;
}

/** `docs_state.mjs show` of root, or the reason there is none (fails open: the reason is the text; logged). */
export async function docsState(root: string, timeoutMs = SHOW_TIMEOUT_MS): Promise<string> {
  const r = await runInWorker<string>("lib/project-docs/state.ts", "showAll", [root], timeoutMs);
  if (r.ok) return r.value;
  hookError("project-state session-start", new Error(`docs_state show: ${r.error}`));
  return `docs_state failed: ${r.failure === "timeout" ? `timed out after ${timeoutMs} ms` : r.error.split("\n", 1)[0]}`;
}

function blockChanges(previous: string, current: string): string {
  const unmatched = (lines: string[], other: string[]): string[] => {
    const counts = new Map();
    for (const line of other) counts.set(line, (counts.get(line) ?? 0) + 1);
    return lines.filter((line) => {
      const n = counts.get(line) ?? 0;
      if (n) {
        counts.set(line, n - 1);
        return false;
      }
      return true;
    });
  };
  const oldLines = previous.split(/\r?\n/),
    newLines = current.split(/\r?\n/);
  const added = unmatched(newLines, oldLines),
    gone = unmatched(oldLines, newLines);
  if (!added.length && !gone.length) return "Project state: unchanged since the previous SessionStart.";
  const changes = ["Project state changes since the previous SessionStart:", ...added.map((line) => `+ ${line}`), ...gone.map((line) => `gone: ${line}`)].join("\n");
  return changes.length > current.length * SESSION_BLOCK_DIFF_LIMIT ? current : changes;
}

/** One per-session block; resume emits only its diff when that is shorter than the full block. */
export function sessionBlock(sessionId: string | null | undefined, source: string | null | undefined, current: string): string {
  const valid = SESSION_ID.test(sessionId ?? "");
  const dir = sessionStateDir();
  let previous = null;
  if (valid) {
    const state = readSessionState(sessionId as string);
    if (typeof state.block === "string") previous = state.block;
  }
  const output = source === "resume" && previous !== null ? blockChanges(previous, current) : current;
  if (valid) {
    try {
      writeSessionState(sessionId as string, { block: current });
    } catch {
      /* state failure must not silence the derived block */
    }
  }
  cleanSessionBlocks(dir, valid ? sessionId : null, Date.now());
  return output;
}

function cleanSessionBlocks(dir: string, currentSessionId: string | null | undefined, now: number): void {
  let names;
  try {
    names = readdirSync(dir);
  } catch {
    return;
  }
  for (const name of names) {
    if (!/^[0-9a-f-]{36}\.json$/.test(name)) continue;
    if (name === `${currentSessionId}.json`) continue;
    const file = join(dir, name);
    try {
      if (now - statSync(file).mtimeMs > SESSION_RETENTION_MS) unlinkSync(file);
    } catch {
      /* stale cleanup is best effort */
    }
  }
}

/** context_usage --state of this session, or the reason there is none (fails open as docsState does). Claude: by session id alone, its transcript is not written yet at a startup. */
async function contextState(p: HookEvent, root: string): Promise<string> {
  const session = /^[0-9a-f-]{36}$/.test(p.sessionId ?? "") ? (p.sessionId as string) : undefined;
  try {
    return (await stateLines({ platform: p.platform, cwd: root, session, transcript: p.platform === "claude" ? undefined : p.transcript?.ref || undefined })).join("\n");
  } catch (e) {
    if (!(e instanceof Stop)) hookError("project-state session-start", e);
    return `context_usage failed: ${(e as Error).message}`;
  }
}

/** SessionStart: project state and the clean-point check command naming this session. */
export async function sessionStart(p: HookEvent, root: string, paths: EntryPaths): Promise<string> {
  if (p.source !== "resume") resetPromptState(p.sessionId!);
  const lead =
    p.source === "compact"
      ? "Post-compaction state for the PM. The summary is not a state carrier; this is. Before acting on anything the summary lists as pending, check it against this block, and read every worker thread's status if the summary mentions a Manager interrupt."
      : "Project state for the PM, derived from the docs graph, git and the ledger.";
  const parts = [lead, `$ ${nodeRun(paths.docsStateMjs, "show")}` + "\n" + (await docsState(root)), `$ ${nodeRun(paths.contextUsageMjs, "--state")}` + "\n" + (await contextState(p, root))];
  if (p.sessionId) parts.push(`This session's id: ${p.sessionId}. Clean-point check: \`${nodeRun(paths.docsStateMjs, `show --clean --session ${p.sessionId}`)}\``);
  return sticky("project-state", PM, sessionBlock(p.sessionId, p.source, parts.join("\n\n")));
}

async function handle(mode: string | undefined, p: HookEvent, paths: EntryPaths): Promise<string> {
  if (role(p) !== PM) return "";
  if (mode === "session-start" || mode === "pre-compact") {
    const root = storeRoot(p.cwd);
    if (root === null) return "";
    if (mode === "session-start") return contextOutput({ platform: p.platform, event: "SessionStart" }, await sessionStart(p, root, paths));
    return renderHookOutput(p.platform, { kind: "text", text: sticky("project-state", PM, guidance(paths)) });
  }
  const a = adoption(p.cwd ?? process.cwd());
  if (mode === "stop") {
    const got = a ? stopMissing(p.sessionId, p.transcript, a.rows, a.since) : { missing: [] as ManagerMessage[] };
    const fresh = a ? firstBlocks(p.sessionId ?? "", got.missing) : [];
    if (got.next !== undefined && got.ref) saveStopFrom(p.sessionId, got.ref, got.next);
    const reasons = [compactBlock(p, paths.contextUsageMjs), fresh.length ? blockReason(fresh, paths.docsStateMjs) : ""].filter(Boolean);
    return reasons.length ? blockOutput(p, reasons.join(" ")) : "";
  }
  if (!a) {
    const text = mode === "prompt" ? offer(p.cwd, paths) : undefined;
    return text ? contextOutput({ platform: p.platform, event: "UserPromptSubmit" }, sticky("project-state", PM, text)) : "";
  }
  const m = p.transcript?.promptMessage(a.since, p.prompt);
  return !m ? "" : contextOutput({ platform: p.platform, event: "UserPromptSubmit" }, sticky("project-state", PM, `manager message key ${m.key}: record it with \`${nodeRun(paths.docsStateMjs, "rec")}\` in this turn (an unrecorded key blocks one Stop).`));
}

/** args[0] = session-start | pre-compact | stop | prompt. */
export async function main(call: HookCall): Promise<string> {
  const mode = call.args[0];
  try {
    const paths: EntryPaths = pluginTools(PLUGIN_ROOT);
    if (["session-start", "pre-compact", "stop", "prompt"].includes(mode as string)) return await handle(mode, callEvent(call), paths);
    throw new Error(`unknown mode ${mode}`);
  } catch (e) {
    hookError(`project-state ${mode}`, e);
    return "";
  }
}
