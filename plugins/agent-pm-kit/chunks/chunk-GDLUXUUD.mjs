import {
  NAME,
  home,
  hookError,
  stateRoot,
  usageLog
} from "./chunk-7VRE7NCW.mjs";
import {
  capSub
} from "./chunk-OTSJPZ26.mjs";
import {
  activeOverrides,
  activeTemps,
  configLine,
  effective,
  family,
  forFamily,
  localWhen,
  storedKey
} from "./chunk-IVBFRSXA.mjs";
import {
  toolArgv
} from "./chunk-HV3TXR3Z.mjs";
import {
  PM,
  WORKER,
  addContext,
  parseBrief,
  readHookEvent,
  replyIsRead,
  role,
  sticky
} from "./chunk-I6JFOMWZ.mjs";

// plugins/agent-pm-kit/lib/pace.ts
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
var SCRIPTS = fileURLToPath(new URL("../skills/delegation-orchestrator/scripts/", import.meta.url));
var STATE_DIR = join(stateRoot(), "cache", "pace");
var SKILL = "delegation-orchestrator";
var validSession = (id) => /^[0-9a-f-]{36}$/.test(id ?? "");
var TOOL_TIMEOUT_MS = 8e3;
var ROW = /^(.+?)(?: \[([^\]]*)\])? (first|open|closed .*?) room (\S+) left (\S+) % time-left (\S+) % used5 (\S+)(?: .*?)? 7d reset (.*?) 5h reset (.*)$/;
var quietBand = (b) => b === null || b === "" || String(b).startsWith("normal");
var AGENT_PREFIX = `${NAME}:`;
var WRAP = 1;
var CAP = 2;
async function main(platform) {
  try {
    const p = readHookEvent(platform);
    const r = role(p);
    if (r === WORKER && process.argv[2] === "tool") {
      const text = await wrapUp(p).catch((e) => (hookError("pace", e), ""));
      if (text) addContext({ platform: p.platform, event: "PostToolUse" }, text);
    } else if (replyIsRead(platform) && r === PM) {
      const mode = process.argv[2];
      const text = await pace(p, mode).catch((e) => (hookError("pace", e), ""));
      if (text) addContext({ platform: p.platform, event: mode === "prompt" ? "UserPromptSubmit" : "PostToolUse" }, text);
    }
  } catch (e) {
    hookError("pace", e);
  }
}
async function pace(p, mode, runTool = run) {
  if (mode !== "prompt" && mode !== "tool") throw new Error(`unknown mode ${mode}`);
  if (!existsSync(usageLog())) return "";
  const file = join(STATE_DIR, `${validSession(p.sessionId) ? p.sessionId : "unknown"}.json`);
  const old = readState(file);
  const now = Date.now() / 1e3;
  const cfg = effective(SKILL, now);
  if (mode === "tool" && now - (old.t ?? 0) < cfg["pace.check_s"]) return "";
  const cur = { t: now, promptKey: old.promptKey, roomMin: cfg["route.room_min"], ...await measure(p, old, runTool), ...safeConfigState(now), overrun: lastOverrun() };
  const changes = old.t === void 0 ? [] : diff(old, cur);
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
    try {
      hookError("pace", e);
    } catch {
    }
  }
  return text ? sticky("pace", PM, text) : "";
}
function resetPromptState(sessionId) {
  if (!validSession(sessionId)) return;
  try {
    const file = join(STATE_DIR, `${sessionId}.json`);
    const state = JSON.parse(readFileSync(file, "utf8"));
    if (!state || typeof state !== "object" || Array.isArray(state) || !Object.hasOwn(state, "promptKey")) return;
    delete state.promptKey;
    writeFileSync(file, JSON.stringify(state));
  } catch {
  }
}
async function wrapUp(p, runTool = run) {
  const agent = typeof p.subagent?.id === "string" && /^[\w-]+$/.test(p.subagent.id) ? p.subagent.id : "";
  if (p.subagent?.id != null && !(agent && String(p.subagent?.type ?? "").startsWith(AGENT_PREFIX))) return "";
  const brief = briefOf(p);
  const sub = brief.role === "researcher" ? null : capSub(brief.kind);
  if (!sub) return "";
  const sid = validSession(p.sessionId) ? p.sessionId : "unknown";
  const file = join(STATE_DIR, `worker-${sid}${agent ? `.${agent}` : ""}.json`);
  const old = readState(file);
  const now = Date.now() / 1e3;
  const cfg = effective(SKILL, now);
  if (now - (old.t ?? 0) < cfg["pace.check_s"]) return "";
  const m = await ownContext(p, agent, runTool);
  const caps = m && forFamily(cfg["worker.caps_k"], family(m.model), agent ? "native" : void 0);
  const ext = m ? m.ext : old.ext ?? null;
  const said = ext === (old.ext ?? null) ? old.said ?? 0 : 0;
  const w = m && caps ? wrapNote(m.tokens, caps[sub], cfg["worker.wrap_up_pct"], m.model, said, ext, agent || sid, sub) : { said, text: "" };
  mkdirSync(STATE_DIR, { recursive: true });
  writeFileSync(file, JSON.stringify({ t: now, said: w.said, ext }));
  return w.text ? sticky("pace", WORKER, w.text) : "";
}
var platformArgs = (p) => p.platform === "claude" ? [] : ["--platform", p.platform];
function briefOf(p) {
  if (p.subagent?.id != null) return { role: String(p.subagent?.type ?? "").slice(AGENT_PREFIX.length), kind: null };
  const text = p.transcript?.firstPrompt() ?? "";
  const { role: role2, kind } = parseBrief(text);
  return { role: role2, kind };
}
async function ownContext(p, agent, runTool) {
  const args = ["--json", "--cwd", String(p.cwd ?? home()), ...platformArgs(p)];
  if (p.transcript?.ref) args.push("--transcript", p.transcript?.ref);
  else if (validSession(p.sessionId)) args.push("--session", p.sessionId);
  else return null;
  if (agent) args.push("--agent", agent);
  try {
    const r = JSON.parse(await runTool("context_usage.py", args));
    return typeof r.tokens === "number" ? { tokens: r.tokens, model: r.model ?? "", ext: typeof r.extend === "number" ? r.extend : null } : null;
  } catch {
    return null;
  }
}
function wrapNote(tokens, capK, pct, model, said, ext = null, id = "?", sub = "impl") {
  if (typeof capK !== "number") return { said, text: "" };
  const k = Math.round(tokens / 1e3);
  const level = ext ? tokens >= ext * 1e3 ? CAP : 0 : tokens >= capK * 1e3 ? CAP : tokens >= capK * 1e3 * pct / 100 ? WRAP : 0;
  if (level <= said) return { said, text: "" };
  const atCap = `At the cap (rules section Worker): commit, write the state note (done / next / traps) at \`.tmp/<Task>/state.md\`, then stop, or hand back \`need <K>K: <reason>\` (K = total context to finish; id ${id}) for the PM to extend or decline; never extend yourself; do not run the definition of done.`;
  const text = level === CAP ? `Context ${k}K reached ${ext ? `the ${ext}K extension the PM granted (${model})` : `your ${capK}K ${sub} soft cap (${model})`}. ${atCap}` : `Context ${k}K, past ${pct} % of your ${capK}K ${sub} soft cap (${model}): start wrapping up -- finish the current step, start nothing new, head for the report (rules section Worker).`;
  return { said: level, text };
}
async function measure(p, old, runTool) {
  const args = ["--state", "--cwd", String(p.cwd ?? home()), ...platformArgs(p)];
  if (p.transcript?.ref) args.push("--transcript", p.transcript?.ref);
  else if (validSession(p.sessionId)) args.push("--session", p.sessionId);
  const [ctxText, quotaText] = await Promise.all([runTool("context_usage.py", args), runTool("quota_status.py", [])]);
  const s = summarize(ctxText ?? "", quotaText ?? "");
  if (ctxText === null) {
    hookError("pace", new Error(`context_usage.py timed out after ${TOOL_TIMEOUT_MS} ms: context band kept as before`));
    Object.assign(s, { ctx: old.ctx ?? "?", band: old.band === void 0 ? "" : old.band });
  }
  if (quotaText === null) s.fit = old.fit ?? null;
  return s;
}
function run(script, args) {
  const [cmd, ...rest] = toolArgv(join(SCRIPTS, script), args);
  return new Promise((resolve) => {
    execFile(cmd, rest, { encoding: "utf8", timeout: TOOL_TIMEOUT_MS, windowsHide: true }, (err, out) => {
      resolve(err?.killed ? null : err && err.code !== 1 ? "" : (out ?? "").replace(/\r\n/g, "\n"));
    });
  });
}
function summarize(ctxText, quotaText) {
  const parent = ctxText.split("\n").find((l) => /^parent[ :]/.test(l)) ?? "";
  const noUsage = /^parent(?: \S+)?: no (?:main-thread usage|non-worker transcript)/.test(parent);
  const ctx = parent.match(/ctx (\S+)/)?.[1];
  const band = parent.match(/ band: (.*)$/)?.[1].trim();
  const accts = {};
  for (const l of quotaText.split("\n")) {
    const h = l.match(ROW);
    if (!h) continue;
    const [, id, label, state, room, , , used5] = h;
    const age = state.match(/stale (\d+)m/);
    accts[id] = { label: label ?? "", state, closed: state.startsWith("closed"), room: room === "-" ? null : Number(room), stale: age !== null, age: age ? Number(age[1]) : null, used5 };
  }
  const fit = quotaText.split("\n").find((l) => l.startsWith("fits.json ")) ?? null;
  if (noUsage) return { ctx: "-", band: null, accts, fit };
  return { ctx: ctx ?? "?", band: band ?? (ctx ? "" : "context_usage gave no parent line"), accts, fit };
}
function who(id, x) {
  return x?.label ? `${id} [${x.label}]` : id;
}
function line(s) {
  const items = quietBand(s.band) ? [] : [`ctx ${s.ctx}, band: ${s.band}`];
  for (const [id, x] of Object.entries(s.accts)) {
    const act = [];
    if (x.closed) act.push("no new worker on this account");
    else if (x.room !== null && x.room < s.roomMin) act.push(`room below route.room_min ${s.roomMin}: fewer workers here`);
    if (x.stale) act.push("quota reading STALE: check the usage-sample task before pacing on it" + overrunNote(s, x));
    if (act.length) items.push(`${who(id, x)} ${x.state}${x.room === null ? "" : ` room ${x.room.toFixed(2)}`}: ${act.join("; ")}`);
  }
  if (s.fit) items.push(s.fit);
  return items.length ? ["pace: action needed", ...items.map((i) => `- ${i}`)].join("\n") : "";
}
function lastOverrun() {
  try {
    const rows = readFileSync(join(stateRoot(), "cache", "quota-sample", "overruns.jsonl"), "utf8").split("\n").filter((l) => l.trim());
    const r = JSON.parse(rows.at(-1));
    return typeof r?.t === "number" ? r : null;
  } catch {
    return null;
  }
}
function overrunNote(s, x) {
  const o = s.overrun;
  if (!o || x.age == null || !(o.t > s.t - x.age * 60)) return "";
  return `; last sampler run did not finish (${Math.round((s.t - o.t) / 60)} min ago, sampling ${o.due?.length ? o.due.join(", ") : "none"})`;
}
function safeConfigState(now) {
  try {
    return { cfg: configLine(now), key: storedKey(), ovr: activeOverrides(now), tmp: activeTemps(now) };
  } catch {
    return {};
  }
}
function diff(old, cur) {
  const out = [];
  if (old.key !== void 0 && cur.key !== void 0 && old.key !== cur.key) out.push(`CHANGE config: ${cur.cfg || "every value is the default, no account policy"}`);
  for (const [name, o] of Object.entries(old.ovr ?? {})) {
    const reset = name.startsWith("reset-at:");
    const byTime = o.until <= cur.t && cur.ovr?.[name]?.until !== o.until;
    const byWindow = !byTime && !cur.ovr?.[name] && (reset || o.end === "7d_reset" || o.end === "even");
    if (!byWindow && !byTime) continue;
    const at = localWhen(byTime ? o.until : cur.t, cur.t), who2 = reset ? name.slice("reset-at:".length) : name;
    if (reset) out.push(`CHANGE ${who2}: early 7d reset ${byTime ? `time ${at} passed` : `seen at ${at}`} -> reset-at cleared, pacing to the provider's reset`);
    else if (o.end === "7d_reset") out.push(`CHANGE ${who2}: 7d reset at ${at} -> policy ${o.policy} ended, now pace`);
    else if (o.end === "even") out.push(`CHANGE ${who2}: even rate or 7d reset at ${at} -> policy ${o.policy} ended, now pace`);
    else out.push(`CHANGE ${who2}: policy ${o.policy} expired at ${at} -> pace`);
  }
  for (const [id, o] of Object.entries(old.tmp ?? {})) {
    if (o.until <= cur.t && cur.tmp?.[id]?.until !== o.until) out.push(`CHANGE ${id.split(":")[1]} override expired at ${localWhen(o.until, cur.t)}`);
  }
  if (old.band !== cur.band && old.band !== null && cur.band !== null) out.push(`CHANGE context band -> ${cur.band || "off"}`);
  for (const [id, x] of Object.entries(cur.accts)) {
    const o = old.accts?.[id];
    if (!o) continue;
    if (o.closed !== x.closed) out.push(x.closed ? `CHANGE ${who(id, x)} ${x.state}: no new worker on this account` : `CHANGE ${who(id, x)} open again (${x.state}): workers may be dispatched here`);
    if (o.room !== null && x.room !== null && o.room < cur.roomMin !== x.room < cur.roomMin) {
      out.push(`CHANGE ${who(id, x)} room ${x.room.toFixed(2)} ${x.room < cur.roomMin ? "below" : "back at or above"} route.room_min ${cur.roomMin}: ${x.room < cur.roomMin ? "fewer workers here" : "room is back"}`);
    }
    if (!o.stale && x.stale) out.push(`CHANGE ${who(id, x)} quota reading STALE: check the usage-sample task before pacing on it${overrunNote(cur, x)}`);
  }
  if (!old.fit && cur.fit) out.push("CHANGE the scheduled %/$ fit failed: see the fits.json line");
  return out;
}
function paceBand(sessionId) {
  if (!validSession(sessionId)) return null;
  const s = readState(join(STATE_DIR, `${sessionId}.json`));
  return s.t === void 0 ? null : { t: s.t, band: s.band ?? null };
}
function readState(file) {
  try {
    const state = JSON.parse(readFileSync(file, "utf8"));
    return state && typeof state === "object" && !Array.isArray(state) ? state : {};
  } catch {
    return {};
  }
}

export {
  main,
  resetPromptState,
  paceBand
};
//# sourceMappingURL=chunk-GDLUXUUD.mjs.map
