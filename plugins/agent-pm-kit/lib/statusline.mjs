import "../chunks/chunk-JLRO7XXL.mjs";
import {
  acquire,
  release,
  writeFileAtomic
} from "../chunks/chunk-ENPIDIIG.mjs";
import {
  configDir2 as configDir
} from "../chunks/chunk-2QVKKKRZ.mjs";
import "../chunks/chunk-6RCMHGIC.mjs";
import "../chunks/chunk-MSMOFQSU.mjs";
import "../chunks/chunk-5IZVCS4I.mjs";
import "../chunks/chunk-2PWBDHSI.mjs";
import "../chunks/chunk-FLGC65SR.mjs";

// plugins/agent-pm-kit/lib/statusline-core.ts
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
var KEPT = ["scoped", "scoped_weekly", "banked", "banked_at", "bank_tried_at"];
var ESC = "\x1B";
var C = {
  blue: `${ESC}[38;2;0;153;255m`,
  orange: `${ESC}[38;2;255;176;85m`,
  green: `${ESC}[38;2;0;175;80m`,
  cyan: `${ESC}[38;2;86;182;194m`,
  red: `${ESC}[38;2;255;85;85m`,
  yellow: `${ESC}[38;2;230;200;0m`,
  white: `${ESC}[38;2;220;220;220m`,
  magenta: `${ESC}[38;2;180;140;255m`,
  dim: `${ESC}[2m`,
  reset: `${ESC}[0m`
};
var SEP = ` ${C.dim}\u2502${C.reset} `;
var CONTEXT_DEFAULT = 2e5;
var STALE_AFTER_S = 300;
var SKIP_PERMS = "--dangerously-skip-permissions";
var NO_GIT = { branch: "", dirty: "" };
var long = (v) => {
  const n = Math.trunc(Number(v));
  return Number.isFinite(n) ? n : 0;
};
var hasPct = (w) => w != null && w.used_percentage != null;
var pctColor = (p) => p >= 90 ? C.red : p >= 70 ? C.yellow : p >= 50 ? C.orange : C.green;
function roundHalfEven(x) {
  const f = Math.floor(x);
  const d = x - f;
  if (d !== 0.5) return d < 0.5 ? f : f + 1;
  return f % 2 === 0 ? f : f + 1;
}
function tokens(n) {
  if (n < 1e3) return String(n);
  if (n % 500 === 250) {
    let t = Math.floor(n / 100);
    if (t % 2 === 1) t++;
    return `${Math.floor(t / 10)}.${t % 10}k`;
  }
  return `${(n / 1e3).toFixed(1)}k`;
}
function elapsedText(s) {
  if (s >= 3600) return `${Math.floor(s / 3600)}h${Math.floor(s % 3600 / 60)}m`;
  if (s >= 60) return `${Math.floor(s / 60)}m`;
  return `${s}s`;
}
function bar(p) {
  const c = Math.min(100, Math.max(0, p));
  const filled = Math.floor(c * 10 / 100);
  return `${pctColor(c)}${"\u25CF".repeat(filled)}${C.dim}${"\u25CB".repeat(10 - filled)}${C.reset}`;
}
var hmFmt;
var monFmt;
function resetText(epoch, withDate) {
  hmFmt ??= new Intl.DateTimeFormat("en-US", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const d = new Date(epoch * 1e3);
  if (!withDate) return hmFmt.format(d);
  monFmt ??= new Intl.DateTimeFormat("en-US", { month: "short" });
  return `${monFmt.format(d).toLowerCase()} ${d.getDate()}, ${hmFmt.format(d)}`;
}
function rateLine(label, pad, w, withDate, tag, now) {
  const head = `${C.white}${label}${C.reset}${pad}`;
  const ep = w?.resets_at ? long(w.resets_at) : 0;
  if (!hasPct(w) || ep > 0 && ep <= now) return `${head}${C.dim}${"\u25CB".repeat(10)}${C.reset} ${C.dim}   -${C.reset}`;
  const p = roundHalfEven(Number(w.used_percentage));
  let line = `${head}${bar(p)} ${pctColor(p)}${String(p).padStart(3)}%${C.reset}`;
  if (ep > 0) line += ` ${C.dim}\u27F3${C.reset} ${C.white}${resetText(ep, withDate)}${C.reset}`;
  if (tag) line += ` ${C.dim}\u29D7 ${tag}${C.reset}`;
  return line;
}
function staleTag(win, fileWritten, now) {
  const at = win?.written_at ? win.written_at : fileWritten;
  if (!at) return "";
  const age = now - long(at);
  return age > STALE_AFTER_S ? elapsedText(age) : "";
}
function snapWindow(stdinWin, fileWin, fileWritten, now) {
  if (hasPct(stdinWin)) return { used_percentage: stdinWin.used_percentage, resets_at: stdinWin.resets_at ?? null, written_at: now };
  if (hasPct(fileWin) && fileWin.resets_at && long(fileWin.resets_at) > now) {
    return { used_percentage: fileWin.used_percentage, resets_at: fileWin.resets_at, written_at: (fileWin.written_at ? fileWin.written_at : fileWritten) ?? null };
  }
  return null;
}
var leafOf = (cwd) => cwd.split(/[\\/]+/).filter(Boolean).pop() || cwd;
function gitState(cwd) {
  try {
    if (!fs.statSync(cwd).isDirectory()) return NO_GIT;
  } catch {
    return NO_GIT;
  }
  let text;
  try {
    text = execFileSync("git", ["-C", cwd, "--no-optional-locks", "status", "--porcelain=v2", "--branch"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], windowsHide: true, maxBuffer: 1 << 28, timeout: 5e3 });
  } catch {
    return NO_GIT;
  }
  let branch = "";
  let dirty = "";
  for (const ln of text.split("\n")) {
    if (ln.startsWith("# branch.head ")) {
      const h = ln.slice(14);
      if (h !== "(detached)") branch = h;
    } else if (ln && !ln.startsWith("#")) {
      dirty = "*";
    }
  }
  return { branch, dirty };
}
function ancestorArgs(psText, ppid) {
  const parent = /* @__PURE__ */ new Map();
  for (const ln of psText.split("\n")) {
    const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(ln);
    if (m) parent.set(Number(m[1]), { ppid: Number(m[2]), args: m[3] });
  }
  const out = [];
  let pid = ppid;
  for (let i = 0; i < 8 && pid > 1 && parent.has(pid); i++) {
    const p = parent.get(pid);
    out.push(p.args);
    pid = p.ppid;
  }
  return out;
}
function parentArgs() {
  if (process.platform === "win32") return [];
  try {
    return ancestorArgs(execFileSync("ps", ["-A", "-o", "pid=,ppid=,args="], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], windowsHide: true, timeout: 2e3 }), process.ppid);
  } catch {
    return [];
  }
}
function parseObject(text) {
  try {
    const v = JSON.parse(text.replace(/^﻿/, ""));
    return v && typeof v === "object" && !Array.isArray(v) ? v : null;
  } catch {
    return null;
  }
}
function readJson(file) {
  try {
    return parseObject(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}
function render({ raw = "", dir, now, fallbackCwd = process.cwd(), ancestors = () => [], git = gitState }) {
  if (!raw.trim()) return { out: "Claude", usage: null };
  const j = parseObject(raw);
  const model = j?.model?.display_name ? String(j.model.display_name) : "Claude";
  let size = long(j?.context_window?.context_window_size);
  if (size <= 0) size = CONTEXT_DEFAULT;
  const cu = j?.context_window?.current_usage;
  const inTok = long(cu?.input_tokens);
  const cacheCreate = long(cu?.cache_creation_input_tokens);
  const cacheRead = long(cu?.cache_read_input_tokens);
  const outTok = long(cu?.output_tokens);
  const current = inTok + cacheCreate + cacheRead;
  const pctUsed = Math.floor(current * 100 / size);
  const settings = readJson(path.join(dir, "settings.json"));
  const effort = settings?.effortLevel ? String(settings.effortLevel) : "default";
  const effortSeg = effort === "high" ? `${C.magenta}\u25CF ${effort}${C.reset}` : effort === "low" ? `${C.dim}\u25D4 ${effort}${C.reset}` : `${C.dim}\u25D1 ${effort}${C.reset}`;
  const cwd = j?.cwd ? String(j.cwd) : j?.workspace?.current_dir ? String(j.workspace.current_dir) : fallbackCwd;
  const leaf = leafOf(cwd);
  const { branch, dirty } = git(cwd);
  let elapsed = null;
  const start = j?.session?.start_time;
  if (start && start !== "null") {
    const ms = Date.parse(String(start));
    if (Number.isFinite(ms)) elapsed = now - Math.floor(ms / 1e3);
  } else if (j?.cost?.total_duration_ms) {
    elapsed = Math.floor(long(j.cost.total_duration_ms) / 1e3);
  }
  const skip = ancestors().some((a) => a.includes(SKIP_PERMS)) ? "\u26A1  " : "";
  let line1 = `${C.blue}${model}${C.reset}` + SEP + `\u270D\uFE0F ${pctColor(pctUsed)}${pctUsed}%${C.reset} ${C.dim}(${C.reset}${C.white}${tokens(current)}${C.reset}${C.dim}/${C.reset}${C.white}${tokens(size)}${C.reset}${C.dim})${C.reset}` + SEP + `\u267B\uFE0F ${C.white}${tokens(cacheRead)}${C.reset} \u270E ${C.white}${tokens(inTok + cacheCreate)}${C.reset} \u2192 ${C.white}${tokens(outTok)}${C.reset}` + SEP + `${skip}${C.cyan}${leaf}${C.reset}`;
  if (branch) line1 += ` ${C.green}(${branch}${C.red}${dirty}${C.green})${C.reset}`;
  if (elapsed !== null) line1 += SEP + `${C.dim}\u23F1 ${C.reset}${C.white}${elapsedText(elapsed)}${C.reset}`;
  line1 += SEP + effortSeg;
  const file = readJson(path.join(dir, "usage-now.json"));
  const rl = j?.rate_limits;
  const five = hasPct(rl?.five_hour) ? rl.five_hour : file?.five_hour;
  const seven = hasPct(rl?.seven_day) ? rl.seven_day : file?.seven_day;
  const rateLines = [];
  if (five?.used_percentage != null || seven?.used_percentage != null) {
    const fiveTag = hasPct(rl?.five_hour) ? "" : staleTag(five, file?.written_at, now);
    const sevenTag = hasPct(rl?.seven_day) ? "" : staleTag(seven, file?.written_at, now);
    rateLines.push(rateLine("current", " ", five, false, fiveTag, now));
    rateLines.push(rateLine("weekly", "  ", seven, true, sevenTag, now));
  }
  let out = line1;
  if (rateLines.length) out += `

${rateLines.join("\n")}`;
  let usage = null;
  if (rl && typeof rl === "object") {
    usage = {
      five_hour: snapWindow(rl.five_hour, file?.five_hour, file?.written_at, now),
      seven_day: snapWindow(rl.seven_day, file?.seven_day, file?.written_at, now),
      written_at: now,
      session_id: j?.session_id ?? null,
      source: "statusline"
    };
    for (const k of KEPT) if (file && k in file) usage[k] = file[k];
  }
  return { out, usage };
}
function writeUsage(file, usage) {
  try {
    writeFileAtomic(file, JSON.stringify(usage));
  } catch {
  }
}
function main() {
  let raw = "";
  try {
    raw = fs.readFileSync(0, "utf8");
  } catch {
  }
  const dir = configDir();
  const file = path.join(dir, "usage-now.json");
  const lock = `${file}.lock`;
  let held = false;
  try {
    held = acquire(lock);
  } catch {
  }
  try {
    const { out, usage } = render({ raw, dir, now: Math.floor(Date.now() / 1e3), ancestors: parentArgs });
    if (usage && held) writeUsage(file, usage);
    process.stdout.write(out);
  } finally {
    if (held) release(lock);
  }
}

// plugins/agent-pm-kit/lib/statusline.mjs
main();
//# sourceMappingURL=statusline.mjs.map
