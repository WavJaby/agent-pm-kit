// SPDX-License-Identifier: MIT
// quota_series: %/$ of the 5 h quota per interval and account; for Antigravity the readings of each quota group.
import { parseArgs } from "node:util";
import { usageLog } from "../paths.ts";
import { DEFAULT_PLATFORM, byPlan, fit, intervalsByAcct, loadSamples, loadSpend, loadWindows, parseSince, policies, stamp, type Platform, type WindowRow } from "./lib.ts";
import { EXCLUDE, FLAG_REASON, type FlagKind } from "./numeric.ts";
import { MIN_DOLLARS } from "./pool.ts";

const PLATFORMS: readonly Platform[] = ["claude", "codex", "antigravity"];

/** usd = quota $ (parse.ts); ratio = du / usd, null without spend; kind = its flag in the plan's fit. */
export type Row = { t: number; usd: number; du: number; ratio: number | null; acct: string | null; kind: FlagKind | null };
/** Intervals above MIN_DOLLARS, and every flagged one, in time order; each account's samples paired with its own spend, flags from a fit pooled per plan, never across plans. unpriced: {model: responses left out of $}. */
export async function series(since: number, window: number, platform: Platform = DEFAULT_PLATFORM): Promise<{ rows: Row[]; unpriced: Record<string, number> }> {
  const { spend, unpriced } = await loadSpend(since, platform, { localOnly: true }),
    rows: Row[] = [];
  for (const samples of byPlan(loadSamples(since, platform), policies()).values()) {
    const pooled = [...intervalsByAcct(samples, spend, { window }).by].flatMap(([acct, ivs]) => ivs.map((iv) => ({ acct, iv }))).sort((a, b) => a.iv[0] - b.iv[0]);
    const { flags } = fit(pooled.map((x) => x.iv));
    for (const [i, { acct, iv }] of pooled.entries()) {
      const usd = Object.values(iv[2]).reduce((s, v) => s + v, 0),
        du = iv[3],
        kind = flags[i]?.kind ?? null;
      if (usd > MIN_DOLLARS || kind) rows.push({ t: iv[0], usd, du, ratio: usd ? du / usd : null, acct, kind });
    }
  }
  return { rows: rows.sort((a, b) => a.t - b.t || a.usd - b.usd), unpriced };
}

const PACIFIC = new Intl.DateTimeFormat("en-GB", { timeZone: "America/Los_Angeles", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

function* seriesLines(rows: readonly Row[], unpriced: Record<string, number>): Generator<string, void> {
  for (const r of rows) {
    const du = Number.isInteger(r.du) ? String(r.du).padStart(3) : r.du.toFixed(1).padStart(4); // Claude's used % are whole numbers, Codex's need not be
    const ratio = r.ratio === null ? "-" : `${r.ratio.toFixed(3)} %/$`;
    yield `${r.acct} ${stamp(r.t)} local / ${PACIFIC.format(r.t * 1000)} PT  $${r.usd.toFixed(1).padStart(6)}  +${du}%  ${ratio}${r.kind ? `  ${FLAG_REASON[r.kind]}` : ""}`;
  }
  const left = Object.entries(unpriced);
  if (left.length) yield `unpriced, left out of $: ${left.map(([m, n]) => `${m} ${n} responses`).join(", ")}`;
  for (const acct of new Set(rows.map((r) => r.acct))) {
    const kept = rows.filter((r) => r.acct === acct && !(r.kind && EXCLUDE.includes(r.kind)) && r.usd > MIN_DOLLARS),
      v = kept.map((r) => r.ratio!).sort((a, b) => a - b);
    const at = (share: number): string => v[Math.floor(v.length * share)]!.toFixed(3);
    if (v.length) yield `${acct} n ${v.length} min ${at(0)} p25 ${at(0.25)} median ${at(0.5)} p75 ${at(0.75)} max ${v.at(-1)!.toFixed(3)}`;
  }
}

/** Per quota group and window: count, newest reading, then each reading where used % or reset changed. */
function* windowLines(since: number, now: number): Generator<string, void> {
  const by = new Map<string, WindowRow[]>();
  for (const r of loadWindows(since)) {
    const name = `${r.group} / ${r.window}`;
    by.set(name, [...(by.get(name) ?? []), r]);
  }
  if (!by.size) yield `no antigravity rows in ${usageLog()}`;
  for (const [name, rows] of by) {
    const last = rows.at(-1)!,
      left = last.reset_t === null ? "reset unknown" : last.reset_t > now ? `reset in ${((last.reset_t - now) / 3600).toFixed(1)} h` : "reset passed";
    yield `${name}: ${rows.length} readings, latest ${last.used_pct ?? "-"} % used at ${stamp(last.t)}, ${left}`;
    for (const [i, r] of rows.entries()) {
      const prev = rows[i - 1];
      if (!prev || r.used_pct !== prev.used_pct || r.reset_t !== prev.reset_t) yield `  ${stamp(r.t)}  ${(r.used_pct?.toFixed(2) ?? "-").padStart(6)} %  reset ${r.reset_t === null ? "unknown" : stamp(r.reset_t)}`;
    }
  }
}

const HELP = `usage: quota_series SINCE [WINDOW] [--platform claude|codex|antigravity]
       quota_series [SINCE] --platform antigravity

Per-interval 5 h quota %/$ of each account (all model families summed; $ at the standard rate, no long-prompt tier) with local and US-Pacific start times, then per-account quartiles.
  SINCE   = epoch seconds, or an ISO date or datetime in local time
  WINDOW  = interval length in seconds (default 3600)
  shown   = intervals above $${MIN_DOLLARS} (below, one whole-% step dominates the ratio) and every flagged one; flags come from a fit pooled per plan, never across plans
  codex   = responses of a model without a price are counted, not estimated
  antigravity = per quota group and window: each reading where used % or reset changed; no $
Reads: <state>/usage-log.jsonl, <state>/accounts.json, <config dir>/projects/**/*.jsonl; codex: $CODEX_HOME/{sessions,archived_sessions}
Writes: the parses and the fit in the store <state>/cache/quota-report/v3
Default: mutating
`;

/** CLI body: argv after the script -> exit code. */
export async function main(argv: readonly string[]): Promise<number> {
  let platform: Platform = DEFAULT_PLATFORM,
    since: number,
    window = 3600;
  try {
    const { values, positionals } = parseArgs({ args: [...argv], allowPositionals: true, options: { platform: { type: "string" }, help: { type: "boolean", short: "h" } } });
    if (values.help) {
      process.stdout.write(HELP);
      return 0;
    }
    platform = (values.platform ?? platform) as Platform;
    if (!PLATFORMS.includes(platform)) throw new Error(`--platform ${platform}: want one of ${PLATFORMS.join(", ")}`);
    if (positionals.length > 2) throw new Error(`unexpected argument ${positionals[2]}`);
    if (platform !== "antigravity" && positionals[0] === undefined) throw new Error("SINCE is required");
    since = parseSince(positionals[0]);
    if (positionals[1] !== undefined) window = Number(positionals[1]);
    if (!Number.isInteger(window) || window <= 0) throw new Error(`WINDOW ${positionals[1]}: want whole seconds above 0`);
  } catch (e) {
    process.stderr.write(`quota_series: ${(e as Error).message}\n`);
    return 2;
  }
  if (platform === "antigravity") for (const l of windowLines(since, Date.now() / 1000)) process.stdout.write(`${l}\n`);
  else {
    const { rows, unpriced } = await series(since, window, platform);
    for (const l of seriesLines(rows, unpriced)) process.stdout.write(`${l}\n`);
  }
  return 0;
}
