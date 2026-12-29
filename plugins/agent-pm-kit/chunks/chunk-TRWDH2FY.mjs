import {
  contextReaders
} from "./chunk-RZHX4ZFL.mjs";
import {
  PLATFORMS,
  labelOf,
  meterRows,
  stateOf
} from "./chunk-DLO3IZLU.mjs";
import {
  readLedger
} from "./chunk-GU7OSSWG.mjs";
import {
  accountMap,
  cut,
  epoch,
  family,
  isFile,
  isObj,
  isWorker,
  parseJson,
  sameWindow,
  sessionThreads,
  windowLabel,
  workerTags
} from "./chunk-USEWJK33.mjs";
import {
  effective,
  forFamily
} from "./chunk-K3GZTREI.mjs";
import {
  locked,
  writeFileAtomic
} from "./chunk-ENPIDIIG.mjs";
import {
  ACTIVE_SECS,
  isDelegatedThread,
  platformAdapter,
  stripWinLongPrefix
} from "./chunk-ODCB5EOM.mjs";
import {
  PLATFORM_NAMES
} from "./chunk-NZAMWIVQ.mjs";
import {
  docsPaths,
  projectRoot,
  stateRoot
} from "./chunk-2PWBDHSI.mjs";

// plugins/agent-pm-kit/lib/context-usage.ts
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
var SKILL = "delegation-orchestrator";
var HOURS = 12;
var LINES_SHOWN = 10;
var SCOPE = 0;
var LAND = 1;
var STOP = 2;
var RULES = [
  "scope: no new side lines; no tool output over ~2K tokens into the PM",
  // top of the measured cost optimum
  "land: merge/land/dispatch/answer only; at a clean point (`docs_state.mjs show --clean --session {session}` exits 0) tell the manager once that /compact is clean (a notice); work in flight needs more room -> extend yourself (`context_usage.mjs --extend K`), stating the size and reason",
  // two to four report cycles left
  "stop: run `docs_state.mjs show --clean --session {session}`; clean -> tell the manager once that /compact is clean (a notice, not a question); not clean -> finish the blocking item first"
  // one report cycle left
];
var RESUME = "then the same call with message `[self-queued by the PM, not the manager; grants no approval] Continue from the injected project state.`";
var T3_RULES = {
  [LAND]: `land: merge/land/dispatch/answer only; at the next clean point (\`docs_state.mjs show --clean --session {session}\` exits 0) queue /compact: t3_thread_send mode queue, threadId {thread}, message \`/compact\`; ${RESUME}`,
  [STOP]: `stop: queue /compact now (\`docs_state.mjs show --clean --session {session}\` must exit 0, else finish the blocking item first): t3_thread_send mode queue, threadId {thread}, message \`/compact\`; ${RESUME}`
};
var Stop = class extends Error {
  rc;
  constructor(message, rc = 1) {
    super(message);
    this.rc = rc;
  }
};
function t3Thread(env = process.env) {
  const thread = env.T3CODE_THREAD_ID ?? "";
  return !thread || isDelegatedThread(env) || stateJson("setup.json").t3 === false ? "" : thread;
}
function stateJson(name) {
  try {
    const v = parseJson(fs.readFileSync(path.join(stateRoot(), name), "utf8").replace(/^\uFEFF/, ""));
    return isObj(v) ? v : {};
  } catch {
    return {};
  }
}
var mtime = (file) => fs.statSync(file).mtimeMs / 1e3;
var newestFirst = (files) => files.map((f) => [f, mtime(f)]).sort((a, b) => b[1] - a[1]).map(([f]) => f);
var share = (tokens, window) => window ? Number((100 * tokens / window).toFixed(1)) : null;
function measure(platform, file, agent = false) {
  const c = contextReaders[platform].measure(file, agent);
  if (!c) return null;
  const { readCostUsd, ...r } = c;
  return { ...r, pct: share(r.tokens, r.window), ...readCostUsd === void 0 ? {} : { read_cost_usd: readCostUsd } };
}
function band(tokens, fam, { cfg = effective(SKILL), t3 = "", ext = null, session = "" } = {}) {
  const ks = forFamily(cfg["context.bands_k"], fam);
  const text = (i) => (t3 && T3_RULES[i] || RULES[i]).replaceAll("{thread}", t3).replaceAll("{session}", session || "<session id>");
  if (!Array.isArray(ks)) return null;
  if (ext) return tokens < ext * 1e3 ? { at: 0, rule: `normal (extended to ${ext}K by the PM)` } : { at: ext * 1e3, rule: `extension ${ext}K reached: ${text(STOP)}` };
  for (const i of [STOP, LAND, SCOPE]) if (tokens >= ks[i] * 1e3) return { at: ks[i] * 1e3, rule: text(i) };
  return { at: 0, rule: "normal" };
}
var EXTEND = "context-extend.json";
var entryOf = (e) => {
  const set = epoch(e?.set);
  return Number.isInteger(e?.k) && e.k >= 1 && set !== null ? { k: e.k, set } : null;
};
var compactedAfter = (platform, file, since, agent) => (contextReaders[platform].lastCompaction(file, agent) ?? -Infinity) > since;
function extensionOf(platform, key, file, agent = false) {
  const e = entryOf(stateJson(EXTEND)[key]);
  return e && !compactedAfter(platform, file, e.set, agent) ? e.k : null;
}
async function liveExtensions() {
  const out = {};
  for (const [key, raw] of Object.entries(stateJson(EXTEND))) {
    const e = entryOf(raw);
    if (!e) continue;
    let hit = null;
    for (const p of PLATFORM_NAMES) {
      const f = hit ? null : await contextReaders[p].find(key);
      if (f) hit = [p, f, false];
    }
    for (const p of PLATFORM_NAMES) {
      const f = hit ? null : contextReaders[p].agents?.find(key);
      if (f) hit = [p, f, true];
    }
    if (!hit || !compactedAfter(hit[0], hit[1], e.set, hit[2])) out[key] = raw;
  }
  return out;
}
async function store(change) {
  const file = path.join(stateRoot(), EXTEND), live = await liveExtensions();
  fs.mkdirSync(stateRoot(), { recursive: true });
  locked(`${file}.lock`, () => {
    const now = stateJson(EXTEND), entries = Object.fromEntries(Object.entries(now).filter(([k]) => k in live));
    change(entries);
    writeFileAtomic(file, JSON.stringify(entries, null, 1));
  });
}
var ago = (now, t) => {
  const s = Math.max(0, Math.trunc(now - t));
  return s < 3600 ? `${Math.floor(s / 60)}m` : s < 172800 ? `${Math.floor(s / 3600)}h${String(Math.floor(s % 3600 / 60)).padStart(2, "0")}m` : `${Math.floor(s / 86400)}d`;
};
var kilo = (tokens) => `${Math.floor(tokens / 1e3)}K`;
function parentOf(platform, file) {
  const session = contextReaders[platform].sessionOf(file), m = contextReaders[platform].main(file);
  if (!m || m.tokens === null) return { session, ctx: null, band: "" };
  const b = band(m.tokens, family(m.model), { t3: t3Thread(), ext: extensionOf(platform, session, file), session });
  return { session, ctx: kilo(m.tokens), band: !b ? "" : b.at ? `${kilo(b.at)}: ${b.rule}` : b.rule };
}
function parentLine(platform, file, now) {
  const p = parentOf(platform, file), id = p.session.slice(0, 8);
  if (p.ctx === null) return `parent ${id}: no ${contextReaders[platform].text.stateUsage} in ${file}`;
  return `parent ${id} ctx ${p.ctx} (written ${ago(now, mtime(file))} ago)${p.band && ` band: ${p.band}`}`;
}
var firstPrompt = (platform, file) => platformAdapter(platform).transcriptAt(file).firstPrompt() ?? null;
function label(platform, file) {
  const text = (firstPrompt(platform, file) ?? "").split(/\s+/).join(" ").trim();
  return /(?:state-notes[\\/]+[\w-]+|state|briefs)[\\/]+([\w.-]+?)\.md/.exec(text)?.[1] ?? cut(text, 60);
}
function recent(platform, dirs, hours, now) {
  const threads = sessionThreads(), files = newestFirst(contextReaders[platform].projects?.files(dirs) ?? []).filter((f) => now - mtime(f) <= hours * 3600);
  return {
    files,
    kinds: new Map(
      files.map((f) => {
        const first = firstPrompt(platform, f);
        return [f, isWorker(threads.get(contextReaders[platform].sessionOf(f)), first) ? workerTags(first).task ?? "?" : null];
      })
    )
  };
}
var pmOf = ({ files, kinds }) => files.find((f) => kinds.get(f) === null) ?? null;
var shown = (lines, more) => lines.length > LINES_SHOWN ? [...lines.slice(0, LINES_SHOWN), more(lines.length - LINES_SHOWN)] : lines;
function childLines(platform, { files, kinds }, now) {
  const seen = /* @__PURE__ */ new Set(), rows = [];
  for (const f of files) {
    const name = kinds.get(f) ?? null;
    if (name === null || name !== "?" && seen.has(name)) continue;
    seen.add(name);
    const { tokens, ended } = contextReaders[platform].main(f) ?? { tokens: null, model: null }, at = mtime(f);
    rows.push(`child ${name} ${now - at < ACTIVE_SECS ? "active" : ended ? "ended" : "stopped-mid-turn"} ${ago(now, at)} ago ctx ${tokens === null ? "?" : kilo(tokens)} [${path.basename(f).slice(0, 8)}]`);
  }
  return rows.length ? shown(rows, (n) => `child (+${n} older)`) : ["child none written in the window"];
}
function workerLines(cwd, hours, now) {
  const root = projectRoot(path.resolve(cwd)), rows = root === null ? [] : readLedger(docsPaths(root).ledger), reports = new Map(rows.filter((r) => r.t === "report").map((r) => [r.id, r]));
  const lines = [];
  let accounts = null;
  for (const r of rows) {
    if (r.t !== "dispatch" || typeof r.id !== "string") continue;
    const rep = reports.get(r.id), t = epoch(r.ts), at = rep ? epoch(rep.ts) : t;
    if (rep && (at === null || now - at > hours * 3600)) continue;
    accounts ??= { resolve: accountMap().resolve, byThread: new Map([...sessionThreads()].filter(([, th]) => th).map(([s, th]) => [th, s])) };
    const session = r.thread ? accounts.byThread.get(r.thread) : r.session, acct = session ? accounts.resolve(session, t ?? now) : null, nodes = r.nodes ?? [];
    lines.push({
      running: !rep,
      at: at ?? 0,
      text: `worker ${r.task || "?"} ${rep ? `reported:${rep.status ?? "?"}` : "running"}${at === null ? "" : ` ${ago(now, at)} ago`} ${r.model || "?"} acct ${acct?.slice(0, 6) ?? "?"} nodes ${nodes.length ? nodes[0] + (nodes.length > 1 ? ` (+${nodes.length - 1})` : "") : "-"} [${r.id.slice(-8)}]`
    });
  }
  lines.sort((a, b) => Number(b.running) - Number(a.running) || b.at - a.at);
  return shown(
    lines.map((l) => l.text),
    (n) => `worker (+${n} more)`
  );
}
function quotaLine(r, now) {
  const name = labelOf(r), win = windowLabel(r.window7_s), five = r.used5 === null ? "" : ` 5h ${r.used5.toFixed(0)}%`, until = (t) => t === null ? "?" : ago(t, now), early = r.reset7_provider !== null && r.reset7 !== null && !sameWindow(r.reset7_provider, r.reset7);
  return `quota ${r.acct}${name && ` [${name}]`} ${stateOf(r)}${r.policy === "pace" ? "" : ` policy ${r.policy}`} room ${r.room === null ? "-" : r.room.toFixed(2)}${five} ${win} ${r.used7.toFixed(0)}% (${win} reset in ${until(r.reset7)}${early ? `, early; provider's in ${until(r.reset7_provider)}` : ""})`;
}
function quotaLines(now) {
  const rows = meterRows(PLATFORMS, now);
  return rows.length ? rows.map((r) => quotaLine(r, now)) : ["quota: no reading"];
}
async function locate({ platform, cwd, session, transcript }) {
  const reader = contextReaders[platform], { projects } = reader;
  if (!projects) {
    const file2 = transcript ? stripWinLongPrefix(transcript) : session ? await reader.find(session) : newestFirst(await reader.transcripts())[0] ?? null;
    return { dirs: [], session, file: file2 && isFile(file2) ? file2 : null };
  }
  const id = transcript ? reader.sessionOf(transcript) : session;
  let dirs = transcript && isFile(transcript) ? [path.dirname(transcript)] : projects.dirs(cwd);
  if (!id) return { dirs, session: id, file: null };
  let file = projects.file(dirs, id);
  if (!file && (file = await reader.find(id))) dirs = [path.dirname(file)];
  return { dirs, session: id, file };
}
async function pmContext(w) {
  const at = await locate(w), file = at.file ?? (at.session ? null : pmOf(recent(w.platform, at.dirs, w.hours ?? HOURS, Date.now() / 1e3)));
  return file ? parentOf(w.platform, file) : null;
}
async function stateLines(w) {
  const now = Date.now() / 1e3, platform = w.platform, hours = w.hours ?? HOURS, grouped = Boolean(contextReaders[platform].projects), at = await locate(w), r = recent(platform, at.dirs, hours, now), file = !grouped || at.session ? at.file : pmOf(r);
  if (!grouped && !file) throw missing(platform, w);
  return [file ? parentLine(platform, file, now) : "parent: no non-worker transcript in the window; pass --session", ...grouped ? childLines(platform, r, now) : [], ...workerLines(w.cwd, hours, now), ...quotaLines(now)];
}
var missing = (platform, w) => new Stop(`no ${contextReaders[platform].text.transcript} for ${w.transcript || w.session || "the newest session"}`);
async function contextReport(w) {
  const platform = w.platform, { projects, agents, text } = contextReaders[platform], at = await locate(w), agent = Boolean(w.agent && agents);
  let file = at.file;
  if (!projects) {
    if (!file) throw missing(platform, w);
  } else {
    const all = at.session ? [] : newestFirst(projects.files(at.dirs));
    if (!at.session && !all.length) throw new Stop(`no transcripts for ${w.cwd} in ${at.dirs.join(", ") || "any config dir"}`);
    file ??= all[0] ?? null;
    if (!file) throw new Stop(`no transcript ${at.session}.jsonl in ${at.dirs.join(", ")}`);
  }
  if (w.agent && agents && !isFile(file = agents.file(file, w.agent))) throw new Stop(`no subagent transcript ${file}`);
  const r = measure(platform, file, agent);
  if (!r) throw new Stop(`no ${agent ? "subagent usage" : text.usage} in ${file}`);
  return { ...r, extend: extensionOf(platform, w.agent ?? r.session, file, agent), file };
}
async function extend(value, w) {
  const platform = w.platform, reader = contextReaders[platform], at = await locate(w);
  let file = at.file, agent = false;
  if (!file) {
    if (w.session) agent = (file = reader.agents?.find(w.session) ?? null) !== null;
    else if (!at.session) file = pmOf(recent(platform, at.dirs, w.hours ?? HOURS, Date.now() / 1e3));
  }
  if (!file) throw new Stop("no transcript for --extend: pass --session, or no non-worker transcript in the window");
  const key = agent ? w.session : reader.sessionOf(file), id = key.slice(0, 8);
  if (value === "off") {
    await store((e) => {
      delete e[key];
    });
    return `extension of ${id} cleared`;
  }
  const k = /^\d+$/.test(value.trim()) ? Number(value) : 0;
  if (k < 1) throw new Stop(`--extend takes thousand tokens (a whole number above 0) or off, not '${value}'`, 2);
  const tokens = (agent ? reader.measure(file, true) : reader.main(file))?.tokens ?? 0;
  if (k * 1e3 <= tokens) throw new Stop(`refused: ${id} is at ${kilo(tokens)} already; --extend ${k}K must be above that`, 2);
  await store((e) => {
    e[key] = { k, set: (/* @__PURE__ */ new Date()).toISOString() };
  });
  return `extension of ${id} set to ${k}K: normal below it, the stop text from it; a compaction ends it; --extend off clears`;
}
var HELP = `usage: context_usage [--platform claude|codex|antigravity] [--session ID | --transcript PATH] [--cwd DIR] [--agent ID] [--warn-tokens N] [--json]
       context_usage --active MIN | --state [--hours H] | --extend K|off

A session's context size from its transcript, the PM's pacing band and derived session state.
Context = the prompt of the last main-thread request (input + cache read + cache writes); Codex: input tokens of the last token_count; Antigravity: input + cache read of the last PLANNER_RESPONSE, no window.
  --session     default: the newest transcript of the project; check the printed id
  --cwd         project directory, else its nearest ancestor with transcripts (default: current)
  --transcript  a hook's transcript path; when that file does not exist its session is looked up in every project
  --agent       native subagent ID of the session: its own transcript
  --warn-tokens verdict threshold (default: config context.warn_k x 1000)
  --active      every session written in the last MIN minutes, largest first
  --state       the PM's session state; the project half is docs_state.mjs show. Codex and Antigravity: no child lines (Claude only)
    parent <id> ctx <N>K (written <age> ago) band: <rule>    bands = config context.bands_k [scope, land, stop] of the model's family; no band part when off; in a T3 PM session the land and stop rules hold the exact /compact call
    child <task> active|ended|stopped-mid-turn <age> ago ctx <N>K [<id>]    worker transcripts of the last --hours (default 12), newest per task; active = written < 10 min ago; ended = its last turn ended; ? = no Task: line
    worker <task> running|reported:<status> <age> ago <model> acct <hash6> nodes <first> (+N) [<id tail>]    ledger dispatches: running = no report row, always listed; reported within --hours
    quota <account> <state> [policy <p>] room <r> 5h N% 7d N% (7d reset in <t>[, early; provider's in <t>])    quota_status in short, from the meters alone
  --extend      more room, K thousand tokens: normal below K, the stop rule (a worker: its cap text) from K; a compaction ends it; off clears. A PM extends itself when work in flight needs room; a worker's --session = the id its cap message names. K at or below the context: refused, exit 2
Reads: <config dir>/projects, Codex homes, Antigravity brains; <state>/{context-extend,setup,accounts}.json, session-acct.jsonl, usage-log.jsonl, routing; the project's ledger
Writes: <state>/context-extend.json (--extend only)
Default: read-only
`;
var count = (n) => n.toLocaleString("en-US");
var size = (r) => `context ${count(r.tokens)}${r.window ? ` / ${count(r.window)} = ${r.pct.toFixed(1)} %` : ""}`;
function active(platform, files, minutes, warn, json) {
  const cutoff = Date.now() / 1e3 - minutes * 60, rows = files.filter((f) => mtime(f) >= cutoff).flatMap((f) => {
    const r = measure(platform, f);
    return r ? [{ r, f }] : [];
  });
  if (json)
    return JSON.stringify(
      rows.map(({ r }) => r),
      null,
      1
    );
  const { projects, hasWindow, text } = contextReaders[platform];
  return rows.sort((a, b) => b.r.tokens - a.r.tokens).map(({ r, f }) => {
    const pct = r.pct === null ? "-" : r.pct.toFixed(1), share2 = hasWindow ? `${pct.padStart(5)}%` : pct.padStart(6);
    return `${r.session.slice(0, 8)}  ${count(r.tokens).padStart(9)}  ${share2}  ${(r.model ?? "?").padEnd(text.modelWidth)}${projects ? `  ${label(platform, f)}` : ""}${r.tokens >= warn ? "  WARN" : ""}`;
  }).join("\n");
}
async function run(v) {
  const number = (name) => {
    if (v[name] === void 0) return void 0;
    const n = Number(v[name]);
    if (!v[name].trim() || !Number.isFinite(n)) throw new Stop(`--${name} ${v[name]}: not a number`, 2);
    return n;
  };
  if (!PLATFORM_NAMES.includes(v.platform)) throw new Stop(`--platform ${v.platform}: want one of ${PLATFORM_NAMES.join(", ")}`, 2);
  const platform = v.platform, minutes = number("active"), warn = number("warn-tokens") ?? effective(SKILL)["context.warn_k"] * 1e3;
  const w = { platform, cwd: v.cwd ?? process.cwd(), session: v.session, transcript: v.transcript, hours: number("hours"), agent: v.agent };
  if (v.extend !== void 0) return extend(v.extend, w);
  const reader = contextReaders[platform];
  if (v.state && (reader.projects || minutes === void 0)) return (await stateLines(w)).join("\n");
  if (minutes !== void 0) {
    const at = reader.projects ? await locate(w) : null, files = at ? reader.projects.files(at.dirs) : await reader.transcripts();
    if (at && !files.length) throw new Stop(`no transcripts for ${w.cwd} in ${at.dirs.join(", ") || "any config dir"}`);
    return active(platform, files, minutes, warn, v.json);
  }
  const { file, ...r } = await contextReport(w), out = { ...r, compacts: reader.compactions(file), verdict: r.tokens >= warn ? "compact-now" : "ok" };
  if (v.json) return JSON.stringify(out, null, 1);
  return [
    `session ${r.session}  model ${r.model}  at ${r.at}`,
    `${size(r)}${r.read_cost_usd === void 0 ? "" : `   next request reads ~$${r.read_cost_usd}`}`,
    ...out.compacts.map(([t, trigger, pre, post]) => `  compact ${t} ${trigger}${pre && post ? `: ${count(pre)} -> ${count(post)}` : ""}`),
    `verdict: ${out.verdict} (warn at ${count(warn)})`
  ].join("\n");
}
async function main(argv) {
  const text = { type: "string" }, flag = { type: "boolean", default: false };
  let v;
  try {
    v = parseArgs({ args: [...argv], options: { platform: { ...text, default: "claude" }, session: text, cwd: text, active: text, "warn-tokens": text, json: flag, state: flag, hours: text, transcript: text, agent: text, extend: text, help: { ...flag, short: "h" } } }).values;
  } catch (e) {
    process.stderr.write(`context_usage: ${e.message}
`);
    return 2;
  }
  if (v.help) {
    process.stdout.write(HELP);
    return 0;
  }
  try {
    const out = await run(v);
    if (out) process.stdout.write(`${out}
`);
    return 0;
  } catch (e) {
    if (!(e instanceof Stop)) throw e;
    process.stderr.write(`${e.message}
`);
    return e.rc;
  }
}

export {
  Stop,
  t3Thread,
  pmContext,
  stateLines,
  contextReport,
  main
};
//# sourceMappingURL=chunk-TRWDH2FY.mjs.map
