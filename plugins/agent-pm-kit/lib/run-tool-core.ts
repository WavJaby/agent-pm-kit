// SPDX-License-Identifier: MIT
// The one way node starts a tool. Python: `uv run`, so PEP 723 headers carry each tool's dependencies. No fallback runner: setup checks uv. TypeScript: runInWorker, a bounded call in this process.
// uv = <state>/tools.json "uv" while that file exists (scheduled jobs start with a minimal PATH), else PATH lookup: same rule as scripts/_paths.tool().
import { spawn, spawnSync, type SpawnSyncOptions, type SpawnSyncReturns } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";
import { stateRoot } from "./paths.ts";
import { PLUGIN_ROOT } from "./plugin-root.ts";

export type BoundedOptions = { cwd?: string | undefined; timeoutMs?: number | undefined; env?: NodeJS.ProcessEnv | undefined; signal?: AbortSignal | undefined; windowsVerbatimArguments?: boolean | undefined };
export type BoundedResult = { status: number | null; stdout: string; stderr: string; timedOut: boolean; error: string | null };
/** throw = the function threw or rejected, is not exported, or returned what cannot be cloned; crash = the thread did not start or ended without an answer; timeout = past the bound. */
export type WorkerResult<T> = { ok: true; value: T } | { ok: false; failure: "timeout" | "crash" | "throw"; error: string };

/** Stored path while it is a file (a reinstall or a moved uv leaves a stale record), else "uv" for PATH. */
export function uv(): string {
  try {
    const u = JSON.parse(fs.readFileSync(path.join(stateRoot(), "tools.json"), "utf8")).uv;
    if (typeof u === "string" && u && fs.statSync(u).isFile()) return u;
  } catch { }
  return "uv";
}

/** argv for one tool run; callers that need several tools at once spawn these themselves (async). */
export const toolArgv = (script: string, args: readonly string[] = []): [string, ...string[]] => [uv(), "run", "--no-project", "--quiet", script, ...args];

/** Synchronous run; opts go to spawnSync. */
export function runTool(script: string, args: readonly string[] = [], opts: SpawnSyncOptions = {}): SpawnSyncReturns<string | Buffer> {
  const [cmd, ...rest] = toolArgv(script, args);
  return spawnSync(cmd, rest, opts);
}

/** POSIX: process groups of root and its live descendants, this process's own left out. A descendant that is itself a bounded runner starts its children in groups of their own. */
function groupsUnder(root: number): number[] {
  const out = spawnSync("ps", ["-A", "-o", "pid=", "-o", "ppid=", "-o", "pgid="], { encoding: "utf8", timeout: 20_000 }).stdout ?? "";
  const table = out.trim().split("\n").map((l) => l.trim().split(/\s+/).map(Number)), family = new Set([root]);
  for (let size = 0; size !== family.size;) {
    size = family.size;
    for (const [pid, ppid] of table) if (family.has(ppid!)) family.add(pid!);
  }
  const own = table.find(([pid]) => pid === process.pid)?.[2];
  return [...new Set([root, ...table.filter(([pid]) => family.has(pid!)).map((r) => r[2]!)])].filter((g) => g > 1 && g !== own);
}

/** Ends the process tree rooted at pid. POSIX callers spawn a detached process group with that id. */
export function killProcessTree(pid: number): void {
  if (process.platform === "win32") spawnSync("taskkill", ["/T", "/F", "/PID", String(pid)], { windowsHide: true });
  else for (const group of groupsUnder(pid)) try { process.kill(-group, "SIGKILL"); } catch { } // listed before the first kill: a dead parent's children are re-parented
}

/** Bounded run whose output goes to temp files, not pipes: ends when the child ends or at timeoutMs (tree killed, output so far kept), also while a grandchild still holds the child's stdio. Never rejects. */
export function runToFiles(argv: readonly string[], { cwd, timeoutMs, env, input, windowsVerbatimArguments }: Omit<BoundedOptions, "signal"> & { input?: string } = {}): Promise<BoundedResult> {
  const [cmd, ...rest] = argv;
  const temp = (): number => { // no name left behind: the open handle is the file
    const file = path.join(os.tmpdir(), `agent-pm-kit-${randomUUID()}`), fd = fs.openSync(file, "wx+", 0o600);
    fs.rmSync(file, { force: true });
    return fd;
  };
  const read = (fd: number): string => {
    const buf = Buffer.alloc(fs.fstatSync(fd).size);
    return buf.toString("utf8", 0, buf.length && fs.readSync(fd, buf, 0, buf.length, 0));
  };
  return new Promise((resolve) => {
    const out = temp(), err = temp();
    let timedOut = false, settled = false, timer: ReturnType<typeof setTimeout> | undefined;
    const done = (status: number | null, error: string | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const result = { status: timedOut ? null : status, stdout: read(out), stderr: read(err), timedOut, error };
      fs.closeSync(out);
      fs.closeSync(err);
      resolve(result);
    };
    try {
      const child = spawn(cmd!, rest, { cwd, env, windowsHide: true, detached: process.platform !== "win32", windowsVerbatimArguments, stdio: [input === undefined ? "ignore" : "pipe", out, err] });
      child.on("error", (e) => done(null, e.message));
      child.on("exit", (code) => done(code ?? 1, null));
      child.stdin?.on("error", () => { }); // the child ended before it read: its output still counts
      child.stdin?.end(input);
      if (timeoutMs !== undefined) timer = setTimeout(() => {
        timedOut = true;
        if (child.pid) killProcessTree(child.pid);
        child.kill("SIGKILL");
      }, timeoutMs);
    } catch (e) {
      done(null, (e as Error).message);
    }
  });
}

/** Async run bounded by timeoutMs -> {status, stdout, stderr, timedOut, error}. Past the bound the whole tree dies: a child such as `uv run` spawns grandchildren, and a plain kill
 *  (spawnSync's timeout) leaves them running on Windows -- orphans holding cwd and spending the CPU the bound was meant to save. */
export function runBounded(argv: readonly string[], { cwd, timeoutMs, env, signal, windowsVerbatimArguments }: BoundedOptions = {}): Promise<BoundedResult> {
  const [cmd, ...rest] = argv;
  return new Promise((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let child: ReturnType<typeof spawn> | undefined;
    let timedOut = false;
    const abort = (): void => {
      timedOut = true;
      if (child?.pid) killProcessTree(child.pid);
    };
    const done = (res: BoundedResult): void => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      resolve(res);
    };
    if (signal?.aborted) {
      done({ status: null, stdout: "", stderr: "", timedOut: true, error: null });
      return;
    }
    try {
      child = spawn(cmd!, rest, { cwd, env, windowsHide: true, detached: process.platform !== "win32", windowsVerbatimArguments, stdio: ["ignore", "pipe", "pipe"] });
    } catch (e) {
      const msg = String((e as Error).message);
      done({ status: null, stdout: "", stderr: msg, timedOut: false, error: msg });
      return;
    }
    let stdout = "", stderr = "";
    child.stdout!.setEncoding("utf8");
    child.stderr!.setEncoding("utf8");
    child.stdout!.on("data", (d: string) => { stdout += d; });
    child.stderr!.on("data", (d: string) => { stderr += d; });
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) abort();
    if (timeoutMs != null) {
      timer = setTimeout(() => {
        abort();
      }, timeoutMs);
    }
    child.on("error", (e) => {
      const msg = String(e.message);
      done({ status: null, stdout, stderr: stderr || msg, timedOut, error: msg });
    });
    child.on("close", (status) => {
      done({ status, stdout, stderr, timedOut, error: null });
    });
  });
}

/** Bounded Python tool run through uv. */
export function runToolBounded(script: string, args: readonly string[], opts?: BoundedOptions): Promise<BoundedResult> {
  return runBounded(toolArgv(script, args), opts);
}

// Worker body, evaluated as CommonJS: needs no file of its own, so it is the same in source and bundle. postMessage inside the try: a result that cannot be cloned is reported as a throw.
const WORKER_BODY = `
const { parentPort, workerData: { url, fn, args } } = require("node:worker_threads");
(async () => {
  try {
    const f = (await import(url))[fn];
    if (typeof f !== "function") throw new TypeError(fn + " is not a function exported by " + url);
    parentPort.postMessage({ ok: true, value: await f(...args) });
  } catch (e) {
    parentPort.postMessage({ ok: false, failure: "throw", error: String(e?.stack ?? e) });
  }
})();
`;

/** Calls an exported function of a plugin module in a worker thread; ends the thread at the answer or at timeoutMs (thread start included). Never rejects.
 *  module = source path from the plugin root ("lib/x.ts"), as a string literal: tools/build_plugin.ts reads the literals and builds each named module as its own file, which a release loads as .mjs. An absolute path is taken as is.
 *  args and the value cross by structured clone. The bound holds for JavaScript; a synchronous child process (spawnSync) in fn keeps its thread, and so this process, alive until the child ends -> give the child its own timeout. */
export function runInWorker<T>(module: string, fn: string, args: readonly unknown[], timeoutMs: number): Promise<WorkerResult<T>> {
  const source = path.resolve(PLUGIN_ROOT, module);
  const file = fs.existsSync(source) ? source : source.replace(/\.ts$/, ".mjs");
  return new Promise((resolve) => {
    let worker: Worker;
    try {
      // execArgv []: the caller's --input-type or --test flags would change how the body runs
      worker = new Worker(WORKER_BODY, { eval: true, execArgv: [], workerData: { url: pathToFileURL(file).href, fn, args } });
    } catch (e) { // args that cannot be cloned, no thread left
      resolve({ ok: false, failure: "crash", error: `${module}#${fn} did not start: ${(e as Error).message}` });
      return;
    }
    const done = (r: WorkerResult<T>): void => { // first caller wins: resolve ignores later ones
      clearTimeout(timer);
      void worker.terminate(); // not awaited: a thread inside a native call would hold the answer past the bound
      resolve(r);
    };
    const timer = setTimeout(() => done({ ok: false, failure: "timeout", error: `${module}#${fn} passed its ${timeoutMs} ms bound` }), timeoutMs);
    worker.on("message", done);
    worker.on("messageerror", (e) => done({ ok: false, failure: "crash", error: `${module}#${fn}: ${e.message}` }));
    worker.on("error", (e) => done({ ok: false, failure: "crash", error: String((e as Error)?.stack ?? e) }));
    worker.on("exit", (code) => done({ ok: false, failure: "crash", error: `${module}#${fn}: thread exited (${code}) without an answer` }));
  });
}
