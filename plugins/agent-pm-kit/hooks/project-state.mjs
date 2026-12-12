import "../chunks/chunk-JLRO7XXL.mjs";
import {
  readLedger
} from "../chunks/chunk-KAA2M7KT.mjs";
import "../chunks/chunk-OINTL2ZZ.mjs";
import {
  paceBand,
  resetPromptState
} from "../chunks/chunk-LCW7INPM.mjs";
import "../chunks/chunk-NM3XUC2K.mjs";
import "../chunks/chunk-OS2FXXSY.mjs";
import "../chunks/chunk-5WKPJOB3.mjs";
import {
  runTool
} from "../chunks/chunk-2YKTLJUS.mjs";
import {
  PM,
  addContext,
  block,
  isDelegatedThread,
  managerMessages,
  promptMessage,
  readPayload,
  role,
  sticky
} from "../chunks/chunk-77LYFTOV.mjs";
import {
  hookError
} from "../chunks/chunk-XFH2R724.mjs";
import {
  DOCS_TABLE,
  docsPaths,
  optInAt,
  projectRoot,
  stateOn,
  stateRoot
} from "../chunks/chunk-5OSVYZTX.mjs";

// plugins/agent-pm-kit/hooks/project-state.mjs
import { spawnSync } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
var SELF = fileURLToPath(import.meta.url);
var STATE_PY = fileURLToPath(new URL("../skills/project-docs/tools/docs_state.py", import.meta.url));
var USAGE_PY = fileURLToPath(new URL("../skills/delegation-orchestrator/scripts/context_usage.py", import.meta.url));
var TOOL_TIMEOUT_MS = 2e4;
var SESSION_BLOCK_DIFF_LIMIT = 0.7;
var SESSION_BLOCK_RETENTION_MS = 30 * 24 * 60 * 60 * 1e3;
var GUIDANCE = "PM: project state (open items, manager requests, running workers, merges owed, worktrees) is derived from docs/.agent by `docs_state.py show` and from the session by `context_usage.py --state`, and re-injected after this compaction by the SessionStart hook; no file carries it. The summary carries the current conversation thread only (what the Manager asked last, in their words; what is half-done in this turn). Do not copy worker lists, land queues, quota or disk state into it.";
var REASON_TEXT_CHARS = 80;
var REC_SHAPE = '{"msgs": {"<key>": null | [{"text"?: "<request>", "ref"?: "req:<n>", "from"?: "req:<k>", "at"?: "<section>", "record"?: "<decision>", "new"?: "<why>", "also"?: ["<key>"]}]}, "fold"?: {"req:<k>": "req:<m>"}}';
function adoption(cwd) {
  const root = projectRoot(cwd);
  if (root === null || !stateOn(root)) return null;
  const rows = readLedger(docsPaths(root).ledger);
  const since = optInAt(rows);
  return since === null ? null : { rows, since };
}
function unrecorded(transcriptPath, rows, since) {
  const recorded = new Set(rows.filter((r) => r.t === "msg").map((r) => r.key));
  return managerMessages(transcriptPath, since).filter((m) => !recorded.has(m.key));
}
var blockedFile = () => join(stateRoot(), "project-state-blocked.json");
function firstBlocks(missing) {
  let seen = [];
  try {
    seen = JSON.parse(readFileSync(blockedFile(), "utf8"));
  } catch {
  }
  const fresh = missing.filter((m) => !seen.includes(m.key));
  if (fresh.length) {
    mkdirSync(dirname(blockedFile()), { recursive: true });
    writeFileSync(blockedFile(), JSON.stringify([...seen, ...fresh.map((m) => m.key)]));
  }
  return fresh;
}
function blockReason(missing) {
  const list = missing.map((m) => `${m.key} ${JSON.stringify(m.text.replace(/\s+/g, " ").slice(0, REASON_TEXT_CHARS))}`).join("; ");
  return `unrecorded manager messages: ${list}. Record them now with one docs_state.py rec call (stdin JSON; null = opens and decides nothing, a pure question answered this turn too; approve or pick, option answers too = ref + record; item = text (new ask, one request per ask; refused near an earlier request or with record, unless new = why) | ref (existing: + text = reword, alone = question or repeat, opens nothing) | from (split part, two or more per request); at only with record; fold = duplicate; also = earlier keys of the same request): ${REC_SHAPE}`;
}
var BAND_NAME = /(?:^|: )(land|stop): /;
var TAIL_BYTES = 4 << 20;
function t3Thread(env = process.env) {
  const thread = env.T3CODE_THREAD_ID ?? "";
  if (!thread || isDelegatedThread(env)) return "";
  let setup = {};
  try {
    setup = JSON.parse(readFileSync(join(stateRoot(), "setup.json"), "utf8").replace(/^﻿/, ""));
  } catch {
  }
  return setup.t3 === false ? "" : thread;
}
function tailLines(path) {
  const size = statSync(path).size;
  const len = Math.min(size, TAIL_BYTES);
  const buf = Buffer.alloc(len);
  const fd = openSync(path, "r");
  try {
    readSync(fd, buf, 0, len, size - len);
  } finally {
    closeSync(fd);
  }
  return buf.toString("utf8").split("\n");
}
var parseLine = (line) => {
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
};
function compactState(path, thread) {
  const lines = tailLines(path);
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    if (line.includes('"compact_boundary"')) {
      const o = parseLine(line);
      if (o?.subtype === "compact_boundary" && !o.isSidechain) return { queued: false, boundary: { stamp: o.timestamp ?? "?", epoch: Date.parse(o.timestamp) / 1e3 } };
    } else if (line.includes('"/compact"') && line.includes("t3_thread_send")) {
      const content = parseLine(line)?.message?.content;
      if (Array.isArray(content) && content.some((c) => c?.type === "tool_use" && /t3_thread_send$/.test(c.name ?? "") && c.input?.threadId === thread && String(c.input?.message ?? "").trim() === "/compact")) return { queued: true, boundary: null };
    }
  }
  return { queued: false, boundary: null };
}
function compactBlock(p, env = process.env) {
  const thread = t3Thread(env);
  if (!thread || !p.transcript_path) return "";
  const m = paceBand(p.session_id);
  if (!m || typeof m.band !== "string" || !BAND_NAME.test(m.band)) return "";
  const { queued, boundary } = compactState(p.transcript_path, thread);
  if (queued || boundary && boundary.epoch > m.t) return "";
  if (!firstBlocks([{ key: `compact:${p.session_id}:${m.band.split(":")[0]}:${boundary?.stamp ?? "none"}` }]).length) return "";
  return `no /compact queued since the last compaction, at the band: ${m.band}. Or, when the work in flight needs more room, extend this session instead: \`context_usage.py --extend K --session ${p.session_id}\` (K in thousand tokens), stating the size and reason.`;
}
var askedFile = () => join(stateRoot(), "project-docs-asked.json");
var ASK_VERSION = 2;
var DOCS_SITE = [/^mkdocs\.ya?ml$/, /^docusaurus\.config\./];
var DOCS_STATE_PY = fileURLToPath(new URL("../skills/project-docs/tools/docs_state.py", import.meta.url));
function ownDocs(root) {
  if (existsSync(join(root, "docs", "conf.py"))) return true;
  try {
    if (readdirSync(root).some((n) => DOCS_SITE.some((re) => re.test(n)))) return true;
  } catch {
  }
  const r = spawnSync("git", ["ls-files", "-z", "--", "docs"], { cwd: root, encoding: "utf8", windowsHide: true, timeout: 5e3 });
  return (r.stdout ?? "").split("\0").some((f) => f.endsWith(".md") && !f.startsWith(`docs/${DOCS_TABLE.PRIVATE}/`));
}
function offerText(dispatchFirst) {
  const full = `full: request ledger and item state plus project-docs (a private docs corpus in \`docs/.agent/\`, drift checks, hidden notes; optional pre-commit gate)`;
  const disp = "dispatch-only: request ledger, item state and the Stop gate only, in `docs/.agent/` (git-ignored, no Markdown); your `docs/` and docs tooling are never read as ours or written";
  const [a, b] = dispatchFirst ? [`${disp} (recommended: this project keeps its own docs)`, full] : [`${full} (recommended)`, disp];
  const cmd = (o) => o === full ? `\`uv run "${DOCS_STATE_PY}" init\` (+ \`--gate\` on a yes to the gate)` : `\`uv run "${DOCS_STATE_PY}" init --layout off\``;
  return `agent-pm-kit: this project has no project state yet (no \`docs/.agent/.project-docs\`), so no request ledger, item state or Stop gate on unrecorded messages runs here. The manager picks one; ask in this turn's closing message: (1) ${a}; (2) ${b}; (3) neither. On (1): ${cmd(dispatchFirst ? disp : full)}; on (2): ${cmd(dispatchFirst ? full : disp)}. Nothing is created without the answer. Asked once per project.`;
}
function offer(cwd) {
  const root = projectRoot(resolve(cwd ?? process.cwd()));
  if (root === null || stateOn(root) || !existsSync(join(root, ".git"))) return void 0;
  let asked = {};
  try {
    asked = JSON.parse(readFileSync(askedFile(), "utf8"));
  } catch {
  }
  if (asked[root]?.v >= ASK_VERSION) return void 0;
  mkdirSync(stateRoot(), { recursive: true });
  writeFileSync(askedFile(), JSON.stringify({ ...asked, [root]: { v: ASK_VERSION, date: (/* @__PURE__ */ new Date()).toISOString().slice(0, 10) } }));
  return offerText(ownDocs(root));
}
function storeRoot(cwd) {
  const root = projectRoot(resolve(cwd ?? process.cwd()));
  return root !== null && stateOn(root) ? root : null;
}
function tool(name, script, args, root) {
  const r = runTool(script, args, { cwd: root, encoding: "utf8", timeout: TOOL_TIMEOUT_MS, windowsHide: true });
  if (r.error) return `${name} not run: ${r.error.code ?? r.error.message}`;
  if (r.status !== 0) return `${name} failed (rc=${r.status}): ${(r.stderr ?? "").trim().split("\n").pop()}`;
  return r.stdout.trim();
}
function blockChanges(previous, current) {
  const unmatched = (lines, other) => {
    const counts = /* @__PURE__ */ new Map();
    for (const line of other) counts.set(line, (counts.get(line) ?? 0) + 1);
    return lines.filter((line) => {
      const n = counts.get(line) ?? 0;
      if (n) {
        counts.set(line, n - 1);
        return false;
      }
      return true;
    });
  };
  const oldLines = previous.split(/\r?\n/), newLines = current.split(/\r?\n/);
  const added = unmatched(newLines, oldLines), gone = unmatched(oldLines, newLines);
  if (!added.length && !gone.length) return "Project state: unchanged since the previous SessionStart.";
  const changes = ["Project state changes since the previous SessionStart:", ...added.map((line) => `+ ${line}`), ...gone.map((line) => `gone: ${line}`)].join("\n");
  return changes.length > current.length * SESSION_BLOCK_DIFF_LIMIT ? current : changes;
}
function sessionBlock(sessionId, source, current) {
  const valid = /^[0-9a-f-]{36}$/.test(sessionId ?? "");
  const dir = join(stateRoot(), "cache", "project-state");
  const file = valid ? join(dir, `${sessionId}.json`) : null;
  let previous = null;
  if (file) {
    try {
      const state = JSON.parse(readFileSync(file, "utf8"));
      if (typeof state?.block === "string") previous = state.block;
    } catch {
    }
  }
  const output = source === "resume" && previous !== null ? blockChanges(previous, current) : current;
  if (file) {
    try {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, JSON.stringify({ block: current }));
    } catch {
    }
  }
  cleanSessionBlocks(dir, valid ? sessionId : null, Date.now());
  return output;
}
function cleanSessionBlocks(dir, currentSessionId, now) {
  let names;
  try {
    names = readdirSync(dir);
  } catch {
    return;
  }
  for (const name of names) {
    if (!/^[0-9a-f-]{36}\.json$/.test(name)) continue;
    if (name === `${currentSessionId}.json`) continue;
    const file = join(dir, name);
    try {
      if (now - statSync(file).mtimeMs > SESSION_BLOCK_RETENTION_MS) unlinkSync(file);
    } catch {
    }
  }
}
function sessionStart(p, root, runProjectTool = tool) {
  if (p.source !== "resume") resetPromptState(p.session_id);
  const sid = /^[0-9a-f-]{36}$/.test(p.session_id ?? "") ? ["--session", p.session_id] : [];
  const lead = p.source === "compact" ? "Post-compaction state for the PM. The summary is not a state carrier; this is. Before acting on anything the summary lists as pending, check it against this block, and read every worker thread's status if the summary mentions a Manager interrupt." : "Project state for the PM, derived from the docs graph, git and the ledger.";
  const parts = [lead, `$ docs_state.py show
` + runProjectTool("docs_state", STATE_PY, ["show"], root), `$ context_usage.py --state
` + runProjectTool("context_usage", USAGE_PY, ["--state", "--cwd", root, ...sid], root)];
  if (p.transcript_path) parts.push(`This session's transcript, input of the clean-point check (unrecorded manager message keys for docs_state.py show --clean --session ${p.session_id ?? "<session id>"} --messages): node "${SELF}" pending "${p.transcript_path}"`);
  return sticky("project-state", PM, sessionBlock(p.session_id, p.source, parts.join("\n\n")));
}
function handle(mode, p) {
  if (role(p) !== PM) return;
  if (mode === "session-start" || mode === "pre-compact") {
    const root = storeRoot(p.cwd);
    if (root === null) return;
    if (mode === "session-start") addContext("SessionStart", sessionStart(p, root));
    else process.stdout.write(sticky("project-state", PM, GUIDANCE));
    return;
  }
  const a = adoption(p.cwd ?? process.cwd());
  if (mode === "stop") {
    const fresh = a ? firstBlocks(unrecorded(p.transcript_path, a.rows, a.since)) : [];
    const reasons = [compactBlock(p), fresh.length ? blockReason(fresh) : ""].filter(Boolean);
    if (reasons.length) block(reasons.join(" "));
    return;
  }
  if (!a) {
    const text = mode === "prompt" ? offer(p.cwd) : void 0;
    if (text) addContext("UserPromptSubmit", sticky("project-state", PM, text));
    return;
  }
  const m = promptMessage(p.transcript_path, a.since, p);
  if (m) addContext("UserPromptSubmit", sticky("project-state", PM, `manager message key ${m.key}: record it with docs_state.py rec in this turn (an unrecorded key blocks one Stop).`));
}
function pending(transcript) {
  if (!transcript) throw new Error("usage: project-state.mjs pending <transcript.jsonl>");
  const a = adoption(process.cwd());
  if (a) process.stdout.write(unrecorded(transcript, a.rows, a.since).map((m) => `${m.key}
`).join(""));
}
function main() {
  const [mode, arg] = process.argv.slice(2);
  try {
    if (mode === "pending") pending(arg);
    else if (["session-start", "pre-compact", "stop", "prompt"].includes(mode)) handle(mode, readPayload());
    else throw new Error(`unknown mode ${mode}`);
  } catch (e) {
    hookError(`project-state ${mode}`, e);
    if (mode === "pending") process.exitCode = 1;
  }
}
main();
export {
  adoption,
  askedFile,
  blockReason,
  blockedFile,
  compactBlock,
  compactState,
  offer,
  offerText,
  sessionBlock,
  sessionStart,
  t3Thread,
  unrecorded
};
//# sourceMappingURL=project-state.mjs.map
