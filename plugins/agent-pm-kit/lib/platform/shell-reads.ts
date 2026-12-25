// SPDX-License-Identifier: MIT
// Shared literal shell-read path extraction for platform adapters (Codex Bash, Antigravity run_command, Claude Bash/PowerShell).
import fs from "node:fs";
import path from "node:path";

const UNSAFE = /[$`|&;<>(){}*?[\]~#]/; // expansion, redirect, pipe, compound, glob, brace, comment
const WIN = process.platform === "win32";

// Payload path -> path this host opens; undefined for non-strings, WSL-only and drive-relative paths.
// On Windows /mnt/<drive>/ maps to the drive; other rooted paths (no drive) are WSL-only.
export function hostPath(p: unknown): string | undefined {
  if (typeof p !== "string" || p === "" || p.includes("\0")) return undefined;
  if (!WIN) return p;
  const m = /^\/mnt\/([A-Za-z])(?:\/(.*))?$/.exec(p);
  if (m) return `${m[1]!.toUpperCase()}:\\${(m[2] ?? "").replace(/\//g, "\\")}`;
  if (/^[\\/]/.test(p) && !/^[\\/]{2}[^\\/]/.test(p)) return undefined; // rooted without drive; UNC passes
  if (/^[A-Za-z]:(?![\\/])/.test(p)) return undefined; // drive-relative
  return p;
}

export function resolveIn(base: string, p: unknown): string | undefined {
  const h = hostPath(p);
  return h === undefined ? undefined : path.resolve(base, h); // an absolute p ignores base
}

// cwd must be an absolute host path; anything else disables the paths.
export function usableCwd(p: unknown): string | undefined {
  const h = hostPath(p);
  return h !== undefined && path.isAbsolute(h) ? h : undefined;
}

function isFile(p: string): boolean {
  try {
    return fs.statSync(p, { throwIfNoEntry: false })?.isFile() === true;
  } catch {
    return false;
  }
}

// One literal command -> words, or undefined. Quotes group spaces; a quoted word stands alone (no concatenation);
// double quotes do not expand; backslash is a path separator, so an escaped space is refused.
function words(s: string): string[] | undefined {
  const out: string[] = [];
  let i = 0;
  while (i < s.length) {
    if (s[i] === " " || s[i] === "\t") {
      i++;
      continue;
    }
    let w = "";
    if (s[i] === "'" || s[i] === '"') {
      const end = s.indexOf(s[i]!, i + 1);
      if (end < 0) return undefined;
      const body = s.slice(i + 1, end);
      if (s[i] === '"' && /[$`]/.test(body)) return undefined;
      w = body;
      i = end + 1;
      if (i < s.length && s[i] !== " " && s[i] !== "\t") return undefined; // concatenation
    } else {
      while (i < s.length && s[i] !== " " && s[i] !== "\t") {
        const c = s[i]!;
        if (c === "'" || c === '"' || UNSAFE.test(c)) return undefined;
        if (c === "@" && w === "") return undefined; // splat / array
        if (c === "\\" && /[ \t]/.test(s[i + 1] ?? "")) return undefined;
        w += c;
        i++;
      }
    }
    out.push(w);
  }
  return out;
}

// Get-Content [-LiteralPath] FILE... ; the flag is case-insensitive and given once.
function getContent(args: string[]): string[] | undefined {
  let flag = false;
  const ops: string[] = [];
  for (const a of args) {
    if (/^-literalpath$/i.test(a)) {
      if (flag) return undefined;
      flag = true;
    } else if (a.startsWith("-")) {
      return undefined;
    } else {
      ops.push(a);
    }
  }
  return ops;
}

// cat [--] FILE...
function cat(args: string[]): string[] | undefined {
  if (args[0] === "--") return args.slice(1);
  return args.some((a) => a.startsWith("-")) ? undefined : args;
}

// sed -n N[,M]p FILE... ; numeric print ranges only.
function sed(args: string[]): string[] | undefined {
  if (args[0] !== "-n" || !/^\d+(,\d+)?p$/.test(args[1] ?? "")) return undefined;
  const rest = args.slice(2);
  return rest.some((a) => a.startsWith("-")) ? undefined : rest;
}

// rg [-n] [--] PATTERN FILE... ; the first positional is the pattern, never a file.
function rg(args: string[]): string[] | undefined {
  let i = args[0] === "-n" ? 1 : 0;
  if (args[i] === "--") i++;
  else if (args[i]?.startsWith("-")) return undefined;
  const rest = args.slice(i + 1);
  return rest.some((a) => a.startsWith("-")) ? undefined : rest;
}

const SHELL = new Map<string, (args: string[]) => string[] | undefined>([
  ["get-content", getContent],
  ["cat", cat],
  ["sed", sed],
  ["rg", rg],
]);

// cd-like verbs move the cwd: a later relative operand would resolve against the wrong base, so such a command reads nothing.
const CWD_VERBS = new Set(["cd", "chdir", "pushd", "popd", "set-location", "sl", "push-location", "pop-location"]);

// Split at `&&` outside quotes. A lone `&` stays in its piece and is refused by words().
function andSegments(s: string): string[] {
  const out: string[] = [];
  let quote = "";
  let start = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (quote) {
      if (c === quote) quote = "";
    } else if (c === "'" || c === '"') {
      quote = c;
    } else if (c === "&" && s[i + 1] === "&") {
      out.push(s.slice(start, i));
      start = i + 2;
      i++;
    }
  }
  out.push(s.slice(start));
  return out;
}

// Literal shell read -> host file paths. Explicit operands only; directories and missing files drop out.
// `&&` chains: each piece is read on its own (a read runs when its predecessor succeeded). Any other operator, or an unparseable piece, refuses the whole command.
export function shellFiles(command: unknown, base: string): string[] {
  if (typeof command !== "string" || /[\r\n]/.test(command)) return [];
  const pieces: string[][] = [];
  for (const seg of andSegments(command)) {
    const w = words(seg);
    if (!w?.length || CWD_VERBS.has(w[0]!.toLowerCase())) return [];
    pieces.push(w);
  }
  const files = new Set<string>();
  for (const w of pieces) {
    const ops = SHELL.get(w[0]!.toLowerCase())?.(w.slice(1));
    if (!ops) continue;
    for (const op of ops) {
      const f = resolveIn(base, op);
      if (f !== undefined && isFile(f)) files.add(f);
    }
  }
  return [...files];
}

/** Headless worker launch via shell (`worker_run[.mjs] start`). */
export const WORKER_RUN_START = /\bworker_run(?:\.mjs)?["']?\s+start\b/;

// Source file extensions for shell write target extraction: code and build files, no docs or data.
const WRITE_EXT = "py|pyi|ts|tsx|js|jsx|mjs|cjs|java|kt|kts|rs|c|cc|cpp|cxx|h|hpp|cs|go|swift|sh|ps1|vue|svelte|css|scss|html|xaml|sql|gradle|cmake|toml|ino|S|ld|glsl|cu|lua|rb|php|dart|smali";
const WRITE_TARGET = `(?:"([^"\\r\\n&|;<>()=,]+\\.(?:${WRITE_EXT}))"|'([^'\\r\\n&|;<>()=,]+\\.(?:${WRITE_EXT}))'|([^\\s'"\`&|;<>()=,]+\\.(?:${WRITE_EXT}))(?=["']?(?:\\s|$|[;&|])))`;
const REDIR = new RegExp(`(?<![0-9&<>=-])>>?\\s*${WRITE_TARGET}`, "g");
const TEE_CMD = /\btee\b([^|;&\n]+)/g;
const LIT_TARGET = new RegExp(WRITE_TARGET, "g");
const SED_INPLACE = /\b(?:sed\s+(?:-[a-zA-Z]*\s+)*-i|sed\s+-[a-zA-Z]*i|perl\s+-[a-z0-9]*i)/;
const SCRIPT_WRITE = /write_text\(|write_bytes\(|open\([^)\n]*,\s*['"][wa]b?['"]|(?:write|append)File(?:Sync)?\(|\b(?:Set|Add)-Content\b|\bOut-File\b|WriteAllText\(/;
const WHOLE_PATH = new RegExp(`(['"\`])([^\\s'"\`&|;<>()=,*{}\\[\\]]+\\.(?:${WRITE_EXT}))\\1`, "g"); // string that is a whole path: prose or a regex naming a file is none
const HEREDOC = /<<-?\s*(['"]?)(\w+)\1([^\n]*)\n[\s\S]*?\n[ \t]*\2(?=[ \t]*(?:\n|$))/g;
const LITERAL_ASSIGN = /(?:^|[;&\n][ \t]*)(?:export[ \t]+)?([A-Za-z_]\w*)=["']?([^\s"';&$()]+)["']?(?=[\s;&])/g;
const CD_TARGET = /(?:^|[;&\n][ \t]*)(?:cd|Set-Location|sl)[ \t]+(?:"([^"\n]+)"|'([^'\n]+)'|([^\s"';&|]+))/gi;
const SSH_SEGMENT = /^[ \t]*(?:[A-Za-z_]\w*=\S+[ \t]+)*ssh\b/;

// hostPath plus Git Bash `/<drive>/...` paths on Windows.
export function writeHostPath(p: unknown): string | undefined {
  if (typeof p !== "string" || p === "" || p.includes("\0")) return undefined;
  if (WIN) {
    const gitBash = /^\/([A-Za-z])(?:\/(.*))?$/.exec(p);
    if (gitBash) return `${gitBash[1]!.toUpperCase()}:\\${(gitBash[2] ?? "").replace(/\//g, "\\")}`;
  }
  return hostPath(p);
}

// Resolve a write target against base when relative; without base keep normalized relative path.
export function resolveWritePath(base: string | undefined, p: unknown): string | undefined {
  const h = writeHostPath(p);
  if (h === undefined) return undefined;
  if (path.isAbsolute(h)) return path.resolve(h);
  return base !== undefined ? path.resolve(base, h) : path.normalize(h);
}

// Drop quote-aware top-level command segments whose verb is `ssh` (remote writes, not local files).
function stripSshSegments(s: string): string {
  const kept: string[] = [];
  let quote = "";
  let start = 0;
  const push = (end: number, sep: string) => {
    const seg = s.slice(start, end);
    if (!SSH_SEGMENT.test(seg)) kept.push(seg + sep);
  };
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (quote) {
      if (c === quote) quote = "";
      continue;
    }
    if (c === "'" || c === '"') {
      quote = c;
    } else if (c === "\n" || c === ";") {
      push(i, c);
      start = i + 1;
    } else if ((c === "&" && s[i + 1] === "&") || (c === "|" && s[i + 1] === "|")) {
      push(i, s.slice(i, i + 2));
      start = i + 2;
      i++;
    } else if (c === "|") {
      push(i, "|");
      start = i + 1;
    }
  }
  push(s.length, "");
  return kept.join("");
}

// Literal shell write targets (redirect, tee, sed/perl -i, inline script write calls).
// Relative targets resolve against the command's last top-level cd, else cwd; globs, remote ssh segments and heredoc bodies (for redirect/sed) are excluded.
export function shellWrites(command: unknown, cwd?: string): string[] {
  if (typeof command !== "string" || !command.trim()) return [];
  let cmd = command.replace(/\r\n/g, "\n");
  for (const [, v, x] of cmd.matchAll(LITERAL_ASSIGN)) {
    cmd = cmd.replaceAll(new RegExp(`\\$(?:${v}\\b|\\{${v}\\})`, "g"), () => x!);
  }
  // Handle heredocs: an ssh heredoc is remote (drop body + header); a local heredoc strips its body for redirect/sed/cd while keeping it for SCRIPT_WRITE.
  const localScript = stripSshSegments(
    cmd.replace(HEREDOC, (full, _q, _tag, _rest, offset: number) => {
      const lineStart = Math.max(cmd.lastIndexOf("\n", offset), cmd.lastIndexOf(";", offset), cmd.lastIndexOf("&", offset), cmd.lastIndexOf("|", offset)) + 1;
      return SSH_SEGMENT.test(cmd.slice(lineStart, offset)) ? "" : full;
    }),
  );
  const bodies = stripSshSegments(
    cmd.replace(HEREDOC, (_full, _q, _tag, rest: string, offset: number) => {
      const lineStart = Math.max(cmd.lastIndexOf("\n", offset), cmd.lastIndexOf(";", offset), cmd.lastIndexOf("&", offset), cmd.lastIndexOf("|", offset)) + 1;
      return SSH_SEGMENT.test(cmd.slice(lineStart, offset)) ? "" : `<<H${rest}\n`;
    }),
  );
  let base = cwd !== undefined ? (writeHostPath(cwd) ?? usableCwd(cwd)) : undefined;
  if (base !== undefined && path.isAbsolute(base)) base = path.resolve(base);
  for (const m of bodies.matchAll(CD_TARGET)) {
    const dir = m[1] ?? m[2] ?? m[3];
    if (dir) base = resolveWritePath(base, dir) ?? base;
  }
  const out = new Set<string>();
  const put = (t: string | undefined) => {
    if (!t || /[*?[\]{}]/.test(t)) return;
    const f = resolveWritePath(base, t);
    if (f !== undefined) out.add(f);
  };
  const addTargets = (re: RegExp, s: string) => {
    for (const m of s.matchAll(re)) put(m[1] ?? m[2] ?? m[3]);
  };
  addTargets(REDIR, bodies);
  for (const m of bodies.matchAll(TEE_CMD)) addTargets(LIT_TARGET, m[1]!);
  for (const l of bodies.split("\n")) if (SED_INPLACE.test(l)) addTargets(LIT_TARGET, l);
  if (SCRIPT_WRITE.test(localScript)) {
    for (const m of localScript.matchAll(WHOLE_PATH)) put(m[2]);
  }
  return [...out];
}
