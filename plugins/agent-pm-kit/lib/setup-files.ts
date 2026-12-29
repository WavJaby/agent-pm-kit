// SPDX-License-Identifier: MIT
// What every setup step writes through: bytes, link tests, all-or-nothing write sets, backups, setup.json under its lock, markdown sections. Knows no rule and no platform.
import fs from "node:fs";
import path from "node:path";
import { readJson } from "./config.ts";
import { locked, renameRetry, writeFileAtomic } from "./lockfile.ts";
import { stateRoot } from "./paths.ts";

/** The user's input or files stop the step: message on stderr, exit 1, nothing written. */
export class Refusal extends Error {}
export type Json = Record<string, any>;

const NT = process.platform === "win32";
const fold = (p: string): string => (NT ? p.toLowerCase() : p);
const code = (e: unknown): string | undefined => (e as NodeJS.ErrnoException).code;
export const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));
/** Code-point order, never the locale's. */
export const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

// ---- paths

/** Path as compared without touching the disk: absolute, case-folded on Windows. */
export const keyOf = (p: string): string => fold(path.resolve(p));
/** Path as setup.json keys it: links resolved as far as they exist, case-folded on Windows. */
export const canon = (p: string): string => fold(real(path.resolve(p)));
/** p with its links resolved. A file with several hard links keeps the name asked for: on macOS realpath may answer with another of them. */
export function real(p: string): string {
  const s = lstat(p);
  if (s?.isFile() && s.nlink > 1) return path.join(real(path.dirname(p)), path.basename(p));
  try {
    return fs.realpathSync.native(p);
  } catch (e) {
    if (code(e) !== "ENOENT" && code(e) !== "ENOTDIR") return p;
  }
  if (isLink(p)) return real(path.resolve(path.dirname(p), fs.readlinkSync(p)));
  const up = path.dirname(p);
  return up === p ? p : path.join(real(up), path.basename(p));
}
const lstat = (p: string): fs.Stats | null => {
  try {
    return fs.lstatSync(p);
  } catch {
    return null;
  }
};
const stat = (p: string): fs.Stats | null => {
  try {
    return fs.statSync(p);
  } catch {
    return null;
  }
};
/** Something is at p, a broken link included. */
export const present = (p: string): boolean => lstat(p) !== null;
export const isFile = (p: string): boolean => stat(p)?.isFile() ?? false;
export const isDir = (p: string): boolean => stat(p)?.isDirectory() ?? false;
/** Symlink or Windows junction. */
export const isLink = (p: string): boolean => lstat(p)?.isSymbolicLink() ?? false;
/** Removes the link itself, never its target; a junction may refuse unlink. */
export function removeLink(p: string): void {
  try {
    fs.unlinkSync(p);
  } catch {
    fs.rmdirSync(p);
  }
}
/** Where link p points (keyOf form, resolving or not); null = no link. */
export function linkTarget(p: string): string | null {
  return isLink(p) ? keyOf(path.resolve(path.dirname(p), fs.readlinkSync(p).replace(/^\\\\\?\\/, ""))) : null;
}
/** p is a link to target: by its text, resolving or not, or because both resolve to one place. */
export function reaches(p: string, target: string): boolean {
  const t = linkTarget(p);
  return t !== null && (t === keyOf(target) || (fs.existsSync(p) && fs.existsSync(target) && canon(p) === canon(target)));
}
/** Makes each dir link [path, target], replacing a link under that name; anything else there makes it fail. verify runs last. A failure puts every link back and throws. -> undo, the same way back for a later step's failure. */
export function linkDirs(links: readonly (readonly [p: string, target: string])[], verify?: () => void): () => void {
  const done: { p: string; target: string; was: string | null }[] = [],
    made: string[] = [];
  const make = (to: string, p: string): void => fs.symlinkSync(to, p, "junction"); // a Windows symlink needs a privilege, a junction none
  const undo = (): void => {
    for (const { p, target, was } of done) {
      if (reaches(p, target)) removeLink(p);
      if (was !== null && !present(p)) make(was, p);
    }
    for (const d of made) if (isDir(d) && !fs.readdirSync(d).length) fs.rmdirSync(d);
  };
  try {
    for (const [p, target] of links) {
      const was = linkTarget(p);
      for (let d = path.dirname(p); !isDir(d); d = path.dirname(d)) made.push(d);
      fs.mkdirSync(path.dirname(p), { recursive: true });
      done.push({ p, target, was });
      if (was !== null) removeLink(p);
      make(target, p);
    }
    verify?.();
  } catch (e) {
    undo();
    throw e;
  }
  return undo;
}
/** *.md of dir, sorted by path, dot names left out; deep = below it too, through links, each real directory once. */
export function mdFiles(dir: string, { deep = false }: { deep?: boolean } = {}): string[] {
  const seen = new Set<string>(),
    out: string[] = [];
  const walk = (d: string): void => {
    if (!isDir(d) || seen.has(canon(d))) return;
    seen.add(canon(d));
    for (const n of fs.readdirSync(d)) {
      const f = path.join(d, n);
      if (n.startsWith(".")) continue;
      if (deep && isDir(f)) walk(f);
      else if (n.endsWith(".md")) out.push(f);
    }
  };
  walk(dir);
  return out.sort(byText);
}

// ---- bytes

/** null = no such file; any other failure throws. */
export function readBytes(p: string): Buffer | null {
  try {
    return fs.readFileSync(p);
  } catch (e) {
    if (code(e) === "ENOENT" || code(e) === "ENOTDIR") return null;
    throw e;
  }
}
/** Text without BOM, LF line ends; "" when absent. Throws on bytes that are no UTF-8. */
export const readText = (p: string): string => new TextDecoder("utf-8", { fatal: true }).decode(readBytes(p) ?? Buffer.alloc(0)).replaceAll("\r\n", "\n");
const same = (a: Buffer | null, b: Buffer | null): boolean => (a === null || b === null ? a === b : a.equals(b));

/** -> true when written. A hard link is written in place, a symlink's file through it: a replace would give this name its own file and split it from its other names (a settings.json kept in a dotfiles repo). */
export function writeIfChanged(p: string, data: Buffer | string): boolean {
  const want = Buffer.from(data as string);
  if (same(readBytes(p), want)) return false;
  fs.mkdirSync(path.dirname(p), { recursive: true });
  if ((stat(p)?.nlink ?? 0) > 1) {
    const fd = fs.openSync(p, "r+");
    try {
      fs.writeSync(fd, want, 0, want.length, 0);
      fs.ftruncateSync(fd, want.length);
    } finally {
      fs.closeSync(fd);
    }
  } else writeFileAtomic(isLink(p) && isFile(p) ? fs.realpathSync.native(p) : p, want);
  return true;
}

/** Runs every named action even when one fails, then throws with all failures. */
export function each<T>(actions: readonly (readonly [string, () => T])[]): Record<string, T> {
  const done: Record<string, T> = {},
    errors: string[] = [];
  for (const [p, act] of actions)
    try {
      done[p] = act();
    } catch (e) {
      errors.push(`${p}: ${message(e)}`);
    }
  if (errors.length) throw new Error(errors.join("; "));
  return done;
}

const failing = new Set<string>();
/** Tests only (--fail-write): a write set that reaches p fails there. */
export const failWrite = (p: string): void => {
  failing.add(canon(p));
};

export type Plan = readonly (readonly [file: string, data: Buffer | string | null])[];
/** Runs body; when it throws, every named file is as before, the directories made for them are gone, and the error goes on. For a step of several write sets: the inner ones undo only themselves. */
export function allOrNothing<T>(files: readonly string[], body: () => T): T {
  const prev = files.map((p) => [p, readBytes(p)] as const),
    made: string[] = [];
  for (const p of files) for (let d = path.dirname(p); !isDir(d) && !made.includes(d); d = path.dirname(d)) made.push(d);
  try {
    return body();
  } catch (e) {
    const back = (p: string, was: Buffer | null) => () => {
      if (was !== null) writeIfChanged(p, was);
      else if (present(p)) fs.unlinkSync(p);
    };
    try {
      each([
        ...prev.toSorted((a, b) => Number(a[1] === null) - Number(b[1] === null)).map(([p, was]) => [p, back(p, was)] as const), // originals first: a kill in between loses no text
        ...made
          .toSorted((a, b) => b.length - a.length)
          .map(
            (d) =>
              [
                d,
                () => {
                  if (isDir(d) && !fs.readdirSync(d).length) fs.rmdirSync(d);
                },
              ] as const,
          ),
      ]);
    } catch (r) {
      throw new Error(`${message(e)}; rollback incomplete: ${message(r)}`);
    }
    throw e;
  }
}
/** Writes the plan (null = delete), then verifies it; a failure puts every file back and throws. -> files changed. */
export function writeSet(plan: Plan): string[] {
  return allOrNothing(
    plan.map(([p]) => p),
    () => {
      const changed: string[] = [];
      for (const [p, data] of plan) {
        if (failing.has(canon(p))) throw new Error(`${p}: --fail-write`);
        if (data !== null) {
          if (writeIfChanged(p, data)) changed.push(p);
        } else if (present(p)) {
          fs.unlinkSync(p);
          changed.push(p);
        }
      }
      const bad = plan.filter(([p, data]) => !same(readBytes(p), data === null ? null : Buffer.from(data as string))).map(([p]) => p);
      if (bad.length) throw new Error(`verify failed: ${bad.join(", ")}`);
      return changed;
    },
  );
}

// ---- backup / restore

/** Fresh <state>/backup/<local time>/; -n when two runs share a second. */
export function backupDir(): string {
  const t = new Date(),
    two = (n: number): string => String(n).padStart(2, "0");
  const stamp = path.join(stateRoot(), "backup", `${t.getFullYear()}${two(t.getMonth() + 1)}${two(t.getDate())}-${two(t.getHours())}${two(t.getMinutes())}${two(t.getSeconds())}`);
  let dir = stamp;
  for (let n = 2; fs.existsSync(dir); n++) dir = `${stamp}-${n}`;
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}
export const copy = (src: string, dst: string): void => {
  fs.copyFileSync(src, dst);
  const s = fs.statSync(src);
  fs.utimesSync(dst, s.atime, s.mtime);
};
/** p = the backup's bytes and times. A hard link is replaced, not written through. */
export function putBack(from: string, p: string): void {
  if (same(readBytes(p), fs.readFileSync(from))) return;
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const tmp = `${p}.${process.pid}.tmp`;
  copy(from, tmp);
  renameRetry(tmp, p);
}
export const saveManifest = (dir: string, m: Json): string => {
  fs.writeFileSync(path.join(dir, "manifest.json"), JSON.stringify(m, null, 1));
  return dir;
};

/** Copies the named files of a Claude config dir. -> the backup dir. */
export function backupConfig(cfg: string, names: readonly string[]): string {
  const dir = backupDir(),
    files: Record<string, boolean> = {};
  for (const n of names) if ((files[n] = readBytes(path.join(cfg, n)) !== null)) copy(path.join(cfg, n), path.join(dir, n));
  return saveManifest(dir, { config_dir: path.resolve(cfg), files });
}
/** Copies any files, absent ones noted. -> the backup dir. */
export function backupFiles(files: readonly string[]): string {
  const dir = backupDir();
  return saveManifest(dir, {
    kind: "files",
    files: files.map((p, k) => {
      const row = { path: path.resolve(p), existed: readBytes(p) !== null };
      if (!row.existed) return row;
      const saved = `f${k}-${path.basename(p)}`;
      copy(p, path.join(dir, saved));
      return { ...row, saved };
    }),
  });
}
export const readManifest = (dir: string): Json => JSON.parse(fs.readFileSync(path.join(dir, "manifest.json"), "utf8"));
/** Puts a files backup back byte-identical and removes those that did not exist; every file is tried. */
export function restore(dir: string, m: Json): Record<string, string> {
  const rows: { name: string; to: string; from: string; existed: boolean }[] =
    m.kind === "files" ? m.files.map((f: Json) => ({ name: f.path, to: f.path, from: path.join(dir, f.saved ?? ""), existed: f.existed })) : Object.entries<boolean>(m.files).map(([n, existed]) => ({ name: n, to: path.join(m.config_dir, n), from: path.join(dir, n), existed }));
  return each(
    rows
      .toSorted((a, b) => Number(b.existed) - Number(a.existed))
      .map(
        ({ name, to, from, existed }) =>
          [
            name,
            () => {
              if (!existed) {
                if (!present(to)) return "absent";
                fs.unlinkSync(to);
                return "removed";
              }
              if (m.kind === "files" && (stat(to)?.nlink ?? 0) > 1)
                writeIfChanged(to, fs.readFileSync(from)); // its other names keep the file
              else putBack(from, to);
              return "restored";
            },
          ] as const,
      ),
  );
}

// ---- JSON files of <state>

export const recordFile = (): string => path.join(stateRoot(), "setup.json");
export const record = (): Json => readJson(recordFile());
const save = (file: string, doc: Json): void => {
  writeSet([[file, `${JSON.stringify(doc, null, 1)}\n`]]);
};
function withLock<T>(file: string, body: () => T): T {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  return locked(`${file}.lock`, body);
}
/** <state>/<name> = change(its object as it is now), under its lock: the one read-modify-write. */
export function updateState(name: string, change: (now: Json) => Json): void {
  const file = path.join(stateRoot(), name);
  withLock(file, () => save(file, change(readJson(file))));
}
/** Caller holds the record's lock; anything else goes through updateRecord. */
export const writeRecord = (rec: Json): void => save(recordFile(), rec);
/** body under the record's lock, which is not re-entrant: body never calls updateRecord. */
export const withRecordLock = <T>(body: () => T): T => withLock(recordFile(), body);
export const updateRecord = (change: (rec: Json) => Json): void => updateState("setup.json", change);

// ---- markdown sections

export type Span = { title: string; head: number | null; start: number; end: number };
/** Splits at ATX headings outside fenced code; the first span is the preamble (title "", head null). start..end = the body lines. */
export function spans(lines: readonly string[]): Span[] {
  const out: Span[] = [];
  let title = "",
    head: number | null = null,
    start = 0,
    fence = "";
  lines.forEach((line, i) => {
    const mark = /^\s*(`{3,}|~{3,})(.*)$/.exec(line);
    if (mark && !fence) fence = mark[1]!;
    else if (mark && mark[1]!.startsWith(fence) && !mark[2]!.trim()) fence = ""; // closes: same character, at least as long, nothing after
    const m = fence ? null : /^#{1,6}\s+(.*?)\s*#*\s*$/.exec(line);
    if (!m) return;
    out.push({ title, head, start, end: i });
    [title, head, start] = [m[1]!, i, i + 1];
  });
  return [...out, { title, head, start, end: lines.length }];
}
export function sections(text: string): { title: string; body: string[] }[] {
  const lines = text.split("\n");
  return spans(lines)
    .map(({ title, start, end }) => ({ title, body: lines.slice(start, end) }))
    .filter(({ title, body }) => title || body.some((l) => l.trim()));
}
/** The file without the named line ranges; every other byte stays (BOM, line ends), but the blank line before a cut that reaches the end goes with it. */
export function cutLines(file: string, cuts: readonly { start: number; end: number }[]): Buffer {
  const raw = readBytes(file)!.toString("utf8"),
    bom = raw.startsWith("\uFEFF") ? "\uFEFF" : "";
  const lines = raw.slice(bom.length).split(/(?<=\n)/),
    kept = lines.filter((_, i) => !cuts.some((c) => i >= c.start && i < c.end));
  if (cuts.some((c) => c.end >= lines.length) && !kept.at(-1)?.trim()) kept.pop();
  return Buffer.from(bom + kept.join(""));
}
/** A line as compared: spacing, list marker and case do not count. */
export const norm = (line: string): string =>
  line
    .trim()
    .replace(/\s+/g, " ")
    .replace(/^(?:[-*+]|\d+\.)\s+/, "")
    .toLowerCase();
export const normLines = (lines: readonly string[]): string[] => lines.map(norm).filter(Boolean);
