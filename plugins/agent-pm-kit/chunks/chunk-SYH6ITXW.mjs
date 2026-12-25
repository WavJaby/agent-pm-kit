import {
  live
} from "./chunk-7AJ4MZHJ.mjs";
import {
  candidates
} from "./chunk-BAMRVMWH.mjs";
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
  quotaGroup,
  stripSenderHeader
} from "./chunk-2QVKKKRZ.mjs";
import {
  KIND_LINE,
  SENDER_LINE,
  TASK_LINE
} from "./chunk-6RCMHGIC.mjs";
import {
  accountsFile,
  home,
  stateRoot,
  usageLog
} from "./chunk-2PWBDHSI.mjs";

// plugins/agent-pm-kit/lib/quota/parse.ts
import { createHash } from "node:crypto";
import fs from "node:fs";
var PRICE = { fable: [8, 40, 0.2], opus: [4, 20, 0.2], sonnet: [2, 10, 0.1], haiku: [0.1, 0.5, 0.01] };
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
function cost(fam, [input, output, read2, w5m, w1h]) {
  const [i, o, cr] = PRICE[fam], [limit, mult] = PRICE_TIER[fam] ?? [Infinity, 1];
  const k = input + read2 + w5m + w1h > limit ? mult : 1;
  return k * (input * i + output * o + read2 * cr + w5m * i * CACHE_WRITE_5M_MULT + w1h * i * CACHE_WRITE_1H_MULT) / 1e6;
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
      const [head2, tail3] = edges(old.off);
      if (head2 === old.head && tail3 === old.tail) ({ off, data } = old);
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
    const [head, tail2] = edges(off);
    return { size, mtime_ns, off, head, tail: tail2, data };
  } finally {
    fs.closeSync(fd);
  }
}

// plugins/agent-pm-kit/lib/quota/lib.ts
import fs6 from "node:fs";
import path4 from "node:path";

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

// plugins/agent-pm-kit/lib/lines-backward.ts
import fs3 from "node:fs";
var BLOCK_BYTES = 1 << 16;
var TAIL_BYTES = 4 << 20;
function* linesBackward(file) {
  const fd = fs3.openSync(file, "r");
  try {
    const size = fs3.fstatSync(fd).size;
    let rest = [], ended = false;
    for (let pos = size; pos > 0; ) {
      const n = Math.min(pos, BLOCK_BYTES), buf = Buffer.alloc(n);
      pos -= n;
      fs3.readSync(fd, buf, 0, n, pos);
      let end = n;
      for (let nl = buf.lastIndexOf(10); nl >= 0; nl = end > 0 ? buf.lastIndexOf(10, end - 1) : -1) {
        const line2 = Buffer.concat([buf.subarray(nl + 1, end), ...rest]).toString("utf8");
        if (line2) yield { line: line2, ended, fromEnd: size - pos };
        [rest, ended, end] = [[], true, nl];
      }
      rest.unshift(buf.subarray(0, end));
    }
    const line = Buffer.concat(rest).toString("utf8").replace(/^\uFEFF/, "");
    if (line) yield { line, ended, fromEnd: size };
  } finally {
    fs3.closeSync(fd);
  }
}
function* tail(file) {
  for (const { line, fromEnd } of linesBackward(file)) {
    yield line;
    if (fromEnd > TAIL_BYTES) return;
  }
}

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
    const msg = d.message, u = isObj(msg) ? msg.usage : null, fam = isObj(msg) ? family(msg.model) : null, t = epoch(d.timestamp);
    if (!isObj(u) || !Object.keys(u).length || fam === null || t === null) return;
    const w1h = u.cache_creation?.ephemeral_1h_input_tokens ?? 0;
    into.recs.push([msg.id ?? null, d.requestId ?? null, t, fam, [u.input_tokens ?? 0, u.output_tokens ?? 0, u.cache_read_input_tokens ?? 0, (u.cache_creation_input_tokens ?? 0) - w1h, w1h]]);
  }
};

// plugins/agent-pm-kit/lib/platform/codex-usage.ts
import path2 from "node:path";
var CODEX_LIMIT_ID = "codex";
var WINDOW_QUOTA = { 300: "5h", 10080: "7d" };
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
  const [i, o, c] = rates[input + cached > CODEX_TIER_TOKENS ? 1 : 0];
  return (input * i + output * o + cached * c) / 1e6;
}
var rolloutSpend = ({ usage, models }) => usage.map(([id, t, turn, tokens]) => {
  const model = models[turn] ?? null;
  return { id, t, model, tokens, usd: codexCost(model, tokens) };
});
var ROLLOUT_DIRS = ["sessions", "archived_sessions"];
var rollouts = async (root) => (await Promise.all(ROLLOUT_DIRS.map((d) => filesUnder(path2.join(root, d), (name) => name.startsWith("rollout-") && name.endsWith(".jsonl"))))).flat().sort((a, b) => a.file < b.file ? -1 : 1);
function readingWindows(limits) {
  const out = {};
  for (const w of [limits.primary, limits.secondary]) {
    const quota = WINDOW_QUOTA[w?.window_minutes];
    if (quota) out[quota] ??= [w.used_percent ?? null, w.resets_at ?? null];
  }
  return out;
}
var tokenCount = (d) => d?.type === "event_msg" && isObj(d.payload) && d.payload.type === "token_count" ? d.payload : null;
function readingOf(d) {
  const limits = tokenCount(d)?.rate_limits, t = epoch(d?.timestamp);
  if (!isObj(limits) || limits.limit_id !== CODEX_LIMIT_ID || t === null) return null;
  const windows = readingWindows(limits);
  return Object.keys(windows).length ? { t, windows } : null;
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

// plugins/agent-pm-kit/lib/quota/parse-t3.ts
import fs4 from "node:fs";
var BUSY_MS = 5e3;
var TURNS = `select t.provider_turn_id id, t.thread_id thread, t.started_at start, t.completed_at end, t.payload_json payload, r.payload_json run
from orchestration_v2_projection_run_attempts a
join orchestration_v2_projection_provider_turns t on t.run_attempt_id = a.attempt_id
join orchestration_v2_projection_runs r on r.run_id = a.run_id
where a.provider_instance_id = ? order by t.started_at, t.provider_turn_id`;
var TITLE = "select title from orchestration_v2_projection_threads where thread_id = ?";
var FIRST = "select payload_json payload from orchestration_v2_projection_messages where thread_id = ? and role = 'user' order by created_at limit 1";
function tokensOf(u) {
  const cached = u.cachedInputTokens ?? 0, made = u.cacheCreationTokens ?? 0;
  return [u.inputTokens - cached - made, u.outputTokens, cached, made, 0];
}
var sqliteOf = () => process.getBuiltinModule?.("node:sqlite");
var unreadReason = (db) => fs4.existsSync(db) && !sqliteOf() ? `T3 usage not read: needs Node 22.13 or newer (node:sqlite), this is ${process.versions.node}` : null;
function loadTurns(db, instance) {
  const threads = /* @__PURE__ */ new Map();
  if (!fs4.existsSync(db)) return { turns: [], threads, unread: null };
  const sqlite = process.getBuiltinModule?.("node:sqlite");
  if (!sqlite) return { turns: [], threads, unread: `T3 usage not read: needs Node 22.13 or newer (node:sqlite), this is ${process.versions.node}` };
  const c = new sqlite.DatabaseSync(db, { readOnly: true });
  try {
    c.exec(`pragma busy_timeout = ${BUSY_MS}`);
    const turns = /* @__PURE__ */ new Map();
    for (const r of c.prepare(TURNS).all(instance)) {
      const u = JSON.parse(r.payload).turnTokenUsage ?? {}, status = u.usageStatus || "none";
      turns.set(r.id, { id: r.id, t: epoch(r.end ?? r.start) ?? 0, thread: r.thread, model: JSON.parse(r.run).modelSelection?.model ?? null, status, tokens: status === "complete" ? tokensOf(u) : null });
    }
    const title = c.prepare(TITLE), first = c.prepare(FIRST);
    for (const { thread } of turns.values()) {
      if (threads.has(thread)) continue;
      const msg = first.get(thread);
      threads.set(thread, { title: String(title.get(thread)?.title ?? ""), first: msg ? JSON.parse(msg.payload).text ?? "" : "" });
    }
    return { turns: [...turns.values()], threads, unread: null };
  } finally {
    c.close();
  }
}

// plugins/agent-pm-kit/lib/quota/store.ts
import { createHash as createHash2 } from "node:crypto";
import fs5 from "node:fs";
import path3 from "node:path";
var PARSER_VERSION = 2;
var NUMERIC_VERSION = 2;
var TRANSCRIPT_VERSION = 1;
var storeDir = () => path3.join(stateRoot(), "cache", "quota-report", "v3");
var sha256 = (s) => createHash2("sha256").update(s).digest("hex");
var entryFile = (source) => {
  const k = sha256(source);
  return path3.join(storeDir(), k.slice(0, 2), `${k.slice(0, 32)}.json`);
};
var memoFile = (key) => path3.join(storeDir(), "memo", `${key}.json`);
function read(file) {
  try {
    return parseJson(fs5.readFileSync(file, "utf8"));
  } catch {
    return void 0;
  }
}
var refused = false;
function write(file, value) {
  try {
    fs5.mkdirSync(path3.dirname(file), { recursive: true });
    writeFileAtomic(file, JSON.stringify(value));
  } catch (e) {
    if (!refused) process.stderr.write(`quota store not written (${file}): ${e.message}
`);
    refused = true;
  }
}
var READS = 64;
async function parsed({ file: source, size, mtime_ns }, parser) {
  const file = entryFile(source), tag = `${parser.name}-${PARSER_VERSION}`, stored = parseJson(await fs5.promises.readFile(file, "utf8").catch(() => ""));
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
        if (now - fs5.statSync(file).mtimeMs / 1e3 > MEMO_KEEP_S / 4) fs5.utimesSync(file, now, now);
      } catch {
      }
      return hit.result;
    }
    const result = fn(...args);
    if (exact(result) !== void 0) write(file, { result });
    return result;
  };
}
function memoOfFile(name, version, fn) {
  const kept = memo(name, version, (file, _size, _mtime_ns, ...args) => fn(file, ...args));
  return (file, ...args) => {
    const s = fs5.statSync(file, { bigint: true, throwIfNoEntry: false });
    return s ? kept(file, String(s.size), String(s.mtimeNs), ...args) : fn(file, ...args);
  };
}
var SWEEP_EVERY_S = 86400;
var HEAD_BYTES = 8192;
function sourceOf(file) {
  const fd = fs5.openSync(file, "r");
  try {
    const head = Buffer.alloc(HEAD_BYTES), n = fs5.readSync(fd, head, 0, HEAD_BYTES, 0), m = /^\{"path":("(?:[^"\\]|\\.)*")/.exec(head.toString("utf8", 0, n));
    return m ? JSON.parse(m[1]) : null;
  } finally {
    fs5.closeSync(fd);
  }
}
function sweep(now = Date.now() / 1e3) {
  let removed = 0;
  const each = (dir, wanted, stale) => {
    let names2 = [];
    try {
      names2 = fs5.readdirSync(dir);
    } catch {
    }
    for (const file of names2.filter((n) => wanted.test(n)).map((n) => path3.join(dir, n))) {
      try {
        if (stale(file)) {
          fs5.unlinkSync(file);
          removed++;
        }
      } catch {
      }
    }
  };
  const older = (s) => (file) => now - fs5.statSync(file).mtimeMs / 1e3 > s;
  const store = storeDir();
  let parts = [];
  try {
    parts = fs5.readdirSync(store).filter((n) => /^[0-9a-f]{2}$/.test(n));
  } catch {
  }
  for (const part of parts)
    each(path3.join(store, part), /\.json$/, (file) => {
      const source = sourceOf(file);
      return source === null || !fs5.existsSync(source);
    });
  each(path3.join(store, "memo"), /\.json$/, older(MEMO_KEEP_S));
  each(path3.dirname(store), /^cache\.bin(\.lock)?$/, older(SWEEP_EVERY_S));
  return removed;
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
  return "used7" in r && numOrNone(r.used7) && numOrNone(r.used5) && (r.scoped == null || isObj(r.scoped));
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
  const out = /* @__PURE__ */ new Map();
  for (const r of loadWindows(since, log)) {
    const quota = Object.hasOwn(WINDOW_QUOTAS, r.window) ? WINDOW_QUOTAS[r.window] : void 0;
    if (!quota) throw new Error(`antigravity: window ${JSON.stringify(r.window)} has no quota key`);
    const key = `${r.t} ${r.group}`, row = out.get(key) ?? { t: r.t, platform, acct: r.group, used5: null, reset5: null, used7: null, reset: null };
    row[QUOTAS[quota].used] = r.used_pct ?? null;
    row[QUOTAS[quota].reset] = r.reset_t ?? null;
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
  const fd = fs6.openSync(file, "a+");
  try {
    const { size } = fs6.fstatSync(fd), last = Buffer.alloc(1);
    const torn = size > 0 && fs6.readSync(fd, last, 0, 1, size - 1) === 1 && last[0] !== 10;
    fs6.writeSync(fd, Buffer.from((torn ? "\n" : "") + rows.map((r) => `${JSON.stringify(r)}
`).join("")));
  } finally {
    fs6.closeSync(fd);
  }
}
function appendLocked(file, rows, waitMs = LOCK_WAIT_MS) {
  fs6.mkdirSync(path4.dirname(file), { recursive: true });
  locked(`${file}.lock`, () => appendRows(file, rows), waitMs);
}
var sameWindow = (a, b) => (a ?? null) === (b ?? null) || a != null && b != null && Math.abs(a - b) <= RESET_JITTER_S;
function linearPct(quota, reset, now) {
  return reset == null || reset <= now ? null : clamp(100 * (now - (reset - WINDOW_S[quota])) / WINDOW_S[quota]);
}
function evenShare(reset, now, resetAt = null) {
  if (resetAt === null || reset == null) return linearPct("7d", reset, now);
  const start = reset - WINDOW_S["7d"];
  return clamp(100 * (now - start) / Math.max(resetAt - start, 1));
}
var REFILL_NOISE_PCT = 1;
function refilled(a, b, quota) {
  const { used, reset, meter } = QUOTAS[quota], u0 = a[meter] ?? a[used], u1 = b[meter] ?? b[used];
  return u0 != null && u1 != null && sameWindow(a[reset], b[reset]) && u1 < u0 - REFILL_NOISE_PCT;
}
var sameSpan = (r, prev, quota) => (r.acct ?? null) === (prev.acct ?? null) && sameWindow(r[QUOTAS[quota].reset], prev[QUOTAS[quota].reset]) && !refilled(prev, r, quota);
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
    v = parseJson(fs6.readFileSync(accountsFile(), "utf8").replace(/^\uFEFF/, ""))?.accounts;
  } catch {
  }
  return isObj(v) ? v : {};
}
var windowResetSince = (ref, latest) => ref != null && latest != null && !sameWindow(ref, latest) && latest > ref;
function banksSpent(rows, platform) {
  const seen = rows.filter((r) => r.used7 != null && r.reset != null);
  return seen.slice(1).filter((b, i) => {
    const a = seen[i];
    return platform === "codex" ? !sameWindow(a.reset, b.reset) && b.t < a.reset - RESET_JITTER_S : refilled(a, b, "7d");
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
    const share = evenShare(rd.reset, now, resetPlan(entries, acct, now, rows[acct]).resetAt);
    if (share === null || rd.used > share) continue;
    dropOverride(entries, acct);
    changed = true;
    if (!Object.keys(entries[acct]).length) delete entries[acct];
  }
  return changed;
}
var canonPlan = (v) => typeof v === "string" ? v.replace(/[\s_-]+/g, "").toLowerCase() || null : null;
var detectedPlan = (acct) => canonPlan(acct === CODEX_ACCT ? latest7d([acct], "codex")[acct]?.row?.plan : candidates().find((c) => c.acct === acct && c.tier)?.tier);
var planOf = (pol, acct) => acct === null ? null : canonPlan(pol[acct]?.plan) ?? detectedPlan(acct);
function planKey(pol, acct) {
  const plan = planOf(pol, acct);
  return plan === null ? `unknown-${acct}` : acct === CODEX_ACCT ? `${CODEX_ACCT}-${plan}` : plan;
}
function byPlan(items, pol) {
  const keys = /* @__PURE__ */ new Map(), out = /* @__PURE__ */ new Map();
  for (const x of items) {
    const acct = x.acct ?? null, key = keys.get(acct) ?? planKey(pol, acct);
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
    text2 = fs6.readFileSync(file, "utf8");
  } catch {
    return;
  }
  for (const l of text2.replace(/^\uFEFF/, "").split("\n")) {
    const r = parseJson(l);
    if (isObj(r)) yield r;
  }
}
var sessionAcct = () => path4.join(stateRoot(), "session-acct.jsonl");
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
        const acct = byDir.get(path4.basename(dir));
        if (acct) {
          for (const r of jsonl(path4.join(dir, "history.jsonl"))) if (r.sessionId && !history.has(r.sessionId)) history.set(r.sessionId, acct);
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
  const seen = /* @__PURE__ */ new Set(), out = [], remote = path4.join(stateRoot(), "quota-remote");
  for (const cfg of [...first ? [first] : [], ...candidates().map((c) => c.dir)]) {
    const dir = path4.join(cfg, "projects");
    let real = path4.resolve(dir);
    try {
      real = fs6.realpathSync.native(dir);
    } catch {
    }
    if (!seen.has(real)) out.push({ machine: LOCAL, dir });
    seen.add(real);
  }
  let hosts = [];
  try {
    hosts = fs6.readdirSync(remote).sort().filter((h) => fs6.statSync(path4.join(remote, h)).isDirectory());
  } catch {
  }
  return [...out, ...hosts.map((h) => ({ machine: h, dir: path4.join(remote, h) }))];
}
async function claudeUsage(since = 0, { roots = usageRoots(), resolve = accountMap().resolve, threads = sessionThreads() } = {}) {
  const recs = [], sessions = /* @__PURE__ */ new Map(), seen = /* @__PURE__ */ new Set(), uses = /* @__PURE__ */ new Map(), results = /* @__PURE__ */ new Map();
  const listed = await Promise.all(roots.map(({ dir }) => filesUnder(dir, (name) => name.endsWith(".jsonl"))));
  for (const [i, { machine, dir }] of roots.entries())
    for await (const [file, e] of parses(
      listed[i].filter((s) => s.mtime >= since),
      transcriptParser
    )) {
      const rel = path4.relative(dir, file).split(path4.sep), child = rel.includes("subagents"), id = path4.basename(file, ".jsonl"), parent = child ? rel[1] ?? null : null;
      const s = { project: machine === LOCAL ? rel[0] : `remote:${machine}/${rel[0]}`, machine, child, parent, title: e.custom_title ?? e.summary, prompt: e.prompt, first: e.first, delegated: false, scope: "main", id, acct: null, ...NO_TASK };
      for (const [k, v] of Object.entries(e.uses)) uses.set(k, v);
      for (const [k, v] of Object.entries(e.results)) results.set(k, v);
      for (const [msg, request, t, fam, tokens] of e.recs) {
        const key = `${msg} ${request}`;
        if (seen.has(key)) continue;
        seen.add(key);
        if (t < since) continue;
        s.acct = resolve(parent ?? id, t);
        recs.push({ t, fam, path: file, tokens, usd: cost(fam, tokens), acct: s.acct });
      }
      sessions.set(file, s);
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
  return { recs, sessions, left: {}, unread: null };
}
var PROMPT_CHARS2 = 160;
var session = (id, first, title, project, scope, parent) => {
  const s = { project, machine: LOCAL, child: scope === "subagent", parent, title, prompt: first.slice(0, PROMPT_CHARS2), first, delegated: scope === "delegated", scope, id, acct: null, ...NO_TASK };
  return isWorkerSession(s) ? { ...s, ...workerTags(first) } : s;
};
function codexAuthMode(root = configDir()) {
  try {
    const v = JSON.parse(fs6.readFileSync(path4.join(root, "auth.json"), "utf8")).auth_mode;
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
  for await (const [file, e] of parses(
    (await rollouts(root)).filter((s) => s.mtime >= since),
    rolloutParser
  )) {
    for (const { id, t, model, tokens, usd } of rolloutSpend(e)) {
      if (id !== null && seen.has(id)) continue;
      if (id !== null) seen.add(id);
      if (t < since) continue;
      recs.push({ t, fam: model ?? NO_TURN, path: file, tokens, usd: isFree(model, t, auth) ? 0 : usd, acct: CODEX_ACCT });
      if (sessions.has(file)) continue;
      const m = e.meta, scope = rolloutScope(e), review = scope === "guardian";
      sessions.set(file, session(m.id || path4.basename(file), review ? "" : m.first, review ? m.thread_source : "", m.project, scope, m.parent));
    }
  }
  return { recs, sessions, left: {}, unread: null };
}
var T3_PRICE = {
  "gemini-4-neon": [3, 15, 0.15, 0, 0],
  "gemini-4-hydrogen": [1.5, 7.5, 0.075, 0, 0],
  "gemini-3.8-flash": [0.75, 3.75, 0.075, 0, 0]
  // introductory until 2026-12-31 (from 2027-01-01: 1.5, 7.5, 0.15)
};
function t3Usage(since = 0, { db = path4.join(home(), ".t3", "userdata", "statev2.sqlite"), prices = T3_PRICE } = {}) {
  const { turns, threads, unread } = loadTurns(db, "antigravity"), out = { recs: [], sessions: /* @__PURE__ */ new Map(), left: {}, unread };
  for (const x of turns) {
    if (x.t < since) continue;
    if (!x.tokens) {
      out.left[x.status] = (out.left[x.status] ?? 0) + 1;
      continue;
    }
    const fam = x.model ?? NO_TURN, price = prices[fam], th = threads.get(x.thread);
    out.recs.push({ t: x.t, fam, path: x.thread, tokens: x.tokens, usd: price ? x.tokens.reduce((s, n, i) => s + n * price[i], 0) / 1e6 : null, acct: quotaGroup(fam) });
    out.sessions.set(x.thread, session(x.thread.split("%3A").at(-1), th.first, th.title, "T3", x.thread.startsWith(T3_DELEGATED_PREFIX) ? "delegated" : "main", null));
  }
  return out;
}
var loadUsage = async (since = 0, platform = DEFAULT_PLATFORM) => platform === "codex" ? codexUsage(since) : platform === "antigravity" ? t3Usage(since) : claudeUsage(since);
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
var spendBuckets = (recs) => bucket(recs, (r) => r.usd === null ? [] : [[r.fam, r.usd]]);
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
    const ts = span.map((r) => r.t), first = ts[0], last = ts.at(-1);
    const near = (b) => {
      const i = lowerBound(ts, b);
      return span[lowerBound(ts, i === ts.length || i > 0 && b - ts[i - 1] <= ts[i] - b ? ts[i - 1] : ts[i])];
    };
    for (let h = Math.floor(first / 3600) * 3600; h < last; h += 3600) {
      const a = near(h), b = near(h + 3600);
      if (Math.abs(a.t - h) <= ALIGN_TOL_S && Math.abs(b.t - h - 3600) <= ALIGN_TOL_S) {
        out.ivs.push([h, h + 3600, spendIn(spend, h / 60, h / 60 + 60), b[used] - a[used]]);
        continue;
      }
      const why = h < first - ALIGN_TOL_S ? "partial clock hour: window starts mid-hour (reset)" : h + 3600 > last + ALIGN_TOL_S ? k === spans.length - 1 ? "open: current clock hour" : "partial clock hour: cut by quota reset" : `sample gap > ${ALIGN_TOL_S} s at an hour boundary`;
      out.skipped.push({ t0: Math.max(h, first), t1: Math.min(h + 3600, last), why });
    }
  });
  return out;
}
function stretches(rows, spend, quota, window) {
  const { used } = QUOTAS[quota], out = { ivs: [], skipped: [] };
  let start = null, prev = null;
  const cutShort = (why) => {
    if (start && prev !== start) out.skipped.push({ t0: start.t, t1: prev.t, why });
  };
  for (const r of rows) {
    if (r[used] == null) continue;
    if (!start || !sameWindow(r[QUOTAS[quota].reset], start[QUOTAS[quota].reset]) || !sameSpan(r, prev, quota)) {
      cutShort("cut by quota reset (< window)");
      start = prev = r;
      continue;
    }
    prev = r;
    if (r.t - start.t < window) continue;
    out.ivs.push([start.t, r.t, spendIn(spend, Math.floor(start.t / 60), Math.floor(r.t / 60)), r[used] - start[used]]);
    start = r;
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
  linesBackward,
  tail,
  PRICE,
  CACHE_WRITE_5M_MULT,
  CACHE_WRITE_1H_MULT,
  TOKEN_TYPES,
  FAMILIES,
  family,
  offeredFamily,
  cost,
  isObj,
  parseJson,
  epoch,
  cut,
  CODEX_LIMIT_ID,
  CODEX_PRICE,
  CODEX_FREE,
  rolloutParser,
  rolloutSpend,
  rollouts,
  readingWindows,
  readingOf,
  contextOf,
  ROUND_SD,
  HUBER_C,
  OUTLIER_K,
  ROUND_BOUND,
  OTHER_TAIL_K,
  OTHER_LOCAL_SHARE,
  FLAG_REASON,
  EXCLUDE,
  huber,
  flag,
  TREND_SPAN_S,
  RATIO_MIN_DPCT,
  unreadReason,
  TRANSCRIPT_VERSION,
  parses,
  memoOfFile,
  SWEEP_EVERY_S,
  sweep,
  DEFAULT_PLATFORM,
  QUOTAS,
  WINDOW_S,
  WINDOW_QUOTAS,
  FABLE_ALLOWANCE_PCT,
  SCOPED_FABLE,
  LOCAL,
  lowerBound,
  rowPlatform,
  logRows,
  logByPlatform,
  loadSamples,
  loadWindows,
  loadMeters,
  latest7d,
  appendRows,
  appendLocked,
  sameWindow,
  linearPct,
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
  T3_PRICE,
  t3Usage,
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
  ratioBand2 as ratioBand,
  stamp,
  parseSince
};
//# sourceMappingURL=chunk-SYH6ITXW.mjs.map
