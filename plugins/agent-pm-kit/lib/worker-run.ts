// SPDX-License-Identifier: MIT
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import { candidates } from "./account-core.ts";
import { effective } from "./config.ts";
import { startDetached } from "./detach-core.ts";
import { parseBrief } from "./brief.ts";
import { record } from "./dispatch-log.ts";
import { hookError } from "./hook-errors.ts";
import { INTAKE_BODY_MAX, ensureTmpExclude, intakeBlock, seedStateNote } from "./intake.ts";
import { acquire, alive, locked, LOCK_WAIT_MS, PROCESS_QUERY_MS, processStart, release, writeFileAtomic } from "./lockfile.ts";
import { projectRoot, projectStateRoot, stateRoot } from "./paths.ts";
import { ownSession, platformAdapter } from "./platform/index.ts";
import { PLUGIN_ROOT } from "./plugin-root.ts";
import { compose as composeProjectRules } from "./project-rules.ts";
import { workerNote as sessionWorkerNote } from "./session-note.ts";
import { mirrorStateNote } from "./state-note.ts";
import { WORKER, sticky } from "./sticky.ts";
import { killProcessTree } from "./run-tool-core.ts";
import { configCommand, HARNESS_TABLE, HARNESSES, harnessStatus, isHarnessName, SKILL, UsageError, type HarnessAccount, type HarnessName, type HarnessSpec } from "./worker-harness.ts";
import { commit as commitSet, create as createSet, defaultRef, discard, heads } from "./worktree-set.ts";

const POLL_MS = 1000;
const STOP_MS = 15_000;
const START_POLL_MS = 50;
const RUN_LOCK_WAIT_MS = LOCK_WAIT_MS + PROCESS_QUERY_MS; // a run lock holder may run one query (child start time, child kill)
const START_MS = PROCESS_QUERY_MS + RUN_LOCK_WAIT_MS + PROCESS_QUERY_MS + POLL_MS; // supervisor: own query, lock, child query
const WORKTREE_NOTE = "Do not run git commit: the launcher commits your working tree when you end.";
const USAGE = `Usage:
  worker_run start --harness codex|antigravity|claude-code|grok [--account NAME] --model M --effort E [--isolation worktree|none] [--from BRANCH] [--network] [--project DIR] BRIEF_FILE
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
  member_bases?: Record<string, string>; // private-repo member path -> HEAD when this attempt began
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
  session?: string | null;
  resume_session?: string | null;
  account?: HarnessAccount | null;
};
type Result = {
  id: string;
  status: Status;
  exit: number | null;
  session: string | null;
  commit: string | null;
  commits: Record<string, string>; // member path -> HEAD, members this attempt moved
  commit_error: string | null;
  error: string | null;
  report: string;
  escalations: string[] | null;
  denials: string[];
  consult: string | null;
  notice: string | null; // what recording this end has to tell the PM (dispatch-log record)
  started: string;
  ended: string;
};
type Termination = { exit: number | null; error: string | null };
type Stop = { reason: string | null; child_error?: string };
const runs = () => path.join(stateRoot(), "workers", "runs");
const manifest = (dir: string) => path.join(dir, "run.json");
const completion = (dir: string) => path.join(dir, "result.json");
const stopFile = (dir: string) => path.join(dir, "stop.json");
const reportFile = (dir: string) => path.join(dir, "report.md");
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
const errorCode = (e: unknown) => (e as NodeJS.ErrnoException)?.code;
const lastLine = (s: string) => s.trimEnd().split(/\r?\n/).at(-1)?.trim() || null;
// run state belongs to the repo: a worktree's cwd keys on the main checkout's project
const currentProject = (): string => projectStateRoot(projectRoot(process.cwd()) ?? process.cwd());
const samePath = (a: string, b: string) => (process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b);

function readText(file: string): string | null {
  try {
    return fs.readFileSync(file, "utf8");
  } catch (e) {
    if (errorCode(e) === "ENOENT") return null;
    throw e;
  }
}

function readJson<T>(file: string): T | null {
  const text = readText(file);
  return text === null ? null : (JSON.parse(text) as T);
}

function writeJson(file: string, data: object): void {
  writeFileAtomic(file, JSON.stringify(data, null, 2) + "\n", undefined);
}

const runLock = (dir: string) => path.join(dir, "run.lock");
const cwdOf = (run: Run) => run.worktree ?? run.project;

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

const supervised = (run: Run) => (run.supervisor_pid !== null ? owned(run.supervisor_pid, run.supervisor_started) : owned(run.launcher_pid, run.launcher_started));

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

// The start branch must resolve before a run id is claimed; create resolves it again.
function requireStart(project: string, from?: string): void {
  if (from !== undefined) {
    if (!from || !branchExists(project, `refs/heads/${from}`)) throw new UsageError(`--from: no local branch "${from}"`);
    return;
  }
  const startRef = defaultRef(project);
  if (!startRef) throw new UsageError("cannot resolve the default branch (origin/HEAD, main or master)");
  git(project, "rev-parse", "--verify", `${startRef}^{commit}`);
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
    try {
      fs.mkdirSync(dir);
      return { id, dir };
    } catch (e) {
      if (errorCode(e) !== "EEXIST") throw e;
    }
  }
}

function claimAttempt(chainId: string, startNum: number): { id: string; dir: string } {
  for (let k = startNum; ; k++) {
    const id = `${chainId}.${k}`;
    const dir = path.join(runs(), id);
    try {
      fs.mkdirSync(dir);
      return { id, dir };
    } catch (e) {
      if (errorCode(e) !== "EEXIST") throw e;
    }
  }
}

/** Worker note of a brief-injecting harness (codex, grok): session-note's builder + private project rules (where no installed hook or file brings them: sharedRulesByHook; codex's own SessionStart hook does) + packed intake block (and scratch exclude / state-note seed), in-process. */
export async function workerNote(root: string, cwd: string, harness: HarnessName, brief = ""): Promise<string> {
  const platform = harness as Exclude<HarnessName, "claude-code">;
  const base = sessionWorkerNote({ route: "paste", cwd, root, platform });
  const proj = platformAdapter(platform).sharedRulesByHook ? composeProjectRules(cwd, Infinity) : "";
  const { task, nodes } = parseBrief(brief);
  ensureTmpExclude(cwd);
  if (task) seedStateNote(cwd, task);
  const intake = nodes.length ? await intakeBlock({ root, cwd, nodes, task, maxChars: INTAKE_BODY_MAX }) : "";
  return [base, proj, intake ? sticky("intake", WORKER, intake) : ""].filter(Boolean).join("\n\n");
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
      cwd: cwdOf(run),
      env,
      stdio: fds,
      windowsHide: true,
      detached: process.platform !== "win32",
    });
    const done = new Promise<Termination>((resolve) => {
      let error: string | null = null;
      child.once("error", (err) => {
        error = err.message;
      });
      child.once("close", (exit, signal) => resolve({ exit, error: error ?? signal }));
    });
    return { child, done };
  } finally {
    for (const fd of fds) fs.closeSync(fd);
  }
}

function commit(run: Run): Pick<Result, "commit" | "commits" | "commit_error"> {
  if (!run.worktree) return { commit: null, commits: {}, commit_error: null };
  const errors: string[] = [];
  let all: Record<string, string> = {};
  try {
    const done = commitSet(run.worktree, `wip(${run.task}): headless hand-back`);
    all = done.commits;
    for (const [p, e] of Object.entries(done.errors)) errors.push(p === "." ? (lastLine(e) ?? e) : `${p}: ${lastLine(e) ?? e}`);
  } catch (e) {
    errors.push(message(e));
    try {
      all = { ".": git(run.worktree, "rev-parse", "HEAD") };
    } catch (e2) {
      errors.push(message(e2));
    }
  }
  const { ".": head = null, ...members } = all;
  const commits = Object.fromEntries(Object.entries(members).filter(([p, h]) => h !== run.member_bases?.[p]));
  return { commit: head === run.base ? null : head, commits, commit_error: errors.join("; ") || null };
}

async function finalize(dir: string, run: Run, termination: Termination, lost = false): Promise<Result> {
  const lock = runLock(dir);
  if (!acquire(lock, RUN_LOCK_WAIT_MS, alive)) throw new Error(`lock busy: ${lock}`);
  try {
    const existing = readJson<Result>(completion(dir));
    if (existing) return existing;
    const stop = readJson<Stop>(stopFile(dir));
    // A lost supervisor may leave a detached child. End it before Git reads the worktree.
    const childError = stop?.child_error ?? (lost ? killRecordedChild(run) : null);
    const observed = await HARNESS_TABLE[run.harness].readOutcome(dir, { ...run, cwd: cwdOf(run) });
    if (observed.reportText !== null) fs.writeFileSync(reportFile(dir), observed.reportText);
    mirrorStateNote(cwdOf(run), run.project, run.task);
    const status = stop ? "cancelled" : termination.exit === 0 && observed.completed ? "completed" : "failed";
    const outcomeError = stop ? stop.reason : status === "completed" ? null : lost ? "supervisor lost" : (observed.error ?? termination.error ?? (termination.exit === 0 ? observed.missingCompletionError : `${run.harness} exit ${termination.exit}`));
    const error = [outcomeError, childError].filter(Boolean).join("\n") || null;
    const result: Result = {
      id: run.id,
      status,
      exit: termination.exit,
      session: observed.session,
      ...commit(run),
      error,
      report: reportFile(dir),
      escalations: observed.escalations,
      denials: observed.denials,
      consult: status === "completed" ? question(readText(reportFile(dir)) ?? "") : null,
      notice: null,
      started: run.started,
      ended: new Date().toISOString(),
    };
    const recordId = run.attempt_of ?? run.id;
    // Before the completion file: its readers print the notice. A question is no report: the dispatch stays open until the answered attempt ends.
    if (!result.consult)
      try {
        result.notice = (status === "cancelled" ? await record("cancel", { id: recordId, cwd: run.project, session: run.dispatch_session }, result.ended) : await record("report", { id: recordId, cwd: run.project, session: run.dispatch_session, status, error: outcomeError }, result.ended)) || null;
      } catch (e) {
        hookError("worker_run record", e);
      }
    writeJson(completion(dir), result);
    return result;
  } finally {
    release(lock);
  }
}

async function supervise(dir: string): Promise<void> {
  const run = readJson<Run>(manifest(dir));
  if (!run) throw new Error(`missing run.json: ${dir}`);
  let termination: Termination = { exit: null, error: null };
  let started: ReturnType<typeof spawnWorker> | undefined;
  try {
    const self = selfStart(); // outside the lock: needs no exclusion
    locked(
      runLock(dir),
      () => {
        if (fs.existsSync(completion(dir))) return;
        run.supervisor_pid = process.pid;
        run.supervisor_started = self;
        if (!fs.existsSync(stopFile(dir))) {
          started = spawnWorker(dir, run);
          run.child_pid = started.child.pid ?? null;
          run.child_started = run.child_pid ? processStart(run.child_pid) : null;
        }
        writeJson(manifest(dir), run);
      },
      RUN_LOCK_WAIT_MS,
    );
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
  child.on("error", (err) => {
    failure = err.message;
  });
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
    args,
    allowPositionals: true,
    options: {
      harness: { type: "string" },
      account: { type: "string" },
      model: { type: "string" },
      effort: { type: "string" },
      isolation: { type: "string" },
      from: { type: "string" },
      network: { type: "boolean" },
      project: { type: "string" },
    },
  });
  const { harness, model, effort, isolation } = values;
  const briefFile = positionals[0];
  if (positionals.length !== 1 || !briefFile || !harness || !model?.trim() || !effort || !/^[a-z]+$/.test(effort)) throw new UsageError(USAGE);
  if (isolation !== undefined && isolation !== "worktree" && isolation !== "none") throw new UsageError("isolation must be worktree or none");
  const { harness: validHarness, spec } = requireHarness(root, harness);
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
  if (useWorktree) requireStart(project, values.from);
  if (useWorktree) git(project, "check-ref-format", `refs/heads/${task}-1`);
  const launcherStarted = selfStart();
  const { id, dir } = claim(project, task);
  const run: Run = {
    id,
    project,
    harness: validHarness,
    model,
    effort,
    role,
    task,
    worktree: null,
    branch: null,
    base: null,
    network: values.network ?? false,
    launcher_pid: process.pid,
    launcher_started: launcherStarted,
    supervisor_pid: null,
    supervisor_started: null,
    child_pid: null,
    child_started: null,
    started: new Date().toISOString(),
    dispatch_session: ownSession(),
    executable,
    ...(spec.newSession ? { session: spec.newSession() } : {}),
    ...(account ? { account } : {}),
  };
  let dispatched = false;
  try {
    if (useWorktree) {
      // the set = code worktree + a member worktree per private repo (docs/.agent, .agents, .claude); create undoes a failed start itself
      run.worktree = createSet(project, id, values.from);
      run.branch = id;
      const { ".": base, ...members } = heads(run.worktree);
      run.base = base!;
      run.member_bases = members;
    }
    const text = [...(spec.injectsWorkerNote ? [await workerNote(root, cwdOf(run), validHarness, brief)] : []), ...(spec.injectsWorktreeNote && useWorktree ? [WORKTREE_NOTE] : []), brief].filter(Boolean).join("\n\n");
    fs.writeFileSync(path.join(dir, "brief.md"), text);
    for (const filename of ["events.jsonl", "stderr.log", "report.md"]) fs.writeFileSync(path.join(dir, filename), "");
    const notice = await record("dispatch", {
      id,
      provider: validHarness,
      model,
      effort,
      brief,
      cwd: project,
      session: run.dispatch_session,
      worktree: run.worktree ?? undefined,
      ...(account ? { acct: account.acct } : {}),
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
        if (run.worktree) discard(run.worktree);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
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
      if (s) {
        session = s;
        break;
      }
    }
    if (!session) throw new UsageError(`run ${latest.id} has no session id`);
    let base: string | null = null,
      memberBases: Record<string, string> = {};
    if (firstRun.worktree) {
      if (!fs.existsSync(firstRun.worktree) || !fs.statSync(firstRun.worktree).isDirectory()) {
        throw new UsageError(`worktree is gone: ${firstRun.worktree}`);
      }
      const head = gitResult(firstRun.worktree, "rev-parse", "HEAD");
      if (head.status !== 0) throw new UsageError(`worktree is gone: ${firstRun.worktree}`);
      base = head.stdout.trimEnd();
      memberBases = Object.fromEntries(Object.entries(heads(firstRun.worktree)).filter(([p]) => p !== "."));
    } else if (!fs.existsSync(firstRun.project) || !fs.statSync(firstRun.project).isDirectory()) {
      throw new UsageError(`project directory is gone: ${firstRun.project}`);
    }
    const executable = spec.resolveExecutable();
    const prompt = mode === "answer" ? (rawText.startsWith("CONSULT-ANSWER:") ? rawText : `CONSULT-ANSWER: ${rawText}`) : rawText;
    const launcherStarted = selfStart();
    const { id, dir } = claimAttempt(chainId, latest.num + 1);
    const run: Run = {
      id,
      attempt_of: chainId,
      project: firstRun.project,
      harness: firstRun.harness,
      model: firstRun.model,
      effort: firstRun.effort,
      role: firstRun.role,
      task: firstRun.task,
      worktree: firstRun.worktree,
      branch: firstRun.branch,
      base,
      member_bases: memberBases,
      network: firstRun.network,
      launcher_pid: process.pid,
      launcher_started: launcherStarted,
      supervisor_pid: null,
      supervisor_started: null,
      child_pid: null,
      child_started: null,
      started: new Date().toISOString(),
      dispatch_session: ownSession() ?? firstRun.dispatch_session ?? null,
      executable,
      resume_session: session,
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
  } finally {
    release(lock);
  }
}

/** The worker's question (rule Worker, Consult): its CONSULT: line to the end of the report. */
const question = (report: string) => report.match(/^CONSULT:[\s\S]*/m)?.[0].trim() ?? null;

function printResult(result: Result): number {
  const esc = result.escalations === null ? "unknown" : result.escalations.length ? String(result.escalations.length) : "none";
  const denialsPart = result.denials?.length ? ` denials=${result.denials.length}` : "";
  console.log(`${result.id} ${result.status} commit=${result.commit?.slice(0, 7) ?? "none"} escalations=${esc}${denialsPart}`);
  if (result.error) console.log(`error: ${result.error}`);
  if (result.notice) console.log(`notice: ${result.notice}`);
  if (result.commit_error) console.log(`commit_error: ${result.commit_error}`);
  for (const cmd of result.escalations ?? []) console.log(`escalation: ${cmd}`);
  for (const line of result.denials ?? []) console.log(`denial: ${line}`);
  const status = (readText(result.report) ?? "")
    .split(/\r?\n/)
    .reverse()
    .find((line) => line.startsWith("Status:"));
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
  const result = locked(
    runLock(dir),
    () => {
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
    },
    RUN_LOCK_WAIT_MS,
  );
  if (result) {
    printResult(result);
    return 0;
  }
  const deadline = Date.now() + STOP_MS;
  for (;;) {
    const ended = readJson<Result>(completion(dir));
    if (ended) {
      printResult(ended);
      return 0;
    }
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
export async function main(argv: string[]): Promise<void> {
  const [command, ...args] = argv;
  try {
    switch (command) {
      case "start":
        process.exitCode = await start(PLUGIN_ROOT, process.argv[1]!, args);
        break;
      case "answer":
        process.exitCode = await resume("answer", PLUGIN_ROOT, process.argv[1]!, args);
        break;
      case "continue":
        process.exitCode = await resume("continue", PLUGIN_ROOT, process.argv[1]!, args);
        break;
      case "wait":
        process.exitCode = await wait(args);
        break;
      case "stop":
        process.exitCode = await stop(args);
        break;
      case "list":
        process.exitCode = list(args);
        break;
      case "harnesses":
        process.exitCode = harnesses(PLUGIN_ROOT, args);
        break;
      case "supervise":
        if (args.length !== 1) throw new UsageError(USAGE);
        await supervise(args[0]!);
        break;
      case "--help":
      case "-h":
        console.log(USAGE);
        break;
      default:
        throw new UsageError(USAGE);
    }
  } catch (e) {
    if (command === "supervise") hookError("worker_run supervise", e);
    else console.error(`worker_run: ${message(e)}`);
    process.exitCode = e instanceof UsageError || errorCode(e)?.startsWith("ERR_PARSE_ARGS") ? 2 : 1;
  }
}
