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
