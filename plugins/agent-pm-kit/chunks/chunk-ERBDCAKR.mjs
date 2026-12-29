import {
  LOCAL,
  PRICE,
  contextOf,
  epoch,
  isFile,
  isObj,
  names,
  parseJson,
  ratesOf,
  rollouts,
  usageRoots
} from "./chunk-6HMMKTTL.mjs";
import {
  antigravitySession,
  brainTranscript,
  cliBrain,
  isCompaction,
  isCompaction2,
  linesBackward,
  tail
} from "./chunk-ODCB5EOM.mjs";
import {
  codexHomes,
  home,
  projectKey,
  t3AntigravityInstances
} from "./chunk-2PWBDHSI.mjs";

// plugins/agent-pm-kit/lib/platform/antigravity-context.ts
import path from "node:path";
var transcripts = async () => [...t3AntigravityInstances().map((i) => path.join(i.dir, "antigravity-acp", "brain")), cliBrain(home())].flatMap((b) => names(b).map((id) => brainTranscript(b, id))).filter(isFile);
function measure(file) {
  for (const line of tail(file)) {
    if (!line.includes('"PLANNER_RESPONSE"')) continue;
    const o = parseJson(line), counts = o?.type === "PLANNER_RESPONSE" ? [o.input_tokens, o.cache_read_tokens].filter((n) => typeof n === "number") : [];
    if (counts.length) return { session: antigravitySession(file), model: typeof o.model === "string" ? o.model : null, at: typeof o.created_at === "string" ? o.created_at : null, tokens: Math.trunc(counts.reduce((s, n) => s + n, 0)), window: null };
  }
  return null;
}
var antigravityContext = {
  text: { transcript: "Antigravity brain transcript", usage: "PLANNER_RESPONSE token usage", stateUsage: "main-thread usage", modelWidth: 22 },
  hasWindow: false,
  sessionOf: antigravitySession,
  transcripts,
  find: async (session) => (await transcripts()).find((f) => antigravitySession(f) === session) ?? null,
  measure,
  main: measure,
  compactions: () => [],
  lastCompaction: () => null
};

// plugins/agent-pm-kit/lib/platform/claude-context.ts
import fs from "node:fs";
import path2 from "node:path";
var WINDOW = 1e6;
var sessionOf = (file) => path2.parse(file).name;
var prompt = (u) => (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);
var localRoots = () => usageRoots(process.env.CLAUDE_CONFIG_DIR ? path2.resolve(process.env.CLAUDE_CONFIG_DIR) : void 0).filter((r) => r.machine === LOCAL).map((r) => r.dir);
var allProjects = () => localRoots().flatMap((r) => names(r).map((p) => path2.join(r, p)));
var filesOf = (dirs) => dirs.flatMap(
  (d) => names(d).filter((n) => n.endsWith(".jsonl")).map((n) => path2.join(d, n))
);
var fileIn = (dirs, session) => dirs.map((d) => path2.join(d, `${session}.jsonl`)).find((f) => fs.existsSync(f)) ?? null;
function projectDirs(cwd) {
  const roots = localRoots();
  for (let d = path2.resolve(cwd); ; d = path2.dirname(d)) {
    const found = roots.map((r) => path2.join(r, projectKey(d))).filter((p) => fs.existsSync(p));
    if (found.length || path2.dirname(d) === d) return found;
  }
}
var agentIn = (sessionDir, agent) => path2.join(sessionDir, "subagents", `agent-${agent}.jsonl`);
function measure2(file, agent = false) {
  for (const line of tail(file)) {
    if (!line.includes('"usage"')) continue;
    const o = parseJson(line);
    if (o?.type !== "assistant" || Boolean(o.isSidechain) !== agent || !o.message?.usage) continue;
    const tokens = prompt(o.message.usage), model = o.message.model ?? null;
    return { session: sessionOf(file), model, at: o.timestamp ?? null, tokens, window: WINDOW, readCostUsd: Number((tokens * (ratesOf(model) ?? PRICE.opus)[2] / 1e6).toFixed(3)) };
  }
  return null;
}
function main(file) {
  let tokens = null, model = null, ended = null;
  for (const line of tail(file)) {
    if (tokens !== null && model !== null && ended !== null) break;
    const boundary = tokens === null && line.includes('"compact_boundary"');
    if (!boundary && !line.includes('"user"') && !line.includes('"assistant"')) continue;
    const o = parseJson(line);
    if (!isObj(o) || o.isSidechain) continue;
    if (boundary && isCompaction2(o)) tokens = o.compactMetadata?.postTokens ?? 0;
    else if (o.type === "assistant") {
      ended ??= o.message?.stop_reason === "end_turn";
      if (isObj(o.message?.usage)) {
        tokens ??= prompt(o.message.usage);
        model ??= o.message.model ?? null;
      }
    } else if (o.type === "user") ended ??= false;
  }
  return { tokens, model, ended: ended ?? false };
}
var compactions = (file) => fs.readFileSync(file, "utf8").split("\n").flatMap((l) => {
  const o = l.includes('"compact_boundary"') ? parseJson(l) : null, m = o?.compactMetadata ?? {};
  return o?.subtype === "compact_boundary" ? [[o.timestamp ?? "?", m.trigger ?? null, m.preTokens ?? null, m.postTokens ?? null]] : [];
});
function lastCompaction(file, agent = false) {
  for (const { line } of linesBackward(file)) {
    if (!line.includes('"compact_boundary"')) continue;
    const o = parseJson(line), t = isCompaction2(o, agent) ? epoch(o.timestamp) : null;
    if (t !== null) return t;
  }
  return null;
}
var claudeContext = {
  text: { transcript: "Claude transcript", usage: "main-thread usage", stateUsage: "main-thread usage", modelWidth: 16 },
  hasWindow: true,
  sessionOf,
  transcripts: async () => filesOf(allProjects()),
  find: async (session) => fileIn(allProjects(), session),
  measure: measure2,
  main,
  compactions,
  lastCompaction,
  projects: { dirs: projectDirs, files: filesOf, file: fileIn },
  agents: {
    file: (parent, agent) => agentIn(path2.join(path2.dirname(parent), sessionOf(parent)), agent),
    find: (agent) => allProjects().flatMap((p) => names(p).map((s) => agentIn(path2.join(p, s), agent))).find((f) => fs.existsSync(f)) ?? null
  }
};

// plugins/agent-pm-kit/lib/platform/codex-context.ts
import path3 from "node:path";
var sessionOf2 = (file) => path3.parse(file).name.slice(-36);
var transcripts2 = async () => (await Promise.all(codexHomes().map(rollouts))).flat().map((s) => s.file);
function measure3(file) {
  const c = contextOf(file);
  return c && { session: sessionOf2(file), model: c.model, at: new Date(c.t * 1e3).toISOString(), tokens: c.tokens, window: c.window };
}
function lastCompaction2(file) {
  for (const { line } of linesBackward(file)) {
    if (!line.includes("ompact")) continue;
    const o = parseJson(line), t = isCompaction(o) ? epoch(o.timestamp) : null;
    if (t !== null) return t;
  }
  return null;
}
var codexContext = {
  text: { transcript: "Codex rollout", usage: "token_count with info", stateUsage: "token_count with info", modelWidth: 16 },
  hasWindow: true,
  sessionOf: sessionOf2,
  transcripts: transcripts2,
  find: async (session) => (await transcripts2()).find((f) => sessionOf2(f) === session) ?? null,
  measure: measure3,
  main: measure3,
  compactions: () => [],
  lastCompaction: lastCompaction2
};

// plugins/agent-pm-kit/lib/platform/context.ts
var contextReaders = { claude: claudeContext, codex: codexContext, antigravity: antigravityContext };

export {
  contextReaders
};
//# sourceMappingURL=chunk-ERBDCAKR.mjs.map
