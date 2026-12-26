// SPDX-License-Identifier: MIT
// Synthetic data/live.js for the report page, one file per state of the page. All names are invented.
// CLI: node report-live-fixtures.mjs <dir> [state] [lang]: writes <dir>/data/live.js for the present time.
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

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [dir, state = "every", lang = "en"] = process.argv.slice(2);
  if (!dir || !STATES[state]) throw new Error(`usage: report-live-fixtures.mjs <dir> [${Object.keys(STATES).join("|")}] [en|zh-TW]`);
  writeData(dir, "live", STATES[state](Date.now() / 1000, lang));
}
