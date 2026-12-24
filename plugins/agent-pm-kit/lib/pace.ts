// SPDX-License-Identifier: MIT
// PM pace hook. `prompt` (UserPromptSubmit) suppresses digit-only repeats per context; state/band/policy changes and `startup|clear|compact` re-arm.
// `tool` (PostToolUse, every tool) measures at most once per CHECK_S and speaks only on a change: band, an account closing or opening, its room crossing route.room_min, a stale reading.
// Also a CHANGE line when the skill config or a stored account policy changed (lib/config.ts storedKey: <state>/<skill>/config.json, <state>/accounts.json), and one line when an account's policy override or a temporary config override passes its end, or the sampler ends an override at a 7 d window reset.
// Numbers and rules have one home each: context band = context_usage.py --state (its BANDS rule), account state and room = lib/routing/accounts.ts, in this process.
// Accounts come from the meter readings alone (meterRows): no spend, since this session's own transcript has always changed since the last read, so every call would parse it again, and a cold store all of them. A used % is then up to half a meter step off quota_status's estimate.
// Silent without the usage log (the sampler has not written one yet), for Workers and for print-mode runs.
// Failure policy: any error -> exit 0, logged to hook-errors.log (lib/hook-errors.ts); never blocks a prompt or a tool.
// Worker wrap-up (wrapUp, `tool` only): a Worker session (role() Worker, not a native subagent) or a native pm-kit role agent (agent_type agent-pm-kit:<role>; other subagents get nothing) measures its own context at most once per pace.check_s
// (context_usage.py --json, + --agent for a native one: its own transcript) against its worker.caps_k cap for the brief's Kind (lib/worker-caps.ts capSub; forFamily, `native` runtime for a native agent; family from the measured model) and speaks once at worker.wrap_up_pct, once at the cap. Researchers and a no-cap Kind (research): silent. No usage log needed.
// The cap text offers `need <K>K: <reason>` with the id the PM extends (session id; agent id for a native one). A live extension (the report's "extend", set by the PM with context_usage.py --extend K --session <id>) replaces the cap: quiet below K, the cap text from K; a changed extension re-arms the levels.
// Usage: node hooks/pace.mjs prompt|tool < hook-payload.json
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PM, WORKER, addContext, replyIsRead, role, sticky } from "./sticky.ts";
import { hookError } from "./hook-errors.ts";
import { NAME, home, stateRoot, usageLog } from "./paths.ts";
import { activeOverrides, activeTemps, configLine, effective, forFamily, localWhen, storedKey } from "./config.ts";
import { PLUGIN_ROOT } from "./plugin-root.ts";
import { toolArgv } from "./run-tool-core.ts";
import { parseBrief } from "./brief.ts";
import { family } from "./quota/parse.ts";
import { capSub } from "./worker-caps.ts";
import { labelOf, meterRows, stateOf, type AccountRow } from "./routing/accounts.ts";
import { readHookEvent } from "./platform/index.ts";
import type { HookEvent, PlatformName } from "./platform/types.ts";

const SCRIPTS = join(PLUGIN_ROOT, "skills", "delegation-orchestrator", "scripts");
const STATE_DIR = join(stateRoot(), "cache", "pace");
const SKILL = "delegation-orchestrator";
const validSession = (id: string | null | undefined): id is string => /^[0-9a-f-]{36}$/.test(id ?? "");
// pace.check_s (tool-hook throttle): config key, derivation in its doc; read per run (an unreadable user file reads as the shipped values). Stale = routing/accounts.ts STALE_MIN.
const TOOL_TIMEOUT_MS = 8_000; // settings timeout is 15 s
const quietBand = (b: any): boolean => b === null || b === "" || String(b).startsWith("normal"); // null = no usage yet (first prompt); "" = bands off for this family; "normal", plain or "normal (extended to K by the PM)" = below its first band
const AGENT_PREFIX = `${NAME}:`; // native role agents (agents/<role>.md)
const WRAP = 1, CAP = 2; // wrapUp levels, said once each
type ToolReader = (script: string, args: string[]) => Promise<string | null>;
type RowReader = (now: number) => AccountRow[];
const claudeRows: RowReader = (now) => meterRows(["claude"], now);

/** Entry body (hooks/pace.mjs): stdin payload -> sticky text on stdout; argv[2] = prompt | tool. */
export async function main(platform: PlatformName) {
  try {
    const p = readHookEvent(platform);
    const r = role(p);
    if (r === WORKER && process.argv[2] === "tool") {
      // a Worker's own wrap-up; no replyIsRead gate: the text goes to the worker's context, never to a parsed reply
      const text = await wrapUp(p).catch((e) => (hookError("pace", e), ""));
      if (text) addContext({ platform: p.platform, event: "PostToolUse" }, text);
    } else if (replyIsRead(platform) && r === PM) {
      const mode = process.argv[2]!;
      const text = await pace(p, mode).catch((e) => (hookError("pace", e), ""));
      if (text) addContext({ platform: p.platform, event: mode === "prompt" ? "UserPromptSubmit" : "PostToolUse" }, text);
    }
  } catch (e) {
    hookError("pace", e);
  }
}


/** One hook run -> sticky text, "" when silent. prompt always measures; tool measures unless the last measure is younger than pace.check_s. */
export async function pace(p: HookEvent, mode: string, runTool: ToolReader = run, readAccounts: RowReader = claudeRows): Promise<string> {
  if (mode !== "prompt" && mode !== "tool") throw new Error(`unknown mode ${mode}`);
  if (!existsSync(usageLog())) return "";
  const file = join(STATE_DIR, `${validSession(p.sessionId) ? p.sessionId : "unknown"}.json`);
  const old = readState(file);
  const now = Date.now() / 1000;
  const cfg = effective(SKILL, now);
  if (mode === "tool" && now - (old.t ?? 0) < cfg["pace.check_s"]) return "";
  const cur = { t: now, promptKey: old.promptKey, roomMin: cfg["route.room_min"], ...(await measure(p, old, runTool)), accts: accountsAt(now, old, readAccounts), ...safeConfigState(now), overrun: lastOverrun() };
  const changes = old.t === undefined ? [] : diff(old, cur);
  let text = (mode === "prompt" ? [line(cur), ...changes] : changes.length ? [...changes, line(cur)] : []).filter(Boolean).join("\n");
  if (mode === "prompt" && text) {
    const key = text.replace(/\d/g, "");
    if (typeof old.t === "number" && key === old.promptKey && changes.length === 0) text = "";
    else cur.promptKey = key;
  }
  try {
    mkdirSync(STATE_DIR, { recursive: true });
    writeFileSync(file, JSON.stringify(cur));
  } catch (e) {
    try { hookError("pace", e); } catch { /* state failure must not silence the prompt */ }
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
  } catch { /* missing or broken state already fails open on the next prompt */ }
}

/** Worker wrap-up text for one PostToolUse of a Worker payload, "" when silent (see the header). State <state>/cache/pace/worker-<session>[.<agent>].json = {t, said, ext}: last measure time + highest level said under extension ext (null = none). */
export async function wrapUp(p: HookEvent, runTool: ToolReader = run): Promise<string> {
  const agent = typeof p.subagent?.id === "string" && /^[\w-]+$/.test(p.subagent.id) ? p.subagent.id : "";
  if (p.subagent?.id != null && !(agent && String(p.subagent?.type ?? "").startsWith(AGENT_PREFIX))) return ""; // a subagent that is no pm-kit role agent (Explore, ...)
  const brief = briefOf(p);
  const sub = brief.role === "researcher" ? null : capSub(brief.kind as string);
  if (!sub) return "";
  const sid = validSession(p.sessionId) ? p.sessionId : "unknown";
  const file = join(STATE_DIR, `worker-${sid}${agent ? `.${agent}` : ""}.json`);
  const old = readState(file);
  const now = Date.now() / 1000;
  const cfg = effective(SKILL, now);
  if (now - (old.t ?? 0) < cfg["pace.check_s"]) return "";
  const m = await ownContext(p, agent, runTool);
  const caps = m && forFamily(cfg["worker.caps_k"], family(m.model), agent ? "native" : undefined);
  const ext = m ? m.ext : old.ext ?? null;
  const said = ext === (old.ext ?? null) ? old.said ?? 0 : 0; // a granted, changed or ended extension re-arms the levels
  const w = m && caps ? wrapNote(m.tokens, caps[sub], cfg["worker.wrap_up_pct"], m.model, said, ext, agent || sid, sub) : { said, text: "" };
  mkdirSync(STATE_DIR, { recursive: true });
  writeFileSync(file, JSON.stringify({ t: now, said: w.said, ext }));
  return w.text ? sticky("pace", WORKER, w.text) : "";
}

/** {role, kind} of a Worker payload: a native agent's role from its agent_type, kind null (its payload carries the parent's transcript); else the first prompt's `Role:` (default implementer) and `Kind:` lines. */
/** context_usage.py defaults to Claude; non-Claude platforms (Codex, Antigravity) pass `--platform <name>`. */
const platformArgs = (p: HookEvent): string[] => (p.platform === "claude" ? [] : ["--platform", p.platform]);

function briefOf(p: HookEvent): { role: string; kind: string | null } {
  if (p.subagent?.id != null) return { role: String(p.subagent?.type ?? "").slice(AGENT_PREFIX.length), kind: null };
  const text = p.transcript?.firstPrompt() ?? "";
  const { role, kind } = parseBrief(text);
  return { role, kind };
}

/** {tokens, model, ext} of the worker's own context (context_usage.py --json; --agent for a native subagent, whose transcript_path is its parent's; ext = its live extension K or null), null when not readable. */
async function ownContext(p: HookEvent, agent: string, runTool: ToolReader): Promise<{ tokens: number; model: string; ext: number | null } | null> {
  const args = ["--json", "--cwd", String(p.cwd ?? home()), ...platformArgs(p)];
  if (p.transcript?.ref) args.push("--transcript", p.transcript?.ref);
  else if (validSession(p.sessionId)) args.push("--session", p.sessionId);
  else return null;
  if (agent) args.push("--agent", agent);
  try {
    const r = JSON.parse(await runTool("context_usage.py", args) as string);
    return typeof r.tokens === "number" ? { tokens: r.tokens, model: r.model ?? "", ext: typeof r.extend === "number" ? r.extend : null } : null;
  } catch { return null; }
}

/** Pure: tokens vs cap (thousand tokens; not a number = no cap -> silent) at pct -> {said, text}: the level reached (WRAP at pct of cap, CAP at cap) is said once, only when above `said`.
 * ext = the PM's extension K (null = none): replaces cap and WRAP -> quiet below K, CAP from K. id = what the PM passes to --extend --session. sub = the worker.caps_k sub-key capK came from. */
export function wrapNote(tokens: number, capK: any, pct: number, model: string, said: number, ext: number | null = null, id = "?", sub = "impl"): { said: number; text: string } {
  if (typeof capK !== "number") return { said, text: "" };
  const k = Math.round(tokens / 1000);
  const level = ext ? (tokens >= ext * 1000 ? CAP : 0) : tokens >= capK * 1000 ? CAP : tokens >= (capK * 1000 * pct) / 100 ? WRAP : 0;
  if (level <= said) return { said, text: "" };
  const atCap = `At the cap (rules section Worker): commit, write the state note (done / next / traps) at \`.tmp/<Task>/state.md\`, then stop, or hand back \`need <K>K: <reason>\` (K = total context to finish; id ${id}) for the PM to extend or decline; never extend yourself; do not run the definition of done.`;
  const text = level === CAP
    ? `Context ${k}K reached ${ext ? `the ${ext}K extension the PM granted (${model})` : `your ${capK}K ${sub} soft cap (${model})`}. ${atCap}`
    : `Context ${k}K, past ${pct} % of your ${capK}K ${sub} soft cap (${model}): start wrapping up -- finish the current step, start nothing new, head for the report (rules section Worker).`;
  return { said: level, text };
}

/** Context size and band. context_usage timing out is its own state: logged, and ctx + band stay as `old` had them, so no band change is emitted from a missing reading. */
async function measure(p: HookEvent, old: any, runTool: ToolReader): Promise<any> {
  const args = ["--state", "--cwd", String(p.cwd ?? home()), ...platformArgs(p)];
  if (p.transcript?.ref) args.push("--transcript", p.transcript?.ref); // the cwd moves with the shell; the transcript does not
  else if (validSession(p.sessionId)) args.push("--session", p.sessionId);
  const ctxText = await runTool("context_usage.py", args);
  const s = summarize(ctxText ?? "");
  if (ctxText === null) {
    hookError("pace", new Error(`context_usage.py timed out after ${TOOL_TIMEOUT_MS} ms: context band kept as before`));
    Object.assign(s, { ctx: old.ctx ?? "?", band: old.band === undefined ? "" : old.band }); // a stored null (no usage yet) stays null: "" would announce a band change at the next reading
  }
  return s;
}

/** Stdout of one plugin tool; null when it timed out, "" when it did not run. rc 1 is a reading with findings, not a failure. */
function run(script: string, args: string[]): Promise<string | null> {
  const [cmd, ...rest] = toolArgv(join(SCRIPTS, script), args);
  return new Promise<string | null>((resolve) => {
    execFile(cmd, rest, { encoding: "utf8", timeout: TOOL_TIMEOUT_MS, windowsHide: true }, (err, out) => {
      resolve(err?.killed ? null : err && err.code !== 1 ? "" : (out ?? "").replace(/\r\n/g, "\n")); // Windows Python writes CRLF; `.` stops at \r
    });
  });
}

/** {ctx, band} from context_usage --state text. band null = no usage yet (first prompt): quiet, no change announced from or to it. Pure. */
export function summarize(ctxText: string): { ctx: string; band: string | null } {
  const parent = ctxText.split("\n").find((l) => /^parent[ :]/.test(l)) ?? ""; // "parent <id> ..." or, with no transcript, "parent: ..."
  // no usage yet: parent_line's "parent <id>: no main-thread usage in <path>" or its no-transcript head "parent: no non-worker transcript ..."; not a failure
  if (/^parent(?: \S+)?: no (?:main-thread usage|non-worker transcript)/.test(parent)) return { ctx: "-", band: null };
  const ctx = parent.match(/ctx (\S+)/)?.[1], band = parent.match(/ band: (.*)$/)?.[1]!.trim();
  // no band part on a parent line = bands "off" for this family: band "" (line() drops it)
  return { ctx: ctx ?? "?", band: band ?? (ctx ? "" : "context_usage gave no parent line") };
}

/** Account rows -> {acct: {label, state, closed, room, stale, age}}; room to the 2 decimals the text shows. Pure. */
export const accountsOf = (rows: readonly AccountRow[]): Record<string, any> => Object.fromEntries(rows.map((r) => {
  const age = /^stale (\d+)m/.exec(r.closed);
  return [r.acct, { label: labelOf(r), state: stateOf(r), closed: r.closed !== "", room: r.room === null ? null : Number(r.room.toFixed(2)), stale: age !== null, age: age ? Number(age[1]) : null }];
}));

/** Accounts now; a failed read is logged and keeps the last measure: no change is announced from a missing reading. */
function accountsAt(now: number, old: any, read: RowReader): Record<string, any> {
  try { return accountsOf(read(now)); } catch (e) { hookError("pace", e); return old.accts ?? {}; }
}

/** Account as routing names it: hash + its [name, t3_provider] label when it has one. */
function who(id: string, x: any): string {
  return x?.label ? `${id} [${x.label}]` : id;
}

/** "" when nothing needs action; else "pace: action needed" + one line per item (context band, then each account closed or below s.roomMin, with its action). */
export function line(s: any): string {
  const items = quietBand(s.band) ? [] : [`ctx ${s.ctx}, band: ${s.band}`];
  for (const [id, x] of Object.entries(s.accts) as [string, any][]) {
    const act = [];
    if (x.closed) act.push("no new worker on this account");
    else if (x.room !== null && x.room < s.roomMin) act.push(`room below route.room_min ${s.roomMin}: fewer workers here`);
    if (x.stale) act.push("quota reading STALE: check the usage-sample task before pacing on it" + overrunNote(s, x));
    if (act.length) items.push(`${who(id, x)} ${x.state}${x.room === null ? "" : ` room ${x.room.toFixed(2)}`}: ${act.join("; ")}`);
  }
  return items.length ? ["pace: action needed", ...items.map((i) => `- ${i}`)].join("\n") : "";
}

/** Newest row of <state>/cache/quota-sample/overruns.jsonl ({t, pid, started, due}), null when missing or unreadable (the STALE text then stays as it was). */
export function lastOverrun(): any {
  try {
    const rows = readFileSync(join(stateRoot(), "cache", "quota-sample", "overruns.jsonl"), "utf8").split("\n").filter((l) => l.trim());
    const r = JSON.parse(rows.at(-1) as string);
    return typeof r?.t === "number" ? r : null;
  } catch { return null; }
}

/** "; last sampler run did not finish (...)" when the newest overrun is newer than the account's reading (reading time = s.t - age); "" otherwise. */
export function overrunNote(s: any, x: any): string {
  const o = s.overrun;
  if (!o || x.age == null || !(o.t > s.t - x.age * 60)) return "";
  return `; last sampler run did not finish (${Math.round((s.t - o.t) / 60)} min ago, sampling ${o.due?.length ? o.due.join(", ") : "none"})`;
}

/** Config part of the state: display line, stored change key, live overrides. {} when config cannot be read: a broken file must not silence the quota line. */
export function safeConfigState(now: number): any {
  try { return { cfg: configLine(now), key: storedKey(), ovr: activeOverrides(now), tmp: activeTemps(now) }; } catch { return {}; }
}

/** Transition lines old -> cur, each naming the rule to follow. An override that passed since old: one expiry line; the stored key does not move at expiry, so no CHANGE config for it. */
export function diff(old: any, cur: any): string[] {
  const out: string[] = [];
  if (old.key !== undefined && cur.key !== undefined && old.key !== cur.key) out.push(`CHANGE config: ${cur.cfg || "every value is the default, no account policy"}`);
  // The stored state is the one truth (readers: time rule only). An override ends by its time, or -- tied to the 7 d window (burn / unlimited / stop set without an end, --reset-at) -- when the sampler removes it from accounts.json at a window reset, or for stop ("even") at its even rate (quota_lib.end_at_window_reset, end_at_even_rate).
  // ! a removal by config.mjs before the end reads the same as the sampler's; config.mjs's own output and the CHANGE config line name it.
  for (const [name, o] of Object.entries(old.ovr ?? {}) as [string, any][]) {
    const reset = name.startsWith("reset-at:");
    const byTime = o.until <= cur.t && cur.ovr?.[name]?.until !== o.until;
    const byWindow = !byTime && !cur.ovr?.[name] && (reset || o.end === "7d_reset" || o.end === "even");
    if (!byWindow && !byTime) continue;
    const at = localWhen(byTime ? o.until : cur.t, cur.t), who = reset ? name.slice("reset-at:".length) : name;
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
    if (o.room !== null && x.room !== null && (o.room < cur.roomMin) !== (x.room < cur.roomMin)) {
      out.push(`CHANGE ${who(id, x)} room ${x.room.toFixed(2)} ${x.room < cur.roomMin ? "below" : "back at or above"} route.room_min ${cur.roomMin}: ${x.room < cur.roomMin ? "fewer workers here" : "room is back"}`);
    }
    if (!o.stale && x.stale) out.push(`CHANGE ${who(id, x)} quota reading STALE: check the usage-sample task before pacing on it${overrunNote(cur, x)}`);
  }
  return out;
}

/** The session's last stored measure: {t (epoch s), band (context_usage's band text; null = no usage yet)}, null when none is stored. The Stop gate (hooks/project-state.mjs) reads it; it runs no python. */
export function paceBand(sessionId: string): any {
  if (!validSession(sessionId)) return null;
  const s = readState(join(STATE_DIR, `${sessionId}.json`));
  return s.t === undefined ? null : { t: s.t, band: s.band ?? null };
}

function readState(file: string): any {
  try {
    const state = JSON.parse(readFileSync(file, "utf8"));
    return state && typeof state === "object" && !Array.isArray(state) ? state : {};
  } catch { return {}; }
}
