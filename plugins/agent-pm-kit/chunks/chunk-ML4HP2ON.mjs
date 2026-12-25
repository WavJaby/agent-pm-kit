import {
  contextReaders
} from "./chunk-2GRO6DOA.mjs";
import {
  attempts,
  dispatchCandidate,
  projectOf,
  readRows
} from "./chunk-QSVOQEIG.mjs";
import {
  readLedger
} from "./chunk-2RD2VYHF.mjs";
import {
  TRANSCRIPT_VERSION,
  briefCore,
  cost,
  epoch,
  family,
  isObj,
  loadUsage,
  memoOfFile,
  parseJson,
  parses,
  rolloutParser,
  rolloutSpend,
  sessionThreads,
  stamp,
  t3Usage
} from "./chunk-SYH6ITXW.mjs";
import {
  effective
} from "./chunk-7AJ4MZHJ.mjs";
import {
  firstPrompt
} from "./chunk-2QVKKKRZ.mjs";
import {
  NODES_LINE,
  NODES_SEP,
  PLATFORM_NAMES,
  parseBrief
} from "./chunk-6RCMHGIC.mjs";
import {
  docsPaths,
  projectRoot
} from "./chunk-2PWBDHSI.mjs";

// plugins/agent-pm-kit/lib/quota/dispatch-cost.ts
import fs2 from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";

// plugins/agent-pm-kit/lib/platform/claude-responses.ts
import fs from "node:fs";
function* records(file, keep) {
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (e) {
    if (e.code === "ENOENT") return;
    throw e;
  }
  for (const line of text.split("\n"))
    if (keep(line)) {
      const o = parseJson(line);
      if (isObj(o)) yield [o, line];
    }
}
var blocks = (o) => Array.isArray(o.message?.content) ? o.message.content.filter(isObj) : [];
var size = (s) => {
  let n = s.length;
  for (const _ of s.matchAll(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g)) n--;
  return n;
};
var charsOf = (c) => typeof c === "string" ? size(c) : Array.isArray(c) ? c.reduce((n, x) => n + (typeof x?.text === "string" ? size(x.text) : 0), 0) : 0;
function tokensOf(u) {
  const w1h = u.cache_creation?.ephemeral_1h_input_tokens ?? 0;
  return [u.input_tokens ?? 0, u.output_tokens ?? 0, u.cache_read_input_tokens ?? 0, (u.cache_creation_input_tokens ?? 0) - w1h, w1h];
}
function readResponses(file) {
  const out = { first: null, responses: [], chars: /* @__PURE__ */ new Map() }, byKey = /* @__PURE__ */ new Map(), seen = /* @__PURE__ */ new Set();
  for (const [o] of records(file, (l) => l !== "")) {
    const t = epoch(o.timestamp), msg = isObj(o.message) ? o.message : {};
    out.first ??= t;
    for (const b of blocks(o)) if (b.type === "tool_result" && typeof b.tool_use_id === "string") out.chars.set(b.tool_use_id, charsOf(b.content));
    if (o.type !== "assistant" || t === null) continue;
    const key = `${msg.id} ${o.requestId}`;
    let r = byKey.get(key);
    if (!r) {
      const fam = family(msg.model);
      if (!isObj(msg.usage) || !Object.keys(msg.usage).length || fam === null) continue;
      const tokens = tokensOf(msg.usage);
      r = { t, cwd: o.cwd ?? null, model: msg.model, tokens, usd: cost(fam, tokens), tools: [], text: [] };
      byKey.set(key, r);
      out.responses.push(r);
    }
    for (const b of blocks(o)) {
      if (b.type === "text") r.text.push(b.text ?? "");
      if (b.type !== "tool_use" || seen.has(b.id)) continue;
      if (typeof b.id === "string") seen.add(b.id);
      r.tools.push({ id: b.id ?? null, name: b.name ?? "", input: isObj(b.input) ? b.input : {} });
    }
  }
  return out;
}
var BRIEF_KEY = { Agent: "prompt", "mcp__t3-code__delegate_task": "task" };
var RECORD_IDS = /"(?:uuid|promptId)":"([0-9a-f]{8})/g;
var RESULT_OF = /"tool_use_id":"([^"]+)"/g;
function dispatchCalls(file, ids, keys) {
  const uses = /* @__PURE__ */ new Map(), calls = /* @__PURE__ */ new Map(), stamps = /* @__PURE__ */ new Map(), names = Object.keys(BRIEF_KEY).map((n) => `"name":"${n}"`);
  const keep = (l) => l.includes('"source_uuid"') || names.some((n) => l.includes(n)) || [...l.matchAll(RESULT_OF)].some((m) => uses.has(m[1])) || [...l.matchAll(RECORD_IDS)].some((m) => keys.has(m[1]));
  for (const [o, line] of records(file, keep)) {
    const t = epoch(o.timestamp);
    if (o.isSidechain || t === null) continue;
    for (const u of [o.uuid, o.promptId, o.attachment?.source_uuid]) if (typeof u === "string" && keys.has(u.slice(0, 8)) && !stamps.has(u.slice(0, 8))) stamps.set(u.slice(0, 8), t);
    for (const b of blocks(o)) {
      const key = b.type === "tool_use" ? BRIEF_KEY[b.name] : void 0;
      if (key) uses.set(b.id, { t, brief: String(b.input?.[key] ?? "") });
      const use = b.type === "tool_result" ? uses.get(b.tool_use_id) : void 0;
      if (use) {
        for (const i of ids) if (line.includes(i) && !calls.has(i)) calls.set(i, use);
      }
    }
  }
  return { calls, stamps };
}

// plugins/agent-pm-kit/lib/quota/dispatch-cost.ts
var STAGES = ["I", "E", "T", "G", "W"];
var COST_PREFIX = "cost.";
var costConfig = () => Object.fromEntries(
  Object.entries(effective("delegation-orchestrator")).filter(([k]) => k.startsWith(COST_PREFIX)).map(([k, v]) => [k.slice(COST_PREFIX.length), v])
);
var WRITE_TOOLS = /* @__PURE__ */ new Set(["Edit", "Write", "MultiEdit", "NotebookEdit", "apply_patch"]);
var SHELL_TOOLS = /* @__PURE__ */ new Set(["Bash", "PowerShell"]);
var WAIT_TOOLS = /* @__PURE__ */ new Set(["t3_background_wait", "Monitor", "TaskOutput", "TaskStop", "ToolSearch"]);
var READ_ONLY = ["cat", "ls", "grep", "sed", "tail", "head", "wc", "date", "rg", "find", "for", "while", "foreach", "Get-Content", "Get-ChildItem", "Select-String", "git status"].map((e) => e.split(" "));
var COMMIT = /\bgit\b[^\n]*\bcommit\b/;
var SCRATCH = /\.tmp[\\/]/;
var STATE_NOTE = /state note[\s:*=]*(?:`([^`\n]*[\\/.][^`\n]+)`|([^\s`(),;]*[\\/.][^\s`(),;]+))/gi;
var GATE_LINE = /^Gate: (?!<)(.+?)[ \t\r]*$/m;
var NOW_LINE = /^Now: (.+?)\s*$/gm;
var CHARS_PER_TOKEN = 2.8;
var short = (name) => name.split("__").at(-1);
var words = (s) => s.split(/\s+/).filter(Boolean);
var segments = (cmd) => cmd.split(/&&|;|\|/);
var sum = (v) => v.reduce((a, b) => a + b, 0);
function normPath(p) {
  const n = path.normalize(p).replace(/(?<=[^\\/:])[\\/]+$/, "");
  return process.platform === "win32" ? n.toLowerCase() : n;
}
var pathIn = (target, paths) => {
  const p = normPath(target);
  return [...paths].some((n) => p === n || p.endsWith(path.sep + n));
};
var stateNotes = (brief) => new Set([...brief.matchAll(STATE_NOTE)].map((m) => normPath((m[1] ?? m[2]).replace(/\.+$/, ""))));
var relative = (p, cwd) => cwd && path.isAbsolute(p) ? path.relative(cwd, p) : path.normalize(p);
var shells = (r) => r.tools.filter((x) => SHELL_TOOLS.has(x.name)).map((x) => String(x.input.command ?? ""));
var targetOf = ({ input }) => {
  const p = input.file_path || input.notebook_path;
  return typeof p === "string" ? p : null;
};
function workWrite(r, notes) {
  return shells(r).some((c) => COMMIT.test(c)) || r.tools.some((x) => {
    const target = targetOf(x);
    return WRITE_TOOLS.has(short(x.name)) && !(target !== null && (relative(target, r.cwd).split(path.sep)[0] === ".tmp" || pathIn(target, notes)));
  });
}
var readOnly = (w) => READ_ONLY.some((e) => e.every((x, i) => w[i] === x));
function readsScratch({ name, input }) {
  if (["Read", "Grep", "Glob"].includes(short(name))) return Object.values(input).some((v) => typeof v === "string" && SCRATCH.test(v));
  const cmd = String(input.command ?? "");
  return SHELL_TOOLS.has(name) && SCRATCH.test(cmd) && segments(cmd).map(words).every((w) => !w.length || readOnly(w) || w[0] === "cd");
}
var gateFollow = (r) => r.tools.length > 0 && r.tools.every((x) => WAIT_TOOLS.has(short(x.name)) || readsScratch(x));
function stagesOf(rs, notes, gate, test) {
  const writes = rs.map((r) => workWrite(r, notes)), firstWrite = writes.indexOf(true);
  let inGate = false;
  const known = rs.map((r, i) => {
    if (firstWrite < 0 || i < firstWrite) return "I";
    if (writes[i]) {
      inGate = false;
      return "E";
    }
    inGate = gate !== null && shells(r).some((c) => c.includes(gate)) || inGate && gateFollow(r);
    return inGate ? "G" : null;
  });
  const lastGate = known.lastIndexOf("G"), end = lastGate < 0 ? writes.lastIndexOf(true) : lastGate;
  return known.map((s, i) => s ?? (i > end ? "W" : test && shells(rs[i]).some((c) => test.test(c)) ? "T" : "E"));
}
var prompt = ([input, , read, w5m, w1h]) => input + read + w5m + w1h;
function sumOf(rs) {
  const a = rs[0], z = rs.at(-1);
  return a && z ? { n: rs.length, tok: sum(rs.flatMap((r) => r.tokens)), usd: sum(rs.map((r) => r.usd)), calls: sum(rs.map((r) => r.tools.length)), ctx: [prompt(a.tokens), prompt(z.tokens)], wall: z.t - a.t } : null;
}
function commandKey(cmd) {
  const [program, ...rest] = words(segments(cmd).find((s) => s.trim() && !/^(cd\s|export\s|\w+=)/.test(s.trim())) ?? "");
  return program === void 0 ? null : [program, ...rest.filter((w) => !w.startsWith("-")).slice(0, 2)].join(" ");
}
var ktok = (v) => v == null ? "-" : v < 1e6 ? `${(v / 1e3).toFixed(0)}K` : `${(v / 1e6).toFixed(2)}M`;
var label = ({ input }) => input.file_path ? path.basename(String(input.file_path)) : words(String(input.pattern || input.command || "")).join(" ").slice(0, 40);
function shown(p, cwd) {
  const rel = relative(p, cwd);
  return cwd && path.isAbsolute(p) && !path.isAbsolute(rel) && !rel.startsWith("..") ? rel.split(path.sep).join("/") : p;
}
var tally = (names) => {
  const n = /* @__PURE__ */ new Map();
  for (const x of names) n.set(x, (n.get(x) ?? 0) + 1);
  return n;
};
function rereads(rs) {
  const first = /* @__PURE__ */ new Map(), out = [];
  for (const [k, r] of rs.entries())
    for (const x of r.tools) {
      const target = targetOf(x);
      if (target === null) continue;
      if (WRITE_TOOLS.has(short(x.name))) first.delete(normPath(target));
      else if (short(x.name) === "Read") {
        const seen = first.get(normPath(target)) ?? /* @__PURE__ */ new Map(), range = `${x.input.offset} ${x.input.limit}`;
        first.set(normPath(target), seen);
        if (!seen.has(range)) seen.set(range, k);
        else if (seen.get(range) < k) out.push(shown(target, r.cwd));
      }
    }
  return out;
}
function analyze(file, brief, cfg = costConfig()) {
  const { first, responses: rs, chars } = readResponses(file), gate = GATE_LINE.exec(brief)?.[1] ?? null, { role } = parseBrief(brief);
  const lab = stagesOf(rs, stateNotes(brief), gate, cfg.test_re ? new RegExp(cfg.test_re) : null);
  const stages = Object.fromEntries(STAGES.map((s) => [s, sumOf(rs.filter((_, i) => lab[i] === s))]));
  const write = rs[lab.indexOf("E")], gated = role === "implementer" || role === "tester", nGate = stages.G?.n ?? 0, anoms = [];
  const uses = rs.flatMap((r, k) => r.tools.map((x) => ({ x, k, cwd: r.cwd, n: x.id !== null && chars.get(x.id) || 0 })));
  if (gated && gate === null) anoms.push("no Gate: line");
  else if (gated && write && !stages.G) anoms.push("no gate call");
  if (nGate > cfg.gate_responses_n) anoms.push(`gate ${nGate} responses (> ${cfg.gate_responses_n})`);
  const wholeReads = uses.filter(({ x }) => short(x.name) === "Read" && !("offset" in x.input) && !("limit" in x.input)), big = wholeReads.filter((u) => u.n > cfg.read_chars_n).length;
  if (big) anoms.push(`whole read > ${cfg.read_chars_n} ch x${big}`);
  for (const [p, n] of tally(rereads(rs))) if (n >= cfg.reread_n) anoms.push(`re-read ${p} x${n}`);
  const spans = new Set(
    (NODES_LINE.exec(brief)?.[1] ?? "").split(NODES_SEP).filter((n) => n.includes("#")).map((n) => normPath(n.split("#", 1)[0]))
  );
  for (const [p, n] of tally(wholeReads.filter(({ x }) => typeof x.input.file_path === "string" && pathIn(x.input.file_path, spans)).map((u) => shown(u.x.input.file_path, u.cwd)))) anoms.push(`whole read where span given ${p} x${n}`);
  const bySize = uses.filter((u) => u.n).sort((a, b) => b.n - a.n), over = bySize.filter((u) => u.n > cfg.output_max_k * 1e3 * CHARS_PER_TOKEN);
  if (over[0]) anoms.push(`output > ${cfg.output_max_k}K tok x${over.length} (largest ${ktok(over[0].n / CHARS_PER_TOKEN)} at response ${over[0].k + 1})`);
  const runs = /* @__PURE__ */ new Map();
  for (const c of rs.flatMap(shells)) {
    const k = commandKey(c);
    if (k && !readOnly(k.split(" "))) runs.set(k, [...runs.get(k) ?? [], c.length]);
  }
  for (const [k, v] of runs) if (v.length >= cfg.repeat_n && sum(v) / v.length >= cfg.repeat_min_n) anoms.push(`repeat ${k} x${v.length}`);
  const top = bySize.slice(0, cfg.top_n).map(({ x, k, n }) => `${short(x.name)} ${label(x)} ${(n / 1e3).toFixed(0)}K ch (${lab[k]}, ~${ktok(n / CHARS_PER_TOKEN * (rs.length - 1 - k))} re-read)`);
  const notes = rs.flatMap((r, k) => r.text.flatMap((t) => [...t.matchAll(NOW_LINE)].map((m) => `${lab[k]}@${k + 1} "${m[1]}"`)));
  return { role, model: rs[0]?.model ?? null, platform: "claude", total: sumOf(rs), stages, wall_I: write && first !== null ? write.t - first : null, anoms, top, notes };
}
function costBlock(name, c) {
  const t = c.total, share = (s) => {
    const a = c.stages[s];
    return a && t?.tok ? `${s} ${a.n}r ${ktok(a.tok)} ${(100 * a.tok / t.tok).toFixed(0)}%` : `${s} -`;
  };
  const head = `cost ${name} (${[c.role, c.model ?? "?", ...t ? [`${t.n} resp`, `D ${ktok(t.tok)}`, t.usd === null ? "unpriced" : `$${t.usd.toFixed(2)}`] : []].join(", ")}): ${c.stages ? STAGES.map(share).join(" | ") : `stages: not derivable (${c.platform}${c.platform === "claude" ? ", no transcript here" : ""})`}`;
  return [head, c.top.length && `top: ${c.top.join("; ")}`, c.anoms.length && `! ${c.anoms.join("; ")}`, c.notes.length && `notes: ${c.notes.join("; ")}`].filter(Boolean).join("\n");
}
async function transcriptOfWorker(row, pm) {
  if (row.tool === "Agent") {
    const file = pm && contextReaders.claude.agents.file(pm, row.id);
    return file && fs2.existsSync(file) ? { platform: "claude", file } : null;
  }
  const thread = row.thread || `thread:delegated-task:worker-run:${row.id}`, session = [...sessionThreads()].find(([, th]) => th === thread)?.[0];
  if (session)
    for (const platform of PLATFORM_NAMES) {
      const file = await contextReaders[platform].find(session);
      if (file) return { platform, file };
    }
  return null;
}
async function usageTotal(platform, file, row) {
  let recs = [];
  if (platform === "codex" && file) {
    const s = fs2.statSync(file, { bigint: true });
    for await (const [, e] of parses([{ file, size: Number(s.size), mtime: Number(s.mtimeNs) / 1e9, mtime_ns: String(s.mtimeNs) }], rolloutParser)) recs = rolloutSpend(e);
  } else if (platform === "antigravity" && row.thread) recs = t3Usage(epoch(row.ts) ?? 0).recs.filter((r) => r.path === row.thread);
  return recs.length ? { n: recs.length, tok: sum(recs.flatMap((r) => r.tokens)), usd: recs.some((r) => r.usd === null) ? null : sum(recs.map((r) => r.usd)) } : null;
}
var HARNESS_PLATFORM = { "claude-code": "claude", codex: "codex", antigravity: "antigravity" };
async function workerCost(row, pm) {
  const hit = await transcriptOfWorker(row, pm);
  if (hit?.platform === "claude") return analyze(hit.file, briefCore(firstPrompt(hit.file) ?? null));
  const harness = hit ? void 0 : dispatchCandidate(row.id)?.harness, platform = hit?.platform ?? (harness && HARNESS_PLATFORM[harness]);
  if (!platform) return null;
  return { role: row.role ?? "?", model: row.model ?? null, platform, total: await usageTotal(platform, hit?.file, row), stages: null, wall_I: null, anoms: [], top: [], notes: [] };
}
var partOf = (rs) => rs.length ? { n: rs.length, tok: sum(rs.flatMap((r) => r.tokens)), usd: sum(rs.map((r) => r.usd ?? 0)) } : null;
var attemptAt = (all, task, t) => all.findLast((a) => a.task === task && t !== null && a.dispatch !== null && a.t_open <= t + 60 && (a.t_close === null || t <= a.t_close));
function filesOf(sessions, threads) {
  const out = { agent: /* @__PURE__ */ new Map(), main: /* @__PURE__ */ new Map(), brief: /* @__PURE__ */ new Map(), children: /* @__PURE__ */ new Map(), ofThread: /* @__PURE__ */ new Map() }, first = (m, k, v) => {
    if (!m.has(k)) m.set(k, v);
  };
  for (const [file, s] of sessions) {
    if (s.child) {
      first(out.agent, `${s.parent} ${s.id}`, file);
      const mine = out.children.get(s.parent);
      if (mine) mine.push(file);
      else out.children.set(s.parent, [file]);
      continue;
    }
    first(out.main, s.id, file);
    if (s.first !== null) first(out.brief, briefCore(s.first), file);
  }
  for (const [sid, th] of threads) if (th) first(out.ofThread, th, sid);
  return out;
}
function workerFile(row, files, brief) {
  if (row.tool === "Agent") return files.agent.get(`${row.session} agent-${row.id}`) ?? null;
  const sid = files.ofThread.get(row.thread), core = brief.trim();
  return (sid !== void 0 ? files.main.get(sid) : null) ?? (core ? files.brief.get(core) : null) ?? null;
}
var analyzed = memoOfFile("dispatch cost", TRANSCRIPT_VERSION, analyze);
var callsOf = memoOfFile("dispatch calls", TRANSCRIPT_VERSION, (file, ids, keys) => {
  const { calls, stamps } = dispatchCalls(file, ids, new Set(keys));
  return { calls: [...calls], stamps: [...stamps] };
});
function measure(rows, { recs, sessions }, { threads = sessionThreads(), cfg = costConfig(), routed = [] } = {}) {
  const byPath = /* @__PURE__ */ new Map(), pmOf = new Map([...sessions].filter(([, s]) => !s.child).map(([p, s]) => [s.id, p])), reports = new Map(rows.filter((r) => r.t === "report").map((r) => [r.id, r]));
  for (const r of recs) {
    const v = byPath.get(r.path);
    if (v) v.push(r);
    else byPath.set(r.path, [r]);
  }
  for (const v of byPath.values()) v.sort((a, b) => a.t - b.t);
  const since = recs.reduce((m, r) => Math.min(m, r.t), Infinity), mine = rows.filter((r) => r.t === "dispatch" && typeof r.id === "string" && pmOf.has(r.session));
  const scans = new Map(
    [...new Set(mine.map((r) => r.session))].map((sid) => {
      const keys = rows.filter((r) => r.t === "msg" && typeof r.key === "string" && r.key.startsWith(`${sid.slice(0, 8)}.`)).map((r) => r.key.split(".")[1].slice(0, 8));
      const { calls, stamps } = callsOf(
        pmOf.get(sid),
        mine.filter((r) => r.session === sid).map((r) => r.id),
        [...new Set(keys)]
      );
      return [sid, { calls: new Map(calls), stamps: new Map(stamps) }];
    })
  );
  const files = filesOf(sessions, threads);
  const out = mine.map((r) => {
    const pm = pmOf.get(r.session), { calls, stamps } = scans.get(r.session), use = calls.get(r.id), t = use?.t ?? epoch(r.ts), before = use ? [...stamps.values()].filter((v) => v <= use.t) : [], anchor = before.length ? Math.max(...before) : null;
    const worker = workerFile(r, files, use?.brief ?? ""), own = worker && byPath.get(worker) || [], running = !reports.has(r.id), attempt = attemptAt(routed, r.task, t);
    const cost2 = worker ? analyzed(worker, use?.brief ?? "", cfg) : reports.get(r.id)?.cost ?? null, subs = worker ? (files.children.get(sessions.get(worker).id) ?? []).flatMap((p) => byPath.get(p) ?? []) : [];
    const I = cost2?.stages?.I ?? null, D = worker ? partOf([...own, ...subs]) : cost2?.total ?? null;
    return {
      id: r.id,
      task: r.task ?? null,
      role: r.role ?? null,
      model: r.model ?? null,
      tool: r.tool ?? null,
      t,
      pm,
      worker,
      running,
      anchor,
      shared: null,
      A: anchor !== null && anchor >= since ? partOf((byPath.get(pm) ?? []).filter((x) => x.t >= anchor && x.t <= use.t)) : null,
      B_chars: use ? [...use.brief].length : null,
      B_tok: use ? Math.round([...use.brief].length / CHARS_PER_TOKEN) : null,
      C1: partOf(own.slice(0, 1)),
      I,
      D,
      calls: cost2?.stages ? cost2.stages.I?.calls ?? 0 : null,
      wall_s: cost2?.wall_I ?? null,
      share: I && D && !running ? I.tok / D.tok : null,
      cost: cost2,
      kind: attempt?.kind ?? null,
      candidate: attempt?.candidate ?? null,
      outcome: attempt?.outcome ?? null
    };
  }).sort((a, b) => (a.t ?? 0) - (b.t ?? 0));
  for (const d of out) if (d.A) d.shared = out.filter((x) => x.A && x.pm === d.pm && x.anchor === d.anchor).length - 1;
  return out;
}
var METRICS = ["A", "B_tok", "C1", "I", "D", "share"];
function medianOf(values) {
  const v = [...values].sort((a, b) => a - b), n = v.length;
  return n ? { n, median: (v[n - 1 >> 1] + v[n >> 1]) / 2, min: v[0], max: v[n - 1] } : { n: 0 };
}
function medians(ds) {
  const of = (k) => ds.flatMap((d) => k === "D" && d.running || d[k] === null ? [] : typeof d[k] === "number" ? d[k] : d[k].tok);
  return Object.fromEntries(METRICS.map((k) => [k, medianOf(of(k))]));
}
var HELP = `usage: dispatch_cost [--cwd DIR] [--days N] [--json]
       dispatch_cost --id ID [--cwd DIR] [--days N] [--json]
       dispatch_cost --transcript FILE [--brief-file FILE] [--json]

Cost of dispatched workers by part and stage, from the project ledger and the transcripts (token sums of every type, list-price $).
  plain         = one line per ledger dispatch, then medians
  --id          = one worker: stages, largest tool results, anomalies, notes; the block the dispatch hook gives the PM. The transcript gone: the cost stored on its report row
  --transcript  = the same for one Claude transcript; --brief-file = its brief (Gate:, Role:, Nodes:, state note lines)
  --json        = the same as JSON; plain: with each dispatch's routing kind, candidate and outcome, joined by its Task: name
Parts of a dispatch:
  A   PM lookup: the PM's main-thread responses from the last recorded manager message to the dispatch call. Dispatches of one message share the span (shared): do not add them up
  B   brief: characters, tokens at ${CHARS_PER_TOKEN} characters each (estimate)
  C1  the worker's first response: fixed start-up load + brief
  I   worker intake, the stage below; calls and wall time too
  D   worker total with its sub-agents; partial while it runs: left out of the median
Stages of a worker's responses. A work write = an edit tool outside the run's .tmp/ and not on the brief's state note, or a git commit:
  I  before the first work write
  E  the first work write and everything not below
  G  a shell call holding the brief's Gate: command, and the responses right after it that only wait or read under .tmp/
  W  no write, after the last G (none: after the last work write)
  T  no write, before that point, a shell call matching cost.test_re
Anomalies (thresholds: config keys cost.*): no Gate: line, no gate call, many gate responses, large whole-file reads, re-reads, whole reads where the brief gave a span, large outputs, repeated commands.
Options:
  --cwd DIR   a directory of the project whose ledger is read (default: the working directory)
  --days N    dispatches and transcripts of the last N days (default 7)
Reads: <project>/docs/.agent/.ledger.jsonl, <config dir>/projects/**/*.jsonl, <state>/{session-acct.jsonl,routing/log.jsonl}
Writes: the parses in the store <state>/cache/quota-report/v3
Default: read-only
`;
var OPTIONS = { cwd: { type: "string" }, days: { type: "string" }, json: { type: "boolean" }, id: { type: "string" }, transcript: { type: "string" }, "brief-file": { type: "string" }, help: { type: "boolean", short: "h" } };
var pct = (v) => `${(100 * v).toFixed(0)}%`;
var lineOf = (d) => `${d.t === null ? "?" : stamp(d.t)} ${d.task ?? "?"} ${d.role ?? "?"}: A ${ktok(d.A?.tok)}${d.shared ? ` (shared+${d.shared})` : ""} B ${d.B_chars ?? "-"} ch ~${d.B_tok ?? "-"} tok C1 ${ktok(d.C1?.tok)} I ${ktok(d.I?.tok)} (${d.calls ?? "-"} calls) D ${ktok(d.D?.tok)}${d.running ? " running" : ""} share ${d.share === null ? "-" : pct(d.share)}`;
async function main(argv) {
  const fail = (message, rc = 1) => {
    process.stderr.write(`dispatch_cost: ${message}
`);
    return rc;
  };
  let v, days;
  try {
    v = parseArgs({ args: [...argv], options: OPTIONS }).values;
    days = Number(v.days ?? 7);
    if (!(days > 0)) throw new Error(`--days ${v.days}: want a number above 0`);
    if (v.id !== void 0 && v.transcript !== void 0) throw new Error("--id and --transcript exclude each other");
    if (v["brief-file"] !== void 0 && v.transcript === void 0) throw new Error("--brief-file needs --transcript");
  } catch (e) {
    return fail(e.message, 2);
  }
  const say = (s) => {
    process.stdout.write(`${s}
`);
  }, json = (x) => say(JSON.stringify(x, null, 1));
  if (v.help) {
    process.stdout.write(HELP);
    return 0;
  }
  if (v.transcript !== void 0) {
    if (!fs2.existsSync(v.transcript)) return fail(`no file ${v.transcript}`);
    const c = analyze(v.transcript, v["brief-file"] === void 0 ? "" : fs2.readFileSync(v["brief-file"], "utf8"));
    if (v.json) json(c);
    else say(costBlock(path.basename(v.transcript, ".jsonl"), c));
    return 0;
  }
  const cwd = path.resolve(v.cwd ?? "."), root = projectRoot(cwd), project = projectOf(cwd);
  if (root === null) return fail(`no project above ${cwd}`);
  const { ledger } = docsPaths(root), since = Date.now() / 1e3 - days * 86400, rows = readLedger(ledger);
  const ds = measure(rows, await loadUsage(since), { routed: attempts(readRows()).filter((a) => a.project === project) }).filter((d) => d.t === null || d.t >= since);
  if (v.id !== void 0) {
    const d = ds.find((x) => x.id === v.id), c = d?.cost ?? rows.findLast((r) => r.t === "report" && r.id === v.id)?.cost ?? null;
    if (!c) return fail(d ? `${v.id}: no Claude transcript for this worker and no cost on its report row` : `no dispatch ${v.id} with a PM transcript in the last ${days} days (ledger ${ledger})`);
    if (v.json) json(c);
    else say(costBlock(d?.task ?? v.id, c));
    return 0;
  }
  if (v.json) {
    json(ds);
    return 0;
  }
  say(`ledger ${ledger}: ${ds.length} dispatches since ${stamp(since)}`);
  for (const d of ds) say(lineOf(d));
  for (const [k, m] of Object.entries(medians(ds))) {
    const f = k === "share" ? pct : k === "B_tok" ? (x) => x.toFixed(0) : ktok;
    say(`median ${k}: n ${m.n}${"median" in m ? ` ${f(m.median)} (${f(m.min)}-${f(m.max)})` : ""}`);
  }
  return 0;
}

export {
  STAGES,
  CHARS_PER_TOKEN,
  ktok,
  costBlock,
  workerCost,
  measure,
  medianOf,
  main
};
//# sourceMappingURL=chunk-ML4HP2ON.mjs.map
