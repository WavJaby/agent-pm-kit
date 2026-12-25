// SPDX-License-Identifier: MIT
// The lines of an append-only file, newest first: a reader that wants the newest rows stops early and never reads the rest.
import fs from "node:fs";

const BLOCK_BYTES = 1 << 16; // I/O step, no effect on the result
const TAIL_BYTES = 4 << 20; // a transcript's last main-thread assistant record is always within its tail

/** ended: the line has its newline (only the newest can lack it: a write in progress). fromEnd: bytes from the file's end to the start of the block that completed the line. Empty lines are left out; a BOM at byte 0 is dropped. */
export type BackLine = { line: string; ended: boolean; fromEnd: number };

/** The file as it is at the call; throws when it cannot be opened. */
export function* linesBackward(file: string): Generator<BackLine, void> {
  const fd = fs.openSync(file, "r");
  try {
    const size = fs.fstatSync(fd).size;
    let rest: Buffer[] = [],
      ended = false; // rest: pieces of the line whose start is not read yet
    for (let pos = size; pos > 0; ) {
      const n = Math.min(pos, BLOCK_BYTES),
        buf = Buffer.alloc(n);
      pos -= n;
      fs.readSync(fd, buf, 0, n, pos);
      let end = n;
      for (let nl = buf.lastIndexOf(10); nl >= 0; nl = end > 0 ? buf.lastIndexOf(10, end - 1) : -1) {
        const line = Buffer.concat([buf.subarray(nl + 1, end), ...rest]).toString("utf8");
        if (line) yield { line, ended, fromEnd: size - pos };
        [rest, ended, end] = [[], true, nl];
      }
      rest.unshift(buf.subarray(0, end));
    }
    const line = Buffer.concat(rest)
      .toString("utf8")
      .replace(/^\uFEFF/, "");
    if (line) yield { line, ended, fromEnd: size };
  } finally {
    fs.closeSync(fd);
  }
}

/** The lines of the file's last TAIL_BYTES, newest first. */
export function* tail(file: string): Generator<string, void> {
  for (const { line, fromEnd } of linesBackward(file)) {
    yield line;
    if (fromEnd > TAIL_BYTES) return;
  }
}
