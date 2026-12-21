import {
  NAME,
  hookError,
  pluginTools,
  projectRoot,
  projectStateRoot,
  stateNotePath,
  stateRoot,
  uvRun
} from "./chunk-ODCDA5YS.mjs";
import {
  pluginRoot
} from "./chunk-A2FJXY6R.mjs";
import {
  runToolBounded
} from "./chunk-QPRYKG7W.mjs";
import {
  NOTE_MAX
} from "./chunk-IGC7ZAJI.mjs";
import {
  WORKER,
  addContext,
  isBrief,
  latestAgentDispatches,
  parseBrief,
  readHookEvent,
  role,
  sticky,
  stripSenderHeader
} from "./chunk-5CMZVLPN.mjs";

// plugins/agent-pm-kit/lib/intake.ts
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
var INTERNAL_TIMEOUT_MS = 4e4;
var INTAKE_BODY_MAX = NOTE_MAX - sticky("intake", WORKER, "").length;
var AGENT_PREFIX = `${NAME}:`;
var SAFE_TOKEN = /^[A-Za-z0-9._-]+$/;
var GIT_TIMEOUT_MS = 5e3;
var cacheDir = () => path.join(stateRoot(), "cache", "intake");
var safeToken = (s) => typeof s === "string" && s !== "" && s !== "." && s !== ".." && SAFE_TOKEN.test(s);
var errorCode = (e) => e?.code;
function ensureTmpExclude(cwd) {
  if (!cwd) return false;
  try {
    const r = spawnSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], {
      cwd,
      encoding: "utf8",
      windowsHide: true,
      timeout: GIT_TIMEOUT_MS
    });
    if (r.status !== 0) return false;
    const common = r.stdout.trim();
    if (!common) return false;
    const excludeFile = path.join(common, "info", "exclude");
    let existing = "";
    try {
      existing = fs.readFileSync(excludeFile, "utf8");
    } catch (e) {
      if (errorCode(e) !== "ENOENT") throw e;
    }
    if (existing.split(/\r?\n/).some((line) => line.trim() === "/.tmp/")) return false;
    fs.mkdirSync(path.dirname(excludeFile), { recursive: true });
    const prefix = existing.length > 0 && !existing.endsWith("\n") ? "\n" : "";
    fs.appendFileSync(excludeFile, `${prefix}/.tmp/
`, "utf8");
    return true;
  } catch (e) {
    hookError("intake:exclude", e);
    return false;
  }
}
function seedStateNote(cwd, task) {
  if (!cwd || !safeToken(task)) return false;
  try {
    const root = projectStateRoot(projectRoot(cwd) ?? cwd);
    const central = stateNotePath(root, task);
    if (!fs.existsSync(central) || !fs.statSync(central).isFile()) return false;
    const local = path.join(cwd, ".tmp", task, "state.md");
    if (fs.existsSync(local)) return false;
    fs.mkdirSync(path.dirname(local), { recursive: true });
    fs.copyFileSync(central, local);
    return true;
  } catch (e) {
    hookError("intake:seed-state-note", e);
    return false;
  }
}
function blockLabel(block) {
  const first = block.split("\n", 1)[0] ?? "";
  const m = /^(?:node|error)\s+(\S+?)(?::|\s|$)/.exec(first);
  return m?.[1] ?? "unknown";
}
function packIntake(rawOutput, nodes, { maxChars, cwd, task }) {
  const raw = rawOutput.replace(/\r\n/g, "\n").trimEnd();
  if (raw.length <= maxChars) return raw;
  let intakePath = null;
  if (cwd && safeToken(task)) {
    try {
      const file = path.join(cwd, ".tmp", task, "intake.txt");
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, raw + "\n", "utf8");
      intakePath = file.split(path.sep).join("/");
    } catch (e) {
      hookError("intake:overflow-write", e);
    }
  }
  const blocks = raw.split(/\n\n+/);
  const labelAt = (i) => nodes[i] ?? blockLabel(blocks[i] ?? "");
  const footer = (omitted2, truncatedFirst) => {
    const list = omitted2.join(", ");
    const filePart = intakePath ? ` Full intake: ${intakePath} (read with Read/read_file).` : "";
    if (truncatedFirst) {
      const extra = list ? `; omitted: ${list}` : "";
      return `Intake truncated (first node over limit${extra}).${filePart}`;
    }
    return `Intake omitted (${list}).${filePart}`;
  };
  for (let k = blocks.length - 1; k >= 1; k--) {
    const omitted2 = blocks.slice(k).map((_, j) => labelAt(k + j));
    const ft2 = footer(omitted2, false);
    const candidate = `${blocks.slice(0, k).join("\n\n")}

${ft2}`;
    if (candidate.length <= maxChars) return candidate;
  }
  const omitted = blocks.slice(1).map((_, j) => labelAt(j + 1));
  const ft = footer(omitted, true);
  const room = maxChars - ft.length - 2;
  if (room <= 0) return ft.slice(0, Math.max(0, maxChars));
  const lines = (blocks[0] ?? "").split("\n");
  const kept = [];
  let used = 0;
  for (const line of lines) {
    const add = (kept.length ? 1 : 0) + line.length;
    if (used + add > room) break;
    kept.push(line);
    used += add;
  }
  const head = kept.length ? kept.join("\n") : (blocks[0] ?? "").slice(0, room);
  return `${head}

${ft}`;
}
function graphAroundCmd(root, args) {
  return uvRun(pluginTools(root).docsGraphPy, `around --best-effort ${args}`);
}
async function intakeBlock({ root, cwd, nodes, task, maxChars = INTAKE_BODY_MAX, timeoutMs = INTERNAL_TIMEOUT_MS, run = runToolBounded }) {
  if (!nodes.length) return "";
  const script = pluginTools(root).docsGraphPy;
  const manual = graphAroundCmd(root, nodes.join(" "));
  let res;
  try {
    res = await run(script, ["around", "--best-effort", ...nodes], { cwd: cwd || void 0, timeoutMs });
  } catch (e) {
    hookError("intake", e);
    const msg = e instanceof Error ? e.message : String(e);
    return `Intake failed (${msg}). Run manually: ${manual}`;
  }
  if (res.timedOut) {
    hookError("intake", new Error(`docs_graph.py timed out after ${timeoutMs} ms`));
    return `Intake failed (timed out after ${Math.round(timeoutMs / 1e3)} s). Run manually: ${manual}`;
  }
  if (res.error || res.status !== 0) {
    const detail = res.error ?? (res.stderr.trim().split(/\r?\n/).at(-1) || `exit ${res.status}`);
    hookError("intake", new Error(`docs_graph.py failed: ${detail}`));
    return `Intake failed (${detail}). Run manually: ${manual}`;
  }
  if (!res.stdout.trim()) return "";
  const more = `More nodes: ${graphAroundCmd(root, "<id...>")}`;
  const budget = maxChars - more.length - 2;
  if (budget <= 0) return more.slice(0, Math.max(0, maxChars));
  const packed = packIntake(res.stdout, nodes, { maxChars: budget, cwd, task });
  return `${packed}

${more}`;
}
function claimMarker(name, content = "") {
  const file = path.join(cacheDir(), name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  try {
    fs.writeFileSync(file, content, { flag: "wx", encoding: "utf8" });
    return true;
  } catch (e) {
    if (errorCode(e) === "EEXIST") return false;
    throw e;
  }
}
async function deliver(root, ev, cwd, briefText) {
  const brief = parseBrief(briefText);
  ensureTmpExclude(cwd);
  if (brief.task) seedStateNote(cwd, brief.task);
  if (!brief.nodes.length) return;
  const body = await intakeBlock({ root, cwd, nodes: brief.nodes, task: brief.task, maxChars: INTAKE_BODY_MAX });
  if (body) addContext(ev, sticky("intake", WORKER, body));
}
async function handleSubagentStart(root, ev) {
  if (ev.platform !== "claude") return;
  const agentType = ev.subagent?.type;
  if (!agentType || !agentType.startsWith(AGENT_PREFIX)) return;
  const batch = latestAgentDispatches(ev.transcript?.ref, agentType);
  const unclaimed = batch.filter((c) => safeToken(c.id) && !fs.existsSync(path.join(cacheDir(), `tool-${c.id}`)));
  if (unclaimed.length === 1) {
    const pick = unclaimed[0];
    if (claimMarker(`tool-${pick.id}`, ev.subagent?.id ?? "")) {
      await deliver(root, ev, ev.cwd, stripSenderHeader(pick.prompt));
      return;
    }
  }
  ensureTmpExclude(ev.cwd);
  const manual = graphAroundCmd(root, "<ids...>");
  addContext(ev, sticky("intake", WORKER, `Intake not injected, run it yourself: ${manual}`));
}
async function main(entryUrl, platform) {
  const root = pluginRoot(entryUrl);
  try {
    const ev = readHookEvent(platform);
    if (ev.event === "SubagentStart") {
      await handleSubagentStart(root, ev);
      return;
    }
    if (ev.event === "SessionStart") {
      if (ev.platform === "claude") return;
      if (role(ev) !== WORKER) return;
      const text = stripSenderHeader(ev.prompt?.text ?? "");
      const brief = parseBrief(text);
      if (!isBrief(text) && !brief.task && !brief.nodes.length) return;
      await deliver(root, ev, ev.cwd, text);
      return;
    }
    if (ev.event === "UserPromptSubmit") {
      if (ev.platform !== "claude") return;
      if (role(ev) !== WORKER) return;
      if (ev.transcript?.firstPrompt() !== void 0) return;
      const text = stripSenderHeader(ev.prompt?.text ?? "");
      const brief = parseBrief(text);
      if (!isBrief(text) && !brief.task && !brief.nodes.length) return;
      if (safeToken(ev.sessionId) && !claimMarker(`session-${ev.sessionId}`)) return;
      await deliver(root, ev, ev.cwd, text);
    }
  } catch (e) {
    hookError("intake", e);
  }
}

export {
  INTAKE_BODY_MAX,
  ensureTmpExclude,
  seedStateNote,
  intakeBlock,
  main
};
//# sourceMappingURL=chunk-2VHKIZ7Q.mjs.map
