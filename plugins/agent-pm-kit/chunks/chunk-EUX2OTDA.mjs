import {
  AGY_TIMEOUT_S,
  AgyError,
  runAgy
} from "./chunk-6YIDJLMR.mjs";
import {
  WINDOW_QUOTAS,
  appendLocked,
  epoch,
  isObj,
  parseJson
} from "./chunk-SYH6ITXW.mjs";
import {
  usageLog
} from "./chunk-2PWBDHSI.mjs";

// plugins/agent-pm-kit/lib/quota/sample-antigravity.ts
import { parseArgs } from "node:util";
var AGY_ARGS = ["-p", "/usage", "--output-format", "json", "--print-timeout", "30s"];
var SampleError = class extends Error {
};
function resetEpoch(s) {
  if (!s) return null;
  const t = epoch(s);
  if (t === null) throw new SampleError(`unexpected /usage shape: reset_time ${JSON.stringify(s)}`);
  return t <= 0 ? null : Math.trunc(t);
}
function usageRows(doc, t) {
  if (doc.status !== "SUCCESS") throw new SampleError(`agy status ${JSON.stringify(doc.status)}`);
  const list = (v, what) => {
    if (!Array.isArray(v)) throw new SampleError(`unexpected /usage shape: no ${what}`);
    return v;
  };
  const rows = list(doc.command?.data?.groups, "groups").flatMap(
    (g) => list(g?.buckets, "buckets").map((b) => {
      const left = b?.remaining_fraction;
      if (typeof left !== "number" || left < 0 || left > 1) throw new SampleError(`remaining_fraction ${JSON.stringify(left)} outside 0..1`);
      if (typeof b.window !== "string" || !Object.hasOwn(WINDOW_QUOTAS, b.window)) throw new SampleError(`window ${JSON.stringify(b.window)} not in ${Object.keys(WINDOW_QUOTAS).join(", ")}`);
      if (typeof g.name !== "string" || !g.name) throw new SampleError("group without a name");
      return { t: Math.trunc(t), platform: "antigravity", group: g.name, window: b.window, used_pct: Number(((1 - left) * 100).toFixed(4)), reset_t: resetEpoch(b.reset_time) };
    })
  );
  if (!rows.length || new Set(rows.map((r) => JSON.stringify([r.group, r.window]))).size !== rows.length) throw new SampleError(`${rows.length} bucket(s): need at least one, with unique (group, window)`);
  return rows;
}
async function sample(boundS) {
  const doc = parseJson(await runAgy((log) => [...AGY_ARGS, "--log-file", log], "agy-cli.log", boundS));
  if (!isObj(doc)) throw new SampleError(doc === void 0 ? "agy stdout is not JSON" : "agy stdout is not a JSON object");
  return usageRows(doc, Date.now() / 1e3);
}
var HELP = `usage: quota_antigravity_sample [--write] [--log PATH]

Appends Antigravity quota readings to the usage log, one row per bucket.
Runs the official agy CLI once: \`agy -p /usage --output-format json\`, a slash command without a model turn. Anything but exit 0, status SUCCESS and the known bucket shape writes nothing, prints one stderr line and exits 1.
Row: t, platform, group, window ("5h" | "weekly"), used_pct, reset_t (epoch s; null = not set).
Options:
  --write      append the rows; without it they are printed only
  --log PATH   usage log to append to (default: <state>/usage-log.jsonl)
Reads: agy (tools.json "agy", PATH, the installer's directory)
Writes: with --write, the usage log; always agy's own log <state>/cache/antigravity/agy-cli.log
Default: dry-run
`;
var OPTIONS = { write: { type: "boolean" }, log: { type: "string" }, help: { type: "boolean", short: "h" } };
async function run(argv, { boundS = AGY_TIMEOUT_S } = {}) {
  const say = (line) => {
    process.stdout.write(`${line}
`);
  }, complain = (line) => {
    process.stderr.write(`${line}
`);
  };
  let v;
  try {
    v = parseArgs({ args: argv, options: OPTIONS }).values;
  } catch (e) {
    complain(`quota_antigravity_sample: ${e.message}`);
    return 2;
  }
  if (v.help) {
    process.stdout.write(HELP);
    return 0;
  }
  const log = v.log ?? usageLog();
  let rows;
  try {
    rows = await sample(boundS);
  } catch (e) {
    if (!(e instanceof SampleError || e instanceof AgyError)) throw e;
    complain(`error: ${e.message}`);
    return 1;
  }
  for (const row of rows) say(JSON.stringify(row));
  if (!v.write) {
    say("dry-run: nothing written (add --write)");
    return 0;
  }
  try {
    appendLocked(log, rows);
  } catch (e) {
    complain(`error: rows not written: ${e.message}`);
    return 1;
  }
  say(`appended ${rows.length} row(s) to ${log}`);
  return 0;
}

export {
  run
};
//# sourceMappingURL=chunk-EUX2OTDA.mjs.map
