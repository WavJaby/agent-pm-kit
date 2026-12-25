// SPDX-License-Identifier: MIT
// Claude Code statusLine: rows, glyphs, colours, rounding, stale marks, usage-now.json write.
// Laptop row: ⚡ before the directory when an ancestor runs with --dangerously-skip-permissions (POSIX only: no cheap read on Windows).
// Not implemented: extra-usage row and its API/OAuth fallback; Waybar quota-graph file.
// Entry: launch.mjs `statusline` (state root) or `node lib/statusline.mjs`. Output has no trailing newline.
// usage-now.json keeps KEPT from quota/sample-claude.ts: without scoped* per-model limits vanish until the next poll; without the bank keys the hourly bank read reruns each poll (the endpoint answers 429).
// Fixtures: tests/fixtures/statusline/cases.json (recorded with the clock pinned); tests/test_statusline.mjs compares.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { acquire, release, writeFileAtomic } from "./lockfile.ts";
import { configDir as claudeConfigDir } from "./platform/claude.ts";

const KEPT = ["scoped", "scoped_weekly", "banked", "banked_at", "bank_tried_at"]; // quota/sample-claude.ts fields the statusLine has no source for

const ESC = "\u001b";
type GitState = { branch: string; dirty: string };
type JsonObject = Record<string, any>;
const C = {
  blue: `${ESC}[38;2;0;153;255m`,
  orange: `${ESC}[38;2;255;176;85m`,
  green: `${ESC}[38;2;0;175;80m`,
  cyan: `${ESC}[38;2;86;182;194m`,
  red: `${ESC}[38;2;255;85;85m`,
  yellow: `${ESC}[38;2;230;200;0m`,
  white: `${ESC}[38;2;220;220;220m`,
  magenta: `${ESC}[38;2;180;140;255m`,
  dim: `${ESC}[2m`,
  reset: `${ESC}[0m`,
};
const SEP = ` ${C.dim}│${C.reset} `;
const CONTEXT_DEFAULT = 200000;
const STALE_AFTER_S = 300; // = quota/sample-claude.ts --max-age default (seconds)
const SKIP_PERMS = "--dangerously-skip-permissions";
const NO_GIT: GitState = { branch: "", dirty: "" };

const long = (v: any): number => {
  const n = Math.trunc(Number(v));
  return Number.isFinite(n) ? n : 0;
};
const hasPct = (w: any): boolean => w != null && w.used_percentage != null;
const pctColor = (p: number): string => (p >= 90 ? C.red : p >= 70 ? C.yellow : p >= 50 ? C.orange : C.green);

// .NET/PowerShell [math]::Round(x, ToEven): exact .5 goes to the even neighbour.
export function roundHalfEven(x: number): number {
  const f = Math.floor(x);
  const d = x - f;
  if (d !== 0.5) return d < 0.5 ? f : f + 1;
  return f % 2 === 0 ? f : f + 1;
}

// 1234 -> '1.2k'. k.25 / k.75 are exact binary ties: half-even by hand (toFixed picks up on ties).
export function tokens(n: number): string {
  if (n < 1000) return String(n);
  if (n % 500 === 250) {
    let t = Math.floor(n / 100);
    if (t % 2 === 1) t++;
    return `${Math.floor(t / 10)}.${t % 10}k`;
  }
  return `${(n / 1000).toFixed(1)}k`;
}

// 65 -> '1m', 3725 -> '1h2m', -5 -> '-5s' (negatives print too).
export function elapsedText(s: number): string {
  if (s >= 3600) return `${Math.floor(s / 3600)}h${Math.floor((s % 3600) / 60)}m`;
  if (s >= 60) return `${Math.floor(s / 60)}m`;
  return `${s}s`;
}

// 10 cells, clamped to 0..100; colour of the clamped value (as Get-Bar).
function bar(p: number): string {
  const c = Math.min(100, Math.max(0, p));
  const filled = Math.floor((c * 10) / 100);
  return `${pctColor(c)}${"●".repeat(filled)}${C.dim}${"○".repeat(10 - filled)}${C.reset}`;
}

// Local time: 'HH:mm', or 'mon d, HH:mm' with lowercase month.
let hmFmt;
let monFmt;
function resetText(epoch: number, withDate: boolean): string {
  hmFmt ??= new Intl.DateTimeFormat("en-US", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const d = new Date(epoch * 1000);
  if (!withDate) return hmFmt.format(d);
  monFmt ??= new Intl.DateTimeFormat("en-US", { month: "short" });
  return `${monFmt.format(d).toLowerCase()} ${d.getDate()}, ${hmFmt.format(d)}`;
}

// One rate row. Missing, or resets_at not ahead: '-' over an empty bar, no reset time, no stale tag.
function rateLine(label: string, pad: string, w: any, withDate: boolean, tag: string, now: number): string {
  const head = `${C.white}${label}${C.reset}${pad}`;
  const ep = w?.resets_at ? long(w.resets_at) : 0;
  if (!hasPct(w) || (ep > 0 && ep <= now)) return `${head}${C.dim}${"○".repeat(10)}${C.reset} ${C.dim}   -${C.reset}`;
  const p = roundHalfEven(Number(w.used_percentage));
  let line = `${head}${bar(p)} ${pctColor(p)}${String(p).padStart(3)}%${C.reset}`;
  if (ep > 0) line += ` ${C.dim}⟳${C.reset} ${C.white}${resetText(ep, withDate)}${C.reset}`;
  if (tag) line += ` ${C.dim}⧗ ${tag}${C.reset}`;
  return line;
}

// Age tag for a usage-now.json window: its own written_at, else the file's top-level one. Older than 300 s -> tag.
function staleTag(win: any, fileWritten: any, now: number): string {
  const at = win?.written_at ? win.written_at : fileWritten;
  if (!at) return "";
  const age = now - long(at);
  return age > STALE_AFTER_S ? elapsedText(age) : "";
}

// One window of the usage-now.json write: stdin value stamped now; else the file's value while resets_at is ahead, keeping its reading time; else null.
function snapWindow(stdinWin: any, fileWin: any, fileWritten: any, now: number): JsonObject | null {
  if (hasPct(stdinWin)) return { used_percentage: stdinWin.used_percentage, resets_at: stdinWin.resets_at ?? null, written_at: now };
  if (hasPct(fileWin) && fileWin.resets_at && long(fileWin.resets_at) > now) {
    return { used_percentage: fileWin.used_percentage, resets_at: fileWin.resets_at, written_at: (fileWin.written_at ? fileWin.written_at : fileWritten) ?? null };
  }
  return null;
}

// Basename of cwd, either separator (Windows paths use backslash).
const leafOf = (cwd: string): string => cwd.split(/[\\/]+/).filter(Boolean).pop() || cwd;

// Branch from '# branch.head'; dirty = any entry line (one git status --porcelain=v2 --branch call).
export function gitState(cwd: string): GitState {
  try {
    if (!fs.statSync(cwd).isDirectory()) return NO_GIT;
  } catch {
    return NO_GIT;
  }
  let text;
  try {
    // maxBuffer: one line per changed file, the default 1 MB would drop the branch in a large dirty repo; timeout: a hung git must not hang the statusline
    text = execFileSync("git", ["-C", cwd, "--no-optional-locks", "status", "--porcelain=v2", "--branch"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], windowsHide: true, maxBuffer: 1 << 28, timeout: 5000 });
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

// Argv of the ancestors of ppid from `ps -A -o pid=,ppid=,args=` text, nearest first, at most 8, stops at init.
export function ancestorArgs(psText: string, ppid: number): string[] {
  const parent = new Map<number, { ppid: number; args: string }>();
  for (const ln of psText.split("\n")) {
    const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(ln);
    if (m) parent.set(Number(m[1]), { ppid: Number(m[2]!), args: m[3]! });
  }
  const out = [];
  let pid = ppid;
  for (let i = 0; i < 8 && pid > 1 && parent.has(pid); i++) {
    const p = parent.get(pid)!;
    out.push(p.args);
    pid = p.ppid;
  }
  return out;
}

// Real ancestors: POSIX only. Windows: none (reading a parent's args needs a WMI/CIM spawn per refresh).
function parentArgs(): string[] {
  if (process.platform === "win32") return [];
  try {
    return ancestorArgs(execFileSync("ps", ["-A", "-o", "pid=,ppid=,args="], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], windowsHide: true, timeout: 2000 }), process.ppid);
  } catch {
    return [];
  }
}

function parseObject(text: string): JsonObject | null {
  try {
    const v = JSON.parse(text.replace(/^﻿/, ""));
    return v && typeof v === "object" && !Array.isArray(v) ? v : null;
  } catch {
    return null;
  }
}

function readJson(file: string): JsonObject | null {
  try {
    return parseObject(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

/**
 * statusLine stdin JSON -> { out, usage }. usage = usage-now.json content to write, or null (no stdin rate_limits: no write).
 * Pure apart from reads (settings.json, usage-now.json) and git; now, ancestors and git (cwd -> { branch, dirty }) injected for tests.
 */
export function render({ raw = "", dir, now, fallbackCwd = process.cwd(), ancestors = () => [], git = gitState }: {
  raw?: string;
  dir: string;
  now: number;
  fallbackCwd?: string;
  ancestors?: () => string[];
  git?: (cwd: string) => GitState;
}): { out: string; usage: JsonObject | null } {
  if (!raw.trim()) return { out: "Claude", usage: null };
  const j = parseObject(raw);

  // ---- model, context, effort
  const model = j?.model?.display_name ? String(j.model.display_name) : "Claude";
  let size = long(j?.context_window?.context_window_size);
  if (size <= 0) size = CONTEXT_DEFAULT;
  const cu = j?.context_window?.current_usage;
  const inTok = long(cu?.input_tokens);
  const cacheCreate = long(cu?.cache_creation_input_tokens);
  const cacheRead = long(cu?.cache_read_input_tokens);
  const outTok = long(cu?.output_tokens);
  const current = inTok + cacheCreate + cacheRead;
  const pctUsed = Math.floor((current * 100) / size);
  const settings = readJson(path.join(dir, "settings.json"));
  const effort = settings?.effortLevel ? String(settings.effortLevel) : "default";
  const effortSeg =
    effort === "high" ? `${C.magenta}● ${effort}${C.reset}` : effort === "low" ? `${C.dim}◔ ${effort}${C.reset}` : `${C.dim}◑ ${effort}${C.reset}`;

  // ---- directory, git, session age
  const cwd = j?.cwd ? String(j.cwd) : j?.workspace?.current_dir ? String(j.workspace.current_dir) : fallbackCwd;
  const leaf = leafOf(cwd);
  const { branch, dirty } = git(cwd);
  let elapsed = null;
  const start = j?.session?.start_time;
  if (start && start !== "null") {
    const ms = Date.parse(String(start));
    if (Number.isFinite(ms)) elapsed = now - Math.floor(ms / 1000); // unparseable start: no fallback
  } else if (j?.cost?.total_duration_ms) {
    elapsed = Math.floor(long(j.cost.total_duration_ms) / 1000);
  }

  // ---- line 1
  const skip = ancestors().some((a) => a.includes(SKIP_PERMS)) ? "⚡  " : "";
  let line1 =
    `${C.blue}${model}${C.reset}` +
    SEP +
    `✍️ ${pctColor(pctUsed)}${pctUsed}%${C.reset} ${C.dim}(${C.reset}${C.white}${tokens(current)}${C.reset}${C.dim}/${C.reset}${C.white}${tokens(size)}${C.reset}${C.dim})${C.reset}` +
    SEP +
    `♻️ ${C.white}${tokens(cacheRead)}${C.reset} ✎ ${C.white}${tokens(inTok + cacheCreate)}${C.reset} → ${C.white}${tokens(outTok)}${C.reset}` +
    SEP +
    `${skip}${C.cyan}${leaf}${C.reset}`;
  if (branch) line1 += ` ${C.green}(${branch}${C.red}${dirty}${C.green})${C.reset}`;
  if (elapsed !== null) line1 += SEP + `${C.dim}⏱ ${C.reset}${C.white}${elapsedText(elapsed)}${C.reset}`;
  line1 += SEP + effortSeg;

  // ---- rate rows: stdin first, usage-now.json per window (read before the write below)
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
  if (rateLines.length) out += `\n\n${rateLines.join("\n")}`;

  // ---- side effect: stdin rate_limits -> usage-now.json (the statusLine is the freshest source)
  let usage: JsonObject | null = null;
  if (rl && typeof rl === "object") {
    usage = {
      five_hour: snapWindow(rl.five_hour, file?.five_hour, file?.written_at, now),
      seven_day: snapWindow(rl.seven_day, file?.seven_day, file?.written_at, now),
      written_at: now,
      session_id: j?.session_id ?? null,
      source: "statusline",
    };
    for (const k of KEPT) if (file && k in file) usage[k] = file[k];
  }
  return { out, usage };
}

function writeUsage(file: string, usage: JsonObject): void {
  try {
    writeFileAtomic(file, JSON.stringify(usage));
  } catch {}
}

export function main() {
  let raw = "";
  try {
    raw = fs.readFileSync(0, "utf8");
  } catch {}
  const dir = claudeConfigDir();
  // usage-now.json has a second writer, quota/sample-claude.ts (a whole-file replace per poll): render reads the file to merge and writeUsage replaces it, so both run under its lock (_paths.locked, same <file>.lock).
  // Held by the poller (ms: one replace) -> this refresh is rendered without a write; the next refresh writes again.
  const file = path.join(dir, "usage-now.json");
  const lock = `${file}.lock`;
  let held = false;
  try { held = acquire(lock); } catch {}
  try {
    const { out, usage } = render({ raw, dir, now: Math.floor(Date.now() / 1000), ancestors: parentArgs });
    if (usage && held) writeUsage(file, usage);
    process.stdout.write(out);
  } finally {
    if (held) release(lock);
  }
}

