import {
  DOCS_TABLE,
  docsPaths,
  hookError,
  optInAt,
  pluginTools,
  projectRoot,
  stateOn,
  stateRoot,
  uvRun
} from "./chunk-7VRE7NCW.mjs";
import {
  paceBand,
  resetPromptState
} from "./chunk-WDTPIMMZ.mjs";
import {
  readLedger
} from "./chunk-ZG5CVB4I.mjs";
import {
  locked,
  writeFileAtomic
} from "./chunk-FABKJUBV.mjs";
import {
  pluginRoot
} from "./chunk-A2FJXY6R.mjs";
import {
  runTool
} from "./chunk-HV3TXR3Z.mjs";
import {
  PM,
  addContext,
  block,
  isDelegatedThread,
  platformAdapter,
  readHookEvent,
  renderHookOutput,
  role,
  sticky,
  transcriptPlatform
} from "./chunk-I6JFOMWZ.mjs";

// plugins/agent-pm-kit/lib/project-state.ts
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
function entryPaths(entryUrl) {
  const tools = pluginTools(pluginRoot(entryUrl));
  return {
    self: fileURLToPath(entryUrl).split(sep).join("/"),
    docsStatePy: tools.docsStatePy,
    contextUsagePy: tools.contextUsagePy
  };
}
var TOOL_TIMEOUT_MS = 2e4;
var SESSION_BLOCK_DIFF_LIMIT = 0.7;
var SESSION_RETENTION_MS = 30 * 24 * 60 * 60 * 1e3;
var BLOCKED_LOCK_WAIT_MS = 5e3;
function guidance(paths) {
  return `PM: project state (open items, manager requests, running workers, merges owed, worktrees) is derived from docs/.agent by \`${uvRun(paths.docsStatePy, "show")}\` and from the session by \`${uvRun(paths.contextUsagePy, "--state")}\`, and re-injected after this compaction by the SessionStart hook; no file carries it. The summary carries the current conversation thread only (what the Manager asked last, in their words; what is half-done in this turn). Do not copy worker lists, land queues, quota or disk state into it.`;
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
  return locked(`${file}.lock`, () => {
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
  }, BLOCKED_LOCK_WAIT_MS);
}
function blockReason(missing, docsStatePy) {
  const list = missing.map((m) => `${m.key} ${JSON.stringify(m.text.replace(/\s+/g, " ").slice(0, REASON_TEXT_CHARS))}`).join("; ");
  return `unrecorded manager messages: ${list}. Record them now with one \`${uvRun(docsStatePy, "rec")}\` call (stdin JSON; null = opens and decides nothing, a pure question answered this turn too; approve or pick, option answers too = ref + record; item = text (new ask, one request per ask; refused near an earlier request or with record, unless new = why) | ref (existing: + text = reword, alone = question or repeat, opens nothing) | from (split part, two or more per request); at only with record; fold = duplicate; also = earlier keys of the same request): ${REC_SHAPE}`;
}
var BAND_NAME = /(?:^|: )(land|stop): /;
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
function compactBlock(p, contextUsagePy, env = process.env) {
  const thread = t3Thread(env);
  if (!thread || !p.transcript?.ref) return "";
  const m = paceBand(p.sessionId);
  if (!m || typeof m.band !== "string" || !BAND_NAME.test(m.band)) return "";
  const { queued, boundary } = p.transcript.compactState(thread);
  if (queued || boundary && boundary.epoch > m.t) return "";
  if (!firstBlocks(p.sessionId ?? "", [{ key: `compact:${p.sessionId}:${m.band.split(":")[0]}:${boundary?.stamp ?? "none"}` }]).length) return "";
  return `no /compact queued since the last compaction, at the band: ${m.band}. Or, when the work in flight needs more room, extend this session instead: \`${uvRun(contextUsagePy, `--extend K --session ${p.sessionId}`)}\` (K in thousand tokens), stating the size and reason.`;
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
function offerText(dispatchFirst, docsStatePy) {
  const full = `full: request ledger and item state plus project-docs (a private docs corpus in \`docs/.agent/\`, drift checks, hidden notes; optional pre-commit gate)`;
  const disp = "dispatch-only: request ledger, item state and the Stop gate only, in `docs/.agent/` (git-ignored, no Markdown); your `docs/` and docs tooling are never read as ours or written";
  const [a, b] = dispatchFirst ? [`${disp} (recommended: this project keeps its own docs)`, full] : [`${full} (recommended)`, disp];
  const cmd = (o) => o === full ? `\`${uvRun(docsStatePy, "init")}\` (+ \`--gate\` on a yes to the gate)` : `\`${uvRun(docsStatePy, "init --layout off")}\``;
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
  return offerText(ownDocs(root), paths.docsStatePy);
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
      if (now - statSync(file).mtimeMs > SESSION_RETENTION_MS) unlinkSync(file);
    } catch {
    }
  }
}
function sessionStart(p, root, paths, runProjectTool = tool) {
  if (p.source !== "resume") resetPromptState(p.sessionId);
  const sid = /^[0-9a-f-]{36}$/.test(p.sessionId ?? "") ? ["--session", p.sessionId] : [];
  const lead = p.source === "compact" ? "Post-compaction state for the PM. The summary is not a state carrier; this is. Before acting on anything the summary lists as pending, check it against this block, and read every worker thread's status if the summary mentions a Manager interrupt." : "Project state for the PM, derived from the docs graph, git and the ledger.";
  const ctxArgs = p.platform === "claude" ? ["--state", "--cwd", root, ...sid] : ["--state", "--cwd", root, "--platform", p.platform, ...p.transcript?.ref ? ["--transcript", p.transcript.ref] : [], ...sid];
  const parts = [lead, `$ ${uvRun(paths.docsStatePy, "show")}
` + runProjectTool("docs_state", paths.docsStatePy, ["show"], root), `$ ${uvRun(paths.contextUsagePy, "--state")}
` + runProjectTool("context_usage", paths.contextUsagePy, ctxArgs, root)];
  if (p.transcript?.ref) parts.push(`This session's transcript, input of the clean-point check (unrecorded manager message keys for \`${uvRun(paths.docsStatePy, `show --clean --session ${p.sessionId ?? "<session id>"} --messages`)}\`): node "${paths.self}" pending "${p.transcript.ref}"`);
  return sticky("project-state", PM, sessionBlock(p.sessionId, p.source, parts.join("\n\n")));
}
function handle(mode, p, paths) {
  if (role(p) !== PM) return;
  if (mode === "session-start" || mode === "pre-compact") {
    const root = storeRoot(p.cwd);
    if (root === null) return;
    if (mode === "session-start") addContext({ platform: p.platform, event: "SessionStart" }, sessionStart(p, root, paths));
    else process.stdout.write(renderHookOutput(p.platform, { kind: "text", text: sticky("project-state", PM, guidance(paths)) }));
    return;
  }
  const a = adoption(p.cwd ?? process.cwd());
  if (mode === "stop") {
    const fresh = a ? firstBlocks(p.sessionId ?? "", unrecorded(p.transcript, a.rows, a.since)) : [];
    const reasons = [compactBlock(p, paths.contextUsagePy), fresh.length ? blockReason(fresh, paths.docsStatePy) : ""].filter(Boolean);
    if (reasons.length) block(p, reasons.join(" "));
    return;
  }
  if (!a) {
    const text = mode === "prompt" ? offer(p.cwd, paths) : void 0;
    if (text) addContext({ platform: p.platform, event: "UserPromptSubmit" }, sticky("project-state", PM, text));
    return;
  }
  const m = p.transcript?.promptMessage(a.since, p.prompt);
  if (m) addContext({ platform: p.platform, event: "UserPromptSubmit" }, sticky("project-state", PM, `manager message key ${m.key}: record it with \`${uvRun(paths.docsStatePy, "rec")}\` in this turn (an unrecorded key blocks one Stop).`));
}
function pending(transcript) {
  if (!transcript) throw new Error("usage: project-state.mjs pending <transcript.jsonl>");
  const a = adoption(process.cwd());
  if (a) process.stdout.write(unrecorded(platformAdapter(transcriptPlatform(transcript)).transcriptAt(transcript), a.rows, a.since).map((m) => `${m.key}
`).join(""));
}
function main(entryUrl, platform) {
  const [mode, arg] = process.argv.slice(2);
  try {
    const paths = entryPaths(entryUrl);
    if (mode === "pending") pending(arg);
    else if (["session-start", "pre-compact", "stop", "prompt"].includes(mode)) handle(mode, readHookEvent(platform), paths);
    else throw new Error(`unknown mode ${mode}`);
  } catch (e) {
    hookError(`project-state ${mode}`, e);
    if (mode === "pending") process.exitCode = 1;
  }
}

export {
  t3Thread,
  main
};
//# sourceMappingURL=chunk-MAYZ7MST.mjs.map
