// SPDX-License-Identifier: MIT
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import { candidates } from "./account-core.ts";
import { effective } from "./config.ts";
import { startDetached } from "./detach-core.ts";
import { parseBrief, record } from "./dispatch-log.ts";
import { hookError } from "./hook-errors.ts";
import { acquire, LOCK_WAIT_MS, release, writeFileAtomic } from "./lockfile.ts";
import { projectRoot, projectStateRoot, stateRoot } from "./paths.ts";
import { pluginRoot } from "./plugin-root.ts";
import { workerNote as sessionWorkerNote } from "./session-note.ts";
import { killProcessTree } from "./run-tool.mjs";
import { configCommand, HARNESS_TABLE, HARNESSES, harnessStatus, isHarnessName, SKILL, UsageError, type HarnessAccount, type HarnessName, type HarnessSpec } from "./worker-harness.ts";

const POLL_MS = 1000;
const STOP_MS = 15_000;
const START_POLL_MS = 50;
const PROCESS_QUERY_MS = 5000; // Bound the OS query while holding a run lock.
const START_MS = LOCK_WAIT_MS + PROCESS_QUERY_MS + POLL_MS;
const WORKTREE_NOTE = "Do not run git commit: the launcher commits your working tree when you end.";
const USAGE = `Usage:
  worker_run start --harness codex|antigravity|claude-code [--account NAME] --model M --effort E [--isolation worktree|none] [--from BRANCH] [--network] [--project DIR] BRIEF_FILE
  worker_run answer ID TEXT|-
  worker_run continue ID TEXT|-
  worker_run wait ID [--timeout SECONDS]
  worker_run stop ID [--reason TEXT]
  worker_run list [--all]
  worker_run harnesses`;

type Status = "completed" | "failed" | "cancelled";
type Run = {
  id: string;
  attempt_of?: string;
  project: string;
  harness: HarnessName;
  model: string;
  effort: string;
  role: string;
  task: string;
  worktree: string | null;
  branch: string | null;
  base: string | null;
  network: boolean;
  launcher_pid: number;
  launcher_started: string | null;
  supervisor_pid: number | null;
  supervisor_started: string | null;
  child_pid: number | null;
  child_started: string | null;
  started: string;
  dispatch_session: string | null;
  executable: [string, ...string[]];
  resume_session?: string | null;
  account?: HarnessAccount | null;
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
  escalations: string[] | null;
  denials: string[];
  consult: string | null;
  started: string;
  ended: string;
};
type Termination = { exit: number | null; error: string | null };
type Stop = { reason: string | null; child_error?: string };
type Repo = { common: string; startRef: string };

const runs = () => path.join(stateRoot(), "workers", "runs");
const manifest = (dir: string) => path.join(dir, "run.json");
const completion = (dir: string) => path.join(dir, "result.json");
const stopFile = (dir: string) => path.join(dir, "stop.json");
const reportFile = (dir: string) => path.join(dir, "report.md");
const message = (error: unknown) => error instanceof Error ? error.message : String(error);
const errorCode = (e: unknown) => (e as NodeJS.ErrnoException)?.code;
const lastLine = (s: string) => s.trimEnd().split(/\r?\n/).at(-1)?.trim() || null;
// run state belongs to the repo: a worktree's cwd keys on the main checkout's project
const currentProject = (): string => projectStateRoot(projectRoot(process.cwd()) ?? process.cwd());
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

// Identity = PID + start time: Windows reuses a PID at once, so a bare PID never shows that its owner still lives.
function selfStart(): string {
  const started = processStart(process.pid);
  if (!started) throw new Error("cannot read this process's start time");
  return started;
}

// A dead PID answers without a query. A live PID whose start time cannot be read throws: neither running nor lost; a retry decides.
// A PID that ends during the query reads as dead (the query fails on a gone process too).
function owned(pid: number | null, started: string | null): boolean {
  if (!pid || !alive(pid)) return false;
  const now = processStart(pid);
  if (now === null) {
    if (!alive(pid)) return false;
    throw new Error(`cannot read start time of PID ${pid}`);
  }
  return now === started;
}

const supervised = (run: Run) => run.supervisor_pid !== null
  ? owned(run.supervisor_pid, run.supervisor_started)
  : owned(run.launcher_pid, run.launcher_started);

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

function repoFor(project: string, from?: string): Repo {
  const common = git(project, "rev-parse", "--path-format=absolute", "--git-common-dir");
  if (from !== undefined) {
    const startRef = `refs/heads/${from}`;
    if (!from || !branchExists(project, startRef)) throw new UsageError(`--from: no local branch "${from}"`);
    return { common, startRef };
  }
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

function requireHarness(root: string, harness: string): { harness: HarnessName; spec: HarnessSpec; config: ReturnType<typeof effective> } {
  if (!isHarnessName(harness)) throw new UsageError(`unknown harness "${harness}"`);
  const config = effective(SKILL);
  const allowed: string[] = Array.isArray(config[HARNESSES]) ? config[HARNESSES] : [];
  if (!allowed.includes(harness)) {
    throw new UsageError(`harness "${harness}" is not enabled\n${configCommand(root, [...allowed, harness])}`);
  }
  return { harness, spec: HARNESS_TABLE[harness], config };
}

function resolveAccount(name: string | undefined): HarnessAccount {
  const cands = candidates();
  const known = cands.map((c) => c.name).join(", ") || "none";
  if (!name?.trim()) throw new UsageError(`--account is required for harness "claude-code"; known: ${known}`);
  const hits = cands.filter((c) => c.name === name);
  if (hits.length === 1) {
    const hit = hits[0]!;
    return { name: hit.name, cfg: hit.isDefault ? null : hit.dir, acct: hit.acct ?? null };
  }
  if (hits.length > 1) throw new UsageError(`account "${name}" names ${hits.length} dirs: ${hits.map((c) => c.dir).join(", ")}`);
  throw new UsageError(`unknown account "${name}"; known: ${known}`);
}

// Task is a brief token; the run ID also has to be a single portable path component.
const RUN_NAME = /^[^\s/\\:*?"<>|\x00-\x1f]+$/u;
const ATTEMPT_RE = /^(.*-[1-9]\d*)(?:\.([2-9]|[1-9]\d+))?$/;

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

function claimAttempt(chainId: string, startNum: number): { id: string; dir: string } {
  for (let k = startNum; ; k++) {
    const id = `${chainId}.${k}`;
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

/** Worker note of a brief-injecting harness (codex, antigravity): session-note's builder, in-process. */
function workerNote(root: string, project: string, harness: HarnessName): string {
  return sessionWorkerNote(project, harness as Exclude<HarnessName, "claude-code">, root);
}

function spawnWorker(dir: string, run: Run): { child: ChildProcess; done: Promise<Termination> } {
  const spec = HARNESS_TABLE[run.harness];
  const hRun = { ...run, cwd: cwdOf(run) };
  const args = run.resume_session ? spec.resumeArgs(dir, hRun, run.resume_session) : spec.startArgs(dir, hRun);
  const env = spec.env(hRun);
  const fds: number[] = [];
  try {
    fds.push(fs.openSync(path.join(dir, "brief.md"), "r"));
    fds.push(fs.openSync(path.join(dir, "events.jsonl"), "w"));
    fds.push(fs.openSync(path.join(dir, "stderr.log"), "w"));
    const child = spawn(run.executable[0], args, {
      cwd: cwdOf(run), env, stdio: fds, windowsHide: true, detached: process.platform !== "win32",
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
    const observed = await HARNESS_TABLE[run.harness].readOutcome(dir, { ...run, cwd: cwdOf(run) });
    if (observed.reportText !== null) fs.writeFileSync(reportFile(dir), observed.reportText);
    const status = stop ? "cancelled" : termination.exit === 0 && observed.completed ? "completed" : "failed";
    const outcomeError = stop ? stop.reason : status === "completed" ? null : lost ? "supervisor lost"
      : observed.error ?? termination.error
        ?? (termination.exit === 0 ? observed.missingCompletionError : `${run.harness} exit ${termination.exit}`);
    const error = [outcomeError, childError].filter(Boolean).join("\n") || null;
    const result: Result = {
      id: run.id, status, exit: termination.exit, session: observed.session, ...commit(run), error,
      report: reportFile(dir), escalations: observed.escalations, denials: observed.denials,
      consult: status === "completed" ? question(readText(reportFile(dir)) ?? "") : null,
      started: run.started, ended: new Date().toISOString(),
    };
    writeJson(completion(dir), result);
    const recordId = run.attempt_of ?? run.id;
    // A question is no report: the dispatch stays open until the answered attempt ends.
    if (!result.consult) try {
      const notice = status === "cancelled"
        ? await record("cancel", { id: recordId, cwd: run.project, session: run.dispatch_session }, result.ended)
        : await record("report", { id: recordId, cwd: run.project, session: run.dispatch_session, status }, result.ended);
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
      run.supervisor_started = selfStart();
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
      harness: { type: "string" }, account: { type: "string" }, model: { type: "string" }, effort: { type: "string" },
      isolation: { type: "string" }, from: { type: "string" }, network: { type: "boolean" }, project: { type: "string" },
    },
  });
  const { harness, model, effort, isolation } = values;
  const briefFile = positionals[0];
  if (positionals.length !== 1 || !briefFile || !harness || !model?.trim() || !effort || !/^[a-z]+$/.test(effort)) throw new UsageError(USAGE);
  if (isolation !== undefined && isolation !== "worktree" && isolation !== "none") throw new UsageError("isolation must be worktree or none");
  const { harness: validHarness, spec, config } = requireHarness(root, harness);
  if (values.network && !spec.supportsNetwork) throw new UsageError(`harness "${validHarness}" does not support --network`);
  if (!spec.requiresAccount && values.account !== undefined) throw new UsageError(`--account is not valid for harness "${validHarness}"`);
  const account = spec.requiresAccount ? resolveAccount(values.account) : null;
  const executable = spec.resolveExecutable();
  const project = values.project === undefined ? currentProject() : fs.realpathSync.native(values.project);
  if (!fs.statSync(project).isDirectory()) throw new UsageError(`project is not a directory: ${project}`);
  const brief = fs.readFileSync(briefFile, "utf8");
  const { task, role } = parseBrief(brief);
  if (!task || !RUN_NAME.test(task)) throw new UsageError("brief must have a one-token Task: usable as a run name");
  const useWorktree = (isolation ?? (role === "implementer" ? "worktree" : "none")) === "worktree";
  if (values.from !== undefined && !useWorktree) throw new UsageError("--from needs --isolation worktree");
  const repo = useWorktree ? repoFor(project, values.from) : null;
  if (repo) git(project, "check-ref-format", `refs/heads/${task}-1`);
  const text = spec.injectsBriefNotes
    ? [workerNote(root, project, validHarness), ...(repo ? [WORKTREE_NOTE] : []), brief].filter(Boolean).join("\n\n")
    : brief;
  const launcherStarted = selfStart();
  const { id, dir } = claim(project, task);
  const run: Run = {
    id, project, harness: validHarness, model, effort, role, task, worktree: null, branch: null, base: null,
    network: values.network ?? false, launcher_pid: process.pid, launcher_started: launcherStarted,
    supervisor_pid: null, supervisor_started: null, child_pid: null, child_started: null,
    started: new Date().toISOString(), dispatch_session: process.env.CLAUDE_CODE_SESSION_ID ?? null, executable,
    ...(account ? { account } : {}),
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
      id, provider: validHarness, model, effort, brief, cwd: project, session: run.dispatch_session,
      worktree: run.worktree ?? undefined, ...(account ? { acct: account.acct } : {}),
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

function parseRunId(raw: string): { chainId: string; attempt: number | null } {
  if (!RUN_NAME.test(raw)) throw new UsageError(`unknown run: ${raw}`);
  const match = ATTEMPT_RE.exec(raw);
  if (!match) throw new UsageError(`unknown run: ${raw}`);
  return { chainId: match[1]!, attempt: match[2] ? Number(match[2]) : null };
}

function listChain(chainId: string): Array<{ id: string; dir: string; run: Run; num: number }> {
  const rootDir = runs();
  if (!fs.existsSync(rootDir)) return [];
  const prefix = `${chainId}.`;
  const out: Array<{ id: string; dir: string; run: Run; num: number }> = [];
  for (const entry of fs.readdirSync(rootDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    let num: number | null = null;
    if (entry.name === chainId) num = 1;
    else if (entry.name.startsWith(prefix)) {
      const suffix = entry.name.slice(prefix.length);
      if (/^([2-9]|[1-9]\d+)$/.test(suffix)) num = Number(suffix);
    }
    if (num === null) continue;
    const dir = path.join(rootDir, entry.name);
    const run = readJson<Run>(manifest(dir));
    if (run) out.push({ id: entry.name, dir, run, num });
  }
  return out.sort((a, b) => a.num - b.num);
}

function findRun(raw: string): { dir: string; run: Run } {
  const { chainId, attempt } = parseRunId(raw);
  if (attempt !== null) {
    const dir = path.join(runs(), raw);
    const run = readJson<Run>(manifest(dir));
    if (!run) throw new UsageError(`unknown run: ${raw}`);
    return { dir, run };
  }
  const latest = listChain(chainId).at(-1);
  if (!latest) throw new UsageError(`unknown run: ${raw}`);
  return { dir: latest.dir, run: latest.run };
}

async function resume(mode: "answer" | "continue", root: string, entry: string, args: string[]): Promise<number> {
  if (args.length !== 2) throw new UsageError(USAGE);
  const [rawId, textArg] = args;
  const { chainId, attempt } = parseRunId(rawId!);
  const firstDir = path.join(runs(), chainId);
  const firstRun = readJson<Run>(manifest(firstDir));
  if (!firstRun) throw new UsageError(`unknown run: ${rawId}`);
  if (attempt !== null && !readJson<Run>(manifest(path.join(runs(), rawId!)))) throw new UsageError(`unknown run: ${rawId}`);
  const rawText = textArg === "-" ? fs.readFileSync(0, "utf8") : textArg!;
  if (!rawText.trim()) throw new UsageError("message text must not be empty");
  const { spec } = requireHarness(root, firstRun.harness);
  const lock = path.join(firstDir, "chain.lock");
  if (!acquire(lock, 0, alive)) throw new UsageError(`resume already in progress for ${chainId}`);
  try {
    const chain = listChain(chainId);
    const latest = chain.at(-1);
    if (!latest) throw new UsageError(`unknown run: ${rawId}`);
    const latestResult = readJson<Result>(completion(latest.dir));
    if (!latestResult) {
      throw new UsageError(supervised(latest.run) ? `run ${latest.id} is still running` : `run ${latest.id} has not finalized; run wait first`);
    }
    let session: string | null = null;
    for (let i = chain.length - 1; i >= 0; i--) {
      const s = readJson<Result>(completion(chain[i]!.dir))?.session;
      if (s) { session = s; break; }
    }
    if (!session) throw new UsageError(`run ${latest.id} has no session id`);
    let base: string | null = null;
    if (firstRun.worktree) {
      if (!fs.existsSync(firstRun.worktree) || !fs.statSync(firstRun.worktree).isDirectory()) {
        throw new UsageError(`worktree is gone: ${firstRun.worktree}`);
      }
      const head = gitResult(firstRun.worktree, "rev-parse", "HEAD");
      if (head.status !== 0) throw new UsageError(`worktree is gone: ${firstRun.worktree}`);
      base = head.stdout.trimEnd();
    } else if (!fs.existsSync(firstRun.project) || !fs.statSync(firstRun.project).isDirectory()) {
      throw new UsageError(`project directory is gone: ${firstRun.project}`);
    }
    const executable = spec.resolveExecutable();
    const prompt = mode === "answer" ? (rawText.startsWith("CONSULT-ANSWER:") ? rawText : `CONSULT-ANSWER: ${rawText}`) : rawText;
    const launcherStarted = selfStart();
    const { id, dir } = claimAttempt(chainId, latest.num + 1);
    const run: Run = {
      id, attempt_of: chainId, project: firstRun.project, harness: firstRun.harness, model: firstRun.model,
      effort: firstRun.effort, role: firstRun.role, task: firstRun.task, worktree: firstRun.worktree,
      branch: firstRun.branch, base, network: firstRun.network, launcher_pid: process.pid, launcher_started: launcherStarted,
      supervisor_pid: null, supervisor_started: null, child_pid: null, child_started: null, started: new Date().toISOString(),
      dispatch_session: process.env.CLAUDE_CODE_SESSION_ID ?? firstRun.dispatch_session ?? null,
      executable, resume_session: session,
      ...(firstRun.account ? { account: firstRun.account } : {}),
    };
    let launched = false;
    try {
      fs.writeFileSync(path.join(dir, "brief.md"), prompt);
      for (const filename of ["events.jsonl", "stderr.log", "report.md"]) fs.writeFileSync(path.join(dir, filename), "");
      writeJson(manifest(dir), run);
      if (mode === "answer") {
        const notice = await record("consult", { id: chainId, by: "pm", cwd: firstRun.project, session: run.dispatch_session });
        if (notice) console.error(notice);
      }
      launched = true;
      const child = startDetached(process.execPath, [entry, "supervise", dir], { root, cwd: root });
      await waitForSupervisor(dir, child);
      console.log(`${id} ${cwdOf(run)} ${dir}`);
      return 0;
    } catch (e) {
      if (launched) await finalize(dir, run, { exit: null, error: message(e) });
      else fs.rmSync(dir, { recursive: true, force: true });
      throw e;
    }
  } finally { release(lock); }
}

/** The worker's question (rule Worker, Consult): its CONSULT: line to the end of the report. */
const question = (report: string) => report.match(/^CONSULT:[\s\S]*/m)?.[0].trim() ?? null;

function printResult(result: Result): number {
  const esc = result.escalations === null ? "unknown" : result.escalations.length ? String(result.escalations.length) : "none";
  const denialsPart = result.denials?.length ? ` denials=${result.denials.length}` : "";
  console.log(`${result.id} ${result.status} commit=${result.commit?.slice(0, 7) ?? "none"} escalations=${esc}${denialsPart}`);
  if (result.error) console.log(`error: ${result.error}`);
  if (result.commit_error) console.log(`commit_error: ${result.commit_error}`);
  for (const cmd of result.escalations ?? []) console.log(`escalation: ${cmd}`);
  for (const line of result.denials ?? []) console.log(`denial: ${line}`);
  const status = (readText(result.report) ?? "").split(/\r?\n/).reverse().find((line) => line.startsWith("Status:"));
  if (status) console.log(status);
  if (result.consult) console.log(result.consult);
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
  const project = currentProject();
  for (const entry of fs.readdirSync(runs(), { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))) {
    if (!entry.isDirectory()) continue;
    const dir = path.join(runs(), entry.name);
    const run = readJson<Run>(manifest(dir));
    if (!run || (!values.all && !samePath(projectStateRoot(projectRoot(run.project) ?? run.project), project))) continue;
    const result = readJson<Result>(completion(dir));
    const status = result?.status ?? (supervised(run) ? "running" : "lost");
    const age = Math.max(0, Math.floor((Date.now() - Date.parse(run.started)) / 1000));
    console.log(`${run.id} ${status} ${run.model} ${age}s`);
  }
  return 0;
}

/** One line per harness: on | off (worker.headless_harnesses), then its executable or why `start` would refuse it. */
function harnesses(root: string, args: string[]): number {
  if (args.length) throw new UsageError(USAGE);
  for (const row of harnessStatus()) {
    const found = row.exe ?? `missing: ${row.missing}`;
    console.log(`${row.name} ${row.on ? "on" : "off"} ${found}`);
  }
  console.log(`change: ${configCommand(root, Object.keys(HARNESS_TABLE))}`);
  return 0;
}

/** worker_run.mjs CLI entry. The supervisor is an internal re-entry through the same executable. */
export async function main(entryUrl: string): Promise<void> {
  const [command, ...args] = process.argv.slice(2);
  try {
    switch (command) {
      case "start": process.exitCode = await start(pluginRoot(entryUrl), process.argv[1]!, args); break;
      case "answer": process.exitCode = await resume("answer", pluginRoot(entryUrl), process.argv[1]!, args); break;
      case "continue": process.exitCode = await resume("continue", pluginRoot(entryUrl), process.argv[1]!, args); break;
      case "wait": process.exitCode = await wait(args); break;
      case "stop": process.exitCode = await stop(args); break;
      case "list": process.exitCode = list(args); break;
      case "harnesses": process.exitCode = harnesses(pluginRoot(entryUrl), args); break;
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
