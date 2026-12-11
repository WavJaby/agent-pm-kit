// SPDX-License-Identifier: MIT
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import { effective } from "./config.mjs";
import { startDetached } from "./detach-core.mjs";
import { parseBrief, record } from "./dispatch-log.mjs";
import { hookError } from "./hook-errors.mjs";
import { acquire, LOCK_WAIT_MS, release, writeFileAtomic } from "./lockfile.mjs";
import { projectRoot, stateRoot } from "./paths.mjs";
import { pluginRoot } from "./plugin-root.ts";
import { killProcessTree } from "./run-tool.mjs";

const SKILL = "delegation-orchestrator";
const HARNESSES = "worker.headless_harnesses";
const POLL_MS = 1000;
const STOP_MS = 15_000;
const START_POLL_MS = 50;
const PROCESS_QUERY_MS = 5000; // Bound the OS query while holding a run lock.
const START_MS = LOCK_WAIT_MS + PROCESS_QUERY_MS + POLL_MS;
const WORKTREE_NOTE = "Do not run git commit: the launcher commits your working tree when you end.";
const USAGE = `Usage:
  worker_run start --harness codex --model M --effort E [--isolation worktree|none] [--network] [--project DIR] BRIEF_FILE
  worker_run wait ID [--timeout SECONDS]
  worker_run stop ID [--reason TEXT]
  worker_run list [--all]`;

type Status = "completed" | "failed" | "cancelled";
type Run = {
  id: string;
  project: string;
  harness: "codex";
  model: string;
  effort: string;
  role: string;
  task: string;
  worktree: string | null;
  branch: string | null;
  base: string | null;
  network: boolean;
  launcher_pid: number;
  supervisor_pid: number | null;
  child_pid: number | null;
  child_started: string | null;
  started: string;
  dispatch_session: string | null;
  codex: [string, ...string[]];
};
type Result = {
  id: string;
  status: Status;
  exit: number | null;
  session: string | null;
  commit: string | null;
  commit_error: string | null;
  error: string | null;
  report: string;
  started: string;
  ended: string;
};
type Termination = { exit: number | null; error: string | null };
type Stop = { reason: string | null; child_error?: string };
type Repo = { common: string; startRef: string };

class UsageError extends Error {}

const runs = () => path.join(stateRoot(), "workers", "runs");
const manifest = (dir: string) => path.join(dir, "run.json");
const completion = (dir: string) => path.join(dir, "result.json");
const stopFile = (dir: string) => path.join(dir, "stop.json");
const reportFile = (dir: string) => path.join(dir, "report.md");
const message = (error: unknown) => error instanceof Error ? error.message : String(error);
const errorCode = (e: unknown) => (e as NodeJS.ErrnoException)?.code;
const lastLine = (s: string) => s.trimEnd().split(/\r?\n/).at(-1)?.trim() || null;
// An argument error ends in help text: its "error:" line carries the cause. RUST_LOG (environment or codex's own .env) adds log lines: those below ERROR are no cause.
const LOG_NOISE = /^\d{4}-\d\d-\d\dT\S+\s+(?:TRACE|DEBUG|INFO|WARN)\s.*$/gm;
function stderrCause(s: string): string | null {
  const text = s.replace(LOG_NOISE, "");
  return text.match(/^error: .+$/m)?.[0].trim() ?? lastLine(text);
}
const samePath = (a: string, b: string) => process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;

function readText(file: string): string | null {
  try { return fs.readFileSync(file, "utf8"); }
  catch (e) { if (errorCode(e) === "ENOENT") return null; throw e; }
}

function readJson<T>(file: string): T | null {
  const text = readText(file);
  return text === null ? null : JSON.parse(text) as T;
}

function writeJson(file: string, data: object): void {
  writeFileAtomic(file, JSON.stringify(data, null, 2) + "\n", undefined);
}

function locked<T>(file: string, body: () => T): T {
  if (!acquire(file, LOCK_WAIT_MS, alive)) throw new Error(`lock busy: ${file}`);
  try { return body(); } finally { release(file); }
}

const runLock = (dir: string) => path.join(dir, "run.lock");
const worktreeLock = (common: string) => path.join(common, "agent-pm-kit-worktree.lock");
const cwdOf = (run: Run) => run.worktree ?? run.project;

function alive(pid: number | null): boolean {
  if (!pid) return false;
  try { return process.kill(pid, 0); }
  catch (e) { if (errorCode(e) === "ESRCH") return false; if (errorCode(e) === "EPERM") return true; throw e; }
}

const supervised = (run: Run) => alive(run.supervisor_pid ?? run.launcher_pid);

function processStart(pid: number): string | null {
  const opts = { encoding: "utf8", windowsHide: true, timeout: PROCESS_QUERY_MS } as const;
  if (process.platform === "win32") {
    const systemRoot = process.env.SystemRoot;
    if (!systemRoot) return null;
    const shell = path.join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    const query = `[System.Diagnostics.Process]::GetProcessById(${pid}).StartTime.ToFileTimeUtc()`;
    const result = spawnSync(shell, ["-NoProfile", "-NonInteractive", "-Command", query], opts);
    const started = result.stdout?.trim();
    return result.status === 0 && started && /^\d+$/.test(started) ? started : null;
  }
  const result = spawnSync("/bin/ps", ["-o", "lstart=", "-p", String(pid)], {
    ...opts, env: { ...process.env, LC_ALL: "C", TZ: "UTC0" },
  });
  const started = result.stdout?.trim();
  return result.status === 0 && started && /\d{2}:\d{2}:\d{2}/.test(started) ? started : null;
}

function killRecordedChild(run: Run): string | null {
  const pid = run.child_pid;
  if (!pid || !Number.isInteger(pid) || pid < 1 || pid > 0x7fff_ffff || !alive(pid)) return null;
  const started = run.child_started ? processStart(pid) : null;
  if (started && started === run.child_started) {
    killProcessTree(pid);
    return null;
  }
  if (!alive(pid)) return null;
  const reason = started ? "did not match this run" : "could not be verified";
  return `child PID ${pid} is still alive. Its creation time ${reason}.`;
}

function gitResult(cwd: string, ...args: string[]) {
  return spawnSync("git", args, { cwd, encoding: "utf8", windowsHide: true });
}

function requireGit(result: ReturnType<typeof gitResult>, args: string[]): string {
  if (result.status === 0) return result.stdout.trimEnd();
  throw result.error ?? new Error(`git ${args.join(" ")}: ${lastLine(result.stderr || result.stdout) ?? result.status}`);
}

function git(cwd: string, ...args: string[]): string {
  return requireGit(gitResult(cwd, ...args), args);
}

function branchExists(project: string, ref: string): boolean {
  return gitResult(project, "show-ref", "--verify", "--quiet", ref).status === 0;
}

function repoFor(project: string): Repo {
  const common = git(project, "rev-parse", "--path-format=absolute", "--git-common-dir");
  const root = gitResult(project, "symbolic-ref", "--quiet", "refs/remotes/origin/HEAD");
  const remote = root.status === 0 ? root.stdout.trimEnd() : "";
  // origin/HEAD names the default branch. The local branch may include unpushed landings.
  const origin = "refs/remotes/origin/";
  const local = remote.startsWith(origin) ? `refs/heads/${remote.slice(origin.length)}` : "";
  const startRef = local && branchExists(project, local) ? local
    : remote || ["refs/heads/main", "refs/heads/master"].find((ref) => branchExists(project, ref));
  if (!startRef) throw new UsageError("cannot resolve the default branch (origin/HEAD, main or master)");
  git(project, "rev-parse", "--verify", `${startRef}^{commit}`);
  return { common, startRef };
}

function codexArgv(): Run["codex"] {
  // Tests inject argv because Windows cannot execute a .cmd shim without a shell.
  if (process.env.WORKER_RUN_CODEX !== undefined) {
    const argv: unknown = JSON.parse(process.env.WORKER_RUN_CODEX);
    if (!Array.isArray(argv) || argv.length === 0 || !argv.every((s) => typeof s === "string") || !argv[0]) {
      throw new UsageError("WORKER_RUN_CODEX must be a JSON argv array");
    }
    return argv as Run["codex"];
  }
  const win = process.platform === "win32";
  const dirs = (process.env.PATH ?? "").split(path.delimiter);
  const find = (name: string) => {
    for (const entry of dirs) {
      const file = path.resolve(entry.replace(/^"(.*)"$/, "$1"), name);
      try {
        fs.accessSync(file, win ? fs.constants.F_OK : fs.constants.X_OK);
        if (fs.statSync(file).isFile()) return file;
      } catch { /* next PATH entry */ }
    }
    return null;
  };
  const codex = find(win ? "codex.exe" : "codex");
  if (codex) return [codex];
  if (win && find("codex.cmd")) throw new UsageError("found only a codex.cmd shim on PATH; worker_run requires codex.exe");
  throw new UsageError("codex was not found on PATH");
}

function configCommand(root: string): string {
  const file = path.join(root, "tools", "config.py").split(path.sep).join("/");
  const quoted = file.includes("'") ? `"${file}"` : `'${file}'`;
  return `uv run --no-project --quiet ${quoted} set ${HARNESSES} '["codex"]'`;
}

function codexArgs(dir: string, run: Run): string[] {
  return [
    ...run.codex.slice(1), "exec", "--json", "-o", reportFile(dir), "-m", run.model,
    "-c", `model_reasoning_effort=${run.effort}`, "-c", `sandbox_workspace_write.network_access=${run.network}`,
    "--approve-for-me", "-C", cwdOf(run), "-", // implies the workspace-write sandbox; codex refuses it beside -s
  ];
}

// Task is a brief token; the run ID also has to be a single portable path component.
const RUN_NAME = /^[^\s/\\:*?"<>|\x00-\x1f]+$/u;

function claim(project: string, task: string): { id: string; dir: string } {
  fs.mkdirSync(runs(), { recursive: true });
  for (let n = 1; ; n++) {
    const id = `${task}-${n}`;
    if (branchExists(project, `refs/heads/${id}`)) continue;
    const dir = path.join(runs(), id);
    try { fs.mkdirSync(dir); return { id, dir }; }
    catch (e) { if (errorCode(e) !== "EEXIST") throw e; }
  }
}

function removeWorktree(project: string, worktree: string, branch: string): void {
  const removed = gitResult(project, "worktree", "remove", "--force", worktree);
  if (removed.status !== 0) {
    const registered = git(project, "worktree", "list", "--porcelain", "-z").split("\0")
      .some((field) => field.startsWith("worktree ") && samePath(path.resolve(field.slice("worktree ".length)), path.resolve(worktree)));
    if (registered) requireGit(removed, ["worktree", "remove", worktree]);
    // git can leave a directory behind after failing before it registers the worktree.
    fs.rmSync(worktree, { recursive: true, force: true });
  }
  if (branchExists(project, `refs/heads/${branch}`)) git(project, "branch", "-D", "--", branch);
}

function workerNote(root: string, project: string): string {
  const result = spawnSync(process.execPath, [path.join(root, "hooks", "session-note.mjs"), "--worker-note", "--platform", "codex", project], {
    cwd: project, encoding: "utf8", windowsHide: true,
  });
  if (result.status !== 0) throw result.error ?? new Error(`worker note: ${lastLine(result.stderr || result.stdout) ?? result.status}`);
  return result.stdout.trimEnd();
}

function spawnWorker(dir: string, run: Run): { child: ChildProcess; done: Promise<Termination> } {
  const fds: number[] = [];
  try {
    fds.push(fs.openSync(path.join(dir, "brief.md"), "r"));
    fds.push(fs.openSync(path.join(dir, "events.jsonl"), "w"));
    fds.push(fs.openSync(path.join(dir, "stderr.log"), "w"));
    const child = spawn(run.codex[0], codexArgs(dir, run), {
      cwd: cwdOf(run), stdio: fds, windowsHide: true, detached: process.platform !== "win32",
    });
    const done = new Promise<Termination>((resolve) => {
      let error: string | null = null;
      child.once("error", (err) => { error = err.message; });
      child.once("close", (exit, signal) => resolve({ exit, error: error ?? signal }));
    });
    return { child, done };
  } finally {
    for (const fd of fds) fs.closeSync(fd);
  }
}

async function events(dir: string) {
  let session: string | null = null, completed = false, failed = false;
  let turnError: string | null = null, lastError: string | null = null;
  const file = path.join(dir, "events.jsonl");
  if (fs.existsSync(file)) {
    const input = fs.createReadStream(file);
    const lines = createInterface({ input, crlfDelay: Infinity });
    for await (const line of lines) {
      let event;
      try { event = JSON.parse(line); } catch { continue; }
      if (event?.type === "thread.started" && typeof event.thread_id === "string") session = event.thread_id;
      if (event?.type === "turn.completed") completed = true;
      if (event?.type === "turn.failed") {
        failed = true;
        if (typeof event.error?.message === "string") turnError = event.error.message;
      }
      if (event?.type === "error" && typeof event.message === "string") lastError = event.message;
    }
  }
  return { session, completed, failed, error: turnError ?? lastError };
}

function commit(run: Run): Pick<Result, "commit" | "commit_error"> {
  if (!run.worktree) return { commit: null, commit_error: null };
  let commit_error: string | null = null, head: string | null = null;
  try {
    if (git(run.worktree, "status", "--porcelain", "--untracked-files=all")) {
      git(run.worktree, "add", "-A");
      const args = ["commit", "-m", `wip(${run.task}): headless hand-back`];
      const result = gitResult(run.worktree, ...args);
      if (result.status !== 0) commit_error = result.error?.message ?? lastLine(result.stderr || result.stdout) ?? `git commit exited ${result.status}`;
    }
  } catch (e) { commit_error = message(e); }
  try { head = git(run.worktree, "rev-parse", "HEAD"); }
  catch (e) { commit_error ??= message(e); }
  return { commit: head === run.base ? null : head, commit_error };
}

async function finalize(dir: string, run: Run, termination: Termination, lost = false): Promise<Result> {
  const lock = runLock(dir);
  if (!acquire(lock, LOCK_WAIT_MS, alive)) throw new Error(`lock busy: ${lock}`);
  try {
    const existing = readJson<Result>(completion(dir));
    if (existing) return existing;
    const stop = readJson<Stop>(stopFile(dir));
    // A lost supervisor may leave a detached child. End it before Git reads the worktree.
    const childError = stop?.child_error ?? (lost ? killRecordedChild(run) : null);
    const observed = await events(dir);
    const status = stop ? "cancelled" : termination.exit === 0 && observed.completed && !observed.failed ? "completed" : "failed";
    const outcomeError = stop ? stop.reason : status === "completed" ? null : lost ? "supervisor lost"
      : observed.error ?? stderrCause(readText(path.join(dir, "stderr.log")) ?? "") ?? termination.error
        ?? (termination.exit === 0 ? "missing turn.completed" : `codex exit ${termination.exit}`);
    const error = [outcomeError, childError].filter(Boolean).join("\n") || null;
    const result: Result = {
      id: run.id, status, exit: termination.exit, session: observed.session, ...commit(run), error,
      report: reportFile(dir), started: run.started, ended: new Date().toISOString(),
    };
    writeJson(completion(dir), result);
    try {
      const notice = status === "cancelled"
        ? await record("cancel", { id: run.id, cwd: run.project, session: run.dispatch_session }, result.ended)
        : await record("report", { id: run.id, cwd: run.project, session: run.dispatch_session, status }, result.ended);
      if (notice) hookError("worker_run record", notice);
    } catch (e) { hookError("worker_run record", e); }
    return result;
  } finally { release(lock); }
}

async function supervise(dir: string): Promise<void> {
  const run = readJson<Run>(manifest(dir));
  if (!run) throw new Error(`missing run.json: ${dir}`);
  let termination: Termination = { exit: null, error: null };
  let started: ReturnType<typeof spawnWorker> | undefined;
  try {
    locked(runLock(dir), () => {
      if (fs.existsSync(completion(dir))) return;
      run.supervisor_pid = process.pid;
      if (!fs.existsSync(stopFile(dir))) {
        started = spawnWorker(dir, run);
        run.child_pid = started.child.pid ?? null;
        run.child_started = run.child_pid ? processStart(run.child_pid) : null;
      }
      writeJson(manifest(dir), run);
    });
    if (started) termination = await started.done;
  } catch (e) {
    if (started?.child.pid) {
      killProcessTree(started.child.pid);
      await started.done;
    }
    termination = { exit: null, error: message(e) };
  }
  await finalize(dir, run, termination);
}

async function waitForSupervisor(dir: string, child: ChildProcess): Promise<void> {
  let failure: string | null = null;
  child.on("error", (err) => { failure = err.message; });
  const deadline = Date.now() + START_MS;
  for (;;) {
    if (readJson<Run>(manifest(dir))?.supervisor_pid || fs.existsSync(completion(dir))) return;
    if (failure || child.exitCode !== null || child.signalCode !== null) throw new Error(failure ?? "detached supervisor did not start");
    if (Date.now() >= deadline) throw new Error("detached supervisor did not acknowledge startup");
    await delay(START_POLL_MS);
  }
}

async function start(root: string, entry: string, args: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args, allowPositionals: true, options: {
      harness: { type: "string" }, model: { type: "string" }, effort: { type: "string" },
      isolation: { type: "string" }, network: { type: "boolean" }, project: { type: "string" },
    },
  });
  const { harness, model, effort, isolation } = values;
  const briefFile = positionals[0];
  if (positionals.length !== 1 || !briefFile || !harness || !model?.trim() || !effort || !/^[a-z]+$/.test(effort)) throw new UsageError(USAGE);
  if (isolation !== undefined && isolation !== "worktree" && isolation !== "none") throw new UsageError("isolation must be worktree or none");
  const config = effective(SKILL);
  if (harness !== "codex" || !config[HARNESSES].includes(harness)) {
    throw new UsageError(`harness "${harness}" is not enabled\n${configCommand(root)}`);
  }
  const codex = codexArgv();
  const project = values.project === undefined ? projectRoot(process.cwd()) ?? process.cwd() : fs.realpathSync.native(values.project);
  if (!fs.statSync(project).isDirectory()) throw new UsageError(`project is not a directory: ${project}`);
  const brief = fs.readFileSync(briefFile, "utf8");
  const { task, role } = parseBrief(brief);
  if (!task || !RUN_NAME.test(task)) throw new UsageError("brief must have a one-token Task: usable as a run name");
  const useWorktree = (isolation ?? (role === "implementer" ? "worktree" : "none")) === "worktree";
  const repo = useWorktree ? repoFor(project) : null;
  if (repo) git(project, "check-ref-format", `refs/heads/${task}-1`);
  const note = workerNote(root, project);
  const text = [note, ...(repo ? [WORKTREE_NOTE] : []), brief].filter(Boolean).join("\n\n");
  const { id, dir } = claim(project, task);
  const run: Run = {
    id, project, harness, model, effort, role, task, worktree: null, branch: null, base: null,
    network: values.network ?? false, launcher_pid: process.pid, supervisor_pid: null, child_pid: null, child_started: null,
    started: new Date().toISOString(), dispatch_session: process.env.CLAUDE_CODE_SESSION_ID ?? null, codex,
  };
  let dispatched = false;
  try {
    if (repo) {
      const configured = String(config["worker.headless_root"]);
      const parent = configured.startsWith("~/") || configured.startsWith("~\\") ? path.join(os.homedir(), configured.slice(2)) : path.resolve(project, configured);
      const worktree = path.join(parent, path.basename(project), id);
      locked(worktreeLock(repo.common), () => {
        if (fs.existsSync(worktree) || branchExists(project, `refs/heads/${id}`)) throw new Error(`worktree or branch already exists: ${id}`);
        run.worktree = worktree;
        run.branch = id;
        git(project, "worktree", "add", "-b", id, worktree, repo.startRef);
        run.base = git(worktree, "rev-parse", "HEAD");
      });
    }
    fs.writeFileSync(path.join(dir, "brief.md"), text);
    for (const filename of ["events.jsonl", "stderr.log", "report.md"]) fs.writeFileSync(path.join(dir, filename), "");
    const notice = await record("dispatch", {
      id, provider: harness, model, effort, brief, cwd: project, session: run.dispatch_session, worktree: run.worktree ?? undefined,
    });
    dispatched = true;
    if (notice) console.error(notice);
    writeJson(manifest(dir), run);
    // The launcher can outlive the supervisor briefly. Keep its cwd outside the project it supervises.
    const child = startDetached(process.execPath, [entry, "supervise", dir], { root, cwd: root });
    await waitForSupervisor(dir, child);
    console.log(`${id} ${cwdOf(run)} ${dir}`);
    return 0;
  } catch (e) {
    if (dispatched) {
      await finalize(dir, run, { exit: null, error: message(e) });
    } else {
      try {
        if (repo && run.worktree && run.branch) {
          const { worktree, branch } = run;
          locked(worktreeLock(repo.common), () => removeWorktree(project, worktree, branch));
        }
      } finally { fs.rmSync(dir, { recursive: true, force: true }); }
    }
    throw e;
  }
}

function findRun(id: string): { dir: string; run: Run } {
  if (!RUN_NAME.test(id) || !/-[1-9]\d*$/.test(id)) throw new UsageError(`unknown run: ${id}`);
  const dir = path.join(runs(), id);
  const run = readJson<Run>(manifest(dir));
  if (!run) throw new UsageError(`unknown run: ${id}`);
  return { dir, run };
}

function printResult(result: Result): number {
  console.log(`${result.id} ${result.status} commit=${result.commit?.slice(0, 7) ?? "none"}`);
  if (result.error) console.log(`error: ${result.error}`);
  if (result.commit_error) console.log(`commit_error: ${result.commit_error}`);
  const status = (readText(result.report) ?? "").split(/\r?\n/).reverse().find((line) => line.startsWith("Status:"));
  if (status) console.log(status);
  return result.status === "completed" ? 0 : 1;
}

async function wait(args: string[]): Promise<number> {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { timeout: { type: "string" } } });
  if (positionals.length !== 1) throw new UsageError(USAGE);
  const timeout = values.timeout === undefined ? Infinity : Number(values.timeout);
  if (values.timeout !== undefined && (!values.timeout.trim() || !Number.isFinite(timeout) || timeout < 0)) throw new UsageError("timeout must be seconds");
  const { dir } = findRun(positionals[0]!);
  const deadline = Date.now() + timeout * 1000;
  for (;;) {
    const result = readJson<Result>(completion(dir));
    if (result) return printResult(result);
    const run = readJson<Run>(manifest(dir))!;
    if (!supervised(run)) return printResult(await finalize(dir, run, { exit: null, error: null }, true));
    if (Date.now() >= deadline) return 3;
    await delay(Math.min(POLL_MS, deadline - Date.now()));
  }
}

async function stop(args: string[]): Promise<number> {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { reason: { type: "string" } } });
  if (positionals.length !== 1) throw new UsageError(USAGE);
  const { dir } = findRun(positionals[0]!);
  const result = locked(runLock(dir), () => {
    const existing = readJson<Result>(completion(dir));
    if (existing) return existing;
    const run = readJson<Run>(manifest(dir))!;
    const file = stopFile(dir);
    const previous = readJson<Stop>(file);
    const stop = previous ?? { reason: values.reason ?? null };
    if (!previous) writeJson(file, stop);
    const childError = killRecordedChild(run);
    if (childError && childError !== stop.child_error) writeJson(file, { ...stop, child_error: childError });
    return null;
  });
  if (result) { printResult(result); return 0; }
  const deadline = Date.now() + STOP_MS;
  for (;;) {
    const ended = readJson<Result>(completion(dir));
    if (ended) { printResult(ended); return 0; }
    if (Date.now() >= deadline) {
      printResult(await finalize(dir, readJson<Run>(manifest(dir))!, { exit: null, error: null }));
      return 0;
    }
    await delay(Math.min(POLL_MS, deadline - Date.now()));
  }
}

function list(args: string[]): number {
  const { values } = parseArgs({ args, options: { all: { type: "boolean" } } });
  if (!fs.existsSync(runs())) return 0;
  const project = projectRoot(process.cwd()) ?? process.cwd();
  for (const entry of fs.readdirSync(runs(), { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isDirectory()) continue;
    const dir = path.join(runs(), entry.name);
    const run = readJson<Run>(manifest(dir));
    if (!run || (!values.all && !samePath(projectRoot(run.project) ?? run.project, project))) continue;
    const result = readJson<Result>(completion(dir));
    const status = result?.status ?? (supervised(run) ? "running" : "lost");
    const age = Math.max(0, Math.floor((Date.now() - Date.parse(run.started)) / 1000));
    console.log(`${run.id} ${status} ${run.model} ${age}s`);
  }
  return 0;
}

/** worker_run.mjs CLI entry. The supervisor is an internal re-entry through the same executable. */
export async function main(entryUrl: string): Promise<void> {
  const [command, ...args] = process.argv.slice(2);
  try {
    switch (command) {
      case "start": process.exitCode = await start(pluginRoot(entryUrl), process.argv[1]!, args); break;
      case "wait": process.exitCode = await wait(args); break;
      case "stop": process.exitCode = await stop(args); break;
      case "list": process.exitCode = list(args); break;
      case "supervise":
        if (args.length !== 1) throw new UsageError(USAGE);
        await supervise(args[0]!);
        break;
      case "--help": case "-h": console.log(USAGE); break;
      default: throw new UsageError(USAGE);
    }
  } catch (e) {
    if (command === "supervise") hookError("worker_run supervise", e);
    else console.error(`worker_run: ${message(e)}`);
    process.exitCode = e instanceof UsageError || errorCode(e)?.startsWith("ERR_PARSE_ARGS") ? 2 : 1;
  }
}
