import {
  isoSeconds
} from "./chunk-ZR7IVQEX.mjs";
import {
  cmdArgv,
  findExecutable
} from "./chunk-E4ME4FE5.mjs";
import {
  DEFAULT_PLATFORM,
  appendRows,
  isObj,
  logRows,
  parseJson,
  policies,
  rowPlatform
} from "./chunk-SJGHPX3U.mjs";
import {
  policyOf,
  readJson
} from "./chunk-NNQ42KBT.mjs";
import {
  candidates,
  current
} from "./chunk-E43IWXP2.mjs";
import {
  locked,
  writeFileAtomic
} from "./chunk-ENPIDIIG.mjs";
import {
  runToFiles
} from "./chunk-GZP7XJ4N.mjs";
import {
  stateRoot,
  usageLog
} from "./chunk-2PWBDHSI.mjs";

// plugins/agent-pm-kit/lib/quota/sample-claude.ts
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
var REQUEST = `${JSON.stringify({ type: "control_request", request_id: "usage-refresh", request: { subtype: "get_usage", skip_behaviors: true } })}
`;
var CLI_ARGS = ["-p", "--setting-sources", "project", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--no-session-persistence"];
var BACKOFF_S = 900;
var BANK_URL = "https://api.anthropic.com/api/oauth/usage?cedar_ember=1&skip_spend=1";
var BANK_TIMEOUT_S = 10;
var BANK_EVERY_S = 3600;
var BANK_KEYS = ["banked", "banked_at", "bank_tried_at"];
var BANK_KINDS = /* @__PURE__ */ new Set(["weekly", "full"]);
var LOG_MARGIN_S = 3600;
var HELP = `usage: usage_refresh [--max-age S] [--timeout S] [--force] [--log-every S] [--all-accounts] [--log FILE]

Prints an account's current 5h / 7d quota use as JSON and logs it.

Fresh = <config dir>/usage-now.json with both windows read within --max-age s (the statusLine writes it too, each window with its own written_at). Else, or with --force: polls the CLI's get_usage control request
(\`claude -p\` stream-json: account-level, no model call, the CLI owns token refresh) and rewrites usage-now.json with source get_usage. A failed poll leaves usage-now.json as is and exits 1.
After a successful poll, at most once an hour per dir (success or failure): one bank read, GET /api/oauth/usage?cedar_ember=1 with the dir's OAuth bearer from .credentials.json (never refreshed, written or printed).
banked = sorted expiry times (epoch s) of the usable resets that refill the weekly window, one per reset; banked_at = its read time; bank_tried_at = last attempt. The last good ones carry over; absent = never read, [] = read, none. A failed bank read never fails the reading.
Every reading is appended to the usage log, at most one row per --log-every s and account, or when the 7 d reset moved. Row: t, used7, reset, used5, reset5, acct; with model-scoped limits also scoped {model: use of its own cap} and scoped_w; banked + banked_at when held.
A reading of a dir without an account key is printed but not logged: readers take a row without acct as another account's.
Exit 1 if an account's poll failed in this run; a dir with neither an OAuth record nor an earlier success is no known account: its error is listed, the exit code stays 0.

Options:
  --max-age S     seconds a cached reading stays fresh (default 300)
  --timeout S     seconds one poll may take (default 40)
  --force         poll even when the cache is fresh
  --log-every S   minimum seconds between an account's log rows (default 600)
  --all-accounts  every config dir lib/account.mjs finds, polled in parallel -> one object {acct: {cfg, policy, t3_provider, five_hour, ...}}; a failed dir carries "error" and is not polled again for ${BACKOFF_S} s
  --log FILE      usage log to append to (default <state>/usage-log.jsonl)
Reads: <config dir>/{usage-now,.credentials}.json, <state>/{accounts,tools}.json, the usage log, <state>/cache/usage-refresh/polls.json
Writes: <config dir>/usage-now.json, the usage log, polls.json
Network: the CLI's get_usage; api.anthropic.com/api/oauth/usage (read only, the bank read)
Default: mutating
`;
var nowS = () => Math.floor(Date.now() / 1e3);
var reason = (e) => e?.message ?? String(e);
function epochOf(iso) {
  const t = typeof iso === "string" ? isoSeconds(iso) : NaN;
  if (Number.isNaN(t)) throw new Error("a time that is not ISO");
  return Math.trunc(t);
}
var window = (w) => isObj(w) && Object.keys(w).length ? { used_percentage: w.utilization ?? null, resets_at: w.resets_at ? epochOf(w.resets_at) : null } : null;
function reading(reply, now) {
  const res = reply?.response?.response;
  const rl = res?.rate_limits;
  if (!isObj(rl) || !("five_hour" in rl || "seven_day" in rl)) {
    if (res?.rate_limits_available === false) {
      if (res.subscription_type === null) throw new Error("Claude CLI is not signed in: run claude in this config dir, then /login");
      throw new Error("Claude CLI reports no rate limits for this account");
    }
    throw new Error("unexpected reply: no rate_limits windows");
  }
  const list = (v) => Array.isArray(v) ? v.filter(isObj) : [];
  try {
    return {
      five_hour: window(rl.five_hour),
      seven_day: window(rl.seven_day),
      scoped: Object.fromEntries(list(rl.model_scoped).map((m) => [m.display_name, m.utilization ?? null])),
      scoped_weekly: list(rl.weekly_scoped_shares).map((s) => ({ index: s.limit_index ?? null, used_pct_of_weekly: s.used_percent_of_weekly ?? null, allowance_pct_of_weekly: s.allowance_percent_of_weekly ?? null })),
      written_at: now,
      session_id: null,
      source: "get_usage"
    };
  } catch (e) {
    throw new Error(`unexpected reply: ${reason(e)}`);
  }
}
async function runCli(args, opts) {
  const { exe, shim } = findExecutable("claude", { toolsJson: true }), file = exe ?? shim, argv = file && cmdArgv(file, args);
  if (!argv) throw new Error("claude not found on PATH");
  const r = await runToFiles(argv, { ...opts, windowsVerbatimArguments: argv[0] !== file });
  if (r.error) throw new Error(r.error);
  return r;
}
async function poll(cand, timeout) {
  const { CLAUDE_CONFIG_DIR: _own, ...env } = process.env;
  if (!cand.isDefault) env.CLAUDE_CONFIG_DIR = cand.dir;
  const r = await runCli(CLI_ARGS, { timeoutMs: timeout * 1e3, input: REQUEST, env, cwd: os.tmpdir() }).catch((e) => {
    throw new Error(`poll failed: ${reason(e)}`);
  });
  const line = r.stdout.split("\n").find((l) => l.includes('"control_response"'));
  if (line === void 0) throw new Error("poll failed: get_usage gave no response");
  try {
    return reading(parseJson(line), nowS());
  } catch (e) {
    throw new Error(`poll failed: ${reason(e)}`);
  }
}
function grantKind(g) {
  if (g.gives_back_weekly) return "fable";
  if (["session", "weekly", "full"].includes(g.type)) return g.type;
  const clears = g.clears ?? [], session = clears.includes("five_hour"), other = clears.some((c) => c !== "five_hour");
  return session && !other ? "session" : other && !session ? "weekly" : "full";
}
function bankedClaude(body, now) {
  const ce = body?.cedar_ember;
  if (ce === null) return [];
  if (!isObj(ce) || !("eligible" in ce)) throw new Error("unexpected bank reply");
  if (!ce.eligible) return [];
  const out = [];
  for (const g of Array.isArray(ce.grants) ? ce.grants : []) {
    if (!isObj(g) || g.paused || !BANK_KINDS.has(grantKind(g)) || !g.ends_at) continue;
    const end = epochOf(g.ends_at), left = Number(g.resets_left);
    if (!Number.isInteger(left)) throw new Error("unexpected bank reply");
    if (end > now) for (let i = 0; i < left; i++) out.push(end);
  }
  return out.sort((a, b) => a - b);
}
var version;
var cliVersion = () => version ??= (async () => {
  const r = await runCli(["--version"], { timeoutMs: BANK_TIMEOUT_S * 1e3 }), v = r.status === 0 ? r.stdout.trim().split(/\s+/)[0] : "";
  if (!v) throw new Error("claude --version gave no number");
  return v;
})();
async function bank(cand, now, url = BANK_URL) {
  const stored = readJson(path.join(cand.dir, ".credentials.json")).claudeAiOauth?.accessToken, token = typeof stored === "string" ? stored.trim() : "";
  if (!token) throw new Error("no OAuth token in .credentials.json");
  let body;
  try {
    const agent = `claude-cli/${await cliVersion()} (external, cli)`;
    const r = await fetch(url, { headers: { Authorization: `Bearer ${token}`, "anthropic-beta": "oauth-2025-04-20", "User-Agent": agent }, redirect: "error", signal: AbortSignal.timeout(BANK_TIMEOUT_S * 1e3) });
    if (!r.ok) {
      await r.body?.cancel();
      body = r.status;
    } else body = await r.json();
  } catch (e) {
    throw new Error(`bank read failed (${e?.name ?? "error"})`);
  }
  if (typeof body === "number") throw new Error(`bank read: http ${body}`);
  return bankedClaude(body, now);
}
function lastRow(log, acct, since) {
  for (const r of logRows(log)) {
    if (r.t < since - LOG_MARGIN_S) break;
    if (rowPlatform(r) === DEFAULT_PLATFORM && r.acct === acct) return r;
  }
  return null;
}
function logRow(rd, acct, log, every, now) {
  const w = rd.seven_day, f = rd.five_hour;
  if (!acct || !w?.resets_at) return;
  fs.mkdirSync(path.dirname(path.resolve(log)), { recursive: true });
  locked(`${log}.lock`, () => {
    const last = lastRow(log, acct, now - every);
    if (last && now - last.t < every && last.reset === w.resets_at) return;
    const row = { t: now, used7: w.used_percentage ?? null, reset: w.resets_at, used5: f?.used_percentage ?? null, reset5: f?.resets_at ?? null, acct };
    if (rd.scoped && Object.keys(rd.scoped).length) {
      row.scoped = rd.scoped;
      row.scoped_w = (rd.scoped_weekly ?? []).map((s) => s.used_pct_of_weekly);
    }
    if (rd.banked) {
      row.banked = rd.banked;
      row.banked_at = rd.banked_at;
    }
    appendRows(log, [row]);
  });
}
function fresh(cached, key, maxAge, now) {
  const w = cached?.[key];
  return isObj(w) && (w.resets_at || 0) > now && now - (w.written_at || cached.written_at || 0) < maxAge;
}
async function refresh(cand, o) {
  const file = path.join(cand.dir, "usage-now.json"), now = nowS();
  let rd = readJson(file);
  const polled = o.force || !(fresh(rd, "five_hour", o.maxAge, now) && fresh(rd, "seven_day", o.maxAge, now));
  if (polled) {
    const prev = rd;
    rd = Object.assign(await poll(cand, o.timeout), Object.fromEntries(BANK_KEYS.filter((k) => k in prev).map((k) => [k, prev[k]])));
    if (now - (rd.bank_tried_at ?? 0) >= BANK_EVERY_S) {
      rd.bank_tried_at = now;
      try {
        rd.banked = await bank(cand, now, o.bankUrl);
        rd.banked_at = now;
      } catch {
      }
    }
    locked(`${file}.lock`, () => writeFileAtomic(file, `${JSON.stringify(rd, null, 2)}
`));
  }
  logRow(rd, cand.acct, o.log, o.logEvery, now);
  return { rd, polled };
}
var POLL_ERROR_CHARS = 200;
async function refreshAll(o) {
  const file = path.join(stateRoot(), "cache", "usage-refresh", "polls.json"), polls = readJson(file), now = nowS(), cands = candidates(), out = {};
  const failedAt = (dir) => polls[dir]?.fail ?? 0;
  const results = await Promise.all(cands.map(async (c) => now - failedAt(c.dir) < BACKOFF_S ? null : refresh(c, o).catch((e) => ({ error: reason(e) }))));
  const pol = policies();
  let rc = 0;
  for (const [i, c] of cands.entries()) {
    const st = polls[c.dir] ??= {}, r = results[i], key = c.acct && !(c.acct in out) ? c.acct : c.cfg;
    if (r === null) out[key] = { cfg: c.cfg, error: "poll failed", retry_at: Math.trunc(st.fail + BACKOFF_S) };
    else if ("error" in r) {
      if (c.acct || st.ok) rc = 1;
      st.fail = now;
      st.error = r.error.slice(0, POLL_ERROR_CHARS);
      st.error_at = now;
      out[key] = { cfg: c.cfg, error: r.error };
    } else {
      if (r.polled) Object.assign(st, { ok: now, fail: 0 });
      const e = c.acct ? pol[c.acct] : void 0;
      out[key] = { cfg: c.cfg, policy: policyOf(e, now).policy, t3_provider: e?.t3_provider ?? null, ...r.rd };
    }
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  writeFileAtomic(file, `${JSON.stringify(Object.fromEntries(cands.map((c) => [c.dir, polls[c.dir]])), null, 2)}
`);
  return { out, rc };
}
var text = { type: "string" };
var flag = { type: "boolean" };
async function run(argv) {
  let o, all;
  try {
    const v = parseArgs({ args: [...argv], options: { "max-age": text, timeout: text, force: flag, "log-every": text, "all-accounts": flag, log: text, help: { ...flag, short: "h" } } }).values;
    if (v.help) {
      process.stdout.write(HELP);
      return 0;
    }
    const seconds = (name, preset) => {
      const n = v[name] === void 0 ? preset : Number(v[name]);
      if (!(n >= 0)) throw new Error(`--${name} ${v[name]}: want seconds`);
      return n;
    };
    o = { force: v.force ?? false, maxAge: seconds("max-age", 300), timeout: seconds("timeout", 40), logEvery: seconds("log-every", 600), log: v.log ?? usageLog() };
    all = v["all-accounts"] ?? false;
  } catch (e) {
    process.stderr.write(`usage-refresh: ${reason(e)}
`);
    return 2;
  }
  try {
    const { out, rc } = all ? await refreshAll(o) : { out: (await refresh(current(), o)).rd, rc: 0 };
    process.stdout.write(`${JSON.stringify(out)}
`);
    return rc;
  } catch (e) {
    process.stderr.write(`usage-refresh: ${reason(e)}
`);
    return 1;
  }
}

export {
  run
};
//# sourceMappingURL=chunk-VZFWH6AS.mjs.map
