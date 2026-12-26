import "./chunk-ADJ62FA4.mjs";
import {
  paceBand,
  resetPromptState
} from "./chunk-MEDFAPRQ.mjs";
import "./chunk-OTSJPZ26.mjs";
import "./chunk-KOCD3UE6.mjs";
import "./chunk-SONLZYC7.mjs";
import "./chunk-LUDIRNDN.mjs";
import "./chunk-7WNRSTKY.mjs";
import "./chunk-ZR7IVQEX.mjs";
import "./chunk-HFWDTHDJ.mjs";
import "./chunk-2KTG7C62.mjs";
import "./chunk-T6M2CWKD.mjs";
import "./chunk-7GVNUOU6.mjs";
import "./chunk-E4ME4FE5.mjs";
import "./chunk-A3J7NFQV.mjs";
import "./chunk-BZ65AQKH.mjs";
import "./chunk-ABRT6GFW.mjs";
import "./chunk-56SXJLVF.mjs";
import {
  Stop,
  stateLines,
  t3Thread
} from "./chunk-O4IKOPRP.mjs";
import "./chunk-RYKWTXZE.mjs";
import "./chunk-GJKXQI6D.mjs";
import "./chunk-HGRCO6YZ.mjs";
import "./chunk-FD2KGGGV.mjs";
import "./chunk-6X2TY3PW.mjs";
import {
  readLedger
} from "./chunk-GU7OSSWG.mjs";
import "./chunk-BNF2776E.mjs";
import "./chunk-I3RYAIOW.mjs";
import "./chunk-XSZ73KCW.mjs";
import {
  locked,
  writeFileAtomic
} from "./chunk-ENPIDIIG.mjs";
import {
  runInWorker
} from "./chunk-GZP7XJ4N.mjs";
import {
  PM,
  blockOutput,
  callEvent,
  contextOutput,
  renderHookOutput,
  role,
  sticky
} from "./chunk-G4PVGOS6.mjs";
import "./chunk-NZAMWIVQ.mjs";
import {
  hookError
} from "./chunk-MSMOFQSU.mjs";
import {
  PLUGIN_ROOT
} from "./chunk-5IZVCS4I.mjs";
import {
  DOCS_TABLE,
  docsPaths,
  nodeRun,
  optInAt,
  pluginTools,
  projectRoot,
  stateOn,
  stateRoot
} from "./chunk-2PWBDHSI.mjs";
import "./chunk-FLGC65SR.mjs";

// plugins/agent-pm-kit/lib/project-state.ts
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
var SHOW_TIMEOUT_MS = 2e4;
var SESSION_BLOCK_DIFF_LIMIT = 0.7;
var SESSION_RETENTION_MS = 30 * 24 * 60 * 60 * 1e3;
var BLOCKED_LOCK_WAIT_MS = 5e3;
function guidance(paths) {
  return `PM: project state (open items, manager requests, running workers, merges owed, worktrees) is derived from docs/.agent by \`${nodeRun(paths.docsStateMjs, "show")}\` and from the session by \`${nodeRun(paths.contextUsageMjs, "--state")}\`, and re-injected after this compaction by the SessionStart hook; no file carries it. The summary carries the current conversation thread only (what the Manager asked last, in their words; what is half-done in this turn). Do not copy worker lists, land queues, quota or disk state into it.`;
}
var REASON_TEXT_CHARS = 80;
var REC_SHAPE = '{"msgs": {"<key>": null | [{"text"?: "<request>", "ref"?: "req:<n>", "from"?: "req:<k>", "at"?: "<section>", "record"?: "<decision>", "new"?: "<why>", "also"?: ["<key>"]}]}, "fold"?: {"req:<k>": "req:<m>"}}';
function adoption(cwd) {
  const root = projectRoot(cwd);
  if (root === null || !stateOn(root)) return null;
  const rows = readLedger(docsPaths(root).ledger);
  const since = optInAt(rows);
  return since === null ? null : { rows, since };
}
function unrecorded(transcript, rows, since) {
  const recorded = new Set(rows.filter((r) => r.t === "msg").map((r) => r.key));
  return (transcript?.managerMessages(since) ?? []).filter((m) => !recorded.has(m.key));
}
var blockedFile = () => join(stateRoot(), "project-state-blocked.json");
function firstBlocks(session, missing) {
  if (!missing.length) return missing;
  const file = blockedFile();
  mkdirSync(dirname(file), { recursive: true });
  return locked(
    `${file}.lock`,
    () => {
      let seen = {};
      try {
        seen = JSON.parse(readFileSync(file, "utf8")) ?? {};
      } catch {
      }
      const before = seen[session]?.keys ?? [];
      const fresh = missing.filter((m) => !before.includes(m.key));
      if (fresh.length) {
        const now = Date.now();
        const live = Object.entries(seen).filter(([, s]) => s !== void 0 && now - s.t <= SESSION_RETENTION_MS);
        writeFileAtomic(file, JSON.stringify({ ...Object.fromEntries(live), [session]: { t: now, keys: [...before, ...fresh.map((m) => m.key)] } }));
      }
      return fresh;
    },
    BLOCKED_LOCK_WAIT_MS
  );
}
function blockReason(missing, docsStateMjs) {
  const list = missing.map((m) => `${m.key} ${JSON.stringify(m.text.replace(/\s+/g, " ").slice(0, REASON_TEXT_CHARS))}`).join("; ");
  return `unrecorded manager messages: ${list}. Record them now with one \`${nodeRun(docsStateMjs, "rec")}\` call (stdin JSON; null = opens and decides nothing, a pure question answered this turn too; approve or pick, option answers too = ref + record; item = text (new ask, one request per ask; refused near an earlier request or with record, unless new = why) | ref (existing: + text = reword, alone = question or repeat, opens nothing) | from (split part, two or more per request); at only with record; fold = duplicate; also = earlier keys of the same request): ${REC_SHAPE}`;
}
var BAND_NAME = /(?:^|: )(land|stop): /;
function compactBlock(p, contextUsageMjs, env = process.env) {
  const thread = t3Thread(env);
  if (!thread || !p.transcript?.ref) return "";
  const m = paceBand(p.sessionId);
  if (!m || typeof m.band !== "string" || !BAND_NAME.test(m.band)) return "";
  const { queued, boundary } = p.transcript.compactState(thread);
  if (queued || boundary && boundary.epoch > m.t) return "";
  if (!firstBlocks(p.sessionId ?? "", [{ key: `compact:${p.sessionId}:${m.band.split(":")[0]}:${boundary?.stamp ?? "none"}` }]).length) return "";
  return `no /compact queued since the last compaction, at the band: ${m.band}. Or, when the work in flight needs more room, extend this session instead: \`${nodeRun(contextUsageMjs, `--extend K --session ${p.sessionId}`)}\` (K in thousand tokens), stating the size and reason.`;
}
var askedFile = () => join(stateRoot(), "project-docs-asked.json");
var ASK_VERSION = 2;
var DOCS_SITE = [/^mkdocs\.ya?ml$/, /^docusaurus\.config\./];
function ownDocs(root) {
  if (existsSync(join(root, "docs", "conf.py"))) return true;
  try {
    if (readdirSync(root).some((n) => DOCS_SITE.some((re) => re.test(n)))) return true;
  } catch {
  }
  const r = spawnSync("git", ["ls-files", "-z", "--", "docs"], { cwd: root, encoding: "utf8", windowsHide: true, timeout: 5e3 });
  return (r.stdout ?? "").split("\0").some((f) => f.endsWith(".md") && !f.startsWith(`docs/${DOCS_TABLE.PRIVATE}/`));
}
function offerText(dispatchFirst, docsStateMjs) {
  const full = `full: request ledger and item state plus project-docs (a private docs corpus in \`docs/.agent/\`, drift checks, hidden notes; optional pre-commit gate)`;
  const disp = "dispatch-only: request ledger, item state and the Stop gate only, in `docs/.agent/` (git-ignored, no Markdown); your `docs/` and docs tooling are never read as ours or written";
  const [a, b] = dispatchFirst ? [`${disp} (recommended: this project keeps its own docs)`, full] : [`${full} (recommended)`, disp];
  const cmd = (o) => o === full ? `\`${nodeRun(docsStateMjs, "init")}\` (+ \`--gate\` on a yes to the gate)` : `\`${nodeRun(docsStateMjs, "init --layout off")}\``;
  return `agent-pm-kit: this project has no project state yet (no \`docs/.agent/.project-docs\`), so no request ledger, item state or Stop gate on unrecorded messages runs here. The manager picks one; ask in this turn's closing message: (1) ${a}; (2) ${b}; (3) neither. On (1): ${cmd(dispatchFirst ? disp : full)}; on (2): ${cmd(dispatchFirst ? full : disp)}. Nothing is created without the answer. Asked once per project.`;
}
function offer(cwd, paths) {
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
  return offerText(ownDocs(root), paths.docsStateMjs);
}
function storeRoot(cwd) {
  const root = projectRoot(resolve(cwd ?? process.cwd()));
  return root !== null && stateOn(root) ? root : null;
}
async function docsState(root, timeoutMs = SHOW_TIMEOUT_MS) {
  const r = await runInWorker("lib/project-docs/state.ts", "showAll", [root], timeoutMs);
  if (r.ok) return r.value;
  hookError("project-state session-start", new Error(`docs_state show: ${r.error}`));
  return `docs_state failed: ${r.failure === "timeout" ? `timed out after ${timeoutMs} ms` : r.error.split("\n", 1)[0]}`;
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
      if (now - statSync(file).mtimeMs > SESSION_RETENTION_MS) unlinkSync(file);
    } catch {
    }
  }
}
async function contextState(p, root) {
  const session = /^[0-9a-f-]{36}$/.test(p.sessionId ?? "") ? p.sessionId : void 0;
  try {
    return (await stateLines({ platform: p.platform, cwd: root, session, transcript: p.platform === "claude" ? void 0 : p.transcript?.ref || void 0 })).join("\n");
  } catch (e) {
    if (!(e instanceof Stop)) hookError("project-state session-start", e);
    return `context_usage failed: ${e.message}`;
  }
}
async function sessionStart(p, root, paths) {
  if (p.source !== "resume") resetPromptState(p.sessionId);
  const lead = p.source === "compact" ? "Post-compaction state for the PM. The summary is not a state carrier; this is. Before acting on anything the summary lists as pending, check it against this block, and read every worker thread's status if the summary mentions a Manager interrupt." : "Project state for the PM, derived from the docs graph, git and the ledger.";
  const parts = [lead, `$ ${nodeRun(paths.docsStateMjs, "show")}
` + await docsState(root), `$ ${nodeRun(paths.contextUsageMjs, "--state")}
` + await contextState(p, root)];
  if (p.sessionId) parts.push(`This session's id: ${p.sessionId}. Clean-point check: \`${nodeRun(paths.docsStateMjs, `show --clean --session ${p.sessionId}`)}\``);
  return sticky("project-state", PM, sessionBlock(p.sessionId, p.source, parts.join("\n\n")));
}
async function handle(mode, p, paths) {
  if (role(p) !== PM) return "";
  if (mode === "session-start" || mode === "pre-compact") {
    const root = storeRoot(p.cwd);
    if (root === null) return "";
    if (mode === "session-start") return contextOutput({ platform: p.platform, event: "SessionStart" }, await sessionStart(p, root, paths));
    return renderHookOutput(p.platform, { kind: "text", text: sticky("project-state", PM, guidance(paths)) });
  }
  const a = adoption(p.cwd ?? process.cwd());
  if (mode === "stop") {
    const fresh = a ? firstBlocks(p.sessionId ?? "", unrecorded(p.transcript, a.rows, a.since)) : [];
    const reasons = [compactBlock(p, paths.contextUsageMjs), fresh.length ? blockReason(fresh, paths.docsStateMjs) : ""].filter(Boolean);
    return reasons.length ? blockOutput(p, reasons.join(" ")) : "";
  }
  if (!a) {
    const text = mode === "prompt" ? offer(p.cwd, paths) : void 0;
    return text ? contextOutput({ platform: p.platform, event: "UserPromptSubmit" }, sticky("project-state", PM, text)) : "";
  }
  const m = p.transcript?.promptMessage(a.since, p.prompt);
  return !m ? "" : contextOutput({ platform: p.platform, event: "UserPromptSubmit" }, sticky("project-state", PM, `manager message key ${m.key}: record it with \`${nodeRun(paths.docsStateMjs, "rec")}\` in this turn (an unrecorded key blocks one Stop).`));
}
async function main(call) {
  const mode = call.args[0];
  try {
    const paths = pluginTools(PLUGIN_ROOT);
    if (["session-start", "pre-compact", "stop", "prompt"].includes(mode)) return await handle(mode, callEvent(call), paths);
    throw new Error(`unknown mode ${mode}`);
  } catch (e) {
    hookError(`project-state ${mode}`, e);
    return "";
  }
}
export {
  adoption,
  askedFile,
  blockReason,
  blockedFile,
  compactBlock,
  docsState,
  main,
  offer,
  offerText,
  sessionBlock,
  sessionStart,
  unrecorded
};
//# sourceMappingURL=project-state-MRE64PLQ.mjs.map
