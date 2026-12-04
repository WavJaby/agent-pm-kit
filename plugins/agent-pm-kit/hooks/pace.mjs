// SPDX-License-Identifier: MIT
// PM pacing hook. `prompt` (UserPromptSubmit) speaks only when something needs action: an account whose applied mode (quota_status: §2 row with its §2.1 policy) is not Normal / keep, a stale reading, a context band other than normal -- each with its action in words. All quiet -> nothing; the PM still runs quota_status before each dispatch (SKILL.md §1).
// `tool` (PostToolUse, every tool) measures at most once per CHECK_S and speaks only on a change: band, an account's mode, a 7d forecast flipping lasts <-> runs out, a stale reading.
// Also a CHANGE line when the skill config or a stored account policy changed (lib/config.mjs storedKey: <state>/<skill>/config.json, <state>/accounts.json), and one line when an account's policy override or a temporary config override passes its end, or the sampler ends an override at a 7 d window reset.
// Numbers and rules come from the delegation-orchestrator tools shipped in this plugin (context_usage.py --state: band = its BANDS rule; quota_status.py: §2 mode, policy applied); no second copy here.
// Both tools run at once through lib/run-tool.mjs (uv run). Silent without the usage log (the sampler has not written one yet), for Workers and for print-mode runs.
// Failure policy: any error -> exit 0, logged to hook-errors.log (lib/hook-errors.mjs); never blocks a prompt or a tool.
// prompt also delivers a recorded migration notice once (lib/migrations.mjs), even without the usage log.
// Usage: node pace.mjs prompt|tool < hook-payload.json
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { PM, addContext, isDirectRun, readPayload, replyIsRead, role, sticky } from "./sticky.mjs";
import { hookError } from "../lib/hook-errors.mjs";
import { home, stateRoot, usageLog } from "../lib/paths.mjs";
import { activeOverrides, activeTemps, configLine, effective, localWhen, storedKey } from "../lib/config.mjs";
import { toolArgv } from "../lib/run-tool.mjs";
import { deliverNotice } from "../lib/migrations.mjs";

const PLUGIN_ROOT = fileURLToPath(new URL("..", import.meta.url));
const SCRIPTS = fileURLToPath(new URL("../skills/delegation-orchestrator/scripts/", import.meta.url));
const STATE_DIR = join(stateRoot(), "cache", "pace");
const SKILL = "delegation-orchestrator";
// pace.check_s (tool-hook throttle) and pace.stale_min (quota_status --stale): config keys, derivations in their docs; read per run (an unreadable user file reads as the shipped values).
const TOOL_TIMEOUT_MS = 8_000; // settings timeout is 15 s
// A window's forecast (w = "5" | "7") runs out before the reset or is used up: quota_status state codes, never its (localisable) text.
// ! every module const sits above the direct-run block: a const below it is in its TDZ when the entry runs, and the error is logged to hook-errors.log while the hook stays silent.
const OUT_STATES = new Set(["out", "full"]);

/** Applied mode -> the action in words. Normal / keep need none. Thresholds stay in quota_status (config mode.*): this only names what its row means. */
const ACTIONS = {
  Stop: () => "no new worker on this account",
  Hold5h: () => "no new worker on this account until its 5h reset",
  Savings: (x) => `fewer workers here (ahead ${x.ahead}, ratio ${x.ratio})`,
  Sprint: () => "quota would be left unused: dispatch more here",
};
const QUIET = new Set(["Normal", "keep"]);
const quietBand = (b) => b === "" || String(b).startsWith("normal"); // "" = bands off for this family; "normal", plain or "normal (extended to K by the manager)" = below its first band

if (isDirectRun(import.meta.url)) {
  try {
    const p = readPayload();
    if (replyIsRead() && role(p) === PM) {
      const mode = process.argv[2];
      // a recorded migration notice rides the first prompt after the runner finished (lib/migrations.mjs); pace's own failure must not swallow it
      const notice = mode === "prompt" ? safe(() => deliverNotice(stateRoot(), PLUGIN_ROOT, p.cwd), "") : "";
      const text = [notice && sticky("bootstrap", PM, notice), await pace(p, mode).catch((e) => (hookError("pace", e), ""))].filter(Boolean).join("\n\n");
      if (text) addContext(mode === "prompt" ? "UserPromptSubmit" : "PostToolUse", text);
    }
  } catch (e) {
    hookError("pace", e);
  }
}

function safe(fn, dflt) {
  try { return fn(); } catch (e) { hookError("pace", e); return dflt; }
}

/** One hook run -> sticky text, "" when silent. prompt always measures; tool measures unless the last measure is younger than pace.check_s. */
export async function pace(p, mode) {
  if (mode !== "prompt" && mode !== "tool") throw new Error(`unknown mode ${mode}`);
  if (!existsSync(usageLog())) return "";
  const file = join(STATE_DIR, `${/^[0-9a-f-]{36}$/.test(p.session_id ?? "") ? p.session_id : "unknown"}.json`);
  const old = readState(file);
  const now = Date.now() / 1000;
  const cfg = effective(SKILL, now);
  if (mode === "tool" && now - (old.t ?? 0) < cfg["pace.check_s"]) return "";
  const cur = { t: now, stale_min: cfg["pace.stale_min"], ...(await measure(p, cfg["pace.stale_min"])), ...safeConfigState(now) };
  mkdirSync(STATE_DIR, { recursive: true });
  const changes = old.t === undefined ? [] : diff(old, cur);
  writeFileSync(file, JSON.stringify(cur));
  const text = (mode === "prompt" ? [line(cur), ...changes] : changes.length ? [...changes, line(cur)] : []).filter(Boolean).join("\n");
  return text ? sticky("pace", PM, text) : "";
}

/** Both tools at once; their text goes to summarize(). */
async function measure(p, staleMin) {
  const args = ["--state", "--cwd", String(p.cwd ?? home())];
  if (p.transcript_path) args.push("--transcript", p.transcript_path); // the cwd moves with the shell; the transcript does not
  else if (/^[0-9a-f-]{36}$/.test(p.session_id ?? "")) args.push("--session", p.session_id);
  const [ctxText, quotaText] = await Promise.all([run("context_usage.py", args), run("quota_status.py", ["--stale", String(staleMin)])]);
  return summarize(ctxText, quotaText);
}

/** Stdout of one plugin tool; "" when it did not run or timed out. rc 1 is a reading with findings (quota_status --stale), not a failure. */
function run(script, args) {
  const [cmd, ...rest] = toolArgv(join(SCRIPTS, script), args);
  return new Promise((resolve) => {
    execFile(cmd, rest, { encoding: "utf8", timeout: TOOL_TIMEOUT_MS, windowsHide: true }, (err, out) => {
      resolve(err && err.code !== 1 ? "" : (out ?? "").replace(/\r\n/g, "\n")); // Windows Python writes CRLF; `.` stops at \r
    });
  });
}

/** {ctx, band, accts: {acct: {label, mode, use, ahead, ratio, fc5, st5, fc7, st7, stale}}} from the two tools' text (formats: their --help). mode = quota_status's policy-applied mode, whatever its name; st5 / st7 = a forecast's state code, fc5 / fc7 its text. Pure. */
export function summarize(ctxText, quotaText) {
  const parent = ctxText.split("\n").find((l) => l.startsWith("parent ")) ?? "";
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
      cur = accts[h[1]] = { label: h[2] ?? "", mode: h[3], use: `5h ${h[5]}% 7d ${h[6]}%`, ahead: num("ahead"), ratio: num("ratio"), fc5: "", st5: "", fc7: "", st7: "", stale: /stale/i.test(l) };
      continue;
    }
    const f = l.match(/^\s+forecast (5h|7d) (\w+): (.*)$/);
    if (f && cur) [cur[`st${f[1][0]}`], cur[`fc${f[1][0]}`]] = [f[2], f[3].trim()];
  }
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
    if (x.stale) act.push(`reading older than ${s.stale_min ?? "pace.stale_min"} min: check the usage-sample task before pacing on it`);
    if (act.length) items.push(`${who(id, x)} ${x.mode} ${x.use}${fc(x, "5")}${fc(x, "7")}: ${act.join("; ")}`);
  }
  return items.length ? ["pace: action needed", ...items.map((i) => `- ${i}`)].join("\n") : "";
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
  if (old.band !== cur.band) out.push(`CHANGE context band -> ${cur.band || "off"}`);
  for (const [id, x] of Object.entries(cur.accts)) {
    const o = old.accts?.[id];
    if (!o) continue;
    if (o.mode !== x.mode) out.push(`CHANGE ${who(id, x)} mode ${o.mode} -> ${x.mode}: apply skill agent-pm-kit:delegation-orchestrator §2 row ${x.mode} to new workers on this account`);
    if (runsOut(o) !== runsOut(x)) out.push(`CHANGE ${who(id, x)} 7d forecast: ${x.fc7}`);
    if (!o.stale && x.stale) out.push(`CHANGE ${who(id, x)} quota reading older than ${cur.stale_min} min: check the usage-sample task before pacing on it`);
  }
  return out;
}

function readState(file) {
  try { return JSON.parse(readFileSync(file, "utf8")); } catch { return {}; }
}
