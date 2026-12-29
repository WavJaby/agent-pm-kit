import {
  live
} from "./chunk-K3GZTREI.mjs";
import {
  candidates
} from "./chunk-KTE6LR7M.mjs";
import {
  LOCK_WAIT_MS,
  locked,
  writeFileAtomic
} from "./chunk-ENPIDIIG.mjs";
import {
  CODEX_ACCT,
  QUOTA_GROUPS,
  T3_DELEGATED_PREFIX,
  configDir3 as configDir,
  isBrief,
  linesBackward,
  quotaGroup,
  stripSenderHeader,
  unwrapT3
} from "./chunk-ODCB5EOM.mjs";
import {
  KIND_LINE,
  SENDER_LINE,
  TASK_LINE
} from "./chunk-NZAMWIVQ.mjs";
import {
  accountsFile,
  home,
  stateRoot,
  t3AntigravityInstances,
  usageLog
} from "./chunk-2PWBDHSI.mjs";

// plugins/agent-pm-kit/lib/quota/parse.ts
import { createHash } from "node:crypto";
import fs from "node:fs";
var PRICE = { fable: [8, 40, 0.2], opus: [4, 20, 0.2], sonnet: [2, 10, 0.1], haiku: [0.1, 0.5, 0.01] };
var VERSION_PRICE = { "opus-5": [5, 25, 0.5], "opus-4-8": [5, 25, 0.5], "fable-5": [10, 50, 1], "fable-5-1": [10, 50, 0.25], "sonnet-5": [2, 10, 0.2] };
var PRICE_TIER = { haiku: [1e5, 5] };
var CACHE_WRITE_5M_MULT = 1.25;
var CACHE_WRITE_1H_MULT = 2;
var TOKEN_TYPES = ["input", "output", "cache_read", "cache_write_5m", "cache_write_1h"];
var FAMILIES = Object.keys(PRICE);
var family = (model) => {
  const m = String(model ?? "").toLowerCase();
  return FAMILIES.find((f) => m.includes(f)) ?? null;
};
var OFFERED_VENDORS = ["claude", "gpt", "gemini"];
var offeredFamily = (model) => family(model) ?? ((model ?? "").toLowerCase().split(/[-.]/).filter((t) => t && !/^\d+$/.test(t) && !OFFERED_VENDORS.includes(t)).join("-") || null);
var dollars = (standard, listed = standard) => ({ usd: listed, quotaUsd: standard });
var pctOf = (quotaUsd, weight) => quotaUsd * weight;
var addQuota = (a, b) => (a ?? 0) + b;
var VERSION = /(?:fable|opus|sonnet|haiku)-\d+(?:[-.]\d{1,2})?(?!\d)/;
function ratesOf(model) {
  const id = String(model ?? "").toLowerCase(), version = VERSION.exec(id)?.[0].replace(".", "-") ?? "";
  return VERSION_PRICE[version] ?? PRICE[family(id) ?? ""] ?? null;
}
function cost(model, [input, output, read2, w5m, w1h]) {
  const rates = ratesOf(model);
  if (!rates) return null;
  const [i, o, cr] = rates, [limit, mult] = PRICE_TIER[family(model)] ?? [Infinity, 1], standard = input * i + output * o + read2 * cr + w5m * i * CACHE_WRITE_5M_MULT + w1h * i * CACHE_WRITE_1H_MULT;
  return dollars(standard / 1e6, (input + read2 + w5m + w1h > limit ? mult : 1) * standard / 1e6);
}
var isObj = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
function parseJson(line) {
  try {
    return JSON.parse(line);
  } catch {
    return void 0;
  }
}
function epoch(s) {
  if (typeof s !== "string") return null;
  const m = /^(.*?T\d\d:\d\d:\d\d)(?:\.(\d+))?(Z|[+-]\d\d:\d\d)$/.exec(s), ms = m ? Date.parse(m[1] + m[3]) : NaN;
  return Number.isNaN(ms) ? null : (ms * 1e3 + Number((m[2] ?? "").slice(0, 6).padEnd(6, "0"))) / 1e6;
}
var cut = (s, n) => s.length <= n ? s : [...s.slice(0, 2 * n)].slice(0, n).join("");
var CHUNK = 8 << 20;
var EDGE = 4096;
var sha = (fd, a, b) => {
  const buf = Buffer.alloc(b - a);
  return createHash("sha256").update(buf.subarray(0, fs.readSync(fd, buf, 0, buf.length, a))).digest("hex");
};
function update(file, old, size, mtime_ns, parser) {
  if (old && old.size === size && old.mtime_ns === mtime_ns) return old;
  const fd = fs.openSync(file, "r");
  try {
    const edges = (off2) => [sha(fd, 0, Math.min(EDGE, off2)), sha(fd, Math.max(0, off2 - EDGE), off2)];
    let off = 0, data = parser.empty();
    if (old && BigInt(mtime_ns) >= BigInt(old.mtime_ns) && size > old.off) {
      const [head2, tail2] = edges(old.off);
      if (head2 === old.head && tail2 === old.tail) ({ off, data } = old);
    }
    let carry = [];
    for (let pos = off; pos < size; ) {
      const buf = Buffer.allocUnsafe(Math.min(CHUNK, size - pos)), n = fs.readSync(fd, buf, 0, buf.length, pos);
      if (!n) break;
      pos += n;
      const got = buf.subarray(0, n), end = got.lastIndexOf(10) + 1;
      if (!end) {
        carry.push(got);
        continue;
      }
      const whole = Buffer.concat([...carry, got.subarray(0, end)]);
      const lines = whole.toString("utf8").split("\n");
      lines.pop();
      for (const l of lines) parser.line(l, data);
      off += whole.length;
      carry = [got.subarray(end)];
    }
    const [head, tail] = edges(off);
    return { size, mtime_ns, off, head, tail, data };
  } finally {
    fs.closeSync(fd);
  }
}

// plugins/agent-pm-kit/lib/quota/lib.ts
import fs5 from "node:fs";
import path5 from "node:path";

// plugins/agent-pm-kit/lib/files-under.ts
import fs2 from "node:fs";
import path from "node:path";
var names = (dir) => {
  try {
    return fs2.readdirSync(dir);
  } catch {
    return [];
  }
};
var isFile = (file) => {
  try {
    return fs2.statSync(file).isFile();
  } catch {
    return false;
  }
};
function filesUnder(root, keep) {
  return new Promise((resolve) => {
    const out = [];
    let open = 0;
    const done = () => {
      if (--open === 0) resolve(out.sort((a, b) => a.file < b.file ? -1 : 1));
    };
    const stat = (file) => {
      open++;
      fs2.stat(file, { bigint: true }, (err, s) => {
        if (!err) out.push({ file, size: Number(s.size), mtime: Number(s.mtimeNs) / 1e9, mtime_ns: String(s.mtimeNs) });
        done();
      });
    };
    const list = (dir) => {
      open++;
      fs2.readdir(dir, { withFileTypes: true }, (err, items) => {
        for (const e of err ? [] : items)
          if (e.isDirectory()) list(path.join(dir, e.name));
          else if (keep(e.name)) stat(path.join(dir, e.name));
        done();
      });
    };
    list(root);
  });
}

// plugins/agent-pm-kit/lib/platform/antigravity-usage.ts
import fs4 from "node:fs";
import path4 from "node:path";

// plugins/agent-pm-kit/lib/quota/store.ts
import { createHash as createHash2 } from "node:crypto";
import fs3 from "node:fs";
import path2 from "node:path";
var PARSER_VERSION = 7;
var NUMERIC_VERSION = 2;
var TRANSCRIPT_VERSION = 4;
var storeDir = () => path2.join(stateRoot(), "cache", "quota-report", "v3");
var sha256 = (s) => createHash2("sha256").update(s).digest("hex");
var entryFile = (source) => {
  const k = sha256(source);
  return path2.join(storeDir(), k.slice(0, 2), `${k.slice(0, 32)}.json`);
};
var memoFile = (key) => path2.join(storeDir(), "memo", `${key}.json`);
function read(file) {
  try {
    return parseJson(fs3.readFileSync(file, "utf8"));
  } catch {
    return void 0;
  }
}
var refused = false;
function write(file, value) {
  try {
    fs3.mkdirSync(path2.dirname(file), { recursive: true });
    writeFileAtomic(file, JSON.stringify(value));
  } catch (e) {
    if (!refused) process.stderr.write(`quota store not written (${file}): ${e.message}
`);
    refused = true;
  }
}
var READS = 64;
async function parsed({ file: source, size, mtime_ns }, parser) {
  const file = entryFile(source), tag = `${parser.name}-${PARSER_VERSION}`, stored = parseJson(await fs3.promises.readFile(file, "utf8").catch(() => ""));
  const old = stored?.path === source && stored.parser === tag && isObj(stored.data) ? stored : null;
  let now;
  try {
    now = update(source, old, size, mtime_ns, parser);
  } catch (e) {
    if (e.code) return null;
    throw e;
  }
  if (now !== old) write(file, { path: source, parser: tag, ...now });
  return now.data;
}
async function* parses(sources, parser) {
  for (let i = 0; i < sources.length; i += READS) {
    const batch = sources.slice(i, i + READS), got = await Promise.all(batch.map((s) => parsed(s, parser)));
    for (const [k, data] of got.entries()) if (data !== null) yield [batch[k].file, data];
  }
}
function exact(v) {
  let ok = true;
  const s = JSON.stringify(v, (_, x) => {
    if (typeof x === "number" && !Number.isFinite(x)) ok = false;
    return x;
  });
  return ok ? s : void 0;
}
var MEMO_KEEP_S = 30 * 86400;
function memo(name, version, fn) {
  return (...args) => {
    const text2 = exact(args);
    if (text2 === void 0) return fn(...args);
    const file = memoFile(sha256(`${name}|${version}|${text2}`)), hit = read(file);
    if (isObj(hit) && "result" in hit) {
      const now = Date.now() / 1e3;
      try {
        if (now - fs3.statSync(file).mtimeMs / 1e3 > MEMO_KEEP_S / 4) fs3.utimesSync(file, now, now);
      } catch {
      }
      return hit.result;
    }
    const result = fn(...args);
    if (exact(result) !== void 0) write(file, { result });
    return result;
  };
}
function memoOfFile(name, version, fn, sidecars = []) {
  const kept = memo(name, version, (file, _stamp, ...args) => fn(file, ...args));
  return (file, ...args) => {
    const s = fs3.statSync(file, { bigint: true, throwIfNoEntry: false });
    if (!s) return fn(file, ...args);
    const parts = [`${s.size}:${s.mtimeNs}`];
    for (const suf of sidecars) {
      const w = fs3.statSync(file + suf, { bigint: true, throwIfNoEntry: false });
      parts.push(w ? `${w.size}:${w.mtimeNs}` : "");
    }
    return kept(file, parts.join("|"), ...args);
  };
}
var SWEEP_EVERY_S = 86400;
var HEAD_BYTES = 8192;
function stampOf(file) {
  const fd = fs3.openSync(file, "r");
  try {
    const head = Buffer.alloc(HEAD_BYTES), text2 = head.toString("utf8", 0, fs3.readSync(fd, head, 0, HEAD_BYTES, 0)), m = /^\{"path":("(?:[^"\\]|\\.)*")/.exec(text2), t = /"mtime_ns":"(\d+)"/.exec(text2);
    if (!m || !t) return null;
    try {
      return { source: JSON.parse(m[1]), mtime_ns: t[1] };
    } catch {
      return null;
    }
  } finally {
    fs3.closeSync(fd);
  }
}
var names2 = (dir, wanted) => {
  try {
    return fs3.readdirSync(dir).filter((n) => wanted.test(n));
  } catch {
    return [];
  }
};
var keptDir = () => path2.join(storeDir(), "kept");
function* keptParses(since, accept) {
  const dir = keptDir();
  for (const name of names2(dir, /\.json$/)) {
    const file = path2.join(dir, name);
    let stamp2;
    try {
      stamp2 = stampOf(file);
    } catch {
      continue;
    }
    if (!stamp2 || Number(stamp2.mtime_ns) / 1e9 < since) continue;
    const e = read(file);
    if (isObj(e) && e.path === stamp2.source && accept(e.data)) yield [stamp2.source, e.data];
  }
}
function sweep(now = Date.now() / 1e3) {
  let removed = 0;
  const drop = (file) => {
    try {
      fs3.unlinkSync(file);
      removed++;
    } catch {
    }
  };
  const each = (dir, wanted, stale) => {
    for (const file of names2(dir, wanted).map((n) => path2.join(dir, n)))
      try {
        if (stale(file)) drop(file);
      } catch {
      }
  };
  const older = (s) => (file) => now - fs3.statSync(file).mtimeMs / 1e3 > s;
  const store = storeDir(), kept = keptDir();
  for (const part of names2(store, /^[0-9a-f]{2}$/))
    for (const file of names2(path2.join(store, part), /\.json$/).map((n) => path2.join(store, part, n)))
      try {
        const stamp2 = stampOf(file);
        if (!stamp2) drop(file);
        else if (!fs3.existsSync(stamp2.source)) {
          fs3.mkdirSync(kept, { recursive: true });
          fs3.renameSync(file, path2.join(kept, path2.basename(file)));
        }
      } catch {
      }
  each(path2.join(store, "memo"), /\.json$/, older(MEMO_KEEP_S));
  each(path2.dirname(store), /^cache\.bin(\.lock)?$/, older(SWEEP_EVERY_S));
  return removed;
}

// plugins/agent-pm-kit/lib/platform/codex-usage.ts
import path3 from "node:path";
var CODEX_LIMIT_ID = "codex";
var SHORT_WINDOW_MIN = 300;
var LONG_WINDOW_MIN = 10080;
var LONG_WINDOW_GT_MIN = 1440;
var CODEX_TIER_TOKENS = 272e3;
var CODEX_PRICE = {
  "gpt-6.1-sol": [
    [2, 10, 0.1],
    [4, 15, 0.2]
  ],
  "gpt-6.2-sol": [
    [2, 10, 0.1],
    [4, 15, 0.2]
  ],
  "gpt-6.2-astra": [
    [8, 40, 0.4],
    [16, 60, 0.8]
  ],
  "gpt-6.1-terra": [
    [1, 5, 0.05],
    [2, 7.5, 0.1]
  ],
  "gpt-6-luna": [
    [0.1, 0.5, 0.01],
    [0.2, 0.75, 0.02]
  ]
};
var CODEX_FREE = { "codex-auto-review": { since: new Date(2026, 9, 6).getTime() / 1e3, auth: "chatgpt" } };
var isFree = (model, t, auth) => {
  const f = CODEX_FREE[model ?? ""];
  return f !== void 0 && t >= f.since && auth === f.auth;
};
var CONTEXT_PREFIXES = ["# AGENTS.md instructions", "<"];
var FIRST_CHARS = 4e3;
var GUARDIAN = "guardian_review";
var rolloutParser = {
  name: "rollout",
  empty: () => ({ meta: { id: "", child: false, parent: null, thread_source: "", project: "", cwd: "", first: "", sender: "" }, started: false, models: {}, usage: [] }),
  line(line, into) {
    const { meta } = into, wantFirst = !meta.first && line.includes('"role":"user"');
    if (!(wantFirst || line.includes('"turn_context"') || line.includes('"token_usage_record"') || !into.started && line.includes('"session_meta"'))) return;
    const d = parseJson(line), pl = isObj(d?.payload) ? d.payload : {};
    if (d?.type === "session_meta") {
      if (into.started) return;
      into.started = true;
      const cwd = String(pl.cwd ?? "");
      Object.assign(meta, {
        id: pl.id ?? "",
        child: isObj(pl.source) && "subagent" in pl.source,
        parent: pl.parent_thread_id ?? null,
        thread_source: pl.thread_source ?? "",
        project: cwd.replace(/[\\/]+$/, "").split(/[\\/]/).at(-1),
        cwd
      });
    } else if (d?.type === "response_item" && pl.type === "message" && pl.role === "user") {
      if (meta.first) return;
      const said = (Array.isArray(pl.content) ? pl.content : []).find((x) => typeof x?.text === "string" && x.text && !CONTEXT_PREFIXES.some((p) => x.text.startsWith(p)))?.text ?? "";
      const m = SENDER_LINE.exec(said);
      meta.first = cut(m ? said.slice(m[0].length).trimStart() : said, FIRST_CHARS);
      meta.sender = m?.[1] ?? "";
    } else if (d?.type === "turn_context") {
      into.models[pl.turn_id] = pl.model ?? null;
    } else if (d?.type === "token_usage_record" && isObj(pl.usage)) {
      const t = epoch(d.timestamp), u = pl.usage, cached = u.cached_input_tokens ?? 0;
      if (t !== null) into.usage.push([pl.response_id ?? null, t, String(pl.turn_id), [(u.input_tokens ?? 0) - cached, u.output_tokens ?? 0, cached, 0, 0]]);
    }
  }
};
function codexCost(model, [input, output, cached]) {
  const rates = CODEX_PRICE[model ?? ""];
  if (!rates) return null;
  const at = ([i, o, c]) => (input * i + output * o + cached * c) / 1e6;
  return dollars(at(rates[0]), at(rates[input + cached > CODEX_TIER_TOKENS ? 1 : 0]));
}
var rolloutSpend = ({ usage, models }) => usage.map(([id, t, turn, tokens]) => {
  const model = models[turn] ?? null, $ = codexCost(model, tokens);
  return { id, t, model, tokens, usd: $?.usd ?? null, quotaUsd: $?.quotaUsd ?? null };
});
var ROLLOUT_DIRS = ["sessions", "archived_sessions"];
var rollouts = async (root) => (await Promise.all(ROLLOUT_DIRS.map((d) => filesUnder(path3.join(root, d), (name) => name.startsWith("rollout-") && name.endsWith(".jsonl"))))).flat().sort((a, b) => a.file < b.file ? -1 : 1);
function readingWindows(limits) {
  const out = {}, slots = [limits.primary, limits.secondary].filter(isObj);
  const short = slots.find((w) => w.window_minutes === SHORT_WINDOW_MIN);
  if (short) out["5h"] = [short.used_percent ?? null, short.resets_at ?? null];
  const long = slots.find((w) => w.window_minutes === LONG_WINDOW_MIN) ?? slots.find((w) => typeof w.window_minutes === "number" && Number.isFinite(w.window_minutes) && w.window_minutes > LONG_WINDOW_GT_MIN);
  if (long) {
    out["7d"] = [long.used_percent ?? null, long.resets_at ?? null];
    if (long.window_minutes !== LONG_WINDOW_MIN) out.win7 = Math.trunc(long.window_minutes * 60);
  }
  return out;
}
var tokenCount = (d) => d?.type === "event_msg" && isObj(d.payload) && d.payload.type === "token_count" ? d.payload : null;
function readingOf(d) {
  const limits = tokenCount(d)?.rate_limits, t = epoch(d?.timestamp);
  if (!isObj(limits) || limits.limit_id !== CODEX_LIMIT_ID || t === null) return null;
  const windows = readingWindows(limits);
  if (!windows["5h"] && !windows["7d"]) return null;
  const plan = typeof limits.plan_type === "string" && limits.plan_type && limits.plan_type !== "unknown" ? limits.plan_type : void 0;
  return plan ? { t, windows, plan } : { t, windows };
}
var MODEL_SCAN_BYTES = 16 << 20;
function contextOf(file) {
  let found = null, model = null;
  for (const { line, fromEnd } of linesBackward(file)) {
    if (found && (model !== null || fromEnd > MODEL_SCAN_BYTES)) break;
    if (!found && line.includes('"token_count"')) {
      const d = parseJson(line), info = tokenCount(d)?.info, tokens = info?.last_token_usage?.input_tokens, t = epoch(d?.timestamp);
      if (Number.isInteger(tokens) && t !== null) found = { t, tokens, window: info.model_context_window ?? null };
    }
    if (model === null && line.includes('"turn_context"')) {
      const d = parseJson(line);
      if (d?.type === "turn_context") model = d.payload?.model ?? null;
    }
  }
  return found && { ...found, model };
}

// plugins/agent-pm-kit/lib/platform/antigravity-usage.ts
var BUSY_MS = 5e3;
var FIRST_CHARS2 = 4e3;
var WAL_SIDECAR = ["-wal"];
var GEMINI4_CACHE_WRITE_FROM = Date.UTC(2027, 0, 12) / 1e3;
var GEMINI4_CACHE_MIN_TOKENS = 4096;
var GEMINI4_CACHE_WRITE_MULT = 1.25;
var GEMINI4 = /^gemini-4(?:[-.]|$)/;
var ANTIGRAVITY_PRICE = {
  "gemini-4-neon": [3, 15, 0.15, 0, 0],
  "gemini-4-hydrogen": [1.5, 7.5, 0.075, 0, 0],
  "gemini-3.8-flash": [0.75, 3.75, 0.075, 0, 0]
  // introductory, see PRICE_CHANGES
};
var PRICE_CHANGES = [
  { from: Date.UTC(2027, 0, 1) / 1e3, model: "gemini-3.8-flash", price: [1.5, 7.5, 0.15, 0, 0] },
  { from: GEMINI4_CACHE_WRITE_FROM, model: "gemini-4-neon", price: [3, 15, 0.15, 3 * GEMINI4_CACHE_WRITE_MULT, 0] },
  { from: GEMINI4_CACHE_WRITE_FROM, model: "gemini-4-hydrogen", price: [1.5, 7.5, 0.075, 1.5 * GEMINI4_CACHE_WRITE_MULT, 0] }
];
var antigravityPrices = (t) => ({ ...ANTIGRAVITY_PRICE, ...Object.fromEntries(PRICE_CHANGES.filter((c) => c.from <= t).map((c) => [c.model, c.price])) });
var MODEL_ALIAS = {
  "gemini-4-neon-d": "gemini-4-neon",
  "gemini-3.8-flash-n": "gemini-3.8-flash"
};
var EFFORT_SUFFIX = /-(low|medium|high|xhigh)$/;
var normalizeModel = (model) => model ? MODEL_ALIAS[model] ?? model : null;
function antigravityTokens(model, tokens, t) {
  const norm = normalizeModel(model), [input, output, cached, w5m, w1h] = tokens;
  if (t >= GEMINI4_CACHE_WRITE_FROM && norm !== null && GEMINI4.test(norm) && input + cached >= GEMINI4_CACHE_MIN_TOKENS) {
    return [0, output, cached, w5m + input, w1h];
  }
  return tokens;
}
function antigravityCost(model, tokens, t) {
  const norm = normalizeModel(model);
  if (!norm) return null;
  const price = antigravityPrices(t)[norm];
  if (price) return dollars(tokens.reduce((s, n, i) => s + n * price[i], 0) / 1e6);
  return cost(norm, tokens) ?? codexCost(norm, tokens) ?? (EFFORT_SUFFIX.test(norm) ? codexCost(norm.replace(EFFORT_SUFFIX, ""), tokens) : null);
}
function decodeVarint(buf, off) {
  let val = 0n, shift = 0n;
  while (off < buf.length) {
    const b = buf[off++];
    val |= BigInt(b & 127) << shift;
    if ((b & 128) === 0) return [val, off];
    shift += 7n;
    if (shift > 70n) throw new Error("varint overflow");
  }
  throw new Error("truncated varint");
}
function parseFields(buf) {
  const out = [];
  let off = 0;
  while (off < buf.length) {
    const [tag, n1] = decodeVarint(buf, off);
    off = n1;
    const field = Number(tag >> 3n), wt = Number(tag & 7n);
    if (wt === 0) {
      const [val, n2] = decodeVarint(buf, off);
      off = n2;
      out.push({ field, wt, val });
    } else if (wt === 1) {
      if (off + 8 > buf.length) throw new Error("truncated64");
      out.push({ field, wt, buf: buf.subarray(off, off + 8) });
      off += 8;
    } else if (wt === 2) {
      const [len, n2] = decodeVarint(buf, off);
      off = n2;
      const n = Number(len);
      if (n < 0 || off + n > buf.length) throw new Error("truncated");
      out.push({ field, wt, buf: buf.subarray(off, off + n) });
      off += n;
    } else if (wt === 5) {
      if (off + 4 > buf.length) throw new Error("truncated32");
      out.push({ field, wt, buf: buf.subarray(off, off + 4) });
      off += 4;
    } else throw new Error(`bad wire type ${wt}`);
  }
  return out;
}
var toBuf = (blob) => Buffer.from(blob.buffer, blob.byteOffset, blob.byteLength);
var firstBuf = (fields, n) => fields.find((f) => f.field === n && f.wt === 2)?.buf;
var firstVarint = (fields, n) => fields.find((f) => f.field === n && f.wt === 0)?.val;
function protoTs(buf) {
  if (!buf) return null;
  const sec = firstVarint(parseFields(buf), 1);
  return sec !== void 0 && sec > 1000000000n && sec < 4000000000n ? Number(sec) : null;
}
function stepTs(blob) {
  if (!blob) return null;
  try {
    return protoTs(firstBuf(parseFields(toBuf(blob)), 1));
  } catch {
    return null;
  }
}
function tmbInfo(blob) {
  if (!blob) return { start: null, uri: "" };
  try {
    const top = parseFields(toBuf(blob)), f1 = firstBuf(top, 1), uri = f1 && firstBuf(parseFields(f1), 1)?.toString("utf8") || firstBuf(top, 7)?.toString("utf8") || "";
    return { start: protoTs(firstBuf(top, 2)), uri };
  } catch {
    return { start: null, uri: "" };
  }
}
function firstUserText(payload, format) {
  if (!payload) return "";
  const buf = toBuf(payload);
  if (format === 1) return buf.toString("utf8");
  try {
    const f19 = firstBuf(parseFields(buf), 19);
    if (!f19) return "";
    const m19 = parseFields(f19), f2 = firstBuf(m19, 2);
    if (f2?.length) return f2.toString("utf8");
    const f3 = firstBuf(m19, 3);
    return f3 && firstBuf(parseFields(f3), 1)?.toString("utf8") || "";
  } catch {
    return "";
  }
}
function decodeGenMeta(blob) {
  if (!blob) return null;
  try {
    const top = parseFields(toBuf(blob)), f1 = firstBuf(top, 1);
    if (!f1) return null;
    const m1 = parseFields(f1), f4 = firstBuf(m1, 4);
    if (!f4) return null;
    const u = parseFields(f4), num = (k) => Number(firstVarint(u, k) ?? 0n);
    const f2b = firstBuf(top, 2), f2v = firstVarint(top, 2);
    const stepIdx = f2b?.length ? Number(decodeVarint(f2b, 0)[0]) : f2v !== void 0 ? Number(f2v) : null;
    return { model: normalizeModel(firstBuf(m1, 19)?.toString("utf8") ?? null), tokens: [num(2), num(3), num(5), 0, 0], stepIdx };
  } catch {
    return null;
  }
}
function uriToPath(uri) {
  let p = uri.trim();
  if (!p) return { cwd: "", project: "" };
  if (/^file:\/\//i.test(p)) {
    p = p.replace(/^file:\/\//i, "");
    try {
      p = decodeURIComponent(p);
    } catch {
    }
    p = p.replace(/^\/([a-zA-Z]:)/, "$1");
  }
  const project = p.replace(/[\\/]+$/, "").split(/[\\/]/).at(-1) ?? "";
  return { cwd: p, project };
}
function firstWorkspaceUri(raw) {
  if (typeof raw !== "string" || !raw) return "";
  try {
    const parsed2 = JSON.parse(raw);
    if (Array.isArray(parsed2) && typeof parsed2[0] === "string") return parsed2[0];
  } catch {
  }
  return /^file:\/\//i.test(raw) ? raw : "";
}
var sqliteOf = () => process.getBuiltinModule?.("node:sqlite");
var noSqlite = () => `Antigravity usage not read: needs Node 22.13+ or bun with node:sqlite, this is ${process.versions.bun ? `bun ${process.versions.bun}` : `Node ${process.versions.node}`}`;
var antigravityUsageRoots = () => [...t3AntigravityInstances().map((i) => path4.join(i.dir, "antigravity-acp")), path4.join(home(), ".gemini", "antigravity-cli")];
function dbMtime(file) {
  const s = fs4.statSync(file, { throwIfNoEntry: false });
  if (!s?.isFile()) return 0;
  const w = fs4.statSync(`${file}-wal`, { throwIfNoEntry: false });
  return Math.max(s.mtimeMs, w?.mtimeMs ?? 0) / 1e3;
}
function antigravityDbs(roots = antigravityUsageRoots()) {
  const byId = /* @__PURE__ */ new Map();
  for (const root of roots) {
    const dir = path4.join(root, "conversations");
    let entries;
    try {
      entries = fs4.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      if (!e.isFile() || !e.name.endsWith(".db")) continue;
      const id = e.name.slice(0, -3), file = path4.join(dir, e.name), mtime = dbMtime(file), prev = byId.get(id);
      if (!prev || mtime > prev.mtime) byId.set(id, { id, file, root, mtime });
    }
  }
  return [...byId.values()].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}
var findAntigravityDb = (id, roots = antigravityUsageRoots()) => antigravityDbs(roots).find((d) => d.id === id)?.file ?? null;
var unreadReason = (roots = antigravityUsageRoots()) => !sqliteOf() && antigravityDbs(roots).length > 0 ? noSqlite() : null;
function readSummariesRaw(file) {
  const sqlite = sqliteOf();
  if (!sqlite) return void 0;
  let db;
  try {
    db = new sqlite.DatabaseSync(file, { readOnly: true });
    db.exec(`pragma busy_timeout = ${BUSY_MS}`);
    const out = {};
    for (const r of db.prepare("select * from conversation_summaries").all()) {
      const id = typeof r.conversation_id === "string" ? r.conversation_id : "";
      if (!id) continue;
      const { cwd, project } = uriToPath(firstWorkspaceUri(r.workspace_uris));
      const parent = typeof r.parent_conversation_id === "string" && r.parent_conversation_id ? r.parent_conversation_id : null;
      const subagent = Boolean(parent || r.non_top_level || Number(r.nesting_depth) > 0);
      out[id] = { title: String(r.title || r.preview || ""), project, cwd, parent, subagent };
    }
    return out;
  } catch {
    return void 0;
  } finally {
    db?.close();
  }
}
var readAntigravitySummaries = memoOfFile("antigravity-summaries", PARSER_VERSION, readSummariesRaw, WAL_SIDECAR);
function readConvRaw(file) {
  const sqlite = sqliteOf();
  if (!sqlite) return void 0;
  let db;
  try {
    db = new sqlite.DatabaseSync(file, { readOnly: true });
    db.exec(`pragma busy_timeout = ${BUSY_MS}`);
    let tmb;
    try {
      tmb = db.prepare("select data from trajectory_metadata_blob limit 1").get();
    } catch {
    }
    const { start: tmbStart, uri } = tmbInfo(tmb?.data), { cwd, project } = uriToPath(uri);
    const stepTimes = /* @__PURE__ */ new Map();
    let minStepTs = null;
    try {
      for (const s of db.prepare("select idx, metadata from steps where metadata is not null").all()) {
        const ts = stepTs(s.metadata);
        if (ts !== null) {
          stepTimes.set(s.idx, ts);
          if (minStepTs === null || ts < minStepTs) minStepTs = ts;
        }
      }
    } catch {
    }
    let rawFirst = "";
    try {
      const u = db.prepare("select step_payload, step_format from steps where step_type = 14 order by idx limit 1").get();
      rawFirst = firstUserText(u?.step_payload, u?.step_format);
    } catch {
    }
    const unwrapped = unwrapT3(rawFirst), m = SENDER_LINE.exec(unwrapped), sender = m?.[1] ?? "", first = cut(m ? unwrapped.slice(m[0].length).trimStart() : unwrapped, FIRST_CHARS2);
    const start = tmbStart ?? minStepTs, fallbackTime = start ?? Math.floor(dbMtime(file));
    const calls = [];
    let prevTime = null;
    for (const r of db.prepare("select idx, data from gen_metadata order by idx").all()) {
      const d = decodeGenMeta(r.data);
      if (!d) continue;
      const stepT = d.stepIdx !== null ? stepTimes.get(d.stepIdx) : void 0, t = stepT ?? prevTime ?? fallbackTime;
      prevTime = t;
      calls.push({ t, model: d.model, tokens: antigravityTokens(d.model, d.tokens, t), ...stepT === void 0 ? { untimed: true } : {} });
    }
    return { id: path4.basename(file, ".db"), start, project, cwd, first, sender, calls };
  } catch {
    return void 0;
  } finally {
    db?.close();
  }
}
var readAntigravityConv = memoOfFile("antigravity-conv", PARSER_VERSION, readConvRaw, WAL_SIDECAR);

// plugins/agent-pm-kit/lib/platform/claude-usage.ts
var PROMPT_CHARS = 90;
var text = (v) => typeof v === "string" ? v.trim() : "";
var joined = (c, keep) => Array.isArray(c) ? c.filter((x) => isObj(x) && keep(x)).map((x) => x.text ?? "").join(" ") : typeof c === "string" ? c : "";
function delegation(d, into) {
  const content = d?.message?.content;
  for (const b of Array.isArray(content) ? content : []) {
    if (b?.type === "tool_use" && String(b.name ?? "").includes("delegate_task")) {
      const task = text(b.input?.task);
      if (task && b.id) into.uses[b.id] = task;
    } else if (b?.type === "tool_result" && b.tool_use_id) {
      const child = /"childThreadId":\s*"([^"]+)"/.exec(joined(b.content, () => true));
      if (child) into.results[b.tool_use_id] = child[1];
    }
  }
}
var transcriptParser = {
  name: "transcript",
  empty: () => ({ custom_title: null, summary: null, prompt: null, first: null, uses: {}, results: {}, recs: [] }),
  line(line, into) {
    const usage = line.includes('"usage"'), child = line.includes("delegate_task") || line.includes("childThreadId");
    const named = !usage && (line.includes('"customTitle"') || line.includes('"summary"') || into.prompt === null && line.includes('"type":"user"'));
    if (!usage && !child && !named) return;
    const d = parseJson(line);
    if (!isObj(d)) return;
    if (child) delegation(d, into);
    if (named) {
      if (text(d.customTitle)) into.custom_title = text(d.customTitle);
      else if (d.type === "summary") into.summary = text(d.summary) || into.summary;
      else if (d.type === "user" && into.prompt === null && !d.isMeta && isObj(d.message)) {
        const t2 = joined(d.message.content, (x) => x.type === "text").trim();
        if (t2 && !t2.startsWith("<")) {
          into.prompt = cut(t2, PROMPT_CHARS);
          into.first = t2;
        }
      }
    }
    if (!usage) return;
    const msg = d.message, u = isObj(msg) ? msg.usage : null, t = epoch(d.timestamp);
    if (!isObj(u) || !Object.keys(u).length || family(msg.model) === null || t === null) return;
    const w1h = u.cache_creation?.ephemeral_1h_input_tokens ?? 0;
    into.recs.push([msg.id ?? null, d.requestId ?? null, t, msg.model, [u.input_tokens ?? 0, u.output_tokens ?? 0, u.cache_read_input_tokens ?? 0, (u.cache_creation_input_tokens ?? 0) - w1h, w1h]]);
  }
};

// plugins/agent-pm-kit/lib/quota/numeric.ts
var MT_N = 624;
var MT_M = 397;
var Random = class {
  #mt = new Uint32Array(MT_N);
  #i = MT_N;
  /** seed: integer in [0, 2^32). */
  constructor(seed) {
    const mt = this.#mt;
    mt[0] = 19650218;
    for (let i2 = 1; i2 < MT_N; i2++) {
      const p = mt[i2 - 1] ^ mt[i2 - 1] >>> 30;
      mt[i2] = Math.imul(1812433253, p) + i2;
    }
    let i = 1;
    const next = () => {
      if (++i >= MT_N) {
        mt[0] = mt[MT_N - 1];
        i = 1;
      }
    };
    for (let k = 0; k < MT_N; k++, next()) {
      const p = mt[i - 1] ^ mt[i - 1] >>> 30;
      mt[i] = (mt[i] ^ Math.imul(p, 1664525)) + seed;
    }
    for (let k = 1; k < MT_N; k++, next()) {
      const p = mt[i - 1] ^ mt[i - 1] >>> 30;
      mt[i] = (mt[i] ^ Math.imul(p, 1566083941)) - i;
    }
    mt[0] = 2147483648;
  }
  #u32() {
    const mt = this.#mt;
    if (this.#i >= MT_N) {
      for (let k = 0; k < MT_N; k++) {
        const y2 = mt[k] & 2147483648 | mt[(k + 1) % MT_N] & 2147483647;
        mt[k] = mt[(k + MT_M) % MT_N] ^ y2 >>> 1 ^ (y2 & 1 ? 2567483615 : 0);
      }
      this.#i = 0;
    }
    let y = mt[this.#i++];
    y ^= y >>> 11;
    y ^= y << 7 & 2636928640;
    y ^= y << 15 & 4022730752;
    return (y ^ y >>> 18) >>> 0;
  }
  /** Uniform integer in [0, n), 1 <= n < 2^32. */
  randrange(n) {
    const shift = Math.clz32(n);
    let r = this.#u32() >>> shift;
    while (r >= n) r = this.#u32() >>> shift;
    return r;
  }
};
function resamples(n, boots, seed) {
  const rng = new Random(seed);
  return Array.from({ length: boots }, () => Array.from({ length: n }, () => rng.randrange(n)));
}
var ascending = (v) => (v instanceof Float64Array ? v.slice() : Float64Array.from(v)).sort();
function median(v) {
  const n = v.length, h = n >> 1;
  for (let lo = 0, hi = n - 1; lo < hi; ) {
    const a = v[lo], b = v[lo + hi >> 1], c = v[hi], pivot = a < b ? b < c ? b : a < c ? c : a : a < c ? a : b < c ? c : b;
    let i = lo, j = hi;
    while (i <= j) {
      while (v[i] < pivot) i++;
      while (v[j] > pivot) j--;
      if (i <= j) {
        const x = v[i];
        v[i++] = v[j];
        v[j--] = x;
      }
    }
    if (h <= j) hi = j;
    else if (h >= i) lo = i;
    else break;
  }
  if (n % 2) return v[h];
  let below = v[0];
  for (let i = 1; i < h; i++) if (v[i] > below) below = v[i];
  return (below + v[h]) / 2;
}
function percentile(v, q) {
  const s = ascending(v), at = q / 100 * (s.length - 1), i = Math.floor(at), t = at - i;
  const a = s[i], b = s[Math.min(i + 1, s.length - 1)];
  return t >= 0.5 ? b - (b - a) * (1 - t) : a + (b - a) * t;
}
function dot(a, b) {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
}
var column = (X, j) => Float64Array.from(X, (r) => r[j]);
var JACOBI_SWEEPS = 60;
function jacobi(cols) {
  const p = cols.length, US = cols.map((c) => Float64Array.from(c));
  const V = cols.map((_, j) => Float64Array.from({ length: p }, (_2, i) => i === j ? 1 : 0));
  for (let sweep2 = 0, rotated = true; rotated && sweep2 < JACOBI_SWEEPS; sweep2++) {
    rotated = false;
    for (let i = 0; i < p - 1; i++)
      for (let j = i + 1; j < p; j++) {
        const alpha = dot(US[i], US[i]), beta = dot(US[j], US[j]), gamma = dot(US[i], US[j]);
        if (gamma === 0 || Math.abs(gamma) <= Number.EPSILON * Math.sqrt(alpha * beta)) continue;
        rotated = true;
        const zeta = (beta - alpha) / (2 * gamma);
        const t = Math.sign(zeta || 1) / (Math.abs(zeta) + Math.sqrt(1 + zeta * zeta));
        const c = 1 / Math.sqrt(1 + t * t), s = c * t;
        for (const M of [US, V]) {
          const a = M[i], b = M[j];
          for (let k = 0; k < a.length; k++) {
            const x = a[k], y = b[k];
            a[k] = c * x - s * y;
            b[k] = s * x + c * y;
          }
        }
      }
  }
  return { US, V, s: US.map((c) => Math.sqrt(dot(c, c))) };
}
var condOf = (s) => Math.max(...s) / Math.min(...s);
var lstsqMinNorm = (X, y) => minNorm(
  Array.from({ length: X[0].length }, (_, j) => column(X, j)),
  y,
  X.length
);
function minNorm(cols, y, n) {
  const p = cols.length, { US, V, s } = jacobi(cols);
  const cutoff = Number.EPSILON * Math.max(n, p) * Math.max(...s);
  const w = new Array(p).fill(0);
  for (let i = 0; i < p; i++) {
    if (!(s[i] > cutoff)) continue;
    const coef = dot(US[i], y) / s[i] / s[i];
    for (let j = 0; j < p; j++) w[j] += V[i][j] * coef;
  }
  return w;
}
function solve(A, b) {
  const p = b.length;
  for (let k = 0; k < p; k++) {
    let m = k;
    for (let i = k + 1; i < p; i++) if (Math.abs(A[i][k]) > Math.abs(A[m][k])) m = i;
    [A[k], A[m]] = [A[m], A[k]];
    [b[k], b[m]] = [b[m], b[k]];
    for (let i = k + 1; i < p; i++) {
      const f = A[i][k] / A[k][k];
      for (let j = k; j < p; j++) A[i][j] -= f * A[k][j];
      b[i] -= f * b[k];
    }
  }
  for (let k = p - 1; k >= 0; k--) {
    for (let j = k + 1; j < p; j++) b[k] -= A[k][j] * b[j];
    b[k] /= A[k][k];
  }
  return b;
}
var GRAM_COND_MAX = 1e8;
function designOf(X, y, idx = X.map((_, i) => i), zero = X.map((r) => Array.prototype.every.call(r, (v) => v === 0))) {
  const p = X[0].length, x = new Float64Array(idx.length * p), split = new Float64Array(idx.length);
  let n = 0, end = idx.length;
  for (let k = 0; k < idx.length; k++) {
    const i = idx[k], row = X[i];
    if (zero[i]) {
      split[--end] = y[i];
      continue;
    }
    for (let j = 0; j < p; j++) x[n * p + j] = row[j];
    split[n++] = y[i];
  }
  return { x: x.subarray(0, n * p), y: split.subarray(0, n), n, p, rest: split.subarray(n) };
}
function leastSquares({ x, y, n, p, rest }, sw) {
  const g = new Float64Array(p * p), b = new Array(p).fill(0);
  for (let i = 0, at = 0; i < n; i++, at += p) {
    const w = sw ? sw[i] * sw[i] : 1, yi = y[i];
    for (let j = 0, gj = 0; j < p; j++, gj += p) {
      const v = w * x[at + j];
      b[j] += v * yi;
      for (let k = 0; k <= j; k++) g[gj + k] += v * x[at + k];
    }
  }
  const G = Array.from({ length: p }, (_, j) => Array.from(g.subarray(j * p, j * p + p)));
  const norm = G.map((r, j) => Math.sqrt(r[j]));
  if (norm.every((v) => v > 0)) {
    for (let j = 0; j < p; j++) for (let k = 0; k <= j; k++) G[j][k] = G[k][j] = G[j][k] / (norm[j] * norm[k]);
    if (condOf(jacobi(G.map((r) => Float64Array.from(r))).s) < GRAM_COND_MAX)
      return solve(
        G,
        b.map((v, j) => v / norm[j])
      ).map((v, j) => v / norm[j]);
  }
  const cols = Array.from({ length: p }, (_, j) => Float64Array.from({ length: n }, (_2, i) => x[i * p + j] * (sw ? sw[i] : 1)));
  return minNorm(cols, sw ? y.map((v, i) => v * sw[i]) : y, n + rest.length);
}
var ROUND_SD = Math.sqrt(1 / 6);
var HUBER_C = 1.345;
var OUTLIER_K = 3;
var ROUND_BOUND = 1;
var OTHER_TAIL_K = 2.326347874;
var OTHER_LOCAL_SHARE = 0.25;
var MAD_SD = 1.4826;
var FLAG_REASON = { other: "other machine", outlier: "outlier (cause unknown)" };
var EXCLUDE = ["other"];
function scale(r, v = new Float64Array(r.length)) {
  v.set(r);
  const m = median(v);
  for (let i = 0; i < v.length; i++) v[i] = Math.abs(v[i] - m);
  return Math.max(MAD_SD * median(v), ROUND_SD);
}
function residuals({ x, y, n, p, rest }, w, r) {
  for (let i = 0, at = 0; i < n; i++, at += p) {
    let s = 0;
    for (let j = 0; j < p; j++) s += x[at + j] * w[j];
    r[i] = y[i] - s;
  }
  r.set(rest, n);
}
var HUBER_ITERS = 50;
var HUBER_TOL = 1e-9;
var huber = (X, y) => robust(designOf(X, y));
function robust(X) {
  const size = X.n + X.rest.length, r = new Float64Array(size), v = new Float64Array(size), sw = new Float64Array(X.n);
  let w = leastSquares(X);
  for (let it = 0; it < HUBER_ITERS; it++) {
    residuals(X, w, r);
    const c = HUBER_C * scale(r, v);
    for (let i = 0; i < sw.length; i++) {
      const a = Math.abs(r[i]) / c;
      sw[i] = a <= 1 ? 1 : Math.sqrt(1 / a);
    }
    const w2 = leastSquares(X, sw);
    const moved = Math.max(...w2.map((v2, j) => Math.abs(v2 - w[j]))), top = Math.max(...w.map(Math.abs));
    w = w2;
    if (moved <= HUBER_TOL * (1 + top)) break;
  }
  return w;
}
function flag(ivs, res, sigma) {
  const out = {}, fitted = Object.entries(res);
  ivs.forEach(([, , x, du], i) => {
    if (Object.entries(x).some(([k, v]) => v > 0 && !Object.hasOwn(res, k))) return;
    const at = (n) => fitted.reduce((s, [k, w]) => s + w[n] * (x[k] ?? 0), 0);
    const pred = at(0), hi = Math.max(0, pred, at(2));
    const upper = hi + OTHER_TAIL_K * (sigma ?? ROUND_SD) + ROUND_BOUND;
    if (hi <= OTHER_LOCAL_SHARE * du && du > upper) {
      out[i] = { kind: "other", detail: `+${du} % vs local upper estimate ${hi.toFixed(2)} % (<= ${OTHER_LOCAL_SHARE * 100}% of rise), above ${upper.toFixed(2)} % with p99 residual + rounding`, rule: "bound", du, pred, hi, sigma, upper };
    } else if (sigma && du - pred > OUTLIER_K * sigma) {
      out[i] = { kind: "outlier", detail: `residual +${(du - pred).toFixed(2)} % > ${OUTLIER_K} x sigma ${sigma.toFixed(2)}`, rule: "resid", du, pred, hi, sigma };
    }
  });
  return out;
}
function fit(ivs, { boots = 300, minDollars = 1, seed = 1, robust: huberFit = true, exclude = EXCLUDE } = {}) {
  const keys = [...new Set(ivs.flatMap((iv) => Object.keys(iv[2])))].sort();
  const none = (n, flags2, sigma2) => ({ res: {}, rms: null, n, cond: null, flags: flags2, sigma: sigma2 });
  const total = (k, rows2) => rows2.reduce((s, iv) => s + (iv[2][k] ?? 0), 0);
  let keep = keys.filter((k) => total(k, ivs) > minDollars);
  if (!keep.length) return none(ivs.length, huberFit ? flag(ivs, {}, null) : {}, null);
  const solver = huberFit ? robust : leastSquares;
  let rows = ivs, flags = {}, sigma = null;
  for (let round = 0; ; round++) {
    const X = rows.map((iv) => Float64Array.from(keep, (k) => iv[2][k] ?? 0)), y = Float64Array.from(rows, (iv) => iv[3]), zero = X.map((r2) => r2.every((v) => v === 0));
    const w = solver(designOf(X, y, void 0, zero));
    const b = resamples(y.length, boots, seed).map((idx) => solver(designOf(X, y, idx, zero)));
    const r = Float64Array.from(X, (row, i) => y[i] - dot(row, w));
    const res = Object.fromEntries(
      keep.map((k, j) => {
        const v = b.map((m) => m[j]);
        return [k, [w[j], percentile(v, 10), percentile(v, 90)]];
      })
    );
    if (huberFit) sigma = scale(r);
    if (huberFit && round === 0) {
      flags = flag(ivs, res, sigma);
      const left = ivs.filter((_, i) => !(flags[i] && exclude.includes(flags[i].kind)));
      if (left.length < ivs.length) {
        rows = left;
        keep = keep.filter((k) => total(k, rows) > 0);
        if (!keep.length || rows.length < keep.length + 1) return none(rows.length, flags, sigma);
        continue;
      }
    }
    const unit = keep.map((_, j) => {
      const c = column(X, j), n = Math.sqrt(dot(c, c));
      return c.map((v) => v / n);
    });
    return { res, rms: Math.sqrt(dot(r, r) / r.length), n: rows.length, cond: condOf(jacobi(unit).s), flags, sigma };
  }
}
var TREND_SPAN_S = 3 * 3600;
var TREND_ROBUST_ITERS = 2;
var TREND_BOOTS = 100;
var TREND_SEED = 1;
var LOWESS_DET_TOL = 1e-10;
var LOWESS_EXACT = 1e-7;
var tricube = (d) => d < 1 ? (1 - d ** 3) ** 3 : 0;
function local(t, y, w, grid, span, period) {
  const n = t.length, off = new Float64Array(n), k = new Float64Array(n), done = /* @__PURE__ */ new Map();
  const at = (g) => {
    let s0 = 0, s1 = 0, s2 = 0, t0 = 0, t1 = 0, inside = 0;
    for (let i = 0; i < n; i++) {
      let o = t[i] - g;
      if (period !== null) {
        o = (o + period / 2) % period;
        o = (o < 0 ? o + period : o) - period / 2;
      }
      const v = tricube(Math.abs(o) / span) * w[i];
      off[i] = o;
      k[i] = v;
      if (v > 0) inside++;
      s0 += v;
      s1 += v * o;
      s2 += v * o * o;
      t0 += v * y[i];
      t1 += v * o * y[i];
    }
    if (inside < 2) return NaN;
    const det = s0 * s2 - s1 * s1;
    if (det > LOWESS_DET_TOL * s0 * s2) return (s2 * t0 - s1 * t1) / det;
    return lstsqMinNorm(
      Array.from(k, (v, i) => [Math.sqrt(v), off[i] * Math.sqrt(v)]),
      Float64Array.from(k, (v, i) => y[i] * Math.sqrt(v))
    )[0];
  };
  return Float64Array.from(grid, (g) => {
    let v = done.get(g);
    if (v === void 0) done.set(g, v = at(g));
    return v;
  });
}
function lowessAt(t, y, s, grid, span, period) {
  let w = Float64Array.from(s);
  const size = Float64Array.from(y, Math.abs).reduce((a, b) => a + b, 0) / y.length;
  for (let it = 0; it < TREND_ROBUST_ITERS; it++) {
    const f = local(t, y, w, t, span, period);
    const r = f.map((v, i) => Number.isNaN(v) ? 0 : y[i] - v);
    const m = 6 * median(r.map(Math.abs));
    if (m <= LOWESS_EXACT * size) break;
    w = r.map((v, i) => {
      const u = Math.abs(v) / m;
      return u < 1 ? s[i] * (1 - u ** 2) ** 2 : 0;
    });
  }
  return local(t, y, w, grid, span, period);
}
var orNull = (v) => Array.from(v, (x) => Number.isNaN(x) ? null : x);
function band(fitted, curves) {
  const lo = [], hi = [];
  fitted.forEach((_, j) => {
    const v = ascending(curves.map((c) => c[j]).filter((x) => !Number.isNaN(x)));
    lo.push(v[Math.floor(v.length / 10)] ?? null);
    hi.push(v[Math.floor(v.length * 9 / 10)] ?? null);
  });
  return { fit: orNull(fitted), lo, hi };
}
var pick = (v, idx) => Float64Array.from(idx, (i) => v[i]);
function bootBand(t, y, s, grid, { span = TREND_SPAN_S, period = null } = {}) {
  return band(
    lowessAt(t, y, s, grid, span, period),
    resamples(t.length, TREND_BOOTS, TREND_SEED).map((r) => lowessAt(pick(t, r), pick(y, r), pick(s, r), grid, span, period))
  );
}
var RATIO_MIN_DPCT = 1;
function ratioAt(t, s, du, grid, span) {
  return Float64Array.from(grid, (g) => {
    let num = 0, den = 0;
    for (let i = 0; i < t.length; i++) {
      const k = tricube(Math.abs(t[i] - g) / span);
      num += k * s[i];
      den += k * du[i];
    }
    return den >= RATIO_MIN_DPCT ? num / den : NaN;
  });
}
function ratioBand(t, s, du, grid, { span = TREND_SPAN_S } = {}) {
  const b = band(
    ratioAt(t, s, du, grid, span),
    resamples(t.length, TREND_BOOTS, TREND_SEED).map((r) => ratioAt(pick(t, r), pick(s, r), pick(du, r), grid, span))
  );
  const where = (v) => v.map((x, j) => b.fit[j] === null ? null : x);
  return { fit: b.fit, lo: where(b.lo), hi: where(b.hi) };
}

// plugins/agent-pm-kit/lib/quota/lib.ts
var DEFAULT_PLATFORM = "claude";
var QUOTAS = { "5h": { used: "used5", reset: "reset5", meter: "meter5" }, "7d": { used: "used7", reset: "reset", meter: "meter7" } };
var WINDOW_S = { "5h": 5 * 3600, "7d": 168 * 3600 };
var WINDOW_QUOTAS = { "5h": "5h", weekly: "7d" };
var FABLE_ALLOWANCE_PCT = 50;
var SCOPED_FABLE = "Fable";
var RESET_JITTER_S = 120;
var LOCAL = "local";
var nowS = () => Date.now() / 1e3;
var isNum = (v) => typeof v === "number" && Number.isFinite(v);
var clamp = (v) => Math.max(0, Math.min(100, v));
function lowerBound(v, x) {
  let lo = 0, hi = v.length;
  while (lo < hi) {
    const m = lo + hi >> 1;
    if (v[m] < x) lo = m + 1;
    else hi = m;
  }
  return lo;
}
var numOrNone = (v) => v == null || isNum(v);
function rowOk(r) {
  if (!isObj(r) || !isNum(r.t)) return false;
  if (r.platform === "antigravity") return typeof r.group === "string" && typeof r.window === "string" && numOrNone(r.used_pct) && numOrNone(r.reset_t);
  return "used7" in r && numOrNone(r.used7) && numOrNone(r.used5) && (r.scoped == null || isObj(r.scoped)) && (r.win7 == null || isNum(r.win7) && r.win7 > 0) && (r.no5h == null || typeof r.no5h === "boolean");
}
var isWindow = (r) => r.platform === "antigravity";
var rowPlatform = (r) => r.platform ?? DEFAULT_PLATFORM;
var LOG_ORDER_MARGIN_S = 3600;
var LOG_OLD_RUN = 400;
var damaged = /* @__PURE__ */ new Set();
function* logRows(log = usageLog()) {
  let bad = 0;
  try {
    for (const { line, ended } of linesBackward(log)) {
      const r = parseJson(line);
      if (rowOk(r)) yield r;
      else if ((ended || r !== void 0) && line.trim()) bad++;
    }
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
  } finally {
    if (bad && !damaged.has(log)) {
      damaged.add(log);
      process.stderr.write(`quota: ${log}: skipped ${bad} malformed row(s) (not JSON, or fields invalid for the row's kind)
`);
    }
  }
}
function logByPlatform(log = usageLog()) {
  const out = /* @__PURE__ */ new Map();
  for (const r of logRows(log)) {
    const p = rowPlatform(r), mine = out.get(p);
    if (mine) mine.push(r);
    else out.set(p, [r]);
  }
  return out;
}
function rowsSince(platform, since, log) {
  if (typeof log !== "string")
    return (log.get(platform) ?? []).filter((r) => r.t >= since).reverse().sort((a, b) => a.t - b.t);
  const out = [];
  let old = 0;
  for (const r of logRows(log)) {
    old = r.t < since - LOG_ORDER_MARGIN_S ? old + 1 : 0;
    if (old === LOG_OLD_RUN) break;
    if (r.t >= since && rowPlatform(r) === platform) out.push(r);
  }
  return out.reverse().sort((a, b) => a.t - b.t);
}
var fable7 = (r) => {
  const u = r.scoped?.[SCOPED_FABLE];
  return u == null ? null : u * FABLE_ALLOWANCE_PCT / 100;
};
function loadSamples(since = 0, platform = DEFAULT_PLATFORM, log = usageLog()) {
  const rows = rowsSince(platform, since, log), first = rows.find((r) => r.acct)?.acct ?? null;
  for (const r of rows) {
    r.acct = r.acct || first;
    r.fable7 = fable7(r);
  }
  return rows;
}
var loadWindows = (since = 0, log = usageLog()) => rowsSince("antigravity", since, log);
function loadMeters(since = 0, platform = DEFAULT_PLATFORM, log = usageLog()) {
  if (platform !== "antigravity") return loadSamples(since, platform, log);
  const out = /* @__PURE__ */ new Map(), runs = /* @__PURE__ */ new Map();
  for (const r of [...loadWindows(since, log)].sort((a, b) => a.t - b.t)) {
    const quota = Object.hasOwn(WINDOW_QUOTAS, r.window) ? WINDOW_QUOTAS[r.window] : void 0;
    if (!quota) throw new Error(`antigravity: window ${JSON.stringify(r.window)} has no quota key`);
    const key = `${r.t} ${r.group}`, row = out.get(key) ?? { t: r.t, platform, acct: r.group, used5: null, reset5: null, used7: null, reset: null }, runKey = `${r.group} ${quota}`, run = runs.get(runKey), reset = r.reset_t ?? null;
    let used = null;
    if (r.used_pct != null) {
      const same = run !== void 0 && sameWindow(run.reset, reset) && r.used_pct >= run.high - REFILL_NOISE_PCT;
      const next = same ? { high: Math.max(run.high, r.used_pct), reset } : { high: r.used_pct, reset };
      runs.set(runKey, next);
      used = next.high;
    }
    row[QUOTAS[quota].used] = used;
    row[QUOTAS[quota].reset] = reset;
    out.set(key, row);
  }
  return [...out.values()];
}
function latest7d(accts, platform = DEFAULT_PLATFORM, log = usageLog()) {
  const want = new Set(accts), out = {};
  if (!want.size) return out;
  for (const r of logRows(log)) {
    if (platform !== null && rowPlatform(r) !== platform) continue;
    const [acct, used, reset] = isWindow(r) ? [WINDOW_QUOTAS[r.window] === "7d" ? r.group : null, r.used_pct, r.reset_t] : [r.acct, r.used7, r.reset];
    if (typeof acct !== "string" || !want.has(acct) || !isNum(reset)) continue;
    out[acct] = { used: isNum(used) ? used : null, reset, row: r };
    want.delete(acct);
    if (!want.size) break;
  }
  return out;
}
function appendRows(file, rows) {
  const fd = fs5.openSync(file, "a+");
  try {
    const { size } = fs5.fstatSync(fd), last = Buffer.alloc(1);
    const torn = size > 0 && fs5.readSync(fd, last, 0, 1, size - 1) === 1 && last[0] !== 10;
    fs5.writeSync(fd, Buffer.from((torn ? "\n" : "") + rows.map((r) => `${JSON.stringify(r)}
`).join("")));
  } finally {
    fs5.closeSync(fd);
  }
}
function appendLocked(file, rows, waitMs = LOCK_WAIT_MS) {
  fs5.mkdirSync(path5.dirname(file), { recursive: true });
  locked(`${file}.lock`, () => appendRows(file, rows), waitMs);
}
var windowS = (r, quota) => quota === "7d" && isNum(r?.win7) && r.win7 > 0 ? r.win7 : WINDOW_S[quota];
function windowLabel(lenS = WINDOW_S["7d"]) {
  const h = Math.round(lenS / 3600);
  return h % 24 === 0 ? `${h / 24}d` : `${h}h`;
}
var sameSeries = (a, b) => {
  if (windowS(a, "7d") !== windowS(b, "7d") || Boolean(a.no5h) !== Boolean(b.no5h)) return false;
  const pa = canonPlan(a.plan), pb = canonPlan(b.plan);
  return !(pa && pb) || pa === pb;
};
function latestWindowRows(rows) {
  if (!rows.length) return [];
  const len = windowS(rows.at(-1), "7d");
  let i = rows.length - 1;
  while (i > 0 && windowS(rows[i - 1], "7d") === len) i--;
  return rows.slice(i);
}
var sameWindow = (a, b) => (a ?? null) === (b ?? null) || a != null && b != null && Math.abs(a - b) <= RESET_JITTER_S;
function linearPct(quota, reset, now, lenS = WINDOW_S[quota]) {
  return reset == null || reset <= now ? null : clamp(100 * (now - (reset - lenS)) / lenS);
}
function evenShare(reset, now, resetAt = null, lenS = WINDOW_S["7d"]) {
  if (resetAt === null || reset == null) return linearPct("7d", reset, now, lenS);
  const start = reset - lenS;
  return clamp(100 * (now - start) / Math.max(resetAt - start, 1));
}
var REFILL_NOISE_PCT = 7;
function refilled(a, b, quota) {
  const { used, reset, meter } = QUOTAS[quota], u0 = a[meter] ?? a[used], u1 = b[meter] ?? b[used];
  return u0 != null && u1 != null && sameWindow(a[reset], b[reset]) && u1 < u0 - REFILL_NOISE_PCT;
}
var sameSpan = (r, prev, quota) => (r.acct ?? null) === (prev.acct ?? null) && sameSeries(r, prev) && sameWindow(r[QUOTAS[quota].reset], prev[QUOTAS[quota].reset]) && !refilled(prev, r, quota);
function lastSpan(rows, quota) {
  const { reset } = QUOTAS[quota];
  let i = Math.max(rows.length - 1, 0);
  while (i > 0 && sameWindow(rows[i - 1][reset], rows.at(-1)[reset]) && sameSpan(rows[i], rows[i - 1], quota)) i--;
  return rows.slice(i);
}
var POLICIES = ["pace", "burn", "unlimited", "stop"];
function policies() {
  let v;
  try {
    v = parseJson(fs5.readFileSync(accountsFile(), "utf8").replace(/^\uFEFF/, ""))?.accounts;
  } catch {
  }
  return isObj(v) ? v : {};
}
var windowResetSince = (ref, latest) => ref != null && latest != null && !sameWindow(ref, latest) && latest > ref;
function banksSpent(rows, platform) {
  const seen = rows.filter((r) => r.used7 != null && r.reset != null);
  return seen.slice(1).filter((b, i) => {
    const a = seen[i];
    return sameSeries(a, b) && (platform === "codex" ? !sameWindow(a.reset, b.reset) && b.t < a.reset - RESET_JITTER_S : refilled(a, b, "7d"));
  }).length;
}
function bankPlan(rows, now, k = null) {
  const r = rows.findLast((x) => x.used7 != null);
  if (!r?.banked?.length || r.reset == null || r.reset <= now) return null;
  const R = r.reset, L = Math.max(0, 100 - r.used7), platform = rowPlatform(r);
  const spent = banksSpent(
    rows.filter((x) => (x.acct ?? null) === (r.acct ?? null) && x.t >= (r.banked_at || r.t)),
    platform
  );
  const E = r.banked.filter((e) => e > now).sort((a, b) => a - b).slice(spent);
  if (!E.length) return null;
  const plan = (reset_at, n2) => ({ reset_at, n: n2, expires: E[0], now: L === 0, spent });
  if (platform === "codex") return E[0] < R ? plan(E[0], 1) : null;
  const h = (t) => (t - now) / 3600, m = k ? 100 * k / 5 : null;
  const keep = E.findIndex((e, c) => !(e <= R || m !== null && Math.min(100, Math.max(0, m * h(R) - L - 100 * c)) > Math.min(100, m * (h(e) - h(R)))));
  const n = keep < 0 ? E.length : keep;
  if (!n) return null;
  const D = [...E.slice(0, n).map((e) => Math.min(e, R)), R];
  const rate = Math.min(m ?? Infinity, Math.max(...D.map((d, j) => (L + 100 * j) / Math.max(h(d), 1e-9))));
  return plan(Math.min(now + 3600 * L / rate, D[0]), n);
}
function resetPlan(pol, acct, now = nowS(), rows = [], k = null) {
  const at = pol[acct]?.reset_at;
  if (live(at, now)) return { resetAt: at, bank: null };
  const bank = rows.length ? bankPlan(rows, now, k) : null;
  return { resetAt: bank?.reset_at ?? null, bank };
}
function bankRows(row, log = usageLog()) {
  if (!row?.banked?.length) return row ? [row] : [];
  const rows = loadSamples(row.banked_at || row.t, rowPlatform(row), log).filter((r) => (r.acct ?? null) === (row.acct ?? null));
  return rows.length ? rows : [row];
}
var windowBound = (e) => isObj(e) && (e.policy_end === "7d_reset" || e.policy_end === "even" || "reset_at" in e);
function dropOverride(entries, acct) {
  const e = entries[acct];
  delete e.policy;
  delete e.policy_until;
  delete e.policy_end;
}
function endAtWindowReset(entries, latest) {
  let changed = false;
  for (const [acct, e] of Object.entries(entries)) {
    const r = latest[acct]?.reset;
    if (r == null || !windowBound(e)) continue;
    if ((e.policy_end === "7d_reset" || e.policy_end === "even") && windowResetSince(e.policy_until, r)) {
      dropOverride(entries, acct);
      changed = true;
    }
    if ("reset_at" in e) {
      if (e.reset_ref == null) {
        e.reset_ref = r;
        changed = true;
      } else if (windowResetSince(e.reset_ref, r)) {
        delete e.reset_at;
        delete e.reset_ref;
        changed = true;
      }
    }
    if (!Object.keys(e).length) delete entries[acct];
  }
  return changed;
}
var stopEven = (pol, acct) => pol[acct]?.policy === "stop" && pol[acct]?.policy_end === "even";
function endAtEvenRate(entries, latest, now, rows = {}) {
  let changed = false;
  for (const acct of Object.keys(entries)) {
    const rd = latest[acct];
    if (!stopEven(entries, acct) || rd?.used == null || rd.reset == null) continue;
    const lenS = rd.row && !isWindow(rd.row) ? windowS(rd.row, "7d") : WINDOW_S["7d"], share = evenShare(rd.reset, now, resetPlan(entries, acct, now, rows[acct]).resetAt, lenS);
    if (share === null || rd.used > share) continue;
    dropOverride(entries, acct);
    changed = true;
    if (!Object.keys(entries[acct]).length) delete entries[acct];
  }
  return changed;
}
var canonPlan = (v) => typeof v === "string" ? v.replace(/[\s_-]+/g, "").toLowerCase() || null : null;
var detectedPlan = (acct) => canonPlan(acct === CODEX_ACCT ? latest7d([acct], "codex")[acct]?.row?.plan : candidates().find((c) => c.acct === acct && c.tier)?.tier);
var planOf = (pol, acct, planHint) => acct === null ? null : canonPlan(pol[acct]?.plan) ?? canonPlan(planHint) ?? detectedPlan(acct);
function planKey(pol, acct, planHint) {
  const plan = planOf(pol, acct, planHint);
  return plan === null ? `unknown-${acct}` : acct === CODEX_ACCT ? `${CODEX_ACCT}-${plan}` : plan;
}
function byPlan(items, pol) {
  const list = [...items], keys = /* @__PURE__ */ new Map(), out = /* @__PURE__ */ new Map();
  for (const x of list) {
    const acct = x.acct ?? null, plan = canonPlan(x.plan);
    if (plan && !keys.has(acct)) keys.set(acct, planKey(pol, acct, plan));
  }
  for (const x of list) {
    const acct = x.acct ?? null, plan = canonPlan(x.plan), key = plan ? planKey(pol, acct, plan) : keys.get(acct) ?? planKey(pol, acct);
    keys.set(acct, key);
    const group = out.get(key);
    if (group) group.push(x);
    else out.set(key, [x]);
  }
  return out;
}
function budgetTargets() {
  return [
    ...candidates().map((c) => ({ name: c.name, acct: c.acct, platform: "claude", dir: c.dir, account: true })),
    { name: CODEX_ACCT, acct: CODEX_ACCT, platform: "codex", dir: null, account: false },
    ...QUOTA_GROUPS.map(([group]) => ({ name: group, acct: group, platform: "antigravity", dir: null, account: false }))
  ];
}
var nameOf = (acct) => acct ? candidates().find((c) => c.acct === acct)?.name ?? null : null;
var T3_ROLE_PREAMBLE = /^Act as the \S+ sub-agent for this task\.\n\n/;
var DELEGATED_SHAPE = /^(Act as|You are) (the |an? )?\S*\s*(sub-?agent|child)/i;
var PROBE_DIR_PREFIX = "agent-pm-kit-tmp-";
var PROBE_PROJECT = new RegExp(`(?:^|-)${PROBE_DIR_PREFIX}`);
var PHASE_LINE = /^Phase: (\S+)/m;
var NO_TASK = { task: null, phase: null, task_kind: null };
var isWorkerSession = (s) => s.scope === "subagent" || s.scope === "delegated";
function workerTags(first) {
  const text2 = stripSenderHeader(first ?? "").trimStart(), task = TASK_LINE.exec(text2)?.[1];
  return task ? { task, phase: PHASE_LINE.exec(text2)?.[1] ?? null, task_kind: KIND_LINE.exec(text2)?.[1] ?? null } : { ...NO_TASK };
}
var briefCore = (first) => stripSenderHeader(first ?? "").trimStart().replace(T3_ROLE_PREAMBLE, "").trim();
var isWorker = (thread, first) => thread !== void 0 ? thread.startsWith(T3_DELEGATED_PREFIX) : isBrief(stripSenderHeader(first ?? ""));
function* jsonl(file) {
  let text2;
  try {
    text2 = fs5.readFileSync(file, "utf8");
  } catch {
    return;
  }
  for (const l of text2.replace(/^\uFEFF/, "").split("\n")) {
    const r = parseJson(l);
    if (isObj(r)) yield r;
  }
}
var sessionAcct = () => path5.join(stateRoot(), "session-acct.jsonl");
function sessionThreads(log = sessionAcct()) {
  const out = /* @__PURE__ */ new Map();
  for (const r of [...jsonl(log)].sort((a, b) => (a.t ?? 0) - (b.t ?? 0))) if (r.session_id && "thread" in r && !out.has(r.session_id)) out.set(r.session_id, r.thread || "");
  return out;
}
function accountMap() {
  const rows = /* @__PURE__ */ new Map(), byDir = /* @__PURE__ */ new Map();
  for (const r of jsonl(sessionAcct())) {
    if (!r.session_id || !r.acct) continue;
    const mine = rows.get(r.session_id) ?? [];
    mine.push([r.t ?? 0, r.acct]);
    rows.set(r.session_id, mine);
    if (!byDir.has(r.cfg)) byDir.set(r.cfg, r.acct);
  }
  for (const v of rows.values()) v.sort((a, b) => a[0] - b[0]);
  const oldest = () => {
    let acct = null;
    for (const r of logRows()) if (!isWindow(r) && rowPlatform(r) === DEFAULT_PLATFORM && r.acct) acct = r.acct;
    return acct;
  };
  const fallback = byDir.get(".claude") ?? oldest();
  let history = null;
  const named = (session2) => {
    if (!history) {
      history = /* @__PURE__ */ new Map();
      for (const { dir } of candidates()) {
        const acct = byDir.get(path5.basename(dir));
        if (acct) {
          for (const r of jsonl(path5.join(dir, "history.jsonl"))) if (r.sessionId && !history.has(r.sessionId)) history.set(r.sessionId, acct);
        }
      }
    }
    return history.get(session2) ?? fallback;
  };
  return {
    fallback,
    resolve: (session2, t) => {
      const v = rows.get(session2);
      return v ? (v.findLast(([at]) => at <= t) ?? v[0])[1] : named(session2);
    }
  };
}
function usageRoots(first) {
  const seen = /* @__PURE__ */ new Set(), out = [], remote = path5.join(stateRoot(), "quota-remote");
  for (const cfg of [...first ? [first] : [], ...candidates().map((c) => c.dir)]) {
    const dir = path5.join(cfg, "projects");
    let real = path5.resolve(dir);
    try {
      real = fs5.realpathSync.native(dir);
    } catch {
    }
    if (!seen.has(real)) out.push({ machine: LOCAL, dir });
    seen.add(real);
  }
  let hosts = [];
  try {
    hosts = fs5.readdirSync(remote).sort().filter((h) => fs5.statSync(path5.join(remote, h)).isDirectory());
  } catch {
  }
  return [...out, ...hosts.map((h) => ({ machine: h, dir: path5.join(remote, h) }))];
}
var within = (dir, file) => {
  const rel = path5.relative(dir, file);
  return rel !== "" && !path5.isAbsolute(rel) && rel.split(path5.sep)[0] !== "..";
};
var str = (v) => typeof v === "string";
var strOrNull = (v) => v === null || typeof v === "string";
var tokensOk = (v) => Array.isArray(v) && v.length === 5 && v.every((n) => typeof n === "number");
var isTranscript = (d) => isObj(d) && [d.custom_title, d.summary, d.prompt, d.first].every(strOrNull) && isObj(d.uses) && Object.values(d.uses).every(str) && isObj(d.results) && Object.values(d.results).every(str) && Array.isArray(d.recs) && d.recs.every((r) => Array.isArray(r) && r.length === 5 && typeof r[2] === "number" && str(r[3]) && tokensOk(r[4]));
var isRollout = (d) => isObj(d) && isObj(d.meta) && ["id", "thread_source", "project", "cwd", "first", "sender"].every((k) => str(d.meta[k])) && typeof d.meta.child === "boolean" && strOrNull(d.meta.parent) && typeof d.started === "boolean" && isObj(d.models) && Object.values(d.models).every(strOrNull) && Array.isArray(d.usage) && d.usage.every((u) => Array.isArray(u) && typeof u[1] === "number" && str(u[2]) && tokensOk(u[3]));
async function claudeUsage(since = 0, { roots = usageRoots(), resolve = accountMap().resolve, threads = sessionThreads() } = {}) {
  const recs = [], sessions = /* @__PURE__ */ new Map(), seen = /* @__PURE__ */ new Set(), uses = /* @__PURE__ */ new Map(), results = /* @__PURE__ */ new Map();
  const absorb = (file, { machine, dir }, e) => {
    const rel = path5.relative(dir, file).split(path5.sep), child = rel.includes("subagents"), id = path5.basename(file, ".jsonl"), parent = child ? rel[1] ?? null : null;
    const s = { project: machine === LOCAL ? rel[0] : `remote:${machine}/${rel[0]}`, machine, child, parent, title: e.custom_title ?? e.summary, prompt: e.prompt, first: e.first, delegated: false, scope: "main", id, acct: null, ...NO_TASK };
    for (const [k, v] of Object.entries(e.uses)) uses.set(k, v);
    for (const [k, v] of Object.entries(e.results)) results.set(k, v);
    for (const [msg, request, t, model, tokens] of e.recs) {
      const key = `${msg} ${request}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const fam = family(model), $ = cost(model, tokens);
      if (t < since || fam === null || $ === null) continue;
      s.acct = resolve(parent ?? id, t);
      recs.push({ t, fam, path: file, tokens, ...$, acct: s.acct });
    }
    sessions.set(file, s);
  };
  const listed = await Promise.all(roots.map(({ dir }) => filesUnder(dir, (name) => name.endsWith(".jsonl"))));
  const picked = listed.map((l) => l.filter((s) => s.mtime >= since)), live2 = new Set(picked.flat().map((s) => s.file));
  for (const [i, root] of roots.entries()) for await (const [file, e] of parses(picked[i], transcriptParser)) absorb(file, root, e);
  for (const [file, e] of keptParses(since, isTranscript)) {
    const root = roots.find((r) => within(r.dir, file));
    if (root && !live2.has(file)) absorb(file, root, e);
  }
  const briefs = new Set([...uses].filter(([k]) => results.get(k)?.startsWith(T3_DELEGATED_PREFIX)).map(([, task]) => task));
  for (const s of sessions.values()) {
    if (s.machine === LOCAL && PROBE_PROJECT.test(s.project)) {
      s.child = false;
      s.scope = "probe";
      continue;
    }
    if (s.child) s.scope = "subagent";
    else {
      const thread = s.machine === LOCAL ? threads.get(s.id) : void 0;
      s.delegated = thread !== void 0 ? thread.startsWith(T3_DELEGATED_PREFIX) : briefs.has(briefCore(s.first));
      if (s.delegated) s.scope = "delegated";
    }
    if (isWorkerSession(s)) Object.assign(s, workerTags(s.first));
  }
  return { recs, sessions, unread: null };
}
var PROMPT_CHARS2 = 160;
var session = (id, first, title, project, scope, parent) => {
  const s = { project, machine: LOCAL, child: scope === "subagent", parent, title, prompt: first.slice(0, PROMPT_CHARS2), first, delegated: scope === "delegated", scope, id, acct: null, ...NO_TASK };
  return isWorkerSession(s) ? { ...s, ...workerTags(first) } : s;
};
function codexAuthMode(root = configDir()) {
  try {
    const v = JSON.parse(fs5.readFileSync(path5.join(root, "auth.json"), "utf8")).auth_mode;
    return typeof v === "string" ? v.toLowerCase() : null;
  } catch {
    return null;
  }
}
var NO_TURN = "(no turn_context)";
function rolloutScope({ meta }) {
  if (meta.thread_source === GUARDIAN) return "guardian";
  if (meta.cwd.split(/[\\/]/).some((part) => part.startsWith(PROBE_DIR_PREFIX))) return "probe";
  if (meta.child) return "subagent";
  return meta.sender || DELEGATED_SHAPE.test(meta.first) ? "delegated" : "main";
}
async function codexUsage(since = 0, { root = configDir(), auth = codexAuthMode(root) } = {}) {
  const recs = [], sessions = /* @__PURE__ */ new Map(), seen = /* @__PURE__ */ new Set();
  const take = (file, e) => {
    for (const { id, t, model, tokens, usd, quotaUsd } of rolloutSpend(e)) {
      if (id !== null && seen.has(id)) continue;
      if (id !== null) seen.add(id);
      if (t < since) continue;
      const $ = isFree(model, t, auth) ? dollars(0) : { usd, quotaUsd };
      recs.push({ t, fam: model ?? NO_TURN, path: file, tokens, ...$, acct: CODEX_ACCT });
      if (sessions.has(file)) continue;
      const m = e.meta, scope = rolloutScope(e), review = scope === "guardian";
      sessions.set(file, session(m.id || path5.basename(file), review ? "" : m.first, review ? m.thread_source : "", m.project, scope, m.parent));
    }
  };
  const listed = (await rollouts(root)).filter((s) => s.mtime >= since);
  for await (const [file, e] of parses(listed, rolloutParser)) take(file, e);
  const live2 = new Set(listed.map((s) => s.file));
  for (const [file, e] of keptParses(since, isRollout)) if (!live2.has(file) && (within(path5.join(root, "sessions"), file) || within(path5.join(root, "archived_sessions"), file))) take(file, e);
  return { recs, sessions, unread: null };
}
function antigravityScope(conv, sum) {
  const cwd = sum?.cwd || conv.cwd;
  if (cwd.split(/[\\/]/).some((part) => part.startsWith(PROBE_DIR_PREFIX))) return "probe";
  if (sum?.subagent) return "subagent";
  return conv.sender || isBrief(conv.first) ? "delegated" : "main";
}
function antigravityUsage(since = 0, { roots = antigravityUsageRoots() } = {}) {
  const dbs = antigravityDbs(roots), out = { recs: [], sessions: /* @__PURE__ */ new Map(), unread: null };
  if (!dbs.length) return out;
  const noSql = unreadReason(roots);
  if (noSql) return { ...out, unread: noSql };
  const summariesByRoot = /* @__PURE__ */ new Map();
  for (const root of new Set(dbs.map((d) => d.root))) {
    const sdb = path5.join(root, "conversation_summaries.db");
    summariesByRoot.set(root, fs5.existsSync(sdb) ? readAntigravitySummaries(sdb) ?? {} : {});
  }
  let bad = 0;
  for (const { id, file, root, mtime } of dbs) {
    if (mtime < since) continue;
    const conv = readAntigravityConv(file);
    if (!conv) {
      bad++;
      continue;
    }
    const sum = summariesByRoot.get(root)?.[id], scope = antigravityScope(conv, sum), project = sum?.project || conv.project, title = sum?.title || "", parent = sum?.parent ?? null;
    for (const c of conv.calls) {
      if (c.t < since) continue;
      const fam = c.model ?? NO_TURN, $ = antigravityCost(c.model, c.tokens, c.t) ?? { usd: null, quotaUsd: null };
      out.recs.push({ t: c.t, fam, path: file, tokens: c.tokens, ...$, acct: quotaGroup(fam) });
      if (!out.sessions.has(file)) out.sessions.set(file, session(id, conv.first, title, project, scope, parent));
    }
  }
  if (bad) out.unread = `${bad} Antigravity database${bad === 1 ? "" : "s"} unreadable (skipped)`;
  return out;
}
var loadUsage = async (since = 0, platform = DEFAULT_PLATFORM) => platform === "codex" ? codexUsage(since) : platform === "antigravity" ? antigravityUsage(since) : claudeUsage(since);
function bucket(recs, add) {
  const out = /* @__PURE__ */ new Map();
  for (const r of recs)
    for (const [key, value] of add(r)) {
      const mine = out.get(r.acct) ?? /* @__PURE__ */ new Map(), minute = Math.floor(r.t / 60), at = mine.get(minute) ?? {};
      at[key] = (at[key] ?? 0) + value;
      mine.set(minute, at);
      out.set(r.acct, mine);
    }
  return out;
}
var spendBuckets = (recs) => bucket(recs, (r) => r.quotaUsd === null ? [] : [[r.fam, r.quotaUsd]]);
var tokenBuckets = (recs, fam = "opus") => bucket(recs, (r) => r.fam === fam ? TOKEN_TYPES.map((k, i) => [k, r.tokens[i] / 1e6]) : []);
async function loadSpend(since = 0, platform = DEFAULT_PLATFORM, { localOnly = false } = {}) {
  const { recs, sessions, unread } = await loadUsage(since, platform), unpriced = {};
  for (const r of recs) if (r.usd === null) unpriced[r.fam] = (unpriced[r.fam] ?? 0) + 1;
  return { spend: spendBuckets(localOnly ? recs.filter((r) => sessions.get(r.path).machine === LOCAL) : recs), unpriced, unread };
}
var fitLeftOut = (r, rule = "exclude") => r.usd === null || rule === "exclude" && r.fam in CODEX_FREE;
function splitPriced(ivs, recs, rule = "exclude") {
  const minutes = [...new Set([...recs].filter((r) => fitLeftOut(r, rule)).map((r) => Math.floor(r.t / 60)))].sort((a, b) => a - b), kept = [], left = [];
  for (const iv of ivs) (minutes[lowerBound(minutes, Math.floor(iv[0] / 60))] < Math.floor(iv[1] / 60) ? left : kept).push(iv);
  return { kept, left };
}
var ALIGN_TOL_S = 90;
var spendIn = (spend, m0, m1) => {
  const x = {};
  for (let m = m0; m < m1; m++) for (const [k, v] of Object.entries(spend.get(m) ?? {})) x[k] = (x[k] ?? 0) + v;
  return x;
};
function clockHours(rows, spend, quota) {
  const { used } = QUOTAS[quota], spans = [], out = { ivs: [], skipped: [] };
  for (const r of rows) {
    if (r[used] == null) continue;
    const span = spans.at(-1);
    if (span && sameSpan(r, span.at(-1), quota)) span.push(r);
    else spans.push([r]);
  }
  spans.forEach((span, k) => {
    const ts = span.map((r) => r.t), pk = peaks(span, used), first = ts[0], last = ts.at(-1);
    const near = (b) => {
      const i = lowerBound(ts, b);
      return lowerBound(ts, i === ts.length || i > 0 && b - ts[i - 1] <= ts[i] - b ? ts[i - 1] : ts[i]);
    };
    for (let h = Math.floor(first / 3600) * 3600; h < last; h += 3600) {
      const ia = near(h), ib = near(h + 3600), a = span[ia], b = span[ib];
      if (Math.abs(a.t - h) <= ALIGN_TOL_S && Math.abs(b.t - h - 3600) <= ALIGN_TOL_S) {
        out.ivs.push([h, h + 3600, spendIn(spend, h / 60, h / 60 + 60), pk[ib] - pk[ia]]);
        continue;
      }
      const why = h < first - ALIGN_TOL_S ? "partial clock hour: window starts mid-hour (reset)" : h + 3600 > last + ALIGN_TOL_S ? k === spans.length - 1 ? "open: current clock hour" : "partial clock hour: cut by quota reset" : `sample gap > ${ALIGN_TOL_S} s at an hour boundary`;
      out.skipped.push({ t0: Math.max(h, first), t1: Math.min(h + 3600, last), why });
    }
  });
  return out;
}
var peaks = (span, used) => {
  let hi = -Infinity;
  return span.map((r) => hi = Math.max(hi, r[used]));
};
function stretches(rows, spend, quota, window) {
  const { used } = QUOTAS[quota], out = { ivs: [], skipped: [] };
  let start = null, prev = null, startPk = 0, pk = 0;
  const cutShort = (why) => {
    if (start && prev !== start) out.skipped.push({ t0: start.t, t1: prev.t, why });
  };
  for (const r of rows) {
    if (r[used] == null) continue;
    if (!start || !sameWindow(r[QUOTAS[quota].reset], start[QUOTAS[quota].reset]) || !sameSpan(r, prev, quota)) {
      cutShort("cut by quota reset (< window)");
      start = prev = r;
      startPk = pk = r[used];
      continue;
    }
    prev = r;
    pk = Math.max(pk, r[used]);
    if (r.t - start.t < window) continue;
    out.ivs.push([start.t, r.t, spendIn(spend, Math.floor(start.t / 60), Math.floor(r.t / 60)), pk - startPk]);
    start = r;
    startPk = pk;
  }
  cutShort("open: last sample < window after start");
  return out;
}
function intervalsByAcct(rows, spend, { quota = "5h", window = 1800, clock = false } = {}) {
  const series = /* @__PURE__ */ new Map(), by = /* @__PURE__ */ new Map(), skipped = [];
  for (const r of rows) {
    const acct = r.acct ?? null, mine = series.get(acct);
    if (mine) mine.push(r);
    else series.set(acct, [r]);
  }
  for (const [acct, rs] of series) {
    const mine = spend.get(acct) ?? /* @__PURE__ */ new Map(), s = clock ? clockHours(rs, mine, quota) : stretches(rs, mine, quota, window);
    by.set(acct, s.ivs);
    skipped.push(...s.skipped.map((x) => ({ ...x, acct })));
  }
  return { by, skipped };
}
var intervals = (rows, spend, opts) => [...intervalsByAcct(rows, spend, opts).by.values()].flat().sort((a, b) => a[0] - b[0]);
var fit2 = memo("fit", NUMERIC_VERSION, fit);
var bootBand2 = memo("bootBand", NUMERIC_VERSION, bootBand);
var ratioBand2 = memo("ratioBand", NUMERIC_VERSION, ratioBand);
var pad2 = (n) => String(n).padStart(2, "0");
function stamp(t) {
  const d = new Date(t * 1e3);
  return `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}
function parseSince(s) {
  if (!s) return 0;
  const n = Number(s), iso = s.trim().replace(" ", "T"), t = Number.isNaN(n) ? Date.parse(/^\d{4}-\d\d-\d\d$/.test(iso) ? `${iso}T00:00` : iso) / 1e3 : n;
  if (Number.isNaN(t)) throw new Error(`not a time: ${s} (epoch seconds, or an ISO date or datetime)`);
  return t;
}

export {
  names,
  isFile,
  filesUnder,
  PRICE,
  VERSION_PRICE,
  CACHE_WRITE_5M_MULT,
  CACHE_WRITE_1H_MULT,
  FAMILIES,
  family,
  offeredFamily,
  pctOf,
  addQuota,
  ratesOf,
  cost,
  isObj,
  parseJson,
  epoch,
  cut,
  PARSER_VERSION,
  TRANSCRIPT_VERSION,
  parses,
  memoOfFile,
  SWEEP_EVERY_S,
  sweep,
  CODEX_LIMIT_ID,
  CODEX_PRICE,
  CODEX_FREE,
  rolloutParser,
  rolloutSpend,
  rollouts,
  readingWindows,
  readingOf,
  contextOf,
  antigravityPrices,
  antigravityCost,
  antigravityUsageRoots,
  antigravityDbs,
  findAntigravityDb,
  unreadReason,
  readAntigravityConv,
  FLAG_REASON,
  EXCLUDE,
  huber,
  flag,
  TREND_SPAN_S,
  DEFAULT_PLATFORM,
  QUOTAS,
  WINDOW_S,
  WINDOW_QUOTAS,
  FABLE_ALLOWANCE_PCT,
  SCOPED_FABLE,
  RESET_JITTER_S,
  LOCAL,
  rowPlatform,
  logRows,
  logByPlatform,
  loadSamples,
  loadWindows,
  loadMeters,
  latest7d,
  appendRows,
  appendLocked,
  windowS,
  windowLabel,
  sameSeries,
  latestWindowRows,
  sameWindow,
  REFILL_NOISE_PCT,
  refilled,
  sameSpan,
  lastSpan,
  POLICIES,
  policies,
  resetPlan,
  bankRows,
  windowBound,
  endAtWindowReset,
  stopEven,
  endAtEvenRate,
  planOf,
  planKey,
  byPlan,
  budgetTargets,
  nameOf,
  isWorkerSession,
  workerTags,
  briefCore,
  isWorker,
  sessionThreads,
  accountMap,
  usageRoots,
  codexUsage,
  loadUsage,
  bucket,
  spendBuckets,
  tokenBuckets,
  loadSpend,
  splitPriced,
  intervalsByAcct,
  intervals,
  fit2 as fit,
  bootBand2 as bootBand,
  stamp,
  parseSince
};
//# sourceMappingURL=chunk-USEWJK33.mjs.map
