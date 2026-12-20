// SPDX-License-Identifier: MIT
// Worker state-note mirror hook: atomically copies <cwd>/.tmp/<task>/state.md to stateNotePath(project, task) when bytes differ. Pure Node, zero child spawns, worker role only, no stdout.
import fs from "node:fs";
import path from "node:path";
import { parseBrief } from "./brief.ts";
import { hookError } from "./hook-errors.ts";
import { writeFileAtomic } from "./lockfile.ts";
import { projectRoot, projectStateRoot, stateNotePath } from "./paths.ts";
import { platformAdapter, readHookEvent } from "./platform/index.ts";
import type { HookEvent, PlatformName } from "./platform/types.ts";
import { WORKER, role, stripSenderHeader } from "./sticky.ts";

const SAFE_TOKEN = /^[A-Za-z0-9._-]+$/;
const errorCode = (e: unknown): string | undefined => (e as NodeJS.ErrnoException)?.code;

/** Single filename-safe task token, never `pm` (reserved for the PM scratch dir). */
export function isValidTask(task: string | null | undefined): task is string {
  return typeof task === "string" && task !== "" && task !== "." && task !== ".." && task.toLowerCase() !== "pm" && SAFE_TOKEN.test(task);
}

/** Extract `{ dir, task }` from `<dir>/.tmp/<task>/state.md` when `task` is a valid worker task token; null otherwise. */
export function stateNoteTarget(filePath: string, cwd?: string | null): { dir: string; task: string } | null {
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

/**
 * Mirror `<cwd>/.tmp/<task>/state.md` to `stateNotePath(projectStateRoot(project), task)` atomically when bytes differ.
 * Never overwrites a non-empty central file with a 0-byte local file (logs via hookError and skips). Returns true iff central was updated.
 */
export function mirrorStateNote(cwd: string | null | undefined, project: string | null | undefined, task: string | null | undefined, state?: string): boolean {
  if (!cwd || !isValidTask(task)) return false;
  try {
    const local = path.join(cwd, ".tmp", task, "state.md");
    let localBuf: Buffer;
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
    let centralBuf: Buffer | null = null;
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

function taskFromPrompt(prompt: string | undefined): string | null {
  if (!prompt) return null;
  const { task } = parseBrief(stripSenderHeader(prompt));
  return isValidTask(task) ? task : null;
}

function handleEvent(ev: HookEvent): void {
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
    const first = ref ? platformAdapter(ev.platform).transcriptAt(ref).firstPrompt() : undefined;
    const task = taskFromPrompt(first);
    if (task && ev.cwd) mirrorStateNote(ev.cwd, null, task);
  }
}

export function main(platform: PlatformName): void {
  try {
    handleEvent(readHookEvent(platform));
  } catch (e) {
    hookError("state-note", e);
  }
}
