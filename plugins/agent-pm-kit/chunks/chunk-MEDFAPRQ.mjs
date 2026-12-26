import {
  capSub
} from "./chunk-OTSJPZ26.mjs";
import {
  rankNow,
  rankText
} from "./chunk-KOCD3UE6.mjs";
import {
  Stop,
  contextReport,
  pmContext
} from "./chunk-O4IKOPRP.mjs";
import {
  fitNote,
  labelOf,
  meterRows,
  stateOf
} from "./chunk-RYKWTXZE.mjs";
import {
  family
} from "./chunk-BNF2776E.mjs";
import {
  activeOverrides,
  activeTemps,
  configLine,
  effective,
  forFamily,
  isDict,
  localWhen,
  storedKey
} from "./chunk-I3RYAIOW.mjs";
import {
  PM,
  WORKER,
  callEvent,
  contextOutput,
  platformAdapter,
  replyIsRead,
  role,
  sticky
} from "./chunk-G4PVGOS6.mjs";
import {
  parseBrief
} from "./chunk-NZAMWIVQ.mjs";
import {
  hookError
} from "./chunk-MSMOFQSU.mjs";
import {
  NAME,
  home,
  stateRoot,
  usageLog
} from "./chunk-2PWBDHSI.mjs";

// plugins/agent-pm-kit/lib/pace.ts
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
var STATE_DIR = join(stateRoot(), "cache", "pace");
var SKILL = "delegation-orchestrator";
var validSession = (id) => /^[0-9a-f-]{36}$/.test(id ?? "");
var quietBand = (b) => b === null || b === "" || String(b).startsWith("normal");
var AGENT_PREFIX = `${NAME}:`;
var WRAP = 1;
var CAP = 2;
var claudeRows = (now) => meterRows(["claude"], now);
async function main(call) {
  try {
    const p = callEvent(call), mode = call.args[0];
    const r = role(p);
    if (r === WORKER && mode === "tool") {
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
function measures(p, mode) {
  if (role(p) === WORKER) return mode === "tool" && wrapUpDue(p) !== null;
  return replyIsRead(p.platform) && (paceDue(p, mode) !== null || ownEditsDue(p, mode) !== null);
}
var canDispatch = (platform, env = process.env) => platformAdapter(platform).tools["dispatch-native"].length > 0 || Boolean(env.T3CODE_THREAD_ID);
function ownEditsLimit(cfg) {
  const v = cfg["pace.own_edits"];
  if (!isDict(v)) return null;
  const calls = v.calls, files = v.files;
  return typeof calls === "number" && calls > 0 && typeof files === "number" && files > 0 ? { calls, files } : null;
}
function paceDue(p, mode) {
  if (mode !== "prompt" && mode !== "tool") throw new Error(`unknown mode ${mode}`);
  if (!existsSync(usageLog())) return null;
  const file = join(STATE_DIR, `${validSession(p.sessionId) ? p.sessionId : "unknown"}.json`), old = readState(file), now = Date.now() / 1e3, cfg = effective(SKILL, now);
  return mode === "tool" && now - (old.t ?? 0) < cfg["pace.check_s"] ? null : { file, old, now, cfg };
}
function ownEditsDue(p, mode, shared) {
  if (mode !== "tool" || !p.transcript || !existsSync(p.transcript.ref) || !canDispatch(p.platform)) return null;
  const file = shared?.file ?? join(STATE_DIR, `${validSession(p.sessionId) ? p.sessionId : "unknown"}.json`), old = shared?.old ?? readState(file), now = shared?.now ?? Date.now() / 1e3, cfg = shared?.cfg ?? effective(SKILL, now);
  const limit = ownEditsLimit(cfg);
  if (!limit) return null;
  const last = Math.max(typeof old.t === "number" ? old.t : 0, typeof old.editsT === "number" ? old.editsT : 0);
  return now - last < cfg["pace.check_s"] ? null : { file, old, now, cfg, limit };
}
var fileKey = (abs) => process.platform === "win32" ? abs.toLowerCase() : abs;
function findRepoRoot(absPath, cache) {
  const visited = [];
  let dir = dirname(absPath);
  for (; ; ) {
    if (cache.has(dir)) {
      const hit = cache.get(dir);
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
var PRIVATE_ROOT_RE = /(?:^|\/)(?:docs\/\.agent|\.agents|\.claude|\.tmp)$/i;
var PRIVATE_REL_RE = /(?:^|\/)(?:docs\/\.agent|\.agents|\.claude|\.tmp)(?:\/|$)/i;
function isPrivateOrExcluded(repoRoot, absPath) {
  const normRoot = repoRoot.replaceAll("\\", "/").replace(/\/+$/, "");
  if (PRIVATE_ROOT_RE.test(normRoot)) return { excluded: true };
  const rel = relative(repoRoot, absPath).replaceAll("\\", "/");
  if (!rel || rel.startsWith("..") || rel === ".git" || rel.startsWith(".git/")) return { excluded: true };
  if (PRIVATE_REL_RE.test(rel)) return { excluded: true };
  return { excluded: false, rel };
}
function gitIgnored(repoRoot, relPaths) {
  const r = spawnSync("git", ["-C", repoRoot, "check-ignore", "--stdin", "-z"], { input: `${relPaths.join("\0")}\0`, encoding: "utf8", windowsHide: true, timeout: 5e3 });
  if (r.error) throw r.error;
  if (r.status !== 0 && r.status !== 1) throw new Error(`git check-ignore exited ${r.status ?? r.signal}: ${(r.stderr || "").trim()}`);
  const out = /* @__PURE__ */ new Set();
  if (r.status === 0 && r.stdout) {
    for (const p of r.stdout.split("\0")) if (p) out.add(p.replaceAll("\\", "/"));
  }
  return out;
}
async function ownEditNote(p, old, limit, deps) {
  let raw;
  try {
    raw = p.transcript?.ownEdits(p.cwd ?? void 0);
  } catch (e) {
    hookError("pace", e);
    return null;
  }
  if (!raw || raw.since === null || raw.since === old.ownEditsSince) return null;
  if (raw.calls.length < limit.calls) return null;
  const rootCache = /* @__PURE__ */ new Map();
  const candidatesPerCall = [];
  const rawKeys = /* @__PURE__ */ new Set();
  for (const call of raw.calls) {
    const kept = [];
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
  const byRepo = /* @__PURE__ */ new Map();
  for (const items of candidatesPerCall) {
    for (const item of items) {
      let set = byRepo.get(item.repo);
      if (!set) {
        set = /* @__PURE__ */ new Set();
        byRepo.set(item.repo, set);
      }
      set.add(item.rel);
    }
  }
  const checkIgnore = deps.checkIgnore ?? gitIgnored;
  const ignoredByRepo = /* @__PURE__ */ new Map();
  try {
    for (const [repo, rels] of byRepo) ignoredByRepo.set(repo, checkIgnore(repo, [...rels]));
  } catch (e) {
    hookError("pace", e);
    return null;
  }
  let callCount = 0;
  const countedFiles = /* @__PURE__ */ new Set();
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
  let ranked;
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
    "Commit what you have to a branch first: a worker's checkout starts from a commit. Then dispatch with that pick; skill `agent-pm-kit:delegation-orchestrator` first if its text is not in your context."
  ].join("\n");
  return { text, since: raw.since };
}
async function pace(p, mode, readContext = pmContext, readAccounts = claudeRows, deps = {}) {
  const due = paceDue(p, mode);
  const edits = ownEditsDue(p, mode, due);
  if (!due && !edits) return "";
  let text = "";
  let cur;
  let file;
  if (due) {
    const { old, now, cfg } = due;
    file = due.file;
    cur = { t: now, promptKey: old.promptKey, roomMin: cfg["route.room_min"], ...await measure(p, old, readContext), accts: accountsAt(now, old, readAccounts), fit: fitAt(now, old), ...safeConfigState(now), overrun: lastOverrun() };
    if (old.ownEditsSince !== void 0) cur.ownEditsSince = old.ownEditsSince;
    const changes = old.t === void 0 ? [] : diff(old, cur);
    text = (mode === "prompt" ? [line(cur), ...changes] : changes.length ? [...changes, line(cur)] : []).filter(Boolean).join("\n");
    if (mode === "prompt" && text) {
      const key = text.replace(/\d/g, "");
      if (typeof old.t === "number" && key === old.promptKey && changes.length === 0) text = "";
      else cur.promptKey = key;
    }
  } else {
    file = edits.file;
    cur = { ...edits.old };
  }
  if (edits) {
    cur.editsT = edits.now;
    const nudge = await ownEditNote(p, edits.old, edits.limit, deps);
    if (nudge) {
      cur.ownEditsSince = nudge.since;
      text = text ? `${text}
${nudge.text}` : nudge.text;
    }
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
async function wrapUp(p, readReport = contextReport) {
  const due = wrapUpDue(p);
  if (!due) return "";
  const { file, old, now, cfg, agent, sid, sub } = due;
  const m = await ownContext(p, agent, readReport);
  const caps = m && forFamily(cfg["worker.caps_k"], family(m.model), agent ? "native" : void 0);
  const ext = m ? m.ext : old.ext ?? null;
  const said = ext === (old.ext ?? null) ? old.said ?? 0 : 0;
  const w = m && caps ? wrapNote(m.tokens, caps[sub], cfg["worker.wrap_up_pct"], m.model, said, ext, agent || sid, sub) : { said, text: "" };
  mkdirSync(STATE_DIR, { recursive: true });
  writeFileSync(file, JSON.stringify({ t: now, said: w.said, ext }));
  return w.text ? sticky("pace", WORKER, w.text) : "";
}
function wrapUpDue(p) {
  const agent = typeof p.subagent?.id === "string" && /^[\w-]+$/.test(p.subagent.id) ? p.subagent.id : "";
  if (p.subagent?.id != null && !(agent && String(p.subagent?.type ?? "").startsWith(AGENT_PREFIX))) return null;
  const brief = briefOf(p);
  const sub = brief.role === "researcher" ? null : capSub(brief.kind);
  if (!sub) return null;
  const sid = validSession(p.sessionId) ? p.sessionId : "unknown";
  const file = join(STATE_DIR, `worker-${sid}${agent ? `.${agent}` : ""}.json`), old = readState(file), now = Date.now() / 1e3, cfg = effective(SKILL, now);
  return now - (old.t ?? 0) < cfg["pace.check_s"] ? null : { file, old, now, cfg, agent, sid, sub };
}
function briefOf(p) {
  if (p.subagent?.id != null) return { role: String(p.subagent?.type ?? "").slice(AGENT_PREFIX.length), kind: null };
  const text = p.transcript?.firstPrompt() ?? "";
  const { role: role2, kind } = parseBrief(text);
  return { role: role2, kind };
}
var whereOf = (p) => ({ platform: p.platform, cwd: String(p.cwd ?? home()), ...p.transcript?.ref ? { transcript: p.transcript.ref } : validSession(p.sessionId) ? { session: p.sessionId } : {} });
async function ownContext(p, agent, readReport) {
  const at = whereOf(p);
  if (!at.transcript && !at.session) return null;
  try {
    const r = await readReport({ ...at, ...agent ? { agent } : {} });
    return { tokens: r.tokens, model: r.model ?? "", ext: r.extend };
  } catch (e) {
    if (!(e instanceof Stop)) hookError("pace", e);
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
async function measure(p, old, readContext) {
  try {
    const c = await readContext(whereOf(p));
    return c === null || c.ctx === null ? { ctx: "-", band: null } : { ctx: c.ctx, band: c.band };
  } catch (e) {
    hookError("pace", e);
    return { ctx: old.ctx ?? "-", band: old.band ?? null };
  }
}
var accountsOf = (rows) => Object.fromEntries(
  rows.map((r) => {
    const age = /^stale (\d+)m/.exec(r.closed);
    return [r.acct, { label: labelOf(r), state: stateOf(r), closed: r.closed !== "", room: r.room === null ? null : Number(r.room.toFixed(2)), stale: age !== null, age: age ? Number(age[1]) : null }];
  })
);
function accountsAt(now, old, read) {
  try {
    return accountsOf(read(now));
  } catch (e) {
    hookError("pace", e);
    return old.accts ?? {};
  }
}
function fitAt(now, old) {
  try {
    return fitNote(now);
  } catch (e) {
    hookError("pace", e);
    return old.fit ?? null;
  }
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
  measures,
  pace,
  resetPromptState,
  wrapUp,
  wrapNote,
  accountsOf,
  line,
  lastOverrun,
  overrunNote,
  safeConfigState,
  diff,
  paceBand
};
//# sourceMappingURL=chunk-MEDFAPRQ.mjs.map
