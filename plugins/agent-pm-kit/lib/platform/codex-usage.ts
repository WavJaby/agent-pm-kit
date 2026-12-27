// SPDX-License-Identifier: MIT
// Codex rollout -> spend and session of one file (rolloutParser, through lib/quota/store.ts) and the newest rate or context reading (backward scan).
// Source: $CODEX_HOME/sessions/YYYY/MM/DD/rollout-*.jsonl and flat $CODEX_HOME/archived_sessions/rollout-*.jsonl (T3 moves ended delegated threads there); the .zst copies of older sessions are not read.
// Spend: a token_usage_record is one response; its model is turn_context.payload.model of the same file, joined by turn_id when read (rolloutSpend), so a response before its turn_context still finds it.
// Windows are keyed by window_minutes, never by slot name: primary held 5 h in some periods and 7 d in others.
// Tokens: input = input_tokens - cached_input_tokens, cache_read = cached_input_tokens, output (reasoning is inside it); cache writes stay 0 (no billing rule known).
import path from "node:path";
import { SENDER_LINE } from "../brief.ts";
import { filesUnder, type Source } from "../files-under.ts";
import { linesBackward } from "../lines-backward.ts";
import { cut, dollars, epoch, isObj, parseJson, type Dollars, type Parser, type QuotaUsd, type Tokens } from "../quota/parse.ts";

export const CODEX_LIMIT_ID = "codex"; // other ids, e.g. "premium", are another meter
export type QuotaKey = "5h" | "7d";
export const SHORT_WINDOW_MIN = 300;
export const LONG_WINDOW_MIN = 10080;
export const LONG_WINDOW_GT_MIN = 1440; // any window longer than a day maps to the long ("7d") slot; 10080 min wins when both are present
export const CODEX_TIER_TOKENS = 272_000; // input tokens (cached included) above which a response takes the above-tier rates (catalog *_above_272k_tokens)
type Rates = readonly [input: number, output: number, cacheRead: number];
// $/MTok per model: standard, and above CODEX_TIER_TOKENS.
// Source: T3 local catalog %USERPROFILE%\.t3\userdata\usage-model-rates.json, bare openai keys, document fetched 2026-12-26T07:00Z. Not an official price list: confirm against the Codex pricing page before a $ figure is quoted.
export const CODEX_PRICE: Readonly<Record<string, readonly [standard: Rates, above: Rates]>> = {
  "gpt-6.1-sol": [
    [2, 10, 0.1],
    [4, 15, 0.2],
  ],
  "gpt-6.2-sol": [
    [2, 10, 0.1],
    [4, 15, 0.2],
  ],
  "gpt-6.2-astra": [
    [8, 40, 0.4],
    [16, 60, 0.8],
  ],
  "gpt-6.1-terra": [
    [1, 5, 0.05],
    [2, 7.5, 0.1],
  ],
  "gpt-6-luna": [
    [0.1, 0.5, 0.01],
    [0.2, 0.75, 0.02],
  ],
};
// Free models: $0 under the sign-in named here, so no CODEX_PRICE entry (a zero there would read as a price).
// Source: OpenAI Help Center 11369540 "Auto-review" (read 2026-11-24): with a ChatGPT sign-in, checks are free and do not count toward plan usage limits; announced 2026-10-06. The developer docs still say "can add to Codex usage": not the rule used.
// API-key sign-in: charged at API rates, not known here -> unpriced. The quota cost is measured; the measured band picks the fit rule, not this table.
export const CODEX_FREE: Readonly<Record<string, { since: number; auth: string }>> = { "codex-auto-review": { since: new Date(2026, 9, 6).getTime() / 1000, auth: "chatgpt" } }; // since: local midnight; auth: auth_mode in auth.json

/** One response of model at epoch t costs $0: a CODEX_FREE model on or after its date, under the sign-in it names (auth: lower-case auth_mode or null). */
export const isFree = (model: string | null, t: number, auth: string | null): boolean => {
  const f = CODEX_FREE[model ?? ""];
  return f !== undefined && t >= f.since && auth === f.auth;
};

const CONTEXT_PREFIXES = ["# AGENTS.md instructions", "<"]; // user-role items the client injects before the prompt (AGENTS.md, <environment_context> and other tags)
const FIRST_CHARS = 4000; // first-prompt characters kept: the brief's header lines stand at its top; bounds the store entry
export const GUARDIAN = "guardian_review"; // thread_source of approval reviews: their first user item is the reviewed conversation, not a prompt

/** child = session_meta source.subagent (spawned thread or guardian review); sender = T3 thread that sent the first prompt. */
export type RolloutMeta = { id: string; child: boolean; parent: string | null; thread_source: string; project: string; cwd: string; first: string; sender: string };
type Usage = [response: string | null, t: number, turn: string, tokens: Tokens];
export type Rollout = { meta: RolloutMeta; started: boolean; models: Record<string, string | null>; usage: Usage[] };

export const rolloutParser: Parser<Rollout> = {
  name: "rollout",
  empty: () => ({ meta: { id: "", child: false, parent: null, thread_source: "", project: "", cwd: "", first: "", sender: "" }, started: false, models: {}, usage: [] }),
  line(line, into) {
    const { meta } = into,
      wantFirst = !meta.first && line.includes('"role":"user"');
    if (!(wantFirst || line.includes('"turn_context"') || line.includes('"token_usage_record"') || (!into.started && line.includes('"session_meta"')))) return; // most of a rollout matters nowhere
    const d = parseJson(line),
      pl = isObj(d?.payload) ? d.payload : {};
    if (d?.type === "session_meta") {
      if (into.started) return; // the first one names the session
      into.started = true;
      const cwd = String(pl.cwd ?? "");
      Object.assign(meta, {
        id: pl.id ?? "",
        child: isObj(pl.source) && "subagent" in pl.source,
        parent: pl.parent_thread_id ?? null,
        thread_source: pl.thread_source ?? "",
        project: cwd
          .replace(/[\\/]+$/, "")
          .split(/[\\/]/)
          .at(-1),
        cwd,
      });
    } else if (d?.type === "response_item" && pl.type === "message" && pl.role === "user") {
      if (meta.first) return;
      const said: string = (Array.isArray(pl.content) ? pl.content : []).find((x: any) => typeof x?.text === "string" && x.text && !CONTEXT_PREFIXES.some((p) => x.text.startsWith(p)))?.text ?? "";
      const m = SENDER_LINE.exec(said);
      meta.first = cut(m ? said.slice(m[0].length).trimStart() : said, FIRST_CHARS); // the brief: a blank line follows the sender line
      meta.sender = m?.[1] ?? "";
    } else if (d?.type === "turn_context") {
      into.models[pl.turn_id] = pl.model ?? null;
    } else if (d?.type === "token_usage_record" && isObj(pl.usage)) {
      const t = epoch(d.timestamp),
        u = pl.usage,
        cached = u.cached_input_tokens ?? 0;
      if (t !== null) into.usage.push([pl.response_id ?? null, t, String(pl.turn_id), [(u.input_tokens ?? 0) - cached, u.output_tokens ?? 0, cached, 0, 0]]);
    }
  },
};

/** One response -> $ at the model's rates; null when unpriced. Total input (cached included) above the tier threshold: the whole response takes the above-tier rates in money, not in quota $. */
export function codexCost(model: string | null, [input, output, cached]: Tokens): Dollars | null {
  const rates = CODEX_PRICE[model ?? ""];
  if (!rates) return null;
  const at = ([i, o, c]: Rates): number => (input * i + output * o + cached * c) / 1e6;
  return dollars(at(rates[0]), at(rates[input + cached > CODEX_TIER_TOKENS ? 1 : 0]));
}

export type RolloutSpend = { id: string | null; t: number; model: string | null; tokens: Tokens; usd: number | null; quotaUsd: QuotaUsd | null };
/** Responses in file order; model null = no turn_context for its turn; both $ null = unpriced. */
export const rolloutSpend = ({ usage, models }: Rollout): RolloutSpend[] =>
  usage.map(([id, t, turn, tokens]) => {
    const model = models[turn] ?? null,
      $ = codexCost(model, tokens);
    return { id, t, model, tokens, usd: $?.usd ?? null, quotaUsd: $?.quotaUsd ?? null };
  });

const ROLLOUT_DIRS = ["sessions", "archived_sessions"];

/** Plain rollout files under root, sorted by path; [] when missing. */
export const rollouts = async (root: string): Promise<Source[]> => (await Promise.all(ROLLOUT_DIRS.map((d) => filesUnder(path.join(root, d), (name) => name.startsWith("rollout-") && name.endsWith(".jsonl"))))).flat().sort((a, b) => (a.file < b.file ? -1 : 1));

export type Windows = Partial<Record<QuotaKey, [used: number | null, reset: number | null]>> & { win7?: number };

/** rate_limits -> windows by window_minutes: 300 min is "5h", > 1 day is "7d" (10080 min wins if another long window is also present); win7 is set in seconds only when not 10080 min. */
export function readingWindows(limits: Record<string, any>): Windows {
  const out: Windows = {},
    slots = [limits.primary, limits.secondary].filter(isObj);
  const short = slots.find((w) => w.window_minutes === SHORT_WINDOW_MIN);
  if (short) out["5h"] = [short.used_percent ?? null, short.resets_at ?? null];
  const long = slots.find((w) => w.window_minutes === LONG_WINDOW_MIN) ?? slots.find((w) => typeof w.window_minutes === "number" && Number.isFinite(w.window_minutes) && w.window_minutes > LONG_WINDOW_GT_MIN);
  if (long) {
    out["7d"] = [long.used_percent ?? null, long.resets_at ?? null];
    if (long.window_minutes !== LONG_WINDOW_MIN) out.win7 = Math.trunc(long.window_minutes * 60);
  }
  return out;
}

export type Reading = { t: number; windows: Windows; plan?: string };

const tokenCount = (d: any): Record<string, any> | null => (d?.type === "event_msg" && isObj(d.payload) && d.payload.type === "token_count" ? d.payload : null);

/** Parsed rollout line -> its codex quota reading; null for any other event or limit id. */
export function readingOf(d: any): Reading | null {
  const limits = tokenCount(d)?.rate_limits,
    t = epoch(d?.timestamp);
  if (!isObj(limits) || limits.limit_id !== CODEX_LIMIT_ID || t === null) return null;
  const windows = readingWindows(limits);
  if (!windows["5h"] && !windows["7d"]) return null;
  const plan = typeof limits.plan_type === "string" && limits.plan_type && limits.plan_type !== "unknown" ? limits.plan_type : undefined;
  return plan ? { t, windows, plan } : { t, windows };
}

/** Newest codex reading under root, or null (passive source: no network, no model call). Newest mtime first; a file holds no reading newer than its mtime, so the scan stops at the first file older than the best reading. */
export async function latestReading(root: string): Promise<Reading | null> {
  let best: Reading | null = null;
  const files = (await rollouts(root)).sort((a, b) => b.mtime - a.mtime);
  for (const { file, mtime } of files) {
    if (best && mtime < best.t) break;
    for (const { line } of linesBackward(file)) {
      const r = line.includes('"rate_limits"') ? readingOf(parseJson(line)) : null;
      if (!r) continue;
      if (!best || r.t > best.t) best = r;
      break;
    }
  }
  return best;
}

const MODEL_SCAN_BYTES = 16 << 20; // contextOf's reach back for the turn_context of a long turn (it sat 208 KB before the end in a live run); it runs per tool call -> not the whole file

/** Newest context reading of one rollout, null before the first token_count with info. tokens = last_token_usage.input_tokens: the prompt of the last request, cached included.
 *  model = the newest turn_context's; null when none sits in the last MODEL_SCAN_BYTES. */
export function contextOf(file: string): { t: number; tokens: number; window: number | null; model: string | null } | null {
  let found: { t: number; tokens: number; window: number | null } | null = null,
    model: string | null = null;
  for (const { line, fromEnd } of linesBackward(file)) {
    if (found && (model !== null || fromEnd > MODEL_SCAN_BYTES)) break;
    if (!found && line.includes('"token_count"')) {
      const d = parseJson(line),
        info = tokenCount(d)?.info,
        tokens = info?.last_token_usage?.input_tokens,
        t = epoch(d?.timestamp);
      if (Number.isInteger(tokens) && t !== null) found = { t, tokens, window: info.model_context_window ?? null };
    }
    if (model === null && line.includes('"turn_context"')) {
      const d = parseJson(line);
      if (d?.type === "turn_context") model = d.payload?.model ?? null;
    }
  }
  return found && { ...found, model };
}
