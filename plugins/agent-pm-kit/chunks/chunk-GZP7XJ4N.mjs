import {
  PLUGIN_ROOT
} from "./chunk-5IZVCS4I.mjs";

// plugins/agent-pm-kit/lib/run-tool-core.ts
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";
function groupsUnder(root) {
  const out = spawnSync("ps", ["-A", "-o", "pid=", "-o", "ppid=", "-o", "pgid="], { encoding: "utf8", timeout: 2e4 }).stdout ?? "";
  const table = out.trim().split("\n").map((l) => l.trim().split(/\s+/).map(Number)), family = /* @__PURE__ */ new Set([root]);
  for (let size = 0; size !== family.size; ) {
    size = family.size;
    for (const [pid, ppid] of table) if (family.has(ppid)) family.add(pid);
  }
  const own = table.find(([pid]) => pid === process.pid)?.[2];
  return [.../* @__PURE__ */ new Set([root, ...table.filter(([pid]) => family.has(pid)).map((r) => r[2])])].filter((g) => g > 1 && g !== own);
}
function killProcessTree(pid) {
  if (process.platform === "win32") spawnSync("taskkill", ["/T", "/F", "/PID", String(pid)], { windowsHide: true });
  else
    for (const group of groupsUnder(pid))
      try {
        process.kill(-group, "SIGKILL");
      } catch {
      }
}
function runToFiles(argv, { cwd, timeoutMs, env, input, windowsVerbatimArguments } = {}) {
  const [cmd, ...rest] = argv;
  const temp = () => {
    const file = path.join(os.tmpdir(), `agent-pm-kit-${randomUUID()}`), fd = fs.openSync(file, "wx+", 384);
    fs.rmSync(file, { force: true });
    return fd;
  };
  const read = (fd) => {
    const buf = Buffer.alloc(fs.fstatSync(fd).size);
    return buf.toString("utf8", 0, buf.length && fs.readSync(fd, buf, 0, buf.length, 0));
  };
  return new Promise((resolve) => {
    const out = temp(), err = temp();
    let timedOut = false, settled = false, timer;
    const done = (status, error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const result = { status: timedOut ? null : status, stdout: read(out), stderr: read(err), timedOut, error };
      fs.closeSync(out);
      fs.closeSync(err);
      resolve(result);
    };
    try {
      const child = spawn(cmd, rest, { cwd, env, windowsHide: true, detached: process.platform !== "win32", windowsVerbatimArguments, stdio: [input === void 0 ? "ignore" : "pipe", out, err] });
      child.on("error", (e) => done(null, e.message));
      child.on("exit", (code) => done(code ?? 1, null));
      child.stdin?.on("error", () => {
      });
      child.stdin?.end(input);
      if (timeoutMs !== void 0)
        timer = setTimeout(() => {
          timedOut = true;
          if (child.pid) killProcessTree(child.pid);
          child.kill("SIGKILL");
        }, timeoutMs);
    } catch (e) {
      done(null, e.message);
    }
  });
}
function runBounded(argv, { cwd, timeoutMs, env, signal, windowsVerbatimArguments } = {}) {
  const [cmd, ...rest] = argv;
  return new Promise((resolve) => {
    let settled = false;
    let timer = null;
    let child;
    let timedOut = false;
    const abort = () => {
      timedOut = true;
      if (child?.pid) killProcessTree(child.pid);
    };
    const done = (res) => {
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
      child = spawn(cmd, rest, { cwd, env, windowsHide: true, detached: process.platform !== "win32", windowsVerbatimArguments, stdio: ["ignore", "pipe", "pipe"] });
    } catch (e) {
      const msg = String(e.message);
      done({ status: null, stdout: "", stderr: msg, timedOut: false, error: msg });
      return;
    }
    let stdout = "", stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (d) => {
      stdout += d;
    });
    child.stderr.on("data", (d) => {
      stderr += d;
    });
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
var WORKER_BODY = `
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
function runInWorker(module, fn, args, timeoutMs) {
  const source = path.resolve(PLUGIN_ROOT, module);
  const file = fs.existsSync(source) ? source : source.replace(/\.ts$/, ".mjs");
  return new Promise((resolve) => {
    let worker;
    try {
      worker = new Worker(WORKER_BODY, { eval: true, execArgv: [], workerData: { url: pathToFileURL(file).href, fn, args } });
    } catch (e) {
      resolve({ ok: false, failure: "crash", error: `${module}#${fn} did not start: ${e.message}` });
      return;
    }
    const done = (r) => {
      clearTimeout(timer);
      void worker.terminate();
      resolve(r);
    };
    const timer = setTimeout(() => done({ ok: false, failure: "timeout", error: `${module}#${fn} passed its ${timeoutMs} ms bound` }), timeoutMs);
    worker.on("message", done);
    worker.on("messageerror", (e) => done({ ok: false, failure: "crash", error: `${module}#${fn}: ${e.message}` }));
    worker.on("error", (e) => done({ ok: false, failure: "crash", error: String(e?.stack ?? e) }));
    worker.on("exit", (code) => done({ ok: false, failure: "crash", error: `${module}#${fn}: thread exited (${code}) without an answer` }));
  });
}

export {
  killProcessTree,
  runToFiles,
  runBounded,
  runInWorker
};
//# sourceMappingURL=chunk-GZP7XJ4N.mjs.map
