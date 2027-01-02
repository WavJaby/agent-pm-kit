// SPDX-License-Identifier: MIT
// What one dispatched worker cost, by stage, from its transcript; and per ledger dispatch the PM's share around it. The dispatch hook stores workerCost on the `report` row and shows costBlock; the CLI recomputes both. Grammar and rules: HELP.
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { NODES_SEP, NODES_LINE, parseBrief } from "../brief.ts";
import { effective } from "../config.ts";
import { canonPath, docsPaths, nodeRun, pluginTools, projectRoot, projectStateRoot } from "../paths.ts";
import { PLUGIN_ROOT } from "../plugin-root.ts";
import { antigravityResponses } from "../platform/antigravity-responses.ts";
import { antigravitySession } from "../platform/antigravity-transcript.ts";
import { antigravityCost, findAntigravityDb, readAntigravityConv } from "../platform/antigravity-usage.ts";
import { dispatchCalls, type DispatchCall, readResponses, type Response, type Responses, type ToolUse } from "../platform/claude-responses.ts";
import { firstPrompt } from "../platform/claude-transcript.ts";
import { codexResponses } from "../platform/codex-responses.ts";
import { rolloutParser, rolloutSpend } from "../platform/codex-usage.ts";
import { contextReaders } from "../platform/context.ts";
import { PLATFORM_NAMES, type PlatformName } from "../platform/types.ts";
import { readLedger, type LedgerRow } from "../project-docs/project.ts";
import { attempts, dispatchCandidate, projectOf, readRows, type Attempt } from "../routing/log.ts";
import { briefCore, loadUsage, sessionThreads, stamp, type Session, type Usage } from "./lib.ts";
import { epoch, type Tokens } from "./parse.ts";
import { TRANSCRIPT_VERSION, memoOfFile, parses } from "./store.ts";

export const STAGES = ["I", "E", "T", "G", "W"] as const;
export type Stage = (typeof STAGES)[number];
/** ctx = prompt tokens of the first and the last response; model_s / wait_s = s spent waiting on model output vs tools/commands. */
type Sum = { n: number; tok: number; usd: number | null };
type StageSum = Sum & { calls: number; ctx: [first: number, last: number]; model_s: number; wait_s: number };
/** Cost of one worker run: the `cost` of its ledger report row, and what costBlock renders. stages null = the platform's record has none; total null = no usage found either. wall_I = s from the first record to the first work write, null = no write. gaps = what the platform's record cannot say (non-Claude only, or untimed records). */
export type Cost = { role: string; model: string | null; platform: PlatformName; total: (Sum & { model_s?: number; wait_s?: number }) | null; stages: Record<Stage, StageSum | null> | null; wall_I: number | null; anoms: string[]; top: string[]; slow?: string[]; notes: string[]; gaps?: string[] };
type CostConfig = { gate_responses_n: number; read_chars_n: number; repeat_n: number; reread_n: number; repeat_min_n: number; output_max_k: number; top_n: number; slow_cmd_min: number; slow_cmd_min_project: Record<string, number>; test_re: string };

const CONFIG_MJS = pluginTools(PLUGIN_ROOT).configMjs;

const COST_PREFIX = "cost.";
const costConfig = (): CostConfig =>
  Object.fromEntries(
    Object.entries(effective("delegation-orchestrator"))
      .filter(([k]) => k.startsWith(COST_PREFIX))
      .map(([k, v]) => [k.slice(COST_PREFIX.length), v]),
  ) as CostConfig;

const WRITE_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit", "apply_patch"]);
const SHELL_TOOLS = new Set(["Bash", "PowerShell"]);
const WAIT_TOOLS = new Set(["t3_background_wait", "Monitor", "TaskOutput", "TaskStop", "ToolSearch"]);
const READ_ONLY = ["cat", "ls", "grep", "sed", "tail", "head", "wc", "date", "rg", "find", "for", "while", "foreach", "Get-Content", "Get-ChildItem", "Select-String", "git status"].map((e) => e.split(" "));
const COMMIT = /\bgit\b[^\n]*\bcommit\b/;
const SCRATCH = /\.tmp[\\/]/;
// `State note: <path>`: bookkeeping a worker writes first by rule, not its work. A path holds a separator or an extension dot; backticked it may hold spaces.
const STATE_NOTE = /state note[\s:*=]*(?:`([^`\n]*[\\/.][^`\n]+)`|([^\s`(),;]*[\\/.][^\s`(),;]+))/gi;
const GATE_LINE = /^Gate: (?!<)(.+?)[ \t\r]*$/m;
const NOW_LINE = /^Now: (.+?)\s*$/gm;
// Median 2.82 over 23 workers' turn-1 content (system, tool schemas, rules, brief / measured prompt tokens); no offline tokenizer.
const CHARS_PER_TOKEN = 2.8;

const short = (name: string): string => name.split("__").at(-1)!;
const words = (s: string): string[] => s.split(/\s+/).filter(Boolean);
const segments = (cmd: string): string[] => cmd.split(/&&|;|\|/);
const sum = (v: readonly number[]): number => v.reduce((a, b) => a + b, 0);

/** Path in the form two spellings of one file share. */
export function normPath(p: string): string {
  const n = path.normalize(p).replace(/(?<=[^\\/:])[\\/]+$/, "");
  return process.platform === "win32" ? n.toLowerCase() : n;
}
/** target is one of the paths: an absolute one equal, a relative one its end. */
const pathIn = (target: string, paths: ReadonlySet<string>): boolean => {
  const p = normPath(target);
  return [...paths].some((n) => p === n || p.endsWith(path.sep + n));
};
const stateNotes = (brief: string): Set<string> => new Set([...brief.matchAll(STATE_NOTE)].map((m) => normPath((m[1] ?? m[2])!.replace(/\.+$/, ""))));
const relative = (p: string, cwd: string | null): string => (cwd && path.isAbsolute(p) ? path.relative(cwd, p) : path.normalize(p));

const shells = (r: Response): string[] => r.tools.filter((x) => SHELL_TOOLS.has(x.name)).map((x) => String(x.input.command ?? ""));
const targetOf = ({ input }: ToolUse): string | null => {
  const p = input.file_path || input.notebook_path;
  return typeof p === "string" ? p : null;
};

function workWrite(r: Response, notes: ReadonlySet<string>): boolean {
  return (
    shells(r).some((c) => COMMIT.test(c)) ||
    r.tools.some((x) => {
      const target = targetOf(x);
      return WRITE_TOOLS.has(short(x.name)) && !(target !== null && (relative(target, r.cwd).split(path.sep)[0] === ".tmp" || pathIn(target, notes)));
    })
  );
}
const readOnly = (w: readonly string[]): boolean => READ_ONLY.some((e) => e.every((x, i) => w[i] === x));
/** A read-only call on a path under .tmp/: the gate's log or verdict. */
function readsScratch({ name, input }: ToolUse): boolean {
  if (["Read", "Grep", "Glob"].includes(short(name))) return Object.values(input).some((v) => typeof v === "string" && SCRATCH.test(v));
  const cmd = String(input.command ?? "");
  return (
    SHELL_TOOLS.has(name) &&
    SCRATCH.test(cmd) &&
    segments(cmd)
      .map(words)
      .every((w) => !w.length || readOnly(w) || w[0] === "cd")
  );
}
const gateFollow = (r: Response): boolean => r.tools.length > 0 && r.tools.every((x) => WAIT_TOOLS.has(short(x.name)) || readsScratch(x));

/** Stage of each response (HELP). */
function stagesOf(rs: readonly Response[], notes: ReadonlySet<string>, gate: string | null, test: RegExp | null): Stage[] {
  const writes = rs.map((r) => workWrite(r, notes)),
    firstWrite = writes.indexOf(true);
  let inGate = false;
  const known = rs.map((r, i): Stage | null => {
    if (firstWrite < 0 || i < firstWrite) return "I";
    if (writes[i]) {
      inGate = false;
      return "E";
    }
    inGate = (gate !== null && shells(r).some((c) => c.includes(gate))) || (inGate && gateFollow(r));
    return inGate ? "G" : null;
  });
  const lastGate = known.lastIndexOf("G"),
    end = lastGate < 0 ? writes.lastIndexOf(true) : lastGate;
  return known.map((s, i) => s ?? (i > end ? "W" : test && shells(rs[i]!).some((c) => test.test(c)) ? "T" : "E"));
}

const prompt = ([input, , read, w5m, w1h]: Tokens): number => input + read + w5m + w1h;
function sumOf(rs: readonly Response[], extraWait = 0): StageSum | null {
  const a = rs[0],
    z = rs.at(-1);
  if (!a || !z) return extraWait > 0 ? { n: 0, tok: 0, usd: 0, calls: 0, ctx: [0, 0], model_s: 0, wait_s: extraWait } : null;
  return {
    n: rs.length,
    tok: sum(rs.flatMap((r) => r.tokens)),
    usd: rs.some((r) => r.usd === null) ? null : sum(rs.map((r) => r.usd!)),
    calls: sum(rs.map((r) => r.tools.length)),
    ctx: [prompt(a.tokens), prompt(z.tokens)],
    model_s: sum(rs.map((r) => r.model_s)),
    wait_s: sum(rs.map((r) => r.wait_s)) + extraWait,
  };
}

/** Repeat key of a shell command: program + first two non-option words of its first segment that is not cd, export or an assignment. */
function commandKey(cmd: string): string | null {
  const [program, ...rest] = words(segments(cmd).find((s) => s.trim() && !/^(cd\s|export\s|\w+=)/.test(s.trim())) ?? "");
  return program === undefined ? null : [program, ...rest.filter((w) => !w.startsWith("-")).slice(0, 2)].join(" ");
}

const ktok = (v: number | null | undefined): string => (v == null ? "-" : v < 1e6 ? `${(v / 1e3).toFixed(0)}K` : `${(v / 1e6).toFixed(2)}M`);
const label = ({ input }: ToolUse): string =>
  input.file_path
    ? path.basename(String(input.file_path))
    : words(String(input.pattern || input.command || ""))
        .join(" ")
        .slice(0, 40);
/** A path for an anomaly line: relative to the run's cwd when under it, else as logged. */
function shown(p: string, cwd: string | null): string {
  const rel = relative(p, cwd);
  return cwd && path.isAbsolute(p) && !path.isAbsolute(rel) && !rel.startsWith("..") ? rel.split(path.sep).join("/") : p;
}
const tally = (names: readonly string[]): Map<string, number> => {
  const n = new Map<string, number>();
  for (const x of names) n.set(x, (n.get(x) ?? 0) + 1);
  return n;
};

/** Shown path of each Read that repeats an earlier response's file and range with no write to the file between. Parallel calls of one response share one prompt: no repeat. */
function rereads(rs: readonly Response[]): string[] {
  const first = new Map<string, Map<string, number>>(),
    out: string[] = [];
  for (const [k, r] of rs.entries())
    for (const x of r.tools) {
      const target = targetOf(x);
      if (target === null) continue;
      if (WRITE_TOOLS.has(short(x.name))) first.delete(normPath(target));
      else if (short(x.name) === "Read") {
        const seen = first.get(normPath(target)) ?? new Map<string, number>(),
          range = `${x.input.offset} ${x.input.limit}`;
        first.set(normPath(target), seen);
        if (!seen.has(range)) seen.set(range, k);
        else if (seen.get(range)! < k) out.push(shown(target, r.cwd));
      }
    }
  return out;
}

const shortToken = (w: string): string => {
  if (/^https?:\/\//.test(w) || !/[\\/]/.test(w)) return w;
  const q = (w.startsWith('"') && w.endsWith('"')) || (w.startsWith("'") && w.endsWith("'")) ? w[0]! : "";
  const inner = q ? w.slice(1, -1) : w;
  const eq = inner.startsWith("-") ? inner.indexOf("=") : -1;
  const head = eq > 0 ? inner.slice(0, eq + 1) : "",
    val = eq > 0 ? inner.slice(eq + 1) : inner;
  const trimmed = val.replace(/[\\/]+$/, "");
  if (!trimmed) return w;
  return `${q}${head}${trimmed.split(/[\\/]/).pop()!}${q}`;
};
const cmdLabel = (cmd: string): string => {
  const rest = segments(cmd).filter((s) => {
    const t = s.trim();
    return t && !/^(cd\s|export\s|\w+=\S*$)/.test(t);
  });
  const s = words(rest.length ? rest.join(" && ") : cmd)
    .map(shortToken)
    .join(" ");
  return s.length > 60 ? `${s.slice(0, 57)}...` : s;
};
const fmtMin = (s: number): string => (s / 60).toFixed(1);
const fmtDur = (s: number): string => (s >= 60 ? `${fmtMin(s)} min` : `${Math.round(s)}s`);
const fmtOver = (s: number, thresholdMin: number): string => {
  const m = s / 60,
    one = m.toFixed(1);
  if (Number(one) <= thresholdMin) return m.toFixed(2);
  return one.endsWith(".0") ? String(Math.round(m)) : one;
};

/** One Claude worker transcript -> its cost. */
function analyze(file: string, brief: string, cfg: CostConfig = costConfig(), project: string | null = null): Cost {
  return analyzeWorker("claude", readResponses(file), brief, cfg, [], project);
}

/** A worker's responses -> its cost, the same for every platform. brief: its Role:, Gate:, State note and Nodes: lines steer the stages and the anomalies. gaps: what the platform's record cannot say. */
function analyzeWorker(platform: PlatformName, { first, responses: rs, chars, pre_wait_s, cmds, gaps: readGaps }: Responses, brief: string, cfg: CostConfig, gaps: string[], project: string | null = null): Cost {
  const gate = GATE_LINE.exec(brief)?.[1] ?? null,
    { role } = parseBrief(brief);
  const lab = stagesOf(rs, stateNotes(brief), gate, cfg.test_re ? new RegExp(cfg.test_re) : null);
  const stages = Object.fromEntries(
    STAGES.map((s) => [
      s,
      sumOf(
        rs.filter((_, i) => lab[i] === s),
        s === "I" ? pre_wait_s : 0,
      ),
    ]),
  ) as Record<Stage, StageSum | null>;
  const write = rs[lab.indexOf("E")],
    gated = role === "implementer" || role === "tester",
    nGate = stages.G?.n ?? 0,
    anoms: string[] = [];
  const uses = rs.flatMap((r, k) => r.tools.map((x) => ({ x, k, cwd: r.cwd, n: (x.id !== null && chars.get(x.id)) || 0 })));
  if (gated && gate === null) anoms.push("no Gate: line");
  else if (gated && write && !stages.G) anoms.push("no gate call");
  if (nGate > cfg.gate_responses_n) anoms.push(`gate ${nGate} responses (> ${cfg.gate_responses_n})`);
  const wholeReads = uses.filter(({ x }) => short(x.name) === "Read" && !("offset" in x.input) && !("limit" in x.input)),
    big = wholeReads.filter((u) => u.n > cfg.read_chars_n).length;
  if (big) anoms.push(`whole read > ${cfg.read_chars_n} ch x${big}`);
  for (const [p, n] of tally(rereads(rs))) if (n >= cfg.reread_n) anoms.push(`re-read ${p} x${n}`);
  const spans = new Set(
    (NODES_LINE.exec(brief)?.[1] ?? "")
      .split(NODES_SEP)
      .filter((n) => n.includes("#"))
      .map((n) => normPath(n.split("#", 1)[0]!)),
  ); // intake printed the span of a `#` node
  for (const [p, n] of tally(wholeReads.filter(({ x }) => typeof x.input.file_path === "string" && pathIn(x.input.file_path, spans)).map((u) => shown(u.x.input.file_path, u.cwd)))) anoms.push(`whole read where span given ${p} x${n}`);
  const bySize = uses.filter((u) => u.n).sort((a, b) => b.n - a.n),
    over = bySize.filter((u) => u.n > cfg.output_max_k * 1000 * CHARS_PER_TOKEN);
  if (over[0]) anoms.push(`output > ${cfg.output_max_k}K tok x${over.length} (largest ${ktok(over[0].n / CHARS_PER_TOKEN)} at response ${over[0].k + 1})`);
  const runs = new Map<string, number[]>();
  for (const c of rs.flatMap(shells)) {
    const k = commandKey(c);
    if (k && !readOnly(k.split(" "))) runs.set(k, [...(runs.get(k) ?? []), c.length]);
  }
  for (const [k, v] of runs) if (v.length >= cfg.repeat_n && sum(v) / v.length >= cfg.repeat_min_n) anoms.push(`repeat ${k} x${v.length}`);
  const cmdGroups = new Map<string, { label: string; maxS: number; count: number; totalS: number }>();
  for (const { command, s } of cmds) {
    const key = commandKey(command) ?? words(command).join(" ");
    if (!key) continue;
    const cur = cmdGroups.get(key),
      lbl = cmdLabel(command);
    if (!cur) cmdGroups.set(key, { label: lbl, maxS: s, count: 1, totalS: s });
    else {
      if (s > cur.maxS) {
        cur.maxS = s;
        cur.label = lbl;
      }
      cur.count++;
      cur.totalS += s;
    }
  }
  const rankedCmds = [...cmdGroups.values()].filter((g) => g.maxS > 0).sort((a, b) => b.maxS - a.maxS || b.totalS - a.totalS || (a.label < b.label ? -1 : a.label > b.label ? 1 : 0));
  const slow = rankedCmds.slice(0, cfg.top_n).map((g) => `${g.label} ${fmtDur(g.maxS)}${g.count > 1 ? ` (x${g.count}, ${fmtDur(g.totalS)})` : ""}`);
  const rawCwd = rs.find((r) => r.cwd)?.cwd ?? null,
    resolvedRoot = project ?? (rawCwd ? (projectRoot(rawCwd) ?? rawCwd) : null),
    rootKey = resolvedRoot ? canonPath(resolvedRoot) : null;
  const slowMin = (rootKey ? Object.entries(cfg.slow_cmd_min_project ?? {}).find(([p]) => canonPath(p) === rootKey)?.[1] : undefined) ?? cfg.slow_cmd_min;
  const slowest = rankedCmds[0];
  if (slowest && slowest.maxS > slowMin * 60) {
    anoms.push(`slow command: ${slowest.label} ${fmtOver(slowest.maxS, slowMin)} min (> ${slowMin}): see references/slow-checks.md of skill delegation-orchestrator; really needs that long -> ${nodeRun(CONFIG_MJS, `set "cost.slow_cmd_min_project.${rootKey ?? "<root>"}" <min>`)}`);
  }
  const top = bySize.slice(0, cfg.top_n).map(({ x, k, n }) => `${short(x.name)} ${label(x)} ${(n / 1000).toFixed(0)}K ch (${lab[k]}, ~${ktok((n / CHARS_PER_TOKEN) * (rs.length - 1 - k))} re-read)`);
  const notes = rs.flatMap((r, k) => r.text.flatMap((t) => [...t.matchAll(NOW_LINE)].map((m) => `${lab[k]}@${k + 1} "${m[1]}"`)));
  const allGaps = [...new Set([...gaps, ...readGaps])];
  return { role, model: rs[0]?.model ?? null, platform, total: sumOf(rs, pre_wait_s), stages, wall_I: write && first !== null ? write.t - first : null, anoms, top, ...(slow.length ? { slow } : {}), notes, ...(allGaps.length ? { gaps: allGaps } : {}) };
}

/** What each platform's record cannot say about a worker: printed with its cost, never estimated. */
const GAPS: Readonly<Record<PlatformName, string[]>> = {
  claude: [],
  codex: ["no Read tool (reads are shell): whole-read and re-read anomalies not derivable"],
  antigravity: ["tool output sizes not in the transcript: output and top not derivable"],
  grok: ["no Grok usage or transcript reader"],
};

/** A Codex or Antigravity worker's cost from its own record (file = rollout, or conversation database). Antigravity without an aligned transcript: stages null. */
export function workerAnalysis(platform: Exclude<PlatformName, "claude">, file: string, cfg: CostConfig = costConfig(), project: string | null = null): Cost {
  if (platform === "codex") {
    const r = codexResponses(file);
    return analyzeWorker("codex", r, briefCore(r.brief), cfg, GAPS.codex, project);
  }
  if (platform === "grok") return { role: "unknown", model: null, platform: "grok", total: null, stages: null, wall_I: null, anoms: [], top: [], notes: [], gaps: [...GAPS.grok] };
  const r = antigravityResponses(file);
  if (!r.aligned) return { role: parseBrief(briefCore(r.brief)).role, model: r.responses[0]?.model ?? null, platform: "antigravity", total: sumOf(r.responses), stages: null, wall_I: null, anoms: [], top: [], notes: [], gaps: [...GAPS.antigravity, "transcript not aligned with the model calls: stages not derivable"] };
  return analyzeWorker("antigravity", r, briefCore(r.brief), cfg, GAPS.antigravity, project);
}

const hasTiming = (a: unknown): a is { model_s: number; wait_s: number } => Boolean(a && typeof (a as any).model_s === "number" && typeof (a as any).wait_s === "number");

/** The PM's cost block of one worker, 1-5 lines. */
export function costBlock(name: string, c: Cost): string {
  const t = c.total,
    stageList = c.stages ? STAGES.map((s) => c.stages![s]).filter((a): a is StageSum => Boolean(a)) : [];
  const totalTiming = hasTiming(t) ? t : c.stages && stageList.every(hasTiming) && (stageList.length > 0 || t?.n === 0) ? { model_s: sum(stageList.map((a) => a.model_s)), wait_s: sum(stageList.map((a) => a.wait_s)) } : null;
  const share = (s: Stage): string => {
    const a = c.stages![s];
    if (!a || !t?.tok) return `${s} -`;
    const time = hasTiming(a) ? ` ${fmtMin(a.model_s + a.wait_s)}m (wait ${fmtMin(a.wait_s)}m)` : "";
    return `${s} ${a.n}r ${ktok(a.tok)} ${((100 * a.tok) / t.tok).toFixed(0)}%${time}`;
  };
  const meta = [c.role, c.model ?? "?", ...(t ? [`${t.n} resp`, `D ${ktok(t.tok)}`, t.usd === null ? "unpriced" : `$${t.usd.toFixed(2)}`] : []), ...(totalTiming ? [`${fmtMin(totalTiming.model_s + totalTiming.wait_s)} min (wait ${fmtMin(totalTiming.wait_s)})`] : [])].join(", ");
  const head = `cost ${name} (${meta}): ${c.stages ? STAGES.map(share).join(" | ") : `stages: not derivable (${c.platform}${c.platform === "claude" ? ", no transcript here" : ""})`}`;
  return [head, c.top.length && `top: ${c.top.join("; ")}`, c.slow?.length && `slow: ${c.slow.join("; ")}`, c.anoms.length && `! ${c.anoms.join("; ")}`, c.notes.length && `notes: ${c.notes.join("; ")}`, c.gaps?.length && `gaps: ${c.gaps.join("; ")}`].filter(Boolean).join("\n");
}

// ---- the worker of a ledger row

/** Transcripts of a dispatch's worker. pm = the dispatching session's transcript: a native agent's lies beside it. A T3 or headless worker is found by the thread its session-acct row carries. */
async function transcriptOfWorker(row: LedgerRow, pm: string | null): Promise<{ platform: PlatformName; file: string } | null> {
  if (row.tool === "Agent") {
    const file = pm && contextReaders.claude.agents!.file(pm, row.id);
    return file && fs.existsSync(file) ? { platform: "claude", file } : null;
  }
  const thread = row.thread || `thread:delegated-task:worker-run:${row.id}`,
    session = [...sessionThreads()].find(([, th]) => th === thread)?.[0];
  if (session)
    for (const platform of PLATFORM_NAMES) {
      const file = await contextReaders[platform].find(session);
      if (file) return { platform, file };
    }
  return null;
}

async function usageTotal(platform: PlatformName, file: string | undefined, row: LedgerRow): Promise<Sum | null> {
  let recs: { tokens: Tokens; usd: number | null }[] = [];
  if (platform === "codex" && file) {
    const s = fs.statSync(file, { bigint: true });
    for await (const [, e] of parses([{ file, size: Number(s.size), mtime: Number(s.mtimeNs) / 1e9, mtime_ns: String(s.mtimeNs) }], rolloutParser)) recs = rolloutSpend(e);
  } else if (platform === "antigravity") {
    const convId = file ? antigravitySession(file) : [...sessionThreads()].find(([, th]) => th === (row.thread || `thread:delegated-task:worker-run:${row.id}`))?.[0],
      db = convId ? findAntigravityDb(convId) : null,
      conv = db ? readAntigravityConv(db) : undefined;
    if (conv) recs = conv.calls.map((c) => ({ tokens: c.tokens, usd: antigravityCost(c.model, c.tokens, c.t)?.usd ?? null }));
  }
  return recs.length ? { n: recs.length, tok: sum(recs.flatMap((r) => r.tokens)), usd: recs.some((r) => r.usd === null) ? null : sum(recs.map((r) => r.usd!)) } : null;
}

const HARNESS_PLATFORM: Readonly<Record<string, PlatformName>> = { "claude-code": "claude", codex: "codex", antigravity: "antigravity" };
/** Stages and anomalies of a Codex rollout or an Antigravity transcript (its conversation database found by id); null = no record to read. */
function analysisOf(platform: PlatformName, file: string, project: string | null = null): Cost | null {
  if (platform === "claude") return null;
  if (platform === "codex") return workerAnalysis("codex", file, costConfig(), project);
  const db = findAntigravityDb(antigravitySession(file));
  return db ? workerAnalysis("antigravity", db, costConfig(), project) : null;
}

/** Cost of a ledger dispatch row's worker. Its transcript or rollout gives stages where the platform records them; total from the platform's own usage record. null = neither a transcript nor a routing row tells what ran. */
export async function workerCost(row: LedgerRow, pm: string | null, project: string | null = null): Promise<Cost | null> {
  const hit = await transcriptOfWorker(row, pm);
  if (hit?.platform === "claude") return analyze(hit.file, briefCore(firstPrompt(hit.file) ?? null), costConfig(), project);
  const harness = hit ? undefined : dispatchCandidate(row.id)?.harness,
    platform = hit?.platform ?? (harness && HARNESS_PLATFORM[harness]);
  if (!platform) return null;
  const a = hit ? analysisOf(hit.platform, hit.file, project) : null;
  const base = await usageTotal(platform, hit?.file, row);
  const total = base && a?.total && hasTiming(a.total) ? { ...base, model_s: a.total.model_s, wait_s: a.total.wait_s } : base;
  return { role: row.role ?? "?", model: row.model ?? null, platform, total, stages: a?.stages ?? null, wall_I: a?.wall_I ?? null, anoms: a?.anoms ?? [], top: a?.top ?? [], ...(a?.slow?.length ? { slow: a.slow } : {}), notes: a?.notes ?? [], ...(a?.gaps ? { gaps: a.gaps } : {}) };
}

// ---- per dispatch, from the ledger

type Part = { tok: number; usd: number; n: number };
/** One ledger dispatch: A PM lookup, B brief, C1 worker turn 1, I intake, D worker total (HELP); null = unknown. kind, candidate, outcome: its routing attempt. */
export type Dispatched = {
  id: string;
  task: string | null;
  role: string | null;
  model: string | null;
  tool: string | null;
  t: number | null;
  pm: string;
  worker: string | null;
  running: boolean;
  anchor: number | null;
  shared: number | null;
  A: Part | null;
  B_chars: number | null;
  B_tok: number | null;
  C1: Part | null;
  I: Part | null;
  D: Part | null;
  calls: number | null;
  wall_s: number | null;
  share: number | null;
  cost: Cost | null;
  kind: string | null;
  candidate: Attempt["candidate"] | null;
  outcome: string | null;
};
type Timed = { t: number; tokens: Tokens; usd: number | null };
const partOf = (rs: readonly Timed[]): Part | null => (rs.length ? { n: rs.length, tok: sum(rs.flatMap((r) => r.tokens)), usd: sum(rs.map((r) => r.usd ?? 0)) } : null);

/** The routing attempt a dispatch belongs to: its task's, open at the dispatch. */
const attemptAt = (all: readonly Attempt[], task: unknown, t: number | null): Attempt | undefined => all.findLast((a) => a.task === task && t !== null && a.dispatch !== null && a.t_open <= t + 60 && (a.t_close === null || t <= a.t_close)); // 60 s: the hook writes the two rows of one call one after the other

/** Files of the sessions, each key's first one: agent by "parent id", main by session id, brief by first prompt; children by parent; thread -> its first session. */
type Files = { agent: Map<string, string>; main: Map<string, string>; brief: Map<string, string>; children: Map<string | null, string[]>; ofThread: Map<string, string> };
function filesOf(sessions: Map<string, Session>, threads: Map<string, string>): Files {
  const out: Files = { agent: new Map(), main: new Map(), brief: new Map(), children: new Map(), ofThread: new Map() },
    first = (m: Map<string, string>, k: string, v: string): void => {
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

function workerFile(row: LedgerRow, files: Files, brief: string): string | null {
  if (row.tool === "Agent") return files.agent.get(`${row.session} agent-${row.id}`) ?? null;
  const sid = files.ofThread.get(row.thread),
    core = brief.trim();
  return (sid !== undefined ? files.main.get(sid) : null) ?? (core ? files.brief.get(core) : null) ?? null;
}

// A finished worker's transcript and most PM transcripts no longer change: read in full once, not at every report.
const analyzed = memoOfFile("dispatch cost", TRANSCRIPT_VERSION, (file: string, platform: PlatformName, brief: string, cfg: CostConfig, project: string | null): Cost => (platform === "claude" ? analyze(file, brief, cfg, project) : workerAnalysis(platform, file, cfg, project)));
const callsOf = memoOfFile("dispatch calls", TRANSCRIPT_VERSION, (file, ids: string[], keys: string[]) => {
  const { calls, stamps } = dispatchCalls(file, ids, new Set(keys));
  return { calls: [...calls], stamps: [...stamps] };
});

/** Every dispatch row whose PM session is among the usage, oldest first. A stored `cost` stands in for a worker transcript that is gone. */
export function measure(
  rows: readonly LedgerRow[],
  { recs, sessions }: Pick<Usage, "recs" | "sessions">,
  { threads = sessionThreads(), cfg = costConfig(), routed = [], platforms = new Map(), project = null }: { threads?: Map<string, string>; cfg?: CostConfig; routed?: readonly Attempt[]; platforms?: ReadonlyMap<string, PlatformName>; project?: string | null } = {},
): Dispatched[] {
  const platformOf = (file: string): PlatformName => platforms.get(file) ?? "claude";
  const byPath = new Map<string, Timed[]>(),
    pmOf = new Map([...sessions].filter(([, s]) => !s.child).map(([p, s]) => [s.id, p])),
    reports = new Map(rows.filter((r) => r.t === "report").map((r) => [r.id, r]));
  for (const r of recs) {
    const v = byPath.get(r.path);
    if (v) v.push(r);
    else byPath.set(r.path, [r]);
  }
  for (const v of byPath.values()) v.sort((a, b) => a.t - b.t);
  const since = recs.reduce((m, r) => Math.min(m, r.t), Infinity),
    mine = rows.filter((r) => r.t === "dispatch" && typeof r.id === "string" && pmOf.has(r.session));
  const scans = new Map(
    [...new Set(mine.map((r) => r.session as string))].map((sid) => {
      // the dispatch call and manager stamps are read from a Claude PM transcript only; another PM's dispatches keep their ledger time
      if (platformOf(pmOf.get(sid)!) !== "claude") return [sid, { calls: new Map<string, DispatchCall>(), stamps: new Map<string, number>() }] as const;
      const keys = rows.filter((r) => r.t === "msg" && typeof r.key === "string" && r.key.startsWith(`${sid.slice(0, 8)}.`)).map((r) => (r.key as string).split(".")[1]!.slice(0, 8));
      const { calls, stamps } = callsOf(
        pmOf.get(sid)!,
        mine.filter((r) => r.session === sid).map((r) => r.id),
        [...new Set(keys)],
      );
      return [sid, { calls: new Map(calls), stamps: new Map(stamps) }] as const;
    }),
  );
  const files = filesOf(sessions, threads);
  const out = mine
    .map((r): Dispatched => {
      const pm = pmOf.get(r.session)!,
        { calls, stamps } = scans.get(r.session)!,
        use = calls.get(r.id),
        t = use?.t ?? epoch(r.ts),
        before = use ? [...stamps.values()].filter((v) => v <= use.t) : [],
        anchor = before.length ? Math.max(...before) : null;
      const worker = workerFile(r, files, use?.brief ?? ""),
        own = (worker && byPath.get(worker)) || [],
        running = !reports.has(r.id),
        attempt = attemptAt(routed, r.task, t);
      const cost = worker ? analyzed(worker, platformOf(worker), platformOf(worker) === "claude" ? (use?.brief ?? "") : "", cfg, project) : (reports.get(r.id)?.cost ?? null),
        subs = worker ? (files.children.get(sessions.get(worker)!.id) ?? []).flatMap((p) => byPath.get(p) ?? []) : [];
      const I = (cost?.stages?.I ?? null) as Part | null,
        D = worker ? partOf([...own, ...subs]) : ((cost?.total ?? null) as Part | null);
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
        A: anchor !== null && anchor >= since ? partOf((byPath.get(pm) ?? []).filter((x) => x.t >= anchor && x.t <= use!.t)) : null,
        B_chars: use ? [...use.brief].length : null,
        B_tok: use ? Math.round([...use.brief].length / CHARS_PER_TOKEN) : null,
        C1: partOf(own.slice(0, 1)),
        I,
        D,
        calls: cost?.stages ? (cost.stages.I?.calls ?? 0) : null,
        wall_s: cost?.wall_I ?? null,
        share: I && D && !running ? I.tok / D.tok : null,
        cost,
        kind: attempt?.kind ?? null,
        candidate: attempt?.candidate ?? null,
        outcome: attempt?.outcome ?? null,
      };
    })
    .sort((a, b) => (a.t ?? 0) - (b.t ?? 0));
  for (const d of out) if (d.A) d.shared = out.filter((x) => x.A && x.pm === d.pm && x.anchor === d.anchor).length - 1;
  return out;
}

const METRICS = ["A", "B_tok", "C1", "I", "D", "share"] as const;
type Median = { n: number; median: number; min: number; max: number } | { n: 0 };
export function medianOf(values: readonly number[]): Median {
  const v = [...values].sort((a, b) => a - b),
    n = v.length;
  return n ? { n, median: (v[(n - 1) >> 1]! + v[n >> 1]!) / 2, min: v[0]!, max: v[n - 1]! } : { n: 0 };
}
/** Of the known values; D from finished workers only. */
function medians(ds: readonly Dispatched[]): Record<(typeof METRICS)[number], Median> {
  const of = (k: (typeof METRICS)[number]): number[] => ds.flatMap((d) => ((k === "D" && d.running) || d[k] === null ? [] : typeof d[k] === "number" ? d[k] : d[k].tok));
  return Object.fromEntries(METRICS.map((k) => [k, medianOf(of(k))])) as Record<(typeof METRICS)[number], Median>;
}

// ---- CLI

/** Usage of every platform since a time, merged; platforms = the platform of each session file. */
async function usageOfAll(since: number): Promise<{ usage: Pick<Usage, "recs" | "sessions">; platforms: Map<string, PlatformName> }> {
  const all = await Promise.all(PLATFORM_NAMES.map((p) => loadUsage(since, p)));
  const platforms = new Map<string, PlatformName>();
  all.forEach((u, i) => {
    for (const f of u.sessions.keys()) platforms.set(f, PLATFORM_NAMES[i]!);
  });
  return { usage: { recs: all.flatMap((u) => u.recs), sessions: new Map(all.flatMap((u) => [...u.sessions])) }, platforms };
}

const HELP = `usage: dispatch_cost [--cwd DIR] [--days N] [--json]
       dispatch_cost --id ID [--cwd DIR] [--days N] [--json]
       dispatch_cost --transcript FILE [--brief-file FILE] [--json]

Cost of dispatched workers by part and stage, from the project ledger and the transcripts (token sums of every type, list-price $).
  plain         = one line per ledger dispatch, then medians
  --id          = one worker: stages, largest tool results, slowest commands, anomalies, notes; the block the dispatch hook gives the PM. The transcript gone: the cost stored on its report row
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
Platforms: Claude, Codex and Antigravity workers get stages from their own records; a record without the tool calls (Antigravity transcript not aligned with its model calls) gives none. gaps = what a record cannot say, never estimated.
  A and B of a Codex or Antigravity PM's dispatch: null (its dispatch call is read from Claude PMs only); the dispatch keeps its ledger time.
Stage time: records sorted chronologically; each gap is model time (ends in model output, to that response's stage) or wait time (otherwise, to the response whose call it followed; a wait before the first response goes to I). Stage model_s + wait_s sum to the run's span. slow: top cost.top_n shell commands by longest single run (background commands count until completion); a single run above cost.slow_cmd_min (or cost.slow_cmd_min_project for the project root) adds a slow command reminder to !. A record without a timestamp adds to gaps, never estimated.
Anomalies (thresholds: config keys cost.*): no Gate: line, no gate call, many gate responses, large whole-file reads, re-reads, whole reads where the brief gave a span, large outputs, repeated commands, slow command.
Options:
  --cwd DIR   a directory of the project whose ledger is read (default: the working directory)
  --days N    dispatches and transcripts of the last N days (default 7)
Reads: <project>/docs/.agent/.ledger.jsonl, <config dir>/projects/**/*.jsonl, <state>/{session-acct.jsonl,routing/log.jsonl}
Writes: the parses in the store <state>/cache/quota-report/v3
Default: read-only
`;
const OPTIONS = { cwd: { type: "string" }, days: { type: "string" }, json: { type: "boolean" }, id: { type: "string" }, transcript: { type: "string" }, "brief-file": { type: "string" }, help: { type: "boolean", short: "h" } } as const;

const pct = (v: number): string => `${(100 * v).toFixed(0)}%`;
const lineOf = (d: Dispatched): string =>
  `${d.t === null ? "?" : stamp(d.t)} ${d.task ?? "?"} ${d.role ?? "?"}: A ${ktok(d.A?.tok)}${d.shared ? ` (shared+${d.shared})` : ""} B ${d.B_chars ?? "-"} ch ~${d.B_tok ?? "-"} tok C1 ${ktok(d.C1?.tok)} I ${ktok(d.I?.tok)} (${d.calls ?? "-"} calls) D ${ktok(d.D?.tok)}${d.running ? " running" : ""} share ${d.share === null ? "-" : pct(d.share)}`;

/** CLI body: argv after the script -> exit code. */
export async function main(argv: readonly string[]): Promise<number> {
  const fail = (message: string, rc = 1): number => {
    process.stderr.write(`dispatch_cost: ${message}\n`);
    return rc;
  };
  let v, days: number;
  try {
    v = parseArgs({ args: [...argv], options: OPTIONS }).values;
    days = Number(v.days ?? 7);
    if (!(days > 0)) throw new Error(`--days ${v.days}: want a number above 0`);
    if (v.id !== undefined && v.transcript !== undefined) throw new Error("--id and --transcript exclude each other");
    if (v["brief-file"] !== undefined && v.transcript === undefined) throw new Error("--brief-file needs --transcript");
  } catch (e) {
    return fail((e as Error).message, 2);
  }
  const say = (s: string): void => {
      process.stdout.write(`${s}\n`);
    },
    json = (x: unknown): void => say(JSON.stringify(x, null, 1));
  if (v.help) {
    process.stdout.write(HELP);
    return 0;
  }
  if (v.transcript !== undefined) {
    if (!fs.existsSync(v.transcript)) return fail(`no file ${v.transcript}`);
    const c = analyze(v.transcript, v["brief-file"] === undefined ? "" : fs.readFileSync(v["brief-file"], "utf8"));
    if (v.json) json(c);
    else say(costBlock(path.basename(v.transcript, ".jsonl"), c));
    return 0;
  }
  const cwd = path.resolve(v.cwd ?? "."),
    root = projectRoot(cwd),
    project = projectOf(cwd);
  if (root === null) return fail(`no project above ${cwd}`);
  const { ledger } = docsPaths(root),
    since = Date.now() / 1000 - days * 86400,
    rows = readLedger(ledger);
  const { usage, platforms } = await usageOfAll(since),
    ds = measure(rows, usage, { routed: attempts(readRows()).filter((a) => a.project === project), platforms, project: projectStateRoot(root) }).filter((d) => d.t === null || d.t >= since);
  if (v.id !== undefined) {
    const d = ds.find((x) => x.id === v.id),
      c: Cost | null = d?.cost ?? rows.findLast((r) => r.t === "report" && r.id === v.id)?.cost ?? null;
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
    const f = k === "share" ? pct : k === "B_tok" ? (x: number) => x.toFixed(0) : ktok;
    say(`median ${k}: n ${m.n}${"median" in m ? ` ${f(m.median)} (${f(m.min)}-${f(m.max)})` : ""}`);
  }
  return 0;
}
