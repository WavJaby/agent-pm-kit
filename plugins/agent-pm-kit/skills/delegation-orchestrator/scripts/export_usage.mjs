#!/usr/bin/env node

// plugins/agent-pm-kit/lib/node-guard.ts
var NODE_MIN = 22;
var major = Number(process.versions.node.split(".")[0]);
if (!process.versions.bun && major < NODE_MIN) {
  process.stderr.write(`agent-pm-kit: Node ${NODE_MIN} or newer is required (found v${process.versions.node}); hooks are off until Node is updated: https://nodejs.org
`);
  process.exit(1);
}

// plugins/agent-pm-kit/lib/export-usage.ts
import { once } from "node:events";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { parseArgs } from "node:util";
import zlib from "node:zlib";

// plugins/agent-pm-kit/lib/iso-time.ts
var ISO_RE = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,6}))?)?(Z|[+-]\d{2}:?\d{2})?)?$/;
function isoSeconds(s) {
  const m = ISO_RE.exec(s);
  if (!m) return NaN;
  const [y, mo, d, H = "0", M = "0", S = "0", frac = "0", zone] = m.slice(1);
  const [year, month, day, hour, minute, second] = [y, mo, d, H, M, S].map(Number);
  const ms = Number(frac.padEnd(3, "0").slice(0, 3));
  const wall = Date.UTC(year, month - 1, day, hour, minute, second, ms);
  if (new Date(wall).getUTCMonth() !== month - 1 || new Date(wall).getUTCDate() !== day || hour > 23 || minute > 59 || second > 59) return NaN;
  if (zone === void 0) return new Date(year, month - 1, day, hour, minute, second, ms).getTime() / 1e3;
  if (zone === "Z") return wall / 1e3;
  const off = (Number(zone.slice(1, 3)) * 60 + Number(zone.slice(-2))) * 6e4;
  return (zone[0] === "+" ? wall - off : wall + off) / 1e3;
}

// plugins/agent-pm-kit/lib/paths.ts
import os from "node:os";
var home = () => os.homedir();
var PRIVATE = ".agent";
var NOTES = `${PRIVATE}/hidden-note`;
var ARCHIVE = `${PRIVATE}/archive`;
var DOCS_TABLE = Object.freeze({
  PRIVATE,
  PUBLIC_KINDS: ["index", "reference"],
  PLAN: `${PRIVATE}/plan`,
  NOTES,
  NOTES_INDEX: `${NOTES}/.notes-index.json`,
  NOTES_HASHES: `${NOTES}/.notes-hashes.json`,
  PAPERS: `${PRIVATE}/papers`,
  PAPER_SOURCE: `${PRIVATE}/papers/*/source/**`,
  // fetched e-prints verbatim: not corpus (project.ts isPaperSource); a worktree set's corpus member leaves them out (worktree-set.ts create)
  OPT_IN: `${PRIVATE}/.project-docs`,
  DRIFT_STATE: `${PRIVATE}/.drift-state`,
  EXTERNAL_ROOTS: `${PRIVATE}/.external-roots`,
  DENYLIST: `${PRIVATE}/.public-denylist`,
  LEDGER: `${PRIVATE}/.ledger.jsonl`,
  // append-only JSONL of machine-written state rows (dispatch, report, ...); tracked by the docs/.agent repo, the only home of manager requests
  LEDGER_LOCK: `${PRIVATE}/.ledger.lock`,
  // lib/lockfile.ts lock of every ledger writer; ignored by the docs/.agent repo
  CODE_ROOT: `${PRIVATE}/.code-root`,
  // the code checkout this corpus cites when it is not the project root; read by codeKey
  UNMANAGED: ["reports", NOTES],
  REFERENCE: `${PRIVATE}/reference`,
  // the module mirror (lib/project-docs/project.ts moduleOfDoc)
  ARCHIVE,
  // retired docs: the live path under it
  LEGACY: `${ARCHIVE}/legacy`,
  // from older layouts, mirrors nothing
  ROOT_MARKERS: [`docs/${PRIVATE}`, ".git", "pyproject.toml"]
  // [corpus, repo, project]: the repo bounds the corpus search; project applies only with no repo above cwd
});
var SOURCE_SUFFIXES = Object.freeze([".py", ".java", ".rs", ".c", ".h", ".js", ".mjs", ".cjs", ".ts", ".mts", ".cts", ".tsx"]);

// plugins/agent-pm-kit/lib/export-usage.ts
var HELP = `usage: export_usage.mjs [--since DATE]

Writes this machine's Claude usage records as tar.gz on stdout.

For quota calibration on another machine. No conversation content is written.
The piped file is the installed plugin's release copy, standalone: any directory on the remote, node 22+, script on stdin:
  ssh HOST 'node --input-type=module - --since DATE' < export_usage.mjs | tar -xzf - -C ~/.agent-pm-kit/quota-remote/HOST
  (without --since: ssh HOST 'node --input-type=module -' < export_usage.mjs | tar ...)
In a checkout the entry imports lib/ and is not standalone: pipe the built file (.build/plugin/...).

Why: the quota (used5/used7) is account-wide, but spend is computed from local transcripts only; a second machine on the same account inflates %/$ unless its usage is imported.
Assumes the remote runs on the local default account: no session-acct or history rows travel, so its spend lands on that account; a remote on another account is misattributed.
Fits and the quota report read every <state>/quota-remote/<host>/ (create the dir first); the report flags an import older than the newest sample by more than half an hour: re-export before a report.
Per assistant message it keeps: timestamp, model, message id, requestId and the usage block. Prompts, outputs, tool calls, paths and titles are dropped.
Project and session names become 16-hex SHA-256 prefixes; a subagents/ layer keeps its name, so the loader still marks those as children.
Tree: <project-hash>/<session-hash>.jsonl in transcript line shape, so the quota loader reads it like projects/.
--since DATE skips files last modified before DATE (ISO date, or datetime with Z or +-hh:mm; a datetime without zone is local time; default: all). A file without usage records is not written.
Stdout carries only the archive; a progress line goes to stderr. Nothing is written to disk.

Reads: \${CLAUDE_CONFIG_DIR:-~/.claude}/projects/**/*.jsonl
Default: read-only

options:
  --since DATE  skip files last modified before DATE (ISO date, or datetime with Z or +-hh:mm; a datetime without zone is local time; default: all)
  -h, --help    this text
`;
var hashName = (s) => crypto.createHash("sha256").update(s).digest("hex").slice(0, 16);
var truthy = (v) => {
  if (Array.isArray(v)) return v.length > 0;
  if (typeof v === "object" && v !== null) return Object.keys(v).length > 0;
  return Boolean(v);
};
var isDict = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
function usageLines(file) {
  const kept = [];
  for (const line of fs.readFileSync(file, "utf8").split("\n")) {
    if (!line.includes('"usage"')) continue;
    let d;
    try {
      d = JSON.parse(line);
    } catch {
      continue;
    }
    if (!isDict(d)) continue;
    const m = d.message;
    if (!isDict(m) || !truthy(m.usage) || !truthy(m.model) || !truthy(d.timestamp)) continue;
    kept.push(
      JSON.stringify({
        type: "type" in d ? d.type : "assistant",
        timestamp: d.timestamp,
        requestId: d.requestId ?? null,
        message: { id: m.id ?? null, model: m.model, usage: m.usage }
      })
    );
  }
  return kept;
}
function transcripts(root, rel = []) {
  const out = [];
  for (const e of fs.readdirSync(path.join(root, ...rel), { withFileTypes: true })) {
    if (e.isDirectory()) out.push(...transcripts(root, [...rel, e.name]));
    else if (e.name.endsWith(".jsonl")) out.push([...rel, e.name]);
  }
  return out;
}
var octal = (n, width) => n.toString(8).padStart(width, "0");
function header(name, size, mtime, type, mode) {
  if (Buffer.byteLength(name) > 100) throw new Error(`tar name too long: ${name}`);
  const b = Buffer.alloc(512);
  b.write(name, 0, "utf8");
  b.write(octal(mode, 7), 100);
  b.write(octal(0, 7), 108);
  b.write(octal(0, 7), 116);
  b.write(octal(size, 11), 124);
  b.write(octal(mtime, 11), 136);
  b.fill(32, 148, 156);
  b.write(type, 156);
  b.write("ustar", 257, "utf8");
  b.write("00", 263, "utf8");
  let sum = 0;
  for (const x of b) sum += x;
  b.write(`${octal(sum, 6)}\0 `, 148, "utf8");
  return b;
}
async function exportUsage(root, out, cut) {
  const gz = zlib.createGzip();
  const done = pipeline(gz, out);
  const put = async (buf) => {
    if (!gz.write(buf)) await once(gz, "drain");
  };
  const now = Math.floor(Date.now() / 1e3);
  const made = /* @__PURE__ */ new Set();
  let files = 0;
  let records = 0;
  for (const parts of transcripts(root)) {
    const src = path.join(root, ...parts);
    if (fs.statSync(src).mtimeMs / 1e3 < cut) continue;
    const dst = [...parts.slice(0, -1).map((p) => p === "subagents" ? p : hashName(p)), `${hashName(parts[parts.length - 1].slice(0, -".jsonl".length))}.jsonl`];
    const kept = usageLines(src);
    if (kept.length === 0) continue;
    for (let i = 1; i < dst.length; i++) {
      const sub = dst.slice(0, i).join("/");
      if (made.has(sub)) continue;
      made.add(sub);
      await put(header(sub, 0, now, "5", 493));
    }
    const data = Buffer.from(`${kept.join("\n")}
`, "utf8");
    await put(header(dst.join("/"), data.length, now, "0", 420));
    await put(data);
    const pad = (512 - data.length % 512) % 512;
    if (pad) await put(Buffer.alloc(pad));
    files++;
    records += kept.length;
  }
  await put(Buffer.alloc(1024));
  gz.end();
  await done;
  return { files, records };
}
async function main(argv) {
  let values;
  try {
    ({ values } = parseArgs({ args: argv, options: { since: { type: "string" }, help: { type: "boolean", short: "h" } }, allowPositionals: false, strict: true }));
  } catch (e) {
    process.stderr.write(`usage: export_usage.mjs [--since DATE]
export_usage.mjs: error: ${e.message}
`);
    return 2;
  }
  if (values.help) {
    process.stdout.write(HELP);
    return 0;
  }
  const since = values.since ?? "";
  const cut = since ? isoSeconds(since) : 0;
  if (Number.isNaN(cut)) {
    process.stderr.write(`export_usage: bad --since '${since}'
`);
    return 2;
  }
  const base = process.env.CLAUDE_CONFIG_DIR || path.join(home(), ".claude");
  const root = path.join(base, "projects");
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
    process.stderr.write(`export_usage: no ${root}
`);
    return 1;
  }
  const { files, records } = await exportUsage(root, process.stdout, cut);
  process.stderr.write(`export_usage: ${files} session files, ${records} usage records
`);
  return 0;
}

// plugins/agent-pm-kit/skills/delegation-orchestrator/scripts/export_usage.mjs
process.exitCode = await main(process.argv.slice(2));
//# sourceMappingURL=export_usage.mjs.map
