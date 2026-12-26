// SPDX-License-Identifier: MIT
// Claude Code transcripts as a ContextReader: <config dir>/projects/<project key>/<session>.jsonl, native subagents below their session.
import fs from "node:fs";
import path from "node:path";
import { names } from "../files-under.ts";
import { linesBackward, tail } from "../lines-backward.ts";
import { projectKey } from "../paths.ts";
import { LOCAL, usageRoots } from "../quota/lib.ts";
import { PRICE, epoch, isObj, parseJson, ratesOf } from "../quota/parse.ts";
import { isCompaction } from "./claude-transcript.ts";
import type { Compaction, ContextReader, ContextReading, MainThread } from "./types.ts";

const WINDOW = 1_000_000; // every current Claude model (claude-api skill shared/models.md); auto-compact fires at ~97 % of it

const sessionOf = (file: string): string => path.parse(file).name;
const prompt = (u: any): number => (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);

/** <cfg>/projects of every local config dir, CLAUDE_CONFIG_DIR first. */
const localRoots = (): string[] =>
  usageRoots(process.env.CLAUDE_CONFIG_DIR ? path.resolve(process.env.CLAUDE_CONFIG_DIR) : undefined)
    .filter((r) => r.machine === LOCAL)
    .map((r) => r.dir);
const allProjects = (): string[] => localRoots().flatMap((r) => names(r).map((p) => path.join(r, p)));
const filesOf = (dirs: readonly string[]): string[] =>
  dirs.flatMap((d) =>
    names(d)
      .filter((n) => n.endsWith(".jsonl"))
      .map((n) => path.join(d, n)),
  );
const fileIn = (dirs: readonly string[], session: string): string | null => dirs.map((d) => path.join(d, `${session}.jsonl`)).find((f) => fs.existsSync(f)) ?? null;

/** The project dir of cwd in every config dir that has one, else of its nearest ancestor with one: a shell that moved into a subdirectory still names the project its session started in. */
function projectDirs(cwd: string): string[] {
  const roots = localRoots();
  for (let d = path.resolve(cwd); ; d = path.dirname(d)) {
    const found = roots.map((r) => path.join(r, projectKey(d))).filter((p) => fs.existsSync(p));
    if (found.length || path.dirname(d) === d) return found;
  }
}

/** A native subagent's own transcript below a session's dir (Claude Code 2.1.337 layout). */
const agentIn = (sessionDir: string, agent: string): string => path.join(sessionDir, "subagents", `agent-${agent}.jsonl`);

function measure(file: string, agent = false): ContextReading | null {
  for (const line of tail(file)) {
    if (!line.includes('"usage"')) continue;
    const o = parseJson(line);
    if (o?.type !== "assistant" || Boolean(o.isSidechain) !== agent || !o.message?.usage) continue;
    const tokens = prompt(o.message.usage),
      model = o.message.model ?? null;
    return { session: sessionOf(file), model, at: o.timestamp ?? null, tokens, window: WINDOW, readCostUsd: Number(((tokens * (ratesOf(model) ?? PRICE.opus!)[2]) / 1e6).toFixed(3)) };
  }
  return null;
}

/** A compaction newer than any usage counts as its postTokens: /compact appends to the same file. */
function main(file: string): MainThread {
  let tokens: number | null = null,
    model: string | null = null,
    ended: boolean | null = null;
  for (const line of tail(file)) {
    if (tokens !== null && model !== null && ended !== null) break;
    const boundary = tokens === null && line.includes('"compact_boundary"');
    if (!boundary && !line.includes('"user"') && !line.includes('"assistant"')) continue;
    const o = parseJson(line);
    if (!isObj(o) || o.isSidechain) continue;
    if (boundary && isCompaction(o)) tokens = o.compactMetadata?.postTokens ?? 0;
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

const compactions = (file: string): Compaction[] =>
  fs
    .readFileSync(file, "utf8")
    .split("\n")
    .flatMap((l): Compaction[] => {
      const o = l.includes('"compact_boundary"') ? parseJson(l) : null,
        m = o?.compactMetadata ?? {};
      return o?.subtype === "compact_boundary" ? [[o.timestamp ?? "?", m.trigger ?? null, m.preTokens ?? null, m.postTokens ?? null]] : [];
    });

function lastCompaction(file: string, agent = false): number | null {
  for (const { line } of linesBackward(file)) {
    if (!line.includes('"compact_boundary"')) continue;
    const o = parseJson(line),
      t = isCompaction(o, agent) ? epoch(o.timestamp) : null;
    if (t !== null) return t;
  }
  return null;
}

export const claudeContext: ContextReader = {
  text: { transcript: "Claude transcript", usage: "main-thread usage", stateUsage: "main-thread usage", modelWidth: 16 },
  hasWindow: true,
  sessionOf,
  transcripts: async () => filesOf(allProjects()),
  find: async (session) => fileIn(allProjects(), session),
  measure,
  main,
  compactions,
  lastCompaction,
  projects: { dirs: projectDirs, files: filesOf, file: fileIn },
  agents: {
    file: (parent, agent) => agentIn(path.join(path.dirname(parent), sessionOf(parent)), agent),
    find: (agent) =>
      allProjects()
        .flatMap((p) => names(p).map((s) => agentIn(path.join(p, s), agent)))
        .find((f) => fs.existsSync(f)) ?? null,
  },
};
