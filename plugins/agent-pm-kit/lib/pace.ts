// SPDX-License-Identifier: MIT
// PM pace hook. `prompt` (UserPromptSubmit) suppresses digit-only repeats per context; state/band/policy changes and `startup|clear|compact` re-arm.
// `tool` (PostToolUse, every tool) measures at most once per CHECK_S and speaks only on a change: band, an account closing or opening, its room crossing route.room_min, a stale reading, a failed scheduled %/$ fit.
// Also a CHANGE line when the skill config or a stored account policy changed (lib/config.ts storedKey: <state>/<skill>/config.json, <state>/accounts.json), and one line when an account's policy override or a temporary config override passes its end, or the sampler ends an override at a 7 d window reset.
// Numbers and rules have one home each: context band = lib/context-usage.ts, account state and room = lib/routing/accounts.ts, both read in this process.
// Accounts come from the meter readings alone (meterRows): no spend, since this session's own transcript has always changed since the last read, so every call would parse it again, and a cold store all of them. A used % is then up to half a meter step off quota_status's estimate.
// Silent without the usage log (the sampler has not written one yet), for Workers and for print-mode runs.
// Failure policy: any error -> exit 0, logged to hook-errors.log (lib/hook-errors.ts); never blocks a prompt or a tool.
// Worker wrap-up (wrapUp, `tool` only): a Worker session (role() Worker, not a native subagent) or a native pm-kit role agent (agent_type agent-pm-kit:<role>; other subagents get nothing) measures its own context at most once per pace.check_s
// (context-usage.ts contextReport; a native one: its own transcript) against its worker.caps_k cap for the brief's Kind (lib/worker-caps.ts capSub; forFamily, `native` runtime for a native agent; family from the measured model) and speaks once at worker.wrap_up_pct, once at the cap. Researchers and a no-cap Kind (research): silent. No usage log needed.
// The cap text offers `need <K>K: <reason>` with the id the PM extends (session id; agent id for a native one). A live extension (the report's "extend", set by the PM with context_usage --extend K --session <id>) replaces the cap: quiet below K, the cap text from K; a changed extension re-arms the levels.
// Usage: node hooks/pace.mjs prompt|tool < hook-payload.json
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { PM, WORKER, contextOutput, replyIsRead, role, sticky } from "./sticky.ts";
import { hookError } from "./hook-errors.ts";
import { NAME, home, stateRoot, usageLog } from "./paths.ts";
import { activeOverrides, activeTemps, configLine, effective, forFamily, isDict, localWhen, storedKey } from "./config.ts";
import { Stop, contextReport, pmContext, type Where } from "./context-usage.ts";
import { parseBrief } from "./brief.ts";
import { family } from "./quota/parse.ts";
import { capSub } from "./worker-caps.ts";
import { fitNote, labelOf, meterRows, stateOf, type AccountRow } from "./routing/accounts.ts";
import { rankNow, rankText, type Rank } from "./routing/route.ts";
import { callEvent, platformAdapter } from "./platform/index.ts";
import type { HookCall, HookEvent, PlatformName } from "./platform/types.ts";

const STATE_DIR = join(stateRoot(), "cache", "pace");
const SKILL = "delegation-orchestrator";
const validSession = (id: string | null | undefined): id is string => /^[0-9a-f-]{36}$/.test(id ?? "");
// pace.check_s (tool-hook throttle): config key, derivation in its doc; read per run (an unreadable user file reads as the shipped values). Stale = routing/accounts.ts STALE_MIN.
const quietBand = (b: any): boolean => b === null || b === "" || String(b).startsWith("normal"); // null = no usage yet (first prompt); "" = bands off for this family; "normal", plain or "normal (extended to K by the PM)" = below its first band
const AGENT_PREFIX = `${NAME}:`; // native role agents (agents/<role>.md)
const WRAP = 1,
  CAP = 2; // wrapUp levels, said once each
type RowReader = (now: number) => AccountRow[];
const claudeRows: RowReader = (now) => meterRows(["claude"], now);

/** args[0] = prompt | tool. */
export async function main(call: HookCall): Promise<string> {
  try {
    const p = callEvent(call),
      mode = call.args[0]!;
    const r = role(p);
    if (r === WORKER && mode === "tool") {
      // a Worker's own wrap-up; no replyIsRead gate: the text goes to the worker's context, never to a parsed reply
      const text = await wrapUp(p).catch((e) => (hookError("pace", e), ""));
      if (text) return contextOutput({ platform: p.platform, event: "PostToolUse" }, text);
    } else if (replyIsRead(call.platform) && r === PM) {
      const text = await pace(p, mode).catch((e) => (hookError("pace", e), ""));
      if (text) return contextOutput({ platform: p.platform, event: mode === "prompt" ? "UserPromptSubmit" : "PostToolUse" }, text);
    }
  } catch (e) {
    hookError("pace", e);
  }
  return "";
}

/** False: this call ends after a few small file reads. True: it measures, which reads a whole transcript and the usage log. */
export function measures(p: HookEvent, mode: string): boolean {
  if (role(p) === WORKER) return mode === "tool" && wrapUpDue(p) !== null;
  return replyIsRead(p.platform) && (paceDue(p, mode) !== null || ownEditsDue(p, mode) !== null);
}

type Due = { file: string; old: any; now: number; cfg: Record<string, any> };
type EditLimit = { calls: number; files: number };
type EditsDue = Due & { limit: EditLimit };
export type PaceDeps = { rank?: (kind: string, providers: readonly string[] | null) => Promise<Rank>; checkIgnore?: (repoRoot: string, relPaths: readonly string[]) => Set<string> };

const canDispatch = (platform: PlatformName, env: NodeJS.ProcessEnv = process.env): boolean => platformAdapter(platform).tools["dispatch-native"].length > 0 || Boolean(env.T3CODE_THREAD_ID);

function ownEditsLimit(cfg: Record<string, any>): EditLimit | null {
  const v = cfg["pace.own_edits"];
  if (!isDict(v)) return null;
  const calls = v.calls,
    files = v.files;
  return typeof calls === "number" && calls > 0 && typeof files === "number" && files > 0 ? { calls, files } : null;
}

/** What a PM's measure starts from; null = none now: no usage log, or a tool call within pace.check_s of the last one. */
function paceDue(p: HookEvent, mode: string): Due | null {
  if (mode !== "prompt" && mode !== "tool") throw new Error(`unknown mode ${mode}`);
  if (!existsSync(usageLog())) return null;
  const file = join(STATE_DIR, `${validSession(p.sessionId) ? p.sessionId : "unknown"}.json`),
    old = readState(file),
    now = Date.now() / 1000,
    cfg = effective(SKILL, now);
  return mode === "tool" && now - (old.t ?? 0) < cfg["pace.check_s"] ? null : { file, old, now, cfg };
}

/** What the PostToolUse own-edits check starts from; null = off, no dispatch path, no transcript, or within pace.check_s of the last check. Works without a usage log. */
function ownEditsDue(p: HookEvent, mode: string, shared?: Due | null): EditsDue | null {
  if (mode !== "tool" || !p.transcript || !existsSync(p.transcript.ref) || !canDispatch(p.platform)) return null;
  const file = shared?.file ?? join(STATE_DIR, `${validSession(p.sessionId) ? p.sessionId : "unknown"}.json`),
    old = shared?.old ?? readState(file),
    now = shared?.now ?? Date.now() / 1000,
    cfg = shared?.cfg ?? effective(SKILL, now);
  const limit = ownEditsLimit(cfg);
  if (!limit) return null;
  const last = Math.max(typeof old.t === "number" ? old.t : 0, typeof old.editsT === "number" ? old.editsT : 0);
  return now - last < cfg["pace.check_s"] ? null : { file, old, now, cfg, limit };
}

const fileKey = (abs: string): string => (process.platform === "win32" ? abs.toLowerCase() : abs);

/** Nearest enclosing git work tree root (dir holding a .git dir or file), cached per directory; null outside git. */
function findRepoRoot(absPath: string, cache: Map<string, string | null>): string | null {
  const visited: string[] = [];
  let dir = dirname(absPath);
  for (;;) {
    if (cache.has(dir)) {
      const hit = cache.get(dir)!;
      for (const v of visited) cache.set(v, hit);
      return hit;
    }
    visited.push(dir);
    if (existsSync(join(dir, ".git"))) {
      for (const v of visited) cache.set(v, dir);
      return dir;
    }
    const parent = dirname(dir);
    if (parent === dir) {
      for (const v of visited) cache.set(v, null);
      return null;
    }
    dir = parent;
  }
}

const PRIVATE_ROOT_RE = /(?:^|\/)(?:docs\/\.agent|\.agents|\.claude|\.tmp)$/i;
const PRIVATE_REL_RE = /(?:^|\/)(?:docs\/\.agent|\.agents|\.claude|\.tmp)(?:\/|$)/i;

function isPrivateOrExcluded(repoRoot: string, absPath: string): { excluded: true } | { excluded: false; rel: string } {
  const normRoot = repoRoot.replaceAll("\\", "/").replace(/\/+$/, "");
  if (PRIVATE_ROOT_RE.test(normRoot)) return { excluded: true };
  const rel = relative(repoRoot, absPath).replaceAll("\\", "/");
  if (!rel || rel.startsWith("..") || rel === ".git" || rel.startsWith(".git/")) return { excluded: true };
  if (PRIVATE_REL_RE.test(rel)) return { excluded: true };
  return { excluded: false, rel };
}

/** One `git check-ignore --stdin -z` call for a repo -> set of ignored repo-relative POSIX paths. Throws on git failure. */
function gitIgnored(repoRoot: string, relPaths: readonly string[]): Set<string> {
  const r = spawnSync("git", ["-C", repoRoot, "check-ignore", "--stdin", "-z"], { input: `${relPaths.join("\0")}\0`, encoding: "utf8", windowsHide: true, timeout: 5000 });
  if (r.error) throw r.error;
  if (r.status !== 0 && r.status !== 1) throw new Error(`git check-ignore exited ${r.status ?? r.signal}: ${(r.stderr || "").trim()}`);
  const out = new Set<string>();
  if (r.status === 0 && r.stdout) for (const p of r.stdout.split("\0")) if (p) out.add(p.replaceAll("\\", "/"));
  return out;
}

/** Own-edits nudge for one PostToolUse of a PM payload: null when silent, else {text, since} to print and store. */
async function ownEditNote(p: HookEvent, old: any, limit: EditLimit, deps: PaceDeps): Promise<{ text: string; since: string } | null> {
  let raw;
  try {
    raw = p.transcript?.ownEdits(p.cwd ?? undefined);
  } catch (e) {
    hookError("pace", e);
    return null;
  }
  if (!raw || raw.since === null || raw.since === old.ownEditsSince) return null;
  if (raw.calls.length < limit.calls) return null;

  // Filter to existing files inside a non-private git work tree before running git check-ignore.
  const rootCache = new Map<string, string | null>();
  const candidatesPerCall: Array<Array<{ repo: string; rel: string; key: string }>> = [];
  const rawKeys = new Set<string>();
  for (const call of raw.calls) {
    const kept: Array<{ repo: string; rel: string; key: string }> = [];
    for (const rawPath of call.paths) {
      const abs = resolve(rawPath);
      try {
        if (!statSync(abs).isFile()) continue;
      } catch {
        continue;
      }
      const repo = findRepoRoot(abs, rootCache);
      if (!repo) continue;
      const check = isPrivateOrExcluded(repo, abs);
      if (check.excluded) continue;
      const key = fileKey(abs);
      kept.push({ repo, rel: check.rel, key });
      rawKeys.add(key);
    }
    if (kept.length) candidatesPerCall.push(kept);
  }
  if (candidatesPerCall.length < limit.calls || rawKeys.size < limit.files) return null;

  // One git check-ignore call per repo.
  const byRepo = new Map<string, Set<string>>();
  for (const items of candidatesPerCall) {
    for (const item of items) {
      let set = byRepo.get(item.repo);
      if (!set) {
        set = new Set<string>();
        byRepo.set(item.repo, set);
      }
      set.add(item.rel);
    }
  }
  const checkIgnore = deps.checkIgnore ?? gitIgnored;
  const ignoredByRepo = new Map<string, Set<string>>();
  try {
    for (const [repo, rels] of byRepo) ignoredByRepo.set(repo, checkIgnore(repo, [...rels]));
  } catch (e) {
    hookError("pace", e);
    return null;
  }

  let callCount = 0;
  const countedFiles = new Set<string>();
  for (const items of candidatesPerCall) {
    let callCounted = false;
    for (const item of items) {
      if (ignoredByRepo.get(item.repo)?.has(item.rel)) continue;
      countedFiles.add(item.key);
      callCounted = true;
    }
    if (callCounted) callCount++;
  }
  if (callCount < limit.calls || countedFiles.size < limit.files) return null;

  let ranked: Rank;
  try {
    const runRank = deps.rank ?? ((kind, providers) => rankNow(kind, providers, (e) => hookError("pace", e)));
    ranked = await runRank("bounded", null);
  } catch (e) {
    hookError("pace", e);
    return null;
  }
  if (!ranked.pick) return null;
  const pickLine = rankText(ranked).find((l) => l.startsWith("PICK "));
  if (!pickLine || pickLine.startsWith("PICK none")) return null;

  const after = raw.since.startsWith("dispatch:") ? "since the last dispatch" : "since the last Manager message";
  const text = [
    `pace: ${callCount} source ${callCount === 1 ? "edit" : "edits"} in ${countedFiles.size} ${countedFiles.size === 1 ? "file" : "files"} ${after}, none by a worker. Rule Orchestrating workers: hand the rest to a worker now, or say in the reply why it stays with you.`,
    pickLine,
    "Commit what you have to a branch first: a worker's checkout starts from a commit. Then dispatch with that pick; skill `agent-pm-kit:delegation-orchestrator` first if its text is not in your context.",
  ].join("\n");
  return { text, since: raw.since };
}

/** One hook run -> sticky text, "" when silent. prompt always measures; tool measures unless the last measure is younger than pace.check_s. */
export async function pace(p: HookEvent, mode: string, readContext: typeof pmContext = pmContext, readAccounts: RowReader = claudeRows, deps: PaceDeps = {}): Promise<string> {
  const due = paceDue(p, mode);
  const edits = ownEditsDue(p, mode, due);
  if (!due && !edits) return "";
  let text = "";
  let cur: any;
  let file: string;
  if (due) {
    const { old, now, cfg } = due;
    file = due.file;
    cur = { t: now, promptKey: old.promptKey, roomMin: cfg["route.room_min"], ...(await measure(p, old, readContext)), accts: accountsAt(now, old, readAccounts), fit: fitAt(now, old), ...safeConfigState(now), overrun: lastOverrun() };
    if (old.ownEditsSince !== undefined) cur.ownEditsSince = old.ownEditsSince;
    const changes = old.t === undefined ? [] : diff(old, cur);
    text = (mode === "prompt" ? [line(cur), ...changes] : changes.length ? [...changes, line(cur)] : []).filter(Boolean).join("\n");
    if (mode === "prompt" && text) {
      const key = text.replace(/\d/g, "");
      if (typeof old.t === "number" && key === old.promptKey && changes.length === 0) text = "";
      else cur.promptKey = key;
    }
  } else {
    file = edits!.file;
    cur = { ...edits!.old };
  }
  if (edits) {
    cur.editsT = edits.now;
    const nudge = await ownEditNote(p, edits.old, edits.limit, deps);
    if (nudge) {
      cur.ownEditsSince = nudge.since;
      text = text ? `${text}\n${nudge.text}` : nudge.text;
    }
  }
  try {
    mkdirSync(STATE_DIR, { recursive: true });
    writeFileSync(file, JSON.stringify(cur));
  } catch (e) {
    try {
      hookError("pace", e);
    } catch {
      /* state failure must not silence the prompt */
    }
  }
  return text ? sticky("pace", PM, text) : "";
}

/** Clears the prompt dedupe key after the session context is replaced. */
export function resetPromptState(sessionId: string): void {
  if (!validSession(sessionId)) return;
  try {
    const file = join(STATE_DIR, `${sessionId}.json`);
    const state = JSON.parse(readFileSync(file, "utf8"));
    if (!state || typeof state !== "object" || Array.isArray(state) || !Object.hasOwn(state, "promptKey")) return;
    delete state.promptKey;
    writeFileSync(file, JSON.stringify(state));
  } catch {
    /* missing or broken state already fails open on the next prompt */
  }
}

/** Worker wrap-up text for one PostToolUse of a Worker payload, "" when silent (see the header). State <state>/cache/pace/worker-<session>[.<agent>].json = {t, said, ext}: last measure time + highest level said under extension ext (null = none). */
export async function wrapUp(p: HookEvent, readReport: typeof contextReport = contextReport): Promise<string> {
  const due = wrapUpDue(p);
  if (!due) return "";
  const { file, old, now, cfg, agent, sid, sub } = due;
  const m = await ownContext(p, agent, readReport);
  const caps = m && forFamily(cfg["worker.caps_k"], family(m.model), agent ? "native" : undefined);
  const ext = m ? m.ext : (old.ext ?? null);
  const said = ext === (old.ext ?? null) ? (old.said ?? 0) : 0; // a granted, changed or ended extension re-arms the levels
  const w = m && caps ? wrapNote(m.tokens, caps[sub], cfg["worker.wrap_up_pct"], m.model, said, ext, agent || sid, sub) : { said, text: "" };
  mkdirSync(STATE_DIR, { recursive: true });
  writeFileSync(file, JSON.stringify({ t: now, said: w.said, ext }));
  return w.text ? sticky("pace", WORKER, w.text) : "";
}

/** What a worker's measure starts from; null = none now: no role agent of the kit, a kind without a cap, or within pace.check_s of the last one. */
function wrapUpDue(p: HookEvent): (Due & { agent: string; sid: string; sub: string }) | null {
  const agent = typeof p.subagent?.id === "string" && /^[\w-]+$/.test(p.subagent.id) ? p.subagent.id : "";
  if (p.subagent?.id != null && !(agent && String(p.subagent?.type ?? "").startsWith(AGENT_PREFIX))) return null; // a subagent that is no pm-kit role agent (Explore, ...)
  const brief = briefOf(p);
  const sub = brief.role === "researcher" ? null : capSub(brief.kind as string);
  if (!sub) return null;
  const sid = validSession(p.sessionId) ? p.sessionId : "unknown";
  const file = join(STATE_DIR, `worker-${sid}${agent ? `.${agent}` : ""}.json`),
    old = readState(file),
    now = Date.now() / 1000,
    cfg = effective(SKILL, now);
  return now - (old.t ?? 0) < cfg["pace.check_s"] ? null : { file, old, now, cfg, agent, sid, sub };
}

/** {role, kind} of a Worker payload: a native agent's role from its agent_type, kind null (its payload carries the parent's transcript); else the first prompt's `Role:` (default implementer) and `Kind:` lines. */
function briefOf(p: HookEvent): { role: string; kind: string | null } {
  if (p.subagent?.id != null) return { role: String(p.subagent?.type ?? "").slice(AGENT_PREFIX.length), kind: null };
  const text = p.transcript?.firstPrompt() ?? "";
  const { role, kind } = parseBrief(text);
  return { role, kind };
}

/** The session a payload names. The transcript first: the cwd moves with the shell, the transcript does not. */
const whereOf = (p: HookEvent): Where => ({ platform: p.platform, cwd: String(p.cwd ?? home()), ...(p.transcript?.ref ? { transcript: p.transcript.ref } : validSession(p.sessionId) ? { session: p.sessionId } : {}) });

/** {tokens, model, ext} of the worker's own context (agent = a native subagent, whose transcript_path is its parent's; ext = its live extension K or null); null when there is none yet, or when the read failed (logged). */
async function ownContext(p: HookEvent, agent: string, readReport: typeof contextReport): Promise<{ tokens: number; model: string; ext: number | null } | null> {
  const at = whereOf(p);
  if (!at.transcript && !at.session) return null;
  try {
    const r = await readReport({ ...at, ...(agent ? { agent } : {}) });
    return { tokens: r.tokens, model: r.model ?? "", ext: r.extend };
  } catch (e) {
    if (!(e instanceof Stop)) hookError("pace", e);
    return null;
  }
}

/** Pure: tokens vs cap (thousand tokens; not a number = no cap -> silent) at pct -> {said, text}: the level reached (WRAP at pct of cap, CAP at cap) is said once, only when above `said`.
 * ext = the PM's extension K (null = none): replaces cap and WRAP -> quiet below K, CAP from K. id = what the PM passes to --extend --session. sub = the worker.caps_k sub-key capK came from. */
export function wrapNote(tokens: number, capK: any, pct: number, model: string, said: number, ext: number | null = null, id = "?", sub = "impl"): { said: number; text: string } {
  if (typeof capK !== "number") return { said, text: "" };
  const k = Math.round(tokens / 1000);
  const level = ext ? (tokens >= ext * 1000 ? CAP : 0) : tokens >= capK * 1000 ? CAP : tokens >= (capK * 1000 * pct) / 100 ? WRAP : 0;
  if (level <= said) return { said, text: "" };
  const atCap = `At the cap (rules section Worker): commit, write the state note (done / next / traps) at \`.tmp/<Task>/state.md\`, then stop, or hand back \`need <K>K: <reason>\` (K = total context to finish; id ${id}) for the PM to extend or decline; never extend yourself; do not run the definition of done.`;
  const text =
    level === CAP
      ? `Context ${k}K reached ${ext ? `the ${ext}K extension the PM granted (${model})` : `your ${capK}K ${sub} soft cap (${model})`}. ${atCap}`
      : `Context ${k}K, past ${pct} % of your ${capK}K ${sub} soft cap (${model}): start wrapping up -- finish the current step, start nothing new, head for the report (rules section Worker).`;
  return { said: level, text };
}

/** {ctx, band} of this session; band null = no usage yet: quiet, no change announced from or to it. A failed read is logged and keeps the last ones, so no change is announced from a missing reading. */
async function measure(p: HookEvent, old: any, readContext: typeof pmContext): Promise<{ ctx: string; band: string | null }> {
  try {
    const c = await readContext(whereOf(p));
    return c === null || c.ctx === null ? { ctx: "-", band: null } : { ctx: c.ctx, band: c.band };
  } catch (e) {
    hookError("pace", e);
    return { ctx: old.ctx ?? "-", band: old.band ?? null };
  }
}

/** Account rows -> {acct: {label, state, closed, room, stale, age}}; room to the 2 decimals the text shows. Pure. */
export const accountsOf = (rows: readonly AccountRow[]): Record<string, any> =>
  Object.fromEntries(
    rows.map((r) => {
      const age = /^stale (\d+)m/.exec(r.closed);
      return [r.acct, { label: labelOf(r), state: stateOf(r), closed: r.closed !== "", room: r.room === null ? null : Number(r.room.toFixed(2)), stale: age !== null, age: age ? Number(age[1]) : null }];
    }),
  );

/** Accounts now; a failed read is logged and keeps the last measure: no change is announced from a missing reading. */
function accountsAt(now: number, old: any, read: RowReader): Record<string, any> {
  try {
    return accountsOf(read(now));
  } catch (e) {
    hookError("pace", e);
    return old.accts ?? {};
  }
}

/** The failed scheduled fit's line (routing/accounts.ts fitNote), null without one; a failed read is logged and keeps the last: neither cleared nor announced again. */
function fitAt(now: number, old: any): string | null {
  try {
    return fitNote(now);
  } catch (e) {
    hookError("pace", e);
    return old.fit ?? null;
  }
}

/** Account as routing names it: hash + its [name, t3_provider] label when it has one. */
function who(id: string, x: any): string {
  return x?.label ? `${id} [${x.label}]` : id;
}

/** "" when nothing needs action; else "pace: action needed" + one line per item (context band, then each account closed or below s.roomMin, with its action, then a failed %/$ fit). */
export function line(s: any): string {
  const items = quietBand(s.band) ? [] : [`ctx ${s.ctx}, band: ${s.band}`];
  for (const [id, x] of Object.entries(s.accts) as [string, any][]) {
    const act = [];
    if (x.closed) act.push("no new worker on this account");
    else if (x.room !== null && x.room < s.roomMin) act.push(`room below route.room_min ${s.roomMin}: fewer workers here`);
    if (x.stale) act.push("quota reading STALE: check the usage-sample task before pacing on it" + overrunNote(s, x));
    if (act.length) items.push(`${who(id, x)} ${x.state}${x.room === null ? "" : ` room ${x.room.toFixed(2)}`}: ${act.join("; ")}`);
  }
  if (s.fit) items.push(s.fit);
  return items.length ? ["pace: action needed", ...items.map((i) => `- ${i}`)].join("\n") : "";
}

/** Newest row of <state>/cache/quota-sample/overruns.jsonl ({t, pid, started, due}), null when missing or unreadable (the STALE text then stays as it was). */
export function lastOverrun(): any {
  try {
    const rows = readFileSync(join(stateRoot(), "cache", "quota-sample", "overruns.jsonl"), "utf8")
      .split("\n")
      .filter((l) => l.trim());
    const r = JSON.parse(rows.at(-1) as string);
    return typeof r?.t === "number" ? r : null;
  } catch {
    return null;
  }
}

/** "; last sampler run did not finish (...)" when the newest overrun is newer than the account's reading (reading time = s.t - age); "" otherwise. */
export function overrunNote(s: any, x: any): string {
  const o = s.overrun;
  if (!o || x.age == null || !(o.t > s.t - x.age * 60)) return "";
  return `; last sampler run did not finish (${Math.round((s.t - o.t) / 60)} min ago, sampling ${o.due?.length ? o.due.join(", ") : "none"})`;
}

/** Config part of the state: display line, stored change key, live overrides. {} when config cannot be read: a broken file must not silence the quota line. */
export function safeConfigState(now: number): any {
  try {
    return { cfg: configLine(now), key: storedKey(), ovr: activeOverrides(now), tmp: activeTemps(now) };
  } catch {
    return {};
  }
}

/** Transition lines old -> cur, each naming the rule to follow. An override that passed since old: one expiry line; the stored key does not move at expiry, so no CHANGE config for it. */
export function diff(old: any, cur: any): string[] {
  const out: string[] = [];
  if (old.key !== undefined && cur.key !== undefined && old.key !== cur.key) out.push(`CHANGE config: ${cur.cfg || "every value is the default, no account policy"}`);
  // The stored state is the one truth (readers: time rule only). An override ends by its time, or -- tied to the 7 d window (burn / unlimited / stop set without an end, --reset-at) -- when the sampler removes it from accounts.json at a window reset, or for stop ("even") at its even rate.
  // ! a removal by config.mjs before the end reads the same as the sampler's; config.mjs's own output and the CHANGE config line name it.
  for (const [name, o] of Object.entries(old.ovr ?? {}) as [string, any][]) {
    const reset = name.startsWith("reset-at:");
    const byTime = o.until <= cur.t && cur.ovr?.[name]?.until !== o.until;
    const byWindow = !byTime && !cur.ovr?.[name] && (reset || o.end === "7d_reset" || o.end === "even");
    if (!byWindow && !byTime) continue;
    const at = localWhen(byTime ? o.until : cur.t, cur.t),
      who = reset ? name.slice("reset-at:".length) : name;
    if (reset) out.push(`CHANGE ${who}: early 7d reset ${byTime ? `time ${at} passed` : `seen at ${at}`} -> reset-at cleared, pacing to the provider's reset`);
    else if (o.end === "7d_reset") out.push(`CHANGE ${who}: 7d reset at ${at} -> policy ${o.policy} ended, now pace`);
    else if (o.end === "even") out.push(`CHANGE ${who}: even rate or 7d reset at ${at} -> policy ${o.policy} ended, now pace`);
    else out.push(`CHANGE ${who}: policy ${o.policy} expired at ${at} -> pace`);
  }
  for (const [id, o] of Object.entries(old.tmp ?? {}) as [string, any][]) {
    if (o.until <= cur.t && cur.tmp?.[id]?.until !== o.until) out.push(`CHANGE ${id.split(":")[1]} override expired at ${localWhen(o.until, cur.t)}`);
  }
  if (old.band !== cur.band && old.band !== null && cur.band !== null) out.push(`CHANGE context band -> ${cur.band || "off"}`); // null = no usage yet: no change from or to it
  for (const [id, x] of Object.entries(cur.accts) as [string, any][]) {
    const o = old.accts?.[id];
    if (!o) continue;
    if (o.closed !== x.closed) out.push(x.closed ? `CHANGE ${who(id, x)} ${x.state}: no new worker on this account` : `CHANGE ${who(id, x)} open again (${x.state}): workers may be dispatched here`);
    if (o.room !== null && x.room !== null && o.room < cur.roomMin !== x.room < cur.roomMin) {
      out.push(`CHANGE ${who(id, x)} room ${x.room.toFixed(2)} ${x.room < cur.roomMin ? "below" : "back at or above"} route.room_min ${cur.roomMin}: ${x.room < cur.roomMin ? "fewer workers here" : "room is back"}`);
    }
    if (!o.stale && x.stale) out.push(`CHANGE ${who(id, x)} quota reading STALE: check the usage-sample task before pacing on it${overrunNote(cur, x)}`);
  }
  if (!old.fit && cur.fit) out.push("CHANGE the scheduled %/$ fit failed: see the fits.json line"); // line() goes with every change and carries the reason
  return out;
}

/** The session's last stored measure: {t (epoch s), band (context-usage.ts's band text; null = no usage yet)}, null when none is stored. The Stop gate (hooks/project-state.mjs) reads it. */
export function paceBand(sessionId: string): any {
  if (!validSession(sessionId)) return null;
  const s = readState(join(STATE_DIR, `${sessionId}.json`));
  return s.t === undefined ? null : { t: s.t, band: s.band ?? null };
}

function readState(file: string): any {
  try {
    const state = JSON.parse(readFileSync(file, "utf8"));
    return state && typeof state === "object" && !Array.isArray(state) ? state : {};
  } catch {
    return {};
  }
}
