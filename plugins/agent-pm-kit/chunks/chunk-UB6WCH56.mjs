import {
  writeFileAtomic
} from "./chunk-ENPIDIIG.mjs";
import {
  WORKER,
  callEvent,
  platformAdapter,
  role,
  stripSenderHeader
} from "./chunk-G4PVGOS6.mjs";
import {
  parseBrief
} from "./chunk-NZAMWIVQ.mjs";
import {
  hookError
} from "./chunk-MSMOFQSU.mjs";
import {
  projectRoot,
  projectStateRoot,
  stateNotePath
} from "./chunk-2PWBDHSI.mjs";

// plugins/agent-pm-kit/lib/state-note.ts
import fs from "node:fs";
import path from "node:path";
var SAFE_TOKEN = /^[A-Za-z0-9._-]+$/;
var errorCode = (e) => e?.code;
function isValidTask(task) {
  return typeof task === "string" && task !== "" && task !== "." && task !== ".." && task.toLowerCase() !== "pm" && SAFE_TOKEN.test(task);
}
function stateNoteTarget(filePath, cwd) {
  if (!filePath) return null;
  const abs = path.isAbsolute(filePath) ? path.normalize(filePath) : cwd ? path.resolve(cwd, filePath) : null;
  if (!abs) return null;
  if (path.basename(abs) !== "state.md") return null;
  const taskDir = path.dirname(abs);
  const task = path.basename(taskDir);
  if (!isValidTask(task)) return null;
  const tmpDir = path.dirname(taskDir);
  if (path.basename(tmpDir) !== ".tmp") return null;
  const dir = path.dirname(tmpDir);
  if (!dir || dir === tmpDir) return null;
  return { dir, task };
}
function mirrorStateNote(cwd, project, task, state) {
  if (!cwd || !isValidTask(task)) return false;
  try {
    const local = path.join(cwd, ".tmp", task, "state.md");
    let localBuf;
    try {
      localBuf = fs.readFileSync(local);
    } catch (e) {
      const code = errorCode(e);
      if (code === "ENOENT" || code === "ENOTDIR" || code === "EISDIR") return false;
      throw e;
    }
    const base = project || cwd;
    const resolvedProject = projectStateRoot(projectRoot(base) ?? base);
    const central = stateNotePath(resolvedProject, task, state);
    let centralBuf = null;
    try {
      centralBuf = fs.readFileSync(central);
    } catch (e) {
      if (errorCode(e) !== "ENOENT") throw e;
    }
    if (localBuf.length === 0 && centralBuf !== null && centralBuf.length > 0) {
      hookError("state-note", new Error(`refusing to overwrite non-empty ${central} with 0-byte ${local}`));
      return false;
    }
    if (centralBuf !== null && localBuf.equals(centralBuf)) return false;
    fs.mkdirSync(path.dirname(central), { recursive: true });
    writeFileAtomic(central, localBuf);
    return true;
  } catch (e) {
    hookError("state-note", e);
    return false;
  }
}
function taskFromPrompt(prompt) {
  if (!prompt) return null;
  const { task } = parseBrief(stripSenderHeader(prompt));
  return isValidTask(task) ? task : null;
}
function handleEvent(ev) {
  if (role(ev) !== WORKER) return;
  if (ev.event === "PostToolUse") {
    for (const p of ev.tool?.paths ?? []) {
      const target = stateNoteTarget(p, ev.cwd);
      if (target) mirrorStateNote(target.dir, null, target.task);
    }
    return;
  }
  if (ev.event === "Stop") {
    const task = taskFromPrompt(ev.transcript?.firstPrompt() ?? ev.prompt?.text);
    if (task && ev.cwd) mirrorStateNote(ev.cwd, null, task);
    return;
  }
  if (ev.event === "SubagentStop") {
    const ref = ev.subagent?.transcriptRef;
    const first = ref ? platformAdapter(ev.platform).transcriptAt(ref).firstPrompt() : void 0;
    const task = taskFromPrompt(first);
    if (task && ev.cwd) mirrorStateNote(ev.cwd, null, task);
  }
}
function main(call) {
  try {
    handleEvent(callEvent(call));
  } catch (e) {
    hookError("state-note", e);
  }
  return "";
}

export {
  isValidTask,
  stateNoteTarget,
  mirrorStateNote,
  main
};
//# sourceMappingURL=chunk-UB6WCH56.mjs.map
