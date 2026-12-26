#!/usr/bin/env node
import "../../../chunks/chunk-ADJ62FA4.mjs";
import {
  MIN_DOLLARS
} from "../../../chunks/chunk-63NYQ3NN.mjs";
import "../../../chunks/chunk-RA4IEVDM.mjs";
import {
  DEFAULT_PLATFORM,
  EXCLUDE,
  FLAG_REASON,
  byPlan,
  fit,
  intervalsByAcct,
  loadSamples,
  loadSpend,
  loadWindows,
  parseSince,
  policies,
  stamp
} from "../../../chunks/chunk-RQO7BFYG.mjs";
import "../../../chunks/chunk-QVB5OIDE.mjs";
import "../../../chunks/chunk-4QDT3O73.mjs";
import "../../../chunks/chunk-ENPIDIIG.mjs";
import "../../../chunks/chunk-EYDZAYJN.mjs";
import "../../../chunks/chunk-NZAMWIVQ.mjs";
import "../../../chunks/chunk-MSMOFQSU.mjs";
import "../../../chunks/chunk-5IZVCS4I.mjs";
import {
  usageLog
} from "../../../chunks/chunk-2PWBDHSI.mjs";
import "../../../chunks/chunk-FLGC65SR.mjs";

// plugins/agent-pm-kit/lib/quota/series.ts
import { parseArgs } from "node:util";
var PLATFORMS = ["claude", "codex", "antigravity"];
async function series(since, window, platform = DEFAULT_PLATFORM) {
  const { spend, unpriced } = await loadSpend(since, platform, { localOnly: true }), rows = [];
  for (const samples of byPlan(loadSamples(since, platform), policies()).values()) {
    const pooled = [...intervalsByAcct(samples, spend, { window }).by].flatMap(([acct, ivs]) => ivs.map((iv) => ({ acct, iv }))).sort((a, b) => a.iv[0] - b.iv[0]);
    const { flags } = fit(pooled.map((x) => x.iv));
    for (const [i, { acct, iv }] of pooled.entries()) {
      const usd = Object.values(iv[2]).reduce((s, v) => s + v, 0), du = iv[3], kind = flags[i]?.kind ?? null;
      if (usd > MIN_DOLLARS || kind) rows.push({ t: iv[0], usd, du, ratio: usd ? du / usd : null, acct, kind });
    }
  }
  return { rows: rows.sort((a, b) => a.t - b.t || a.usd - b.usd), unpriced };
}
var PACIFIC = new Intl.DateTimeFormat("en-GB", { timeZone: "America/Los_Angeles", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
function* seriesLines(rows, unpriced) {
  for (const r of rows) {
    const du = Number.isInteger(r.du) ? String(r.du).padStart(3) : r.du.toFixed(1).padStart(4);
    const ratio = r.ratio === null ? "-" : `${r.ratio.toFixed(3)} %/$`;
    yield `${r.acct} ${stamp(r.t)} local / ${PACIFIC.format(r.t * 1e3)} PT  $${r.usd.toFixed(1).padStart(6)}  +${du}%  ${ratio}${r.kind ? `  ${FLAG_REASON[r.kind]}` : ""}`;
  }
  const left = Object.entries(unpriced);
  if (left.length) yield `unpriced, left out of $: ${left.map(([m, n]) => `${m} ${n} responses`).join(", ")}`;
  for (const acct of new Set(rows.map((r) => r.acct))) {
    const kept = rows.filter((r) => r.acct === acct && !(r.kind && EXCLUDE.includes(r.kind)) && r.usd > MIN_DOLLARS), v = kept.map((r) => r.ratio).sort((a, b) => a - b);
    const at = (share) => v[Math.floor(v.length * share)].toFixed(3);
    if (v.length) yield `${acct} n ${v.length} min ${at(0)} p25 ${at(0.25)} median ${at(0.5)} p75 ${at(0.75)} max ${v.at(-1).toFixed(3)}`;
  }
}
function* windowLines(since, now) {
  const by = /* @__PURE__ */ new Map();
  for (const r of loadWindows(since)) {
    const name = `${r.group} / ${r.window}`;
    by.set(name, [...by.get(name) ?? [], r]);
  }
  if (!by.size) yield `no antigravity rows in ${usageLog()}`;
  for (const [name, rows] of by) {
    const last = rows.at(-1), left = last.reset_t === null ? "reset unknown" : last.reset_t > now ? `reset in ${((last.reset_t - now) / 3600).toFixed(1)} h` : "reset passed";
    yield `${name}: ${rows.length} readings, latest ${last.used_pct ?? "-"} % used at ${stamp(last.t)}, ${left}`;
    for (const [i, r] of rows.entries()) {
      const prev = rows[i - 1];
      if (!prev || r.used_pct !== prev.used_pct || r.reset_t !== prev.reset_t) yield `  ${stamp(r.t)}  ${(r.used_pct?.toFixed(2) ?? "-").padStart(6)} %  reset ${r.reset_t === null ? "unknown" : stamp(r.reset_t)}`;
    }
  }
}
var HELP = `usage: quota_series SINCE [WINDOW] [--platform claude|codex|antigravity]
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
async function main(argv) {
  let platform = DEFAULT_PLATFORM, since, window = 3600;
  try {
    const { values, positionals } = parseArgs({ args: [...argv], allowPositionals: true, options: { platform: { type: "string" }, help: { type: "boolean", short: "h" } } });
    if (values.help) {
      process.stdout.write(HELP);
      return 0;
    }
    platform = values.platform ?? platform;
    if (!PLATFORMS.includes(platform)) throw new Error(`--platform ${platform}: want one of ${PLATFORMS.join(", ")}`);
    if (positionals.length > 2) throw new Error(`unexpected argument ${positionals[2]}`);
    if (platform !== "antigravity" && positionals[0] === void 0) throw new Error("SINCE is required");
    since = parseSince(positionals[0]);
    if (positionals[1] !== void 0) window = Number(positionals[1]);
    if (!Number.isInteger(window) || window <= 0) throw new Error(`WINDOW ${positionals[1]}: want whole seconds above 0`);
  } catch (e) {
    process.stderr.write(`quota_series: ${e.message}
`);
    return 2;
  }
  if (platform === "antigravity") for (const l of windowLines(since, Date.now() / 1e3)) process.stdout.write(`${l}
`);
  else {
    const { rows, unpriced } = await series(since, window, platform);
    for (const l of seriesLines(rows, unpriced)) process.stdout.write(`${l}
`);
  }
  return 0;
}

// plugins/agent-pm-kit/skills/delegation-orchestrator/scripts/quota_series.mjs
process.exitCode = await main(process.argv.slice(2));
//# sourceMappingURL=quota_series.mjs.map
