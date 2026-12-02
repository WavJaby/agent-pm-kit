// SPDX-License-Identifier: MIT
// Hook failures made visible. A hook still exits 0 and never blocks a prompt, tool or compaction; each swallowed error gets a stderr note and one row in <state>/hook-errors.log.
// session-note.mjs (SessionStart, PM only) reports the rows newer than the mark <state>/cache/hook-errors.mark once, then moves the mark.
// KEEP = 200 rows: the report reads only rows since the mark, and a failure on every prompt (the 0.1.9 pace bug) writes one row per prompt, so the newest 200 hold a crash loop's tail.
// Row = ~110 fixed bytes + msg <= 300 + frame <= 200 chars: ~610 bytes of ASCII, so 200 rows ~ 125 KB. Non-ASCII takes up to 3 bytes a char: the row count, not the byte size, is the bound.
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { hookErrorLog, hookErrorMark } from "./paths.mjs";

const KEEP = 200;
const MSG_MAX = 300;
const FRAME_MAX = 200;
const PLUGIN_JSON = resolve(dirname(fileURLToPath(import.meta.url)), "..", ".claude-plugin", "plugin.json");

/** Stderr note + one row {t, hook, msg, frame, version}. Never throws; the note says whether the row was written. */
export function hookError(hook, e) {
  let msg = "";
  let logged = false;
  try {
    msg = oneLine(e?.message ?? e).slice(0, MSG_MAX);
    append(hookErrorLog(), `${JSON.stringify({ t: new Date().toISOString(), hook, msg, frame: frameOf(e).slice(0, FRAME_MAX), version: pluginVersion() })}\n`);
    logged = true;
  } catch { } // no channel left: the note below says "log not written"
  try {
    process.stderr.write(`${hook} hook: ${msg} (ignored${logged ? `; logged to ${hookErrorLog()}` : "; log not written"})\n`);
  } catch { }
}

/** Log rows newer than the mark, oldest first; undefined when none. floor: all KEEP rows are new, so older new rows may be trimmed and the count is a floor. */
export function unreportedHookErrors() {
  const mark = readMark();
  const fresh = parseRows(readLog()).filter((r) => r.t > mark);
  if (!fresh.length) return undefined;
  return { rows: fresh, newest: fresh.reduce((m, r) => (r.t > m ? r.t : m), ""), floor: fresh.length >= KEEP };
}

/** Moves the mark to t, the newest reported row's time. */
export function markHookErrorsReported(t) {
  mkdirSync(dirname(hookErrorMark()), { recursive: true });
  writeFileSync(hookErrorMark(), `${t}\n`);
}

/** Append one row, then trim to the newest KEEP rows. The trim rewrites in place, not by rename: a rename over a file a reader holds open fails on Windows and the log would grow past KEEP. A row another process appends during the trim is lost (diagnostic log, accepted). */
function append(file, line) {
  mkdirSync(dirname(file), { recursive: true });
  appendFileSync(file, line);
  try {
    const rows = readFileSync(file, "utf8").split("\n").filter(Boolean);
    if (rows.length > KEEP) writeFileSync(file, `${rows.slice(-KEEP).join("\n")}\n`);
  } catch { } // not logged: a row here would call the same trim again; the next append retries
}

// Unreadable mark = none: the rows come back and are reported again, so the failure stays visible.
function readMark() {
  try { return readFileSync(hookErrorMark(), "utf8").trim(); } catch { return ""; }
}

// No log = no errors; any other read failure propagates to the caller.
function readLog() {
  try { return readFileSync(hookErrorLog(), "utf8"); } catch (e) { if (e.code === "ENOENT") return ""; throw e; }
}

function parseRows(text) {
  const out = [];
  for (const l of text.split("\n")) {
    if (!l) continue;
    try { const o = JSON.parse(l); if (typeof o?.t === "string") out.push(o); } catch { } // torn line from a concurrent append: skipped
  }
  return out;
}

function pluginVersion() {
  try { return JSON.parse(readFileSync(PLUGIN_JSON, "utf8")).version ?? ""; } catch { return ""; } // no manifest in this copy: version unknown
}

/** First "at ..." line of an Error's stack; "" for a value without one. */
function frameOf(e) {
  return String(e?.stack ?? "").split("\n").find((l) => /^\s+at /.test(l))?.trim() ?? "";
}

const oneLine = (s) => String(s).replace(/\s+/g, " ").trim();
