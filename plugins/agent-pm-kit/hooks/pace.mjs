// SPDX-License-Identifier: MIT
// PM pacing hook. `prompt` (UserPromptSubmit) adds one line every turn: context and its pacing band, each account's mode (§2 row with its §2.1 policy applied, as quota_status prints it), 5h / 7d, a 5h or 7d forecast that runs out.
// `tool` (PostToolUse, every tool) measures at most once per CHECK_S and speaks only on a change: band, an account's mode, a 7d forecast flipping lasts <-> runs out, a stale reading.
// Also a CHANGE line when the skill config or a stored account policy changed (lib/config.mjs storedKey: <state>/<skill>/config.json, <state>/accounts.json), and one line when an account's policy override or a temporary config override passes its end.
// Numbers and rules come from the delegation-orchestrator tools shipped in this plugin (context_usage.py --state: band = its BANDS rule; quota_status.py: §2 mode, policy applied); no second copy here.
// Both tools run at once through lib/run-tool.mjs (uv run). Silent without the usage log (the sampler has not written one yet), for Workers and for print-mode runs.
// Failure policy: any error -> exit 0, logged to hook-errors.log (lib/hook-errors.mjs); never blocks a prompt or a tool.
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

const SCRIPTS = fileURLToPath(new URL("../skills/delegation-orchestrator/scripts/", import.meta.url));
const STATE_DIR = join(stateRoot(), "cache", "pace");
const SKILL = "delegation-orchestrator";
// pace.check_s (tool-hook throttle) and pace.stale_min (quota_status --stale): config keys, derivations in their docs; read per run (an unreadable user file reads as the shipped values).
const TOOL_TIMEOUT_MS = 8_000; // settings timeout is 15 s
// A window's forecast (w = "5" | "7") runs out before the reset or is used up: quota_status state codes, never its (localisable) text.
// ! declared above the direct-run block: a const below it is in its TDZ when the entry runs, and the error is logged to hook-errors.log while the hook stays silent.
const OUT_STATES = new Set(["out", "full"]);

if (isDirectRun(import.meta.url)) {
  try {
    const p = readPayload();
    if (replyIsRead() && role(p) === PM) await pace(p, process.argv[2]);
  } catch (e) {
    hookError("pace", e);
  }
}

/** One hook run. prompt always measures; tool measures unless the last measure is younger than pace.check_s. */
export async function pace(p, mode) {
  if (mode !== "prompt" && mode !== "tool") throw new Error(`unknown mode ${mode}`);
  if (!existsSync(usageLog())) return;
  const file = join(STATE_DIR, `${/^[0-9a-f-]{36}$/.test(p.session_id ?? "") ? p.session_id : "unknown"}.json`);
  const old = readState(file);
  const now = Date.now() / 1000;
  const cfg = effective(SKILL, now);
  if (mode === "tool" && now - (old.t ?? 0) < cfg["pace.check_s"]) return;
  const cur = { t: now, stale_min: cfg["pace.stale_min"], ...(await measure(p, cfg["pace.stale_min"])), ...safeConfigState(now) };
  mkdirSync(STATE_DIR, { recursive: true });
  writeFileSync(file, JSON.stringify(cur));
  const changes = old.t === undefined ? [] : diff(old, cur);
  if (mode === "prompt") addContext("UserPromptSubmit", sticky("pace", PM, [line(cur), ...changes].join("\n")));
  else if (changes.length) addContext("PostToolUse", sticky("pace", PM, [...changes, line(cur)].join("\n")));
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

/** {ctx, band, accts: {acct: {mode, use, fc5, st5, fc7, st7, stale}}} from the two tools' text (formats: their --help). mode = quota_status's policy-applied mode, whatever its name; st5 / st7 = a forecast's state code, fc5 / fc7 its text. Pure. */
export function summarize(ctxText, quotaText) {
  const parent = ctxText.split("\n").find((l) => l.startsWith("parent ")) ?? "";
  const ctx = parent.match(/ctx (\S+)/)?.[1];
  const band = parent.match(/ band: (.*)$/)?.[1].trim();
  const accts = {};
  let cur;
  for (const l of quotaText.split("\n")) {
    // account = quota_status's full key (12 hex) or `?` for one without a key: a prefix would merge two accounts that share it. Mode = any word: the row names live in quota_status only
    const h = l.match(/^(\S+) (\w+) \(.*?used5 (\S+) used7 (\S+)/);
    if (h) {
      cur = accts[h[1]] = { mode: h[2], use: `5h ${h[3]}% 7d ${h[4]}%`, fc5: "", st5: "", fc7: "", st7: "", stale: /stale/i.test(l) };
      continue;
    }
    const f = l.match(/^\s+forecast (5h|7d) (\w+): (.*)$/);
    if (f && cur) [cur[`st${f[1][0]}`], cur[`fc${f[1][0]}`]] = [f[2], f[3].trim()];
  }
  // no band part on a parent line = bands "off" for this family: band "" (line() drops it)
  return { ctx: ctx ?? "?", band: band ?? (ctx ? "" : "context_usage gave no parent line"), accts };
}

/** True when window w's forecast runs out or is used up (OUT_STATES). */
function runsOut(x, w = "7") {
  return OUT_STATES.has(x?.[`st${w}`]);
}

export function line(s) {
  const fc = (x, w) => (runsOut(x, w) ? ` (${w}${w === "5" ? "h" : "d"}: ${x[`fc${w}`]})` : "");
  const a = Object.entries(s.accts).map(([id, x]) => `${id} ${x.mode} ${x.use}${fc(x, "5")}${fc(x, "7")}${x.stale ? " STALE" : ""}`);
  return `pace: ctx ${s.ctx}${s.band ? `, band ${s.band}` : ""}; ${a.join("; ") || "no quota reading"}`;
}

/** Config part of the state: display line, stored change key, live overrides. {} when config cannot be read: a broken file must not silence the quota line. */
export function safeConfigState(now) {
  try { return { cfg: configLine(now), key: storedKey(), ovr: activeOverrides(now), tmp: activeTemps(now) }; } catch { return {}; }
}

/** Transition lines old -> cur, each naming the rule to follow. An override that passed since old: one expiry line; the stored key does not move at expiry, so no CHANGE config for it. */
export function diff(old, cur) {
  const out = [];
  if (old.key !== undefined && cur.key !== undefined && old.key !== cur.key) out.push(`CHANGE config: ${cur.cfg || "every value is the default, no account policy"}`);
  for (const [name, o] of Object.entries(old.ovr ?? {})) {
    if (o.until <= cur.t && cur.ovr?.[name]?.until !== o.until) out.push(`CHANGE ${name}: policy ${o.policy} expired at ${localWhen(o.until, cur.t)} -> pace`);
  }
  for (const [id, o] of Object.entries(old.tmp ?? {})) {
    if (o.until <= cur.t && cur.tmp?.[id]?.until !== o.until) out.push(`CHANGE ${id.split(":")[1]} override expired at ${localWhen(o.until, cur.t)}`);
  }
  if (old.band !== cur.band) out.push(`CHANGE context band -> ${cur.band || "off"}`);
  for (const [id, x] of Object.entries(cur.accts)) {
    const o = old.accts?.[id];
    if (!o) continue;
    if (o.mode !== x.mode) out.push(`CHANGE ${id} mode ${o.mode} -> ${x.mode}: apply skill agent-pm-kit:delegation-orchestrator §2 row ${x.mode} to new workers on this account`);
    if (runsOut(o) !== runsOut(x)) out.push(`CHANGE ${id} 7d forecast: ${x.fc7}`);
    if (!o.stale && x.stale) out.push(`CHANGE ${id} quota reading older than ${cur.stale_min} min: check the usage-sample task before pacing on it`);
  }
  return out;
}

function readState(file) {
  try { return JSON.parse(readFileSync(file, "utf8")); } catch { return {}; }
}
