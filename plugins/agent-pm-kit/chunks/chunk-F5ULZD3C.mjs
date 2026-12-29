import {
  NOTE_MAX
} from "./chunk-6KAPMJOL.mjs";
import {
  runInWorker
} from "./chunk-GZP7XJ4N.mjs";
import {
  WORKER,
  callEvent,
  contextOutput,
  isBrief,
  latestAgentDispatches,
  role,
  sticky,
  stripSenderHeader
} from "./chunk-2IGRJFAA.mjs";
import {
  parseBrief
} from "./chunk-NZAMWIVQ.mjs";
import {
  hookError
} from "./chunk-MSMOFQSU.mjs";
import {
  PLUGIN_ROOT
} from "./chunk-5IZVCS4I.mjs";
import {
  NAME,
  nodeRun,
  pluginTools,
  projectRoot,
  projectStateRoot,
  stateNotePath,
  stateRoot
} from "./chunk-2PWBDHSI.mjs";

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
var graphAroundCmd = (root, args) => nodeRun(pluginTools(root).docsGraphMjs, `around --best-effort ${args}`);
var aroundInWorker = (cwd, nodes, timeoutMs) => runInWorker("lib/project-docs/around.ts", "intake", [cwd, nodes], timeoutMs);
async function intakeBlock({ root, cwd, nodes, task, maxChars = INTAKE_BODY_MAX, timeoutMs = INTERNAL_TIMEOUT_MS, run = aroundInWorker }) {
  if (!nodes.length) return "";
  const failed = (why) => {
    hookError("intake", new Error(`docs_graph around: ${why}`));
    return `Intake failed (${why}). Run manually: ${graphAroundCmd(root, nodes.join(" "))}`;
  };
  const r = await run(cwd || process.cwd(), nodes, timeoutMs);
  if (!r.ok) return failed(r.failure === "timeout" ? `timed out after ${Math.round(timeoutMs / 1e3)} s` : r.error.split("\n", 1)[0]);
  if ("refused" in r.value && projectRoot(cwd || process.cwd()) === null) return "";
  if ("refused" in r.value) return failed(r.value.refused.split("\n", 1)[0]);
  if (!r.value.text.trim()) return "";
  const more = `More nodes: ${graphAroundCmd(root, "<id...>")}`;
  const budget = maxChars - more.length - 2;
  if (budget <= 0) return more.slice(0, Math.max(0, maxChars));
  return `${packIntake(r.value.text, nodes, { maxChars: budget, cwd, task })}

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
  if (!brief.nodes.length) return "";
  const body = await intakeBlock({ root, cwd, nodes: brief.nodes, task: brief.task, maxChars: INTAKE_BODY_MAX });
  return body ? contextOutput(ev, sticky("intake", WORKER, body)) : "";
}
async function handleSubagentStart(root, ev) {
  if (ev.platform !== "claude") return "";
  const agentType = ev.subagent?.type;
  if (!agentType?.startsWith(AGENT_PREFIX)) return "";
  const batch = latestAgentDispatches(ev.transcript?.ref, agentType);
  const unclaimed = batch.filter((c) => safeToken(c.id) && !fs.existsSync(path.join(cacheDir(), `tool-${c.id}`)));
  if (unclaimed.length === 1) {
    const pick = unclaimed[0];
    if (claimMarker(`tool-${pick.id}`, ev.subagent?.id ?? "")) {
      return await deliver(root, ev, ev.cwd, stripSenderHeader(pick.prompt));
    }
  }
  ensureTmpExclude(ev.cwd);
  const manual = graphAroundCmd(root, "<ids...>");
  return contextOutput(ev, sticky("intake", WORKER, `Intake not injected, run it yourself: ${manual}`));
}
async function main(call) {
  const root = PLUGIN_ROOT;
  try {
    const ev = callEvent(call);
    if (ev.event === "SubagentStart") {
      return await handleSubagentStart(root, ev);
    }
    if (ev.event === "SessionStart") {
      if (ev.platform === "claude") return "";
      if (role(ev) !== WORKER) return "";
      const text = stripSenderHeader(ev.prompt?.text ?? "");
      const brief = parseBrief(text);
      if (!isBrief(text) && !brief.task && !brief.nodes.length) return "";
      return await deliver(root, ev, ev.cwd, text);
    }
    if (ev.event === "UserPromptSubmit") {
      if (ev.platform !== "claude") return "";
      if (role(ev) !== WORKER) return "";
      if (ev.transcript?.firstPrompt() !== void 0) return "";
      const text = stripSenderHeader(ev.prompt?.text ?? "");
      const brief = parseBrief(text);
      if (!isBrief(text) && !brief.task && !brief.nodes.length) return "";
      if (safeToken(ev.sessionId) && !claimMarker(`session-${ev.sessionId}`)) return "";
      return await deliver(root, ev, ev.cwd, text);
    }
  } catch (e) {
    hookError("intake", e);
  }
  return "";
}

export {
  INTERNAL_TIMEOUT_MS,
  INTAKE_BODY_MAX,
  ensureTmpExclude,
  seedStateNote,
  packIntake,
  intakeBlock,
  main
};
//# sourceMappingURL=chunk-F5ULZD3C.mjs.map
