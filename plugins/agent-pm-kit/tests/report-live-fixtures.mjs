// SPDX-License-Identifier: MIT
// Synthetic data files for the report page: live.js per state of the page, and one history with conversations. All names are invented.
// CLI: node report-live-fixtures.mjs <dir> [state] [lang] [conversations]: writes <dir>/data for the present time, with that many conversations besides the named ones.
// Default: mutating
import path from "node:path";
import fs from "node:fs";
import { pathToFileURL } from "node:url";
import { writeFileAtomic } from "../lib/lockfile.ts";

const H = 3600,
  LENGTH = { five: 5 * H, week: 168 * H };

/** One quota window that began `gone` hours ago and climbed evenly to `used`; earlier = used % the window before it ended with. */
function quota(now, kind, { used, gone, rate = used / gone, hours = Math.min(gone, kind === "five" ? 1 : 24), earlier, read = now - 60 }) {
  const length = LENGTH[kind],
    start = now - gone * H;
  const climb = (from, to, top) => Array.from({ length: 13 }, (_, i) => [Math.round(from + ((to - from) * i) / 12), Math.round((top * i) / 12)]);
  const runs = earlier === undefined ? [] : [{ reset: start, readings: climb(start - length, start - 600, earlier) }];
  return { used, reset: start + length, length, rate: rate === null ? null : { per_h: rate, hours }, runs: [...runs, { reset: start + length, readings: climb(start, read, used) }] };
}
const idle = (kind) => ({ used: 0, reset: null, length: LENGTH[kind], rate: null, runs: [] });

function account(now, id, name, plan, platform, five, week, spend = {}) {
  const { usd = 0, share = null, read = now - 20, stopped = false, unpriced = 0 } = spend,
    day = new Date(now * 1000).setHours(0, 0, 0, 0) / 1000,
    count = Math.floor((now - day) / H) + 1;
  const models = usd
    ? [
        { model: "model-large", usd: usd * 0.75, mtok: usd * 0.9 },
        { model: "model-small", usd: usd * 0.25, mtok: usd * 0.6 },
      ]
    : [];
  if (unpriced) models.push({ model: "model-free", usd: null, mtok: unpriced });
  return { id, name, plan, platform, stopped, read, stale_after: platform === "claude" ? 300 : 420, five, week, today: { share_week: share, models, hours: usd ? Array.from({ length: count }, (_, i) => [day + i * H, (usd / count) * (1 + 0.6 * Math.sin(i * 1.7))]) : [] } };
}

const live = (now, accounts, lang = "en", more = {}) => ({ schema: 1, kind: "live", gen: Math.floor(now), lang, history_gen: null, conv_months: [], day_start: new Date(now * 1000).setHours(0, 0, 0, 0) / 1000, accounts, ...more });

function every(now) {
  const q = (kind, v) => quota(now, kind, v),
    old = now - 1020;
  return [
    account(now, "a-ok", "main", "Claude Max 5x", "claude", q("five", { used: 27, gone: 4.1, rate: 7, earlier: 18 }), q("week", { used: 19, gone: 34, rate: 0.53, earlier: 97 }), { usd: 296.61, share: 11 }),
    account(now, "a-out", "second", "Claude Pro", "claude", q("five", { used: 46, gone: 4.5, rate: 4 }), q("week", { used: 33, gone: 66, rate: 0.9, earlier: 92 }), { usd: 119.13, share: 21 }),
    account(now, "a-old", "Codex", "ChatGPT Plus", "codex", q("five", { used: 15, gone: 1.8, read: old }), q("week", { used: 2, gone: 2, earlier: 84, read: old }), { usd: 3.92, read: old, unpriced: 4.2 }),
    account(now, "a-left", "Group one", "Antigravity", "antigravity", q("five", { used: 19, gone: 4.2, rate: 0 }), q("week", { used: 25, gone: 147, rate: 0.86, earlier: 83 }), { usd: 5.99, share: 7, read: now - 130 }),
    account(now, "a-idle", "Group two", "Antigravity", "antigravity", idle("five"), idle("week"), { read: now - 130 }),
    account(now, "a-stopped", "retired", "Claude Max 5x", "claude", q("five", { used: 40, gone: 230 }), q("week", { used: 56, gone: 340 }), { read: now - 225 * H, stopped: true }),
  ];
}
function rare(now) {
  const q = (kind, v) => quota(now, kind, v);
  return [
    account(now, "b-maybe", "first estimate", "ChatGPT Plus", "codex", q("five", { used: 5, gone: 1, rate: 5 }), q("week", { used: 2, gone: 1.6, rate: 1.2 }), { usd: 2, share: 1 }),
    account(now, "b-full", "used up", null, "claude", q("five", { used: 100, gone: 3 }), q("week", { used: 60, gone: 100, rate: 0.5 }), { usd: 1234.5, share: 40 }),
    account(now, "b-new", "just reset", "Claude Pro", "claude", q("five", { used: 1, gone: 0.1, rate: null }), q("week", { used: 1, gone: 0.1, rate: null }), {}),
    account(now, "b-unread", "never read", "Claude Pro", "claude", { ...idle("five"), used: null }, { ...idle("week"), used: null }, { read: null }),
    account(now, "b-over", "reset since", "Claude Pro", "claude", q("five", { used: 30, gone: 6 }), q("week", { used: 30, gone: 169 }), { read: now - 2 * H }),
  ];
}
/** The main fixture one minute on: used, spend and the reading time of the first account moved. */
function changed(now) {
  const accounts = every(now),
    a = accounts[0];
  a.five.used = 31;
  a.week.used = 20;
  a.today.models[0].usd += 7;
  return accounts;
}

export const STATES = {
  every: (now, lang) => live(now, every(now), lang),
  changed: (now, lang) => live(now, changed(now), lang),
  rare: (now, lang) => live(now, rare(now), lang),
  late: (now, lang) => live(now - 600, every(now - 600), lang),
  empty: (now, lang) => live(now, [], lang),
  schema: (now, lang) => live(now, every(now), lang, { schema: 2 }),
};
export const script = (payload) => `window.__quotaData(${JSON.stringify(payload.kind)}, ${JSON.stringify(payload).replaceAll("</", "<\\/")});\n`;
export function writeData(dir, name, payload) {
  const file = path.join(dir, "data", `${name}.js`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  writeFileAtomic(file, script(payload));
}

// ---- history.js and the conversation files

const two = (n) => String(n).padStart(2, "0");
/** Local day `ago` days before now. */
export const dayAgo = (now, ago) => {
  const d = new Date(now * 1000),
    at = new Date(d.getFullYear(), d.getMonth(), d.getDate() - ago);
  return `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`;
};
// a day's part of the mean spend, by days ago: any 7 days in a row add up to 7, so a range can be added up by hand
const WEEKDAY = [1, 1.5, 0.5, 1.2, 0.8, 1.6, 0.4];
const PEAKS = [71, 88, 64, 100, 72, 93, 81, 55, 99, 76, 90, 100, 68, 84];

/** 100 days before today. Mean $ a day: a-ok 240, a-out 100, a-gone 1 (40 to 60 days ago only); a-old uses 1 MTok a day without a price. */
export function history(now, more = {}) {
  const start = new Date(now * 1000).setHours(0, 0, 0, 0) / 1000,
    gen = Math.floor(Math.max(start, now - 1800));
  const days = (from, to, models) => Array.from({ length: to - from + 1 }, (_, i) => to - i).map((ago) => ({ day: dayAgo(now, ago), models: models.map(([model, usd, mtok]) => ({ model, usd: usd === null ? null : usd * WEEKDAY[ago % 7], mtok: mtok * WEEKDAY[ago % 7] })) }));
  const spend = {
    "a-ok": days(1, 100, [
      ["model-large", 200, 240],
      ["model-small", 40, 100],
    ]),
    "a-out": days(1, 100, [["model-large", 100, 120]]),
    "a-old": days(1, 100, [["model-free", null, 1]]),
  };
  const accounts = every(now).map(({ id, name, plan, platform, week }) => {
    const runs = week.runs.map((r) => ({ ...r, readings: r.readings.filter(([t]) => t <= gen) })).filter((r) => r.readings.length),
      first = runs[0]?.readings[0][0];
    // earlier windows, one after the other; the fourth of a-out was refilled 20 h early
    const older = spend[id] ? PEAKS.map((peak, k) => ({ reset: first - k * LENGTH.week + (id === "a-out" && k === 3 ? 20 * H : 0), readings: quota(first - k * LENGTH.week, "week", { used: peak, gone: 168 }).runs[0].readings })).reverse() : [];
    return { id, name, plan, platform, five: [], week: [...older, ...runs], fable: null, days: spend[id] ?? [] };
  });
  accounts.push({ id: "a-gone", name: "removed", plan: null, platform: "claude", five: [], week: [], fable: null, days: days(40, 60, [["model-small", 1, 2]]) });
  const stage = (name, count, median_tokens, median_usd, token_share) => ({ stage: name, count, median_tokens, median_usd, token_share });
  const dispatches = {
    count: 42,
    stages: [stage("lookup", 40, 310_000, 0.42, null), stage("brief", 42, 1_900, null, 0.1), stage("I", 42, 820_000, 0.9, 12), stage("E", 38, 5_400_000, 4.1, 58), stage("T", 30, 1_700_000, 1.2, 17), stage("G", 25, 900_000, 0.7, 8), stage("W", 41, 400_000, 0.35, 5), stage("total", 42, 9_600_000, 7.8, 100)],
  };
  return { schema: 1, kind: "history", gen, since: dayAgo(now, 100), accounts, plans: [], dispatches, prices: [], machines: [], ...more };
}

export const MARKUP = '<img src=x onerror="window.__ran=1"><b>bold</b></script>';
const VERBS = ["Fix", "Review", "Plan", "Measure", "Rename", "Document"],
  THINGS = ["the import step", "a slow query", "the settings page", "release notes", "the retry logic", "a flaky test", "the upload form"];
/** Files by name under data/. The month files hold the last 7 days too, as the contract allows. bulk = that many more, all of today, $0.01 each. */
export function conversations(now, bulk = 0) {
  const gen = Math.floor(now),
    d = (ago, account, model, usd, mtok, share = null) => ({ day: dayAgo(now, ago), account, model, usd, mtok, share_five: share === null ? null : share * 6, share_week: share });
  const rows = [
    { id: "c-1", platform: "claude", kind: "main", project: "alpha", title: MARKUP, days: [d(0, "a-ok", "model-large", 10, 12, 0.5), d(6, "a-ok", "model-large", 5, 6, 0.25), d(7, "a-ok", "model-large", 3, 4, 0.04)] },
    { id: "c-2", platform: "claude", kind: "subagent", project: "beta", title: "Second conversation", days: [d(1, "a-out", "model-large", 4, 5, 0.7), d(1, "a-ok", "model-small", 3, 7, 0.1)] },
    { id: "c-3", platform: "codex", kind: null, project: null, title: "No price, no project", days: [d(2, "a-old", "model-free", null, 3)] },
    { id: "c-4", platform: "claude", kind: "delegated", project: "alpha", title: "Forty days ago", days: [d(40, "a-ok", "model-large", 20, 25, 1)] },
    ...Array.from({ length: bulk }, (_, i) => ({ id: `b-${i}`, platform: "claude", kind: "main", project: `project-${i % 12}`, title: `${VERBS[i % 6]} ${THINGS[i % 7]} ${String(i + 1).padStart(4, "0")}`, days: [d(0, "a-ok", "model-small", 0.01, 0.1, 0.01)] })),
  ];
  const cut = (of) => rows.map((r) => ({ ...r, days: r.days.filter((x) => of(x.day)) })).filter((r) => r.days.length),
    from = dayAgo(now, 6);
  const months = [...new Set(rows.flatMap((r) => r.days.map((x) => x.day.slice(0, 7))))].sort().reverse();
  return { "conv-recent": { schema: 1, kind: "conv-recent", gen, from, rows: cut((day) => day >= from) }, ...Object.fromEntries(months.map((month) => [`conv/${month}`, { schema: 1, kind: "conv", gen, month, rows: cut((day) => day.startsWith(month)) }])) };
}
/** Writes them all. -> the fields live.js announces them with. */
export function writePast(dir, now, bulk = 0) {
  const files = conversations(now, bulk),
    past = history(now);
  for (const [name, payload] of Object.entries({ history: past, ...files })) writeData(dir, name, payload);
  return { history_gen: past.gen, conv_months: Object.values(files).flatMap((f) => f.month ?? []) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [dir, state = "every", lang = "en", bulk = "60"] = process.argv.slice(2);
  if (!dir || !STATES[state]) throw new Error(`usage: report-live-fixtures.mjs <dir> [${Object.keys(STATES).join("|")}] [en|zh-TW] [conversations]`);
  const now = Date.now() / 1000;
  writeData(dir, "live", { ...STATES[state](now, lang), ...writePast(dir, now, Number(bulk)) });
}
