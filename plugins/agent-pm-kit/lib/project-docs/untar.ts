// SPDX-License-Identifier: MIT
// Reads a tar archive from an untrusted source (Node has no reader): regular files and directories, whole archive checked before the caller writes anything.
// Refused, never skipped: links, devices, any other member type, absolute names, `..`, names a file system would read otherwise. A dropped member would leave a source that looks complete.
import path from "node:path";
import { Refusal } from "./project.ts";

/** name: relative posix path, normalised; a directory holds no data. */
export type Member = { name: string; directory: boolean; data: Buffer };

const BLOCK = 512;
const TYPES: Record<string, string> = { "1": "a hard link", "2": "a symbolic link", "3": "a character device", "4": "a block device", "6": "a FIFO" };
const NOT_ON_WINDOWS = /[<>:"|?*]|[. ]$/; // `a:b` opens a stream of `a`; a trailing dot or space is dropped

const text = (b: Buffer): string => {
  const end = b.indexOf(0);
  return b.toString("utf8", 0, end < 0 ? b.length : end);
};

/** Octal digits, or GNU base-256 (high bit of the first byte). */
function number(b: Buffer): number {
  if (b[0]! & 0x80) return b.subarray(1).reduce((n, byte) => n * 256 + byte, b[0]! & 0x7f);
  const digits = text(b).trim();
  return /^[0-7]*$/.test(digits) ? parseInt(digits || "0", 8) : NaN;
}

/** The header at the start of data carries its own checksum: what tells a tar from any other file. */
export function isTar(data: Buffer): boolean {
  if (data.length < BLOCK) return false;
  const h = data.subarray(0, BLOCK);
  const sum = h.reduce((n, byte, i) => n + (i >= 148 && i < 156 ? 0x20 : byte), 0); // the checksum field counts as spaces
  return h[0] !== 0 && number(h.subarray(148, 156)) === sum;
}

/** `length key=value\n` records of a pax header; length counts bytes, itself included. */
function paxRecords(data: Buffer): Map<string, string> {
  const out = new Map<string, string>();
  for (let at = 0; at < data.length; ) {
    const space = data.indexOf(0x20, at),
      length = Number(data.toString("latin1", at, space)),
      equals = data.indexOf(0x3d, space);
    if (space < 0 || equals < 0 || !Number.isInteger(length) || at + length > data.length || equals >= at + length) throw new Refusal("damaged archive: unreadable pax header");
    out.set(data.toString("utf8", space + 1, equals), data.toString("utf8", equals + 1, at + length - 1));
    at += length;
  }
  return out;
}

/** The normalised name; "" = the archive's root. */
function safeName(raw: string): string {
  const refuse = (why: string): never => {
    throw new Refusal(`unsafe archive, nothing written: member ${JSON.stringify(raw)} ${why}`);
  };
  if (path.win32.isAbsolute(raw) || /^[A-Za-z]:/.test(raw)) refuse("has an absolute path");
  if (/[\\\x00-\x1f]/.test(raw)) refuse("has a backslash or a control character in its name");
  const parts = raw.split("/").filter((p) => p && p !== ".");
  if (parts.includes("..")) refuse("leaves the target directory (`..`)");
  if (process.platform === "win32" && parts.some((p) => NOT_ON_WINDOWS.test(p))) refuse("has a name Windows cannot store");
  return parts.join("/");
}

export function readTar(archive: Buffer): Member[] {
  const out: Member[] = [];
  let long: string | null = null,
    pax = new Map<string, string>();
  for (let at = 0; at + BLOCK <= archive.length && archive[at] !== 0; ) {
    // a zero block ends the archive
    const h = archive.subarray(at, at + BLOCK);
    if (!isTar(h)) throw new Refusal(`damaged archive: no valid header at byte ${at}`);
    const type = String.fromCharCode(h[156]! || 0x30),
      size = Number(pax.get("size") ?? number(h.subarray(124, 136)));
    const start = at + BLOCK,
      data = archive.subarray(start, start + size);
    if (!Number.isSafeInteger(size) || size < 0 || start + size > archive.length) throw new Refusal("damaged archive: a member runs past its end");
    at = start + Math.ceil(size / BLOCK) * BLOCK;
    if (type === "x") pax = paxRecords(data);
    else if (type === "L") long = text(data);
    if (["x", "L", "K", "g"].includes(type)) continue; // K names a link target: the link itself is refused; g: archive-wide defaults (a commit id, times)
    const prefix = h.toString("latin1", 257, 263) === "ustar\0" ? text(h.subarray(345, 500)) : ""; // GNU keeps times there
    const own = text(h.subarray(0, 100)),
      raw = pax.get("path") ?? long ?? (prefix ? `${prefix}/${own}` : own);
    if ([...pax.keys()].some((k) => k.startsWith("GNU.sparse."))) throw new Refusal(`unsafe archive, nothing written: member ${JSON.stringify(raw)} is a sparse file`);
    if (type !== "0" && type !== "5") throw new Refusal(`unsafe archive, nothing written: member ${JSON.stringify(raw)} is ${TYPES[type] ?? `of unknown type ${JSON.stringify(type)}`}`);
    const name = safeName(raw),
      directory = type === "5" || raw.endsWith("/"); // pre-POSIX archives mark a directory by the slash
    if (name) out.push({ name, directory, data: directory ? Buffer.alloc(0) : data });
    [long, pax] = [null, new Map()];
  }
  return out;
}
