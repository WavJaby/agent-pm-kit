// SPDX-License-Identifier: MIT
// PM pacing hook. `prompt` (UserPromptSubmit) speaks only when something needs action: an account whose applied mode (quota_status: §2 row with its §2.1 policy) is not Normal / keep, a stale reading, a context band other than normal -- each with its action in words. All quiet -> nothing; the PM still runs quota_status before each dispatch (SKILL.md §1).
// `tool` (PostToolUse, every tool) measures at most once per CHECK_S and speaks only on a change: band, an account's mode, a 7d forecast flipping lasts <-> runs out, a stale reading.
// Also a CHANGE line when the skill config or a stored account policy changed (lib/config.mjs storedKey: <state>/<skill>/config.json, <state>/accounts.json), and one line when an account's policy override or a temporary config override passes its end, or the sampler ends an override at a 7 d window reset.
// Numbers and rules come from the delegation-orchestrator tools shipped in this plugin (context_usage.py --state: band = its BANDS rule; quota_status.py: §2 mode, policy applied); no second copy here.
// Both tools run at once through lib/run-tool.mjs (uv run). Silent without the usage log (the sampler has not written one yet), for Workers and for print-mode runs.
// Failure policy: any error -> exit 0, logged to hook-errors.log (lib/hook-errors.mjs); never blocks a prompt or a tool.
// prompt also delivers a recorded migration notice once (lib/migrations.mjs), even without the usage log.
// Worker wrap-up (wrapUp, `tool` only): a Worker session (role() Worker, not a native subagent) or a native pm-kit role agent (agent_type agent-pm-kit:<role>; other subagents get nothing) measures its own context at most once per pace.check_s
// (context_usage.py --json, + --agent for a native one: its own transcript) against its worker.caps_k cap for the brief's Kind (lib/worker-caps.mjs capSub; forFamily, `native` runtime for a native agent; family from the measured model) and speaks once at worker.wrap_up_pct, once at the cap. Researchers and a no-cap Kind (research): silent. No usage log needed.
// The cap text offers `need <K>K: <reason>` with the id the PM extends (session id; agent id for a native one). A live extension (the report's "extend", set by the PM with context_usage.py --extend K --session <id>) replaces the cap: quiet below K, the cap text from K; a changed extension re-arms the levels.
// Usage: node pace.mjs prompt|tool < hook-payload.json
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { PM, WORKER, addContext, firstPrompt, isDirectRun, readPayload, replyIsRead, role, sticky } from "./sticky.mjs";
import { hookError } from "../lib/hook-errors.mjs";
import { NAME, home, stateRoot, usageLog } from "../lib/paths.mjs";
import { activeOverrides, activeTemps, configLine, effective, family, forFamily, localWhen, storedKey } from "../lib/config.mjs";
import { toolArgv } from "../lib/run-tool.mjs";
import { deliverNotice } from "../lib/migrations.mjs";
import { KIND_LINE, capSub } from "../lib/worker-caps.mjs";

const PLUGIN_ROOT = fileURLToPath(new URL("..", import.meta.url));
const SCRIPTS = fileURLToPath(new URL("../skills/delegation-orchestrator/scripts/", import.meta.url));
const STATE_DIR = join(stateRoot(), "cache", "pace");
const SKILL = "delegation-orchestrator";
// pace.check_s (tool-hook throttle): config key, derivation in its doc; read per run (an unreadable user file reads as the shipped values). Stale = quota_status's per-platform default (no --stale).
const TOOL_TIMEOUT_MS = 8_000; // settings timeout is 15 s
// A window's forecast (w = "5" | "7") runs out before the reset or is used up: quota_status state codes, never its (localisable) text.
// ! every module const sits above the direct-run block: a const below it is in its TDZ when the entry runs, and the error is logged to hook-errors.log while the hook stays silent.
const OUT_STATES = new Set(["out", "full"]);

/** Applied mode -> the action in words. Normal / keep need none. Thresholds stay in quota_status (config mode.*): this only names what its row means. */
const ACTIONS = {
  Stop: () => "no new worker on this account",
  Hold5h: () => "no new worker on this account until the 5h forecast recovers or the 5h window resets",
  Savings: (x) => `fewer workers here (ahead ${x.ahead}, ratio ${x.ratio})`,
  Sprint: () => "quota would be left unused: dispatch more here",
};
const QUIET = new Set(["Normal", "keep"]);
const quietBand = (b) => b === null || b === "" || String(b).startsWith("normal"); // null = no usage yet (first prompt); "" = bands off for this family; "normal", plain or "normal (extended to K by the manager)" = below its first band
const AGENT_PREFIX = `${NAME}:`; // native role agents (agents/<role>.md)
const ROLE_LINE = /^Role: (\w+)/m; // brief role line; none = implementer (rules section Worker)
const WRAP = 1, CAP = 2; // wrapUp levels, said once each

if (isDirectRun(import.meta.url)) {
  try {
    const p = readPayload();
    const r = role(p);
    if (r === WORKER && process.argv[2] === "tool") {
      // a Worker's own wrap-up; no replyIsRead gate: the text goes to the worker's context, never to a parsed reply
      const text = await wrapUp(p).catch((e) => (hookError("pace", e), ""));
      if (text) addContext("PostToolUse", text);
    } else if (replyIsRead() && r === PM) {
      const mode = process.argv[2];
      // a recorded migration notice rides the first prompt after the runner finished (lib/migrations.mjs); pace's own failure must not swallow it
      const notice = mode === "prompt" ? safe(() => deliverNotice(stateRoot(), PLUGIN_ROOT, p.cwd), null) : null;
      const text = [notice && sticky("pace", PM, notice.text), await pace(p, mode).catch((e) => (hookError("pace", e), ""))].filter(Boolean).join("\n\n");
      if (text) addContext(mode === "prompt" ? "UserPromptSubmit" : "PostToolUse", text);
      if (notice) safe(notice.mark); // marked only once emitted
    }
  } catch (e) {
    hookError("pace", e);
  }
}

function safe(fn, dflt) {
  try { return fn(); } catch (e) { hookError("pace", e); return dflt; }
}

/** One hook run -> sticky text, "" when silent. prompt always measures; tool measures unless the last measure is younger than pace.check_s. */
export async function pace(p, mode, runTool = run) {
  if (mode !== "prompt" && mode !== "tool") throw new Error(`unknown mode ${mode}`);
  if (!existsSync(usageLog())) return "";
  const file = join(STATE_DIR, `${/^[0-9a-f-]{36}$/.test(p.session_id ?? "") ? p.session_id : "unknown"}.json`);
  const old = readState(file);
  const now = Date.now() / 1000;
  const cfg = effective(SKILL, now);
  if (mode === "tool" && now - (old.t ?? 0) < cfg["pace.check_s"]) return "";
  const cur = { t: now, ...(await measure(p, old, runTool)), ...safeConfigState(now), overrun: lastOverrun() };
  mkdirSync(STATE_DIR, { recursive: true });
  const changes = old.t === undefined ? [] : diff(old, cur);
  writeFileSync(file, JSON.stringify(cur));
  const text = (mode === "prompt" ? [line(cur), ...changes] : changes.length ? [...changes, line(cur)] : []).filter(Boolean).join("\n");
  return text ? sticky("pace", PM, text) : "";
}

/** Worker wrap-up text for one PostToolUse of a Worker payload, "" when silent (see the header). State <state>/cache/pace/worker-<session>[.<agent>].json = {t, said, ext}: last measure time + highest level said under extension ext (null = none). */
export async function wrapUp(p, runTool = run) {
  const agent = typeof p.agent_id === "string" && /^[\w-]+$/.test(p.agent_id) ? p.agent_id : "";
  if (p.agent_id !== undefined && !(agent && String(p.agent_type ?? "").startsWith(AGENT_PREFIX))) return ""; // a subagent that is no pm-kit role agent (Explore, ...)
  const brief = briefOf(p);
  const sub = brief.role === "researcher" ? null : capSub(brief.kind);
  if (!sub) return "";
  const sid = /^[0-9a-f-]{36}$/.test(p.session_id ?? "") ? p.session_id : "unknown";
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
function briefOf(p) {
  if (p.agent_id !== undefined) return { role: String(p.agent_type ?? "").slice(AGENT_PREFIX.length), kind: null };
  const text = firstPrompt(p.transcript_path) ?? "";
  return { role: ROLE_LINE.exec(text)?.[1] ?? "implementer", kind: KIND_LINE.exec(text)?.[1] ?? null };
}

/** {tokens, model, ext} of the worker's own context (context_usage.py --json; --agent for a native subagent, whose transcript_path is its parent's; ext = its live extension K or null), null when not readable. */
async function ownContext(p, agent, runTool) {
  const args = ["--json", "--cwd", String(p.cwd ?? home())];
  if (p.transcript_path) args.push("--transcript", p.transcript_path);
  else if (/^[0-9a-f-]{36}$/.test(p.session_id ?? "")) args.push("--session", p.session_id);
  else return null;
  if (agent) args.push("--agent", agent);
  try {
    const r = JSON.parse(await runTool("context_usage.py", args));
    return typeof r.tokens === "number" ? { tokens: r.tokens, model: r.model ?? "", ext: typeof r.extend === "number" ? r.extend : null } : null;
  } catch { return null; }
}

/** Pure: tokens vs cap (thousand tokens; not a number = no cap -> silent) at pct -> {said, text}: the level reached (WRAP at pct of cap, CAP at cap) is said once, only when above `said`.
 * ext = the PM's extension K (null = none): replaces cap and WRAP -> quiet below K, CAP from K. id = what the PM passes to --extend --session. sub = the worker.caps_k sub-key capK came from. */
export function wrapNote(tokens, capK, pct, model, said, ext = null, id = "?", sub = "impl") {
  if (typeof capK !== "number") return { said, text: "" };
  const k = Math.round(tokens / 1000);
  const level = ext ? (tokens >= ext * 1000 ? CAP : 0) : tokens >= capK * 1000 ? CAP : tokens >= (capK * 1000 * pct) / 100 ? WRAP : 0;
  if (level <= said) return { said, text: "" };
  const atCap = `At the cap (rules section Worker): commit, write the state note (done / next / traps) at the path the brief names, then stop, or hand back \`need <K>K: <reason>\` (K = total context to finish; id ${id}) for the PM to extend or decline; never extend yourself; do not run the definition of done.`;
  const text = level === CAP
    ? `Context ${k}K reached ${ext ? `the ${ext}K extension the PM granted (${model})` : `your ${capK}K ${sub} soft cap (${model})`}. ${atCap}`
    : `Context ${k}K, past ${pct} % of your ${capK}K ${sub} soft cap (${model}): start wrapping up -- finish the current step, start nothing new, head for the report (rules section Worker).`;
  return { said: level, text };
}

/** Both tools at once; their text goes to summarize(). context_usage timing out is its own state: logged, and ctx + band stay as `old` had them, so no band change is emitted from a missing reading. */
async function measure(p, old, runTool) {
  const args = ["--state", "--cwd", String(p.cwd ?? home())];
  if (p.transcript_path) args.push("--transcript", p.transcript_path); // the cwd moves with the shell; the transcript does not
  else if (/^[0-9a-f-]{36}$/.test(p.session_id ?? "")) args.push("--session", p.session_id);
  const [ctxText, quotaText] = await Promise.all([runTool("context_usage.py", args), runTool("quota_status.py", [])]);
  const s = summarize(ctxText ?? "", quotaText ?? "");
  if (ctxText === null) {
    hookError("pace", new Error(`context_usage.py timed out after ${TOOL_TIMEOUT_MS} ms: context band kept as before`));
    Object.assign(s, { ctx: old.ctx ?? "?", band: old.band === undefined ? "" : old.band }); // a stored null (no usage yet) stays null: "" would announce a band change at the next reading
  }
  return s;
}

/** Stdout of one plugin tool; null when it timed out, "" when it did not run. rc 1 is a reading with findings (quota_status: a stale reading), not a failure. */
function run(script, args) {
  const [cmd, ...rest] = toolArgv(join(SCRIPTS, script), args);
  return new Promise((resolve) => {
    execFile(cmd, rest, { encoding: "utf8", timeout: TOOL_TIMEOUT_MS, windowsHide: true }, (err, out) => {
      resolve(err?.killed ? null : err && err.code !== 1 ? "" : (out ?? "").replace(/\r\n/g, "\n")); // Windows Python writes CRLF; `.` stops at \r
    });
  });
}

/** {ctx, band, accts: {acct: {label, mode, use, ahead, ratio, fc5, st5, fc7, st7, stale}}} from the two tools' text (formats: their --help). band null = no usage yet (first prompt): quiet, no change announced from or to it. mode = quota_status's policy-applied mode, whatever its name; st5 / st7 = a forecast's state code, fc5 / fc7 its text. Pure. */
export function summarize(ctxText, quotaText) {
  const parent = ctxText.split("\n").find((l) => /^parent[ :]/.test(l)) ?? ""; // "parent <id> ..." or, with no transcript, "parent: ..."
  // no usage yet: parent_line's "parent <id>: no main-thread usage in <path>" or its no-transcript head "parent: no non-worker transcript ..."; not a failure
  const noUsage = /^parent(?: \S+)?: no (?:main-thread usage|non-worker transcript)/.test(parent);
  const ctx = parent.match(/ctx (\S+)/)?.[1];
  const band = parent.match(/ band: (.*)$/)?.[1].trim();
  const accts = {};
  let cur;
  for (const l of quotaText.split("\n")) {
    // account = quota_status's full key (12 hex) or `?` for one without a key: a prefix would merge two accounts that share it. label = its optional "[name, t3_provider]", kept verbatim. Mode = any word: the row names live in quota_status only
    // numbers only from after "policy <p>: ": the reason in parentheses may repeat them ("Stop (used5 100 used7 70)", "table Savings: ratio 12.45") and read as "70)" or the table's ratio
    const h = l.match(/^(\S+)(?: \[([^\]]*)\])? (\w+) \(.*? policy (\S+): used5 (\S+) used7 (\S+)(.*)$/);
    if (h) {
      const tail = h[7];
      const num = (k) => tail.match(new RegExp(` ${k} ([^\\s;]+)`))?.[1] ?? "-"; // " ratio " never matches ratio5
      const ageM = l.match(/STALE reading (\d+) min/); // quota_status prints the reading's age only when stale
      cur = accts[h[1]] = { label: h[2] ?? "", mode: h[3], use: `5h ${h[5]}% 7d ${h[6]}%`, ahead: num("ahead"), ratio: num("ratio"), fc5: "", st5: "", fc7: "", st7: "", stale: /stale/i.test(l), age: ageM ? Number(ageM[1]) : null };
      continue;
    }
    const f = l.match(/^\s+forecast (5h|7d) (\w+): (.*)$/);
    if (f && cur) [cur[`st${f[1][0]}`], cur[`fc${f[1][0]}`]] = [f[2], f[3].trim()];
  }
  if (noUsage) return { ctx: "-", band: null, accts };
  // no band part on a parent line = bands "off" for this family: band "" (line() drops it)
  return { ctx: ctx ?? "?", band: band ?? (ctx ? "" : "context_usage gave no parent line"), accts };
}

/** Account as routing names it: hash + quota_status's [name, t3_provider] label when it printed one. */
function who(id, x) {
  return x?.label ? `${id} [${x.label}]` : id;
}

/** True when window w's forecast runs out or is used up (OUT_STATES). */
function runsOut(x, w = "7") {
  return OUT_STATES.has(x?.[`st${w}`]);
}

/** "" when nothing needs action; else "pace: action needed" + one line per item (context band, then each account with its action). */
export function line(s) {
  const fc = (x, w) => (runsOut(x, w) ? ` (${w}${w === "5" ? "h" : "d"}: ${x[`fc${w}`]})` : "");
  const items = quietBand(s.band) ? [] : [`ctx ${s.ctx}, band: ${s.band}`];
  for (const [id, x] of Object.entries(s.accts)) {
    const act = QUIET.has(x.mode) ? [] : [ACTIONS[x.mode]?.(x) ?? `apply skill agent-pm-kit:delegation-orchestrator §2 row ${x.mode}`];
    if (x.stale) act.push("quota reading STALE: check the usage-sample task before pacing on it" + overrunNote(s, x));
    if (act.length) items.push(`${who(id, x)} ${x.mode} ${x.use}${fc(x, "5")}${fc(x, "7")}: ${act.join("; ")}`);
  }
  return items.length ? ["pace: action needed", ...items.map((i) => `- ${i}`)].join("\n") : "";
}

/** Newest row of <state>/cache/quota-sample/overruns.jsonl ({t, pid, started, due}), null when missing or unreadable (the STALE text then stays as it was). */
export function lastOverrun() {
  try {
    const rows = readFileSync(join(stateRoot(), "cache", "quota-sample", "overruns.jsonl"), "utf8").split("\n").filter((l) => l.trim());
    const r = JSON.parse(rows.at(-1));
    return typeof r?.t === "number" ? r : null;
  } catch { return null; }
}

/** "; last sampler run did not finish (...)" when the newest overrun is newer than the account's reading (reading time = s.t - age); "" otherwise. */
export function overrunNote(s, x) {
  const o = s.overrun;
  if (!o || x.age == null || !(o.t > s.t - x.age * 60)) return "";
  return `; last sampler run did not finish (${Math.round((s.t - o.t) / 60)} min ago, sampling ${o.due?.length ? o.due.join(", ") : "none"})`;
}

/** Config part of the state: display line, stored change key, live overrides. {} when config cannot be read: a broken file must not silence the quota line. */
export function safeConfigState(now) {
  try { return { cfg: configLine(now), key: storedKey(), ovr: activeOverrides(now), tmp: activeTemps(now) }; } catch { return {}; }
}

/** Transition lines old -> cur, each naming the rule to follow. An override that passed since old: one expiry line; the stored key does not move at expiry, so no CHANGE config for it. */
export function diff(old, cur) {
  const out = [];
  if (old.key !== undefined && cur.key !== undefined && old.key !== cur.key) out.push(`CHANGE config: ${cur.cfg || "every value is the default, no account policy"}`);
  // The stored state is the one truth (readers: time rule only). An override ends by its time, or -- tied to the 7 d window (burn / unlimited / stop set without an end, --reset-at) -- when the sampler removes it from accounts.json at a window reset, or for stop ("even") at its even rate (quota_lib.end_at_window_reset, end_at_even_rate).
  // ! a removal by config.py before the end reads the same as the sampler's; config.py's own output and the CHANGE config line name it.
  for (const [name, o] of Object.entries(old.ovr ?? {})) {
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
  for (const [id, o] of Object.entries(old.tmp ?? {})) {
    if (o.until <= cur.t && cur.tmp?.[id]?.until !== o.until) out.push(`CHANGE ${id.split(":")[1]} override expired at ${localWhen(o.until, cur.t)}`);
  }
  if (old.band !== cur.band && old.band !== null && cur.band !== null) out.push(`CHANGE context band -> ${cur.band || "off"}`); // null = no usage yet: no change from or to it
  for (const [id, x] of Object.entries(cur.accts)) {
    const o = old.accts?.[id];
    if (!o) continue;
    if (o.mode !== x.mode) out.push(`CHANGE ${who(id, x)} mode ${o.mode} -> ${x.mode}: apply skill agent-pm-kit:delegation-orchestrator §2 row ${x.mode} to new workers on this account`);
    if (runsOut(o) !== runsOut(x)) out.push(`CHANGE ${who(id, x)} 7d forecast: ${x.fc7}`);
    if (!o.stale && x.stale) out.push(`CHANGE ${who(id, x)} quota reading STALE: check the usage-sample task before pacing on it${overrunNote(cur, x)}`);
  }
  return out;
}

function readState(file) {
  try { return JSON.parse(readFileSync(file, "utf8")); } catch { return {}; }
}
