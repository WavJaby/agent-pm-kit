#!/usr/bin/env node
import "../../../chunks/chunk-ADJ62FA4.mjs";
import {
  INTAKE_BODY_MAX,
  ensureTmpExclude,
  intakeBlock,
  seedStateNote
} from "../../../chunks/chunk-XRC64NH7.mjs";
import {
  mirrorStateNote
} from "../../../chunks/chunk-QPTIVWG2.mjs";
import {
  record
} from "../../../chunks/chunk-PLA5IH5I.mjs";
import {
  workerNote
} from "../../../chunks/chunk-XZMZJ77I.mjs";
import "../../../chunks/chunk-OTSJPZ26.mjs";
import "../../../chunks/chunk-6AB4GHDM.mjs";
import "../../../chunks/chunk-2MGVXH5A.mjs";
import "../../../chunks/chunk-EIA3ZEAD.mjs";
import {
  HARNESSES,
  HARNESS_TABLE,
  SKILL,
  UsageError,
  configCommand,
  harnessStatus,
  isHarnessName
} from "../../../chunks/chunk-LQY7FLRO.mjs";
import "../../../chunks/chunk-H6EVMJO3.mjs";
import "../../../chunks/chunk-WLKFPECF.mjs";
import "../../../chunks/chunk-YAVM4K34.mjs";
import "../../../chunks/chunk-ZR7IVQEX.mjs";
import "../../../chunks/chunk-3LZP5LTJ.mjs";
import "../../../chunks/chunk-BTYNUTGB.mjs";
import "../../../chunks/chunk-WTHDDNCR.mjs";
import "../../../chunks/chunk-F5VXVDXF.mjs";
import "../../../chunks/chunk-6L25ELVU.mjs";
import "../../../chunks/chunk-E4ME4FE5.mjs";
import {
  commit,
  create,
  defaultRef,
  discard,
  heads
} from "../../../chunks/chunk-23JT6LOL.mjs";
import "../../../chunks/chunk-KK3ZN3FM.mjs";
import "../../../chunks/chunk-JQOVGNNW.mjs";
import "../../../chunks/chunk-HUOHXK5H.mjs";
import {
  startDetached
} from "../../../chunks/chunk-LHWIBPF6.mjs";
import "../../../chunks/chunk-3AIJ3WJK.mjs";
import "../../../chunks/chunk-AI7J2QTT.mjs";
import "../../../chunks/chunk-RZHX4ZFL.mjs";
import "../../../chunks/chunk-DLO3IZLU.mjs";
import "../../../chunks/chunk-3PJRS6G7.mjs";
import "../../../chunks/chunk-4NPRDCIP.mjs";
import "../../../chunks/chunk-GVQPPAUL.mjs";
import "../../../chunks/chunk-GU7OSSWG.mjs";
import "../../../chunks/chunk-USEWJK33.mjs";
import {
  effective
} from "../../../chunks/chunk-K3GZTREI.mjs";
import {
  candidates
} from "../../../chunks/chunk-KTE6LR7M.mjs";
import {
  LOCK_WAIT_MS,
  PROCESS_QUERY_MS,
  acquire,
  alive,
  locked,
  processStart,
  release,
  writeFileAtomic
} from "../../../chunks/chunk-ENPIDIIG.mjs";
import {
  killProcessTree
} from "../../../chunks/chunk-GZP7XJ4N.mjs";
import {
  WORKER,
  ownSession,
  sticky
} from "../../../chunks/chunk-ODCB5EOM.mjs";
import {
  parseBrief
} from "../../../chunks/chunk-NZAMWIVQ.mjs";
import {
  hookError
} from "../../../chunks/chunk-4NKKRRMP.mjs";
import {
  PLUGIN_ROOT
} from "../../../chunks/chunk-5IZVCS4I.mjs";
import {
  projectRoot,
  projectStateRoot,
  stateRoot
} from "../../../chunks/chunk-2PWBDHSI.mjs";
import "../../../chunks/chunk-FLGC65SR.mjs";

// plugins/agent-pm-kit/lib/worker-run.ts
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
var POLL_MS = 1e3;
var STOP_MS = 15e3;
var START_POLL_MS = 50;
var RUN_LOCK_WAIT_MS = LOCK_WAIT_MS + PROCESS_QUERY_MS;
var START_MS = PROCESS_QUERY_MS + RUN_LOCK_WAIT_MS + PROCESS_QUERY_MS + POLL_MS;
var WORKTREE_NOTE = "Do not run git commit: the launcher commits your working tree when you end.";
var USAGE = `Usage:
  worker_run start --harness codex|antigravity|claude-code [--account NAME] --model M --effort E [--isolation worktree|none] [--from BRANCH] [--network] [--project DIR] BRIEF_FILE
  worker_run answer ID TEXT|-
  worker_run continue ID TEXT|-
  worker_run wait ID [--timeout SECONDS]
  worker_run stop ID [--reason TEXT]
  worker_run list [--all]
  worker_run harnesses`;
var runs = () => path.join(stateRoot(), "workers", "runs");
var manifest = (dir) => path.join(dir, "run.json");
var completion = (dir) => path.join(dir, "result.json");
var stopFile = (dir) => path.join(dir, "stop.json");
var reportFile = (dir) => path.join(dir, "report.md");
var message = (error) => error instanceof Error ? error.message : String(error);
var errorCode = (e) => e?.code;
var lastLine = (s) => s.trimEnd().split(/\r?\n/).at(-1)?.trim() || null;
var currentProject = () => projectStateRoot(projectRoot(process.cwd()) ?? process.cwd());
var samePath = (a, b) => process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
function readText(file) {
  try {
    return fs.readFileSync(file, "utf8");
  } catch (e) {
    if (errorCode(e) === "ENOENT") return null;
    throw e;
  }
}
function readJson(file) {
  const text = readText(file);
  return text === null ? null : JSON.parse(text);
}
function writeJson(file, data) {
  writeFileAtomic(file, JSON.stringify(data, null, 2) + "\n", void 0);
}
var runLock = (dir) => path.join(dir, "run.lock");
var cwdOf = (run) => run.worktree ?? run.project;
function selfStart() {
  const started = processStart(process.pid);
  if (!started) throw new Error("cannot read this process's start time");
  return started;
}
function owned(pid, started) {
  if (!pid || !alive(pid)) return false;
  const now = processStart(pid);
  if (now === null) {
    if (!alive(pid)) return false;
    throw new Error(`cannot read start time of PID ${pid}`);
  }
  return now === started;
}
var supervised = (run) => run.supervisor_pid !== null ? owned(run.supervisor_pid, run.supervisor_started) : owned(run.launcher_pid, run.launcher_started);
function killRecordedChild(run) {
  const pid = run.child_pid;
  if (!pid || !Number.isInteger(pid) || pid < 1 || pid > 2147483647 || !alive(pid)) return null;
  const started = run.child_started ? processStart(pid) : null;
  if (started && started === run.child_started) {
    killProcessTree(pid);
    return null;
  }
  if (!alive(pid)) return null;
  const reason = started ? "did not match this run" : "could not be verified";
  return `child PID ${pid} is still alive. Its creation time ${reason}.`;
}
function gitResult(cwd, ...args) {
  return spawnSync("git", args, { cwd, encoding: "utf8", windowsHide: true });
}
function requireGit(result, args) {
  if (result.status === 0) return result.stdout.trimEnd();
  throw result.error ?? new Error(`git ${args.join(" ")}: ${lastLine(result.stderr || result.stdout) ?? result.status}`);
}
function git(cwd, ...args) {
  return requireGit(gitResult(cwd, ...args), args);
}
function branchExists(project, ref) {
  return gitResult(project, "show-ref", "--verify", "--quiet", ref).status === 0;
}
function requireStart(project, from) {
  if (from !== void 0) {
    if (!from || !branchExists(project, `refs/heads/${from}`)) throw new UsageError(`--from: no local branch "${from}"`);
    return;
  }
  const startRef = defaultRef(project);
  if (!startRef) throw new UsageError("cannot resolve the default branch (origin/HEAD, main or master)");
  git(project, "rev-parse", "--verify", `${startRef}^{commit}`);
}
function requireHarness(root, harness) {
  if (!isHarnessName(harness)) throw new UsageError(`unknown harness "${harness}"`);
  const config = effective(SKILL);
  const allowed = Array.isArray(config[HARNESSES]) ? config[HARNESSES] : [];
  if (!allowed.includes(harness)) {
    throw new UsageError(`harness "${harness}" is not enabled
${configCommand(root, [...allowed, harness])}`);
  }
  return { harness, spec: HARNESS_TABLE[harness], config };
}
function resolveAccount(name) {
  const cands = candidates();
  const known = cands.map((c) => c.name).join(", ") || "none";
  if (!name?.trim()) throw new UsageError(`--account is required for harness "claude-code"; known: ${known}`);
  const hits = cands.filter((c) => c.name === name);
  if (hits.length === 1) {
    const hit = hits[0];
    return { name: hit.name, cfg: hit.isDefault ? null : hit.dir, acct: hit.acct ?? null };
  }
  if (hits.length > 1) throw new UsageError(`account "${name}" names ${hits.length} dirs: ${hits.map((c) => c.dir).join(", ")}`);
  throw new UsageError(`unknown account "${name}"; known: ${known}`);
}
var RUN_NAME = /^[^\s/\\:*?"<>|\x00-\x1f]+$/u;
var ATTEMPT_RE = /^(.*-[1-9]\d*)(?:\.([2-9]|[1-9]\d+))?$/;
function claim(project, task) {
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
function claimAttempt(chainId, startNum) {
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
async function workerNote2(root, cwd, harness, brief = "") {
  const base = workerNote({ route: "paste", cwd, root, platform: harness });
  const { task, nodes } = parseBrief(brief);
  ensureTmpExclude(cwd);
  if (task) seedStateNote(cwd, task);
  const intake = nodes.length ? await intakeBlock({ root, cwd, nodes, task, maxChars: INTAKE_BODY_MAX }) : "";
  return intake ? `${base}

${sticky("intake", WORKER, intake)}` : base;
}
function spawnWorker(dir, run) {
  const spec = HARNESS_TABLE[run.harness];
  const hRun = { ...run, cwd: cwdOf(run) };
  const args = run.resume_session ? spec.resumeArgs(dir, hRun, run.resume_session) : spec.startArgs(dir, hRun);
  const env = spec.env(hRun);
  const fds = [];
  try {
    fds.push(fs.openSync(path.join(dir, "brief.md"), "r"));
    fds.push(fs.openSync(path.join(dir, "events.jsonl"), "w"));
    fds.push(fs.openSync(path.join(dir, "stderr.log"), "w"));
    const child = spawn(run.executable[0], args, {
      cwd: cwdOf(run),
      env,
      stdio: fds,
      windowsHide: true,
      detached: process.platform !== "win32"
    });
    const done = new Promise((resolve) => {
      let error = null;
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
function commit2(run) {
  if (!run.worktree) return { commit: null, commits: {}, commit_error: null };
  const errors = [];
  let all = {};
  try {
    const done = commit(run.worktree, `wip(${run.task}): headless hand-back`);
    all = done.commits;
    for (const [p, e] of Object.entries(done.errors)) errors.push(p === "." ? lastLine(e) ?? e : `${p}: ${lastLine(e) ?? e}`);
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
async function finalize(dir, run, termination, lost = false) {
  const lock = runLock(dir);
  if (!acquire(lock, RUN_LOCK_WAIT_MS, alive)) throw new Error(`lock busy: ${lock}`);
  try {
    const existing = readJson(completion(dir));
    if (existing) return existing;
    const stop2 = readJson(stopFile(dir));
    const childError = stop2?.child_error ?? (lost ? killRecordedChild(run) : null);
    const observed = await HARNESS_TABLE[run.harness].readOutcome(dir, { ...run, cwd: cwdOf(run) });
    if (observed.reportText !== null) fs.writeFileSync(reportFile(dir), observed.reportText);
    mirrorStateNote(cwdOf(run), run.project, run.task);
    const status = stop2 ? "cancelled" : termination.exit === 0 && observed.completed ? "completed" : "failed";
    const outcomeError = stop2 ? stop2.reason : status === "completed" ? null : lost ? "supervisor lost" : observed.error ?? termination.error ?? (termination.exit === 0 ? observed.missingCompletionError : `${run.harness} exit ${termination.exit}`);
    const error = [outcomeError, childError].filter(Boolean).join("\n") || null;
    const result = {
      id: run.id,
      status,
      exit: termination.exit,
      session: observed.session,
      ...commit2(run),
      error,
      report: reportFile(dir),
      escalations: observed.escalations,
      denials: observed.denials,
      consult: status === "completed" ? question(readText(reportFile(dir)) ?? "") : null,
      notice: null,
      started: run.started,
      ended: (/* @__PURE__ */ new Date()).toISOString()
    };
    const recordId = run.attempt_of ?? run.id;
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
async function supervise(dir) {
  const run = readJson(manifest(dir));
  if (!run) throw new Error(`missing run.json: ${dir}`);
  let termination = { exit: null, error: null };
  let started;
  try {
    const self = selfStart();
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
      RUN_LOCK_WAIT_MS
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
async function waitForSupervisor(dir, child) {
  let failure = null;
  child.on("error", (err) => {
    failure = err.message;
  });
  const deadline = Date.now() + START_MS;
  for (; ; ) {
    if (readJson(manifest(dir))?.supervisor_pid || fs.existsSync(completion(dir))) return;
    if (failure || child.exitCode !== null || child.signalCode !== null) throw new Error(failure ?? "detached supervisor did not start");
    if (Date.now() >= deadline) throw new Error("detached supervisor did not acknowledge startup");
    await delay(START_POLL_MS);
  }
}
async function start(root, entry, args) {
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
      project: { type: "string" }
    }
  });
  const { harness, model, effort, isolation } = values;
  const briefFile = positionals[0];
  if (positionals.length !== 1 || !briefFile || !harness || !model?.trim() || !effort || !/^[a-z]+$/.test(effort)) throw new UsageError(USAGE);
  if (isolation !== void 0 && isolation !== "worktree" && isolation !== "none") throw new UsageError("isolation must be worktree or none");
  const { harness: validHarness, spec } = requireHarness(root, harness);
  if (values.network && !spec.supportsNetwork) throw new UsageError(`harness "${validHarness}" does not support --network`);
  if (!spec.requiresAccount && values.account !== void 0) throw new UsageError(`--account is not valid for harness "${validHarness}"`);
  const account = spec.requiresAccount ? resolveAccount(values.account) : null;
  const executable = spec.resolveExecutable();
  const project = values.project === void 0 ? currentProject() : fs.realpathSync.native(values.project);
  if (!fs.statSync(project).isDirectory()) throw new UsageError(`project is not a directory: ${project}`);
  const brief = fs.readFileSync(briefFile, "utf8");
  const { task, role } = parseBrief(brief);
  if (!task || !RUN_NAME.test(task)) throw new UsageError("brief must have a one-token Task: usable as a run name");
  const useWorktree = (isolation ?? (role === "implementer" ? "worktree" : "none")) === "worktree";
  if (values.from !== void 0 && !useWorktree) throw new UsageError("--from needs --isolation worktree");
  if (useWorktree) requireStart(project, values.from);
  if (useWorktree) git(project, "check-ref-format", `refs/heads/${task}-1`);
  const launcherStarted = selfStart();
  const { id, dir } = claim(project, task);
  const run = {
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
    started: (/* @__PURE__ */ new Date()).toISOString(),
    dispatch_session: ownSession(),
    executable,
    ...account ? { account } : {}
  };
  let dispatched = false;
  try {
    if (useWorktree) {
      run.worktree = create(project, id, values.from);
      run.branch = id;
      const { ".": base, ...members } = heads(run.worktree);
      run.base = base;
      run.member_bases = members;
    }
    const text = [...spec.injectsWorkerNote ? [await workerNote2(root, cwdOf(run), validHarness, brief)] : [], ...spec.injectsWorktreeNote && useWorktree ? [WORKTREE_NOTE] : [], brief].filter(Boolean).join("\n\n");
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
      worktree: run.worktree ?? void 0,
      ...account ? { acct: account.acct } : {}
    });
    dispatched = true;
    if (notice) console.error(notice);
    writeJson(manifest(dir), run);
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
function parseRunId(raw) {
  if (!RUN_NAME.test(raw)) throw new UsageError(`unknown run: ${raw}`);
  const match = ATTEMPT_RE.exec(raw);
  if (!match) throw new UsageError(`unknown run: ${raw}`);
  return { chainId: match[1], attempt: match[2] ? Number(match[2]) : null };
}
function listChain(chainId) {
  const rootDir = runs();
  if (!fs.existsSync(rootDir)) return [];
  const prefix = `${chainId}.`;
  const out = [];
  for (const entry of fs.readdirSync(rootDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    let num = null;
    if (entry.name === chainId) num = 1;
    else if (entry.name.startsWith(prefix)) {
      const suffix = entry.name.slice(prefix.length);
      if (/^([2-9]|[1-9]\d+)$/.test(suffix)) num = Number(suffix);
    }
    if (num === null) continue;
    const dir = path.join(rootDir, entry.name);
    const run = readJson(manifest(dir));
    if (run) out.push({ id: entry.name, dir, run, num });
  }
  return out.sort((a, b) => a.num - b.num);
}
function findRun(raw) {
  const { chainId, attempt } = parseRunId(raw);
  if (attempt !== null) {
    const dir = path.join(runs(), raw);
    const run = readJson(manifest(dir));
    if (!run) throw new UsageError(`unknown run: ${raw}`);
    return { dir, run };
  }
  const latest = listChain(chainId).at(-1);
  if (!latest) throw new UsageError(`unknown run: ${raw}`);
  return { dir: latest.dir, run: latest.run };
}
async function resume(mode, root, entry, args) {
  if (args.length !== 2) throw new UsageError(USAGE);
  const [rawId, textArg] = args;
  const { chainId, attempt } = parseRunId(rawId);
  const firstDir = path.join(runs(), chainId);
  const firstRun = readJson(manifest(firstDir));
  if (!firstRun) throw new UsageError(`unknown run: ${rawId}`);
  if (attempt !== null && !readJson(manifest(path.join(runs(), rawId)))) throw new UsageError(`unknown run: ${rawId}`);
  const rawText = textArg === "-" ? fs.readFileSync(0, "utf8") : textArg;
  if (!rawText.trim()) throw new UsageError("message text must not be empty");
  const { spec } = requireHarness(root, firstRun.harness);
  const lock = path.join(firstDir, "chain.lock");
  if (!acquire(lock, 0, alive)) throw new UsageError(`resume already in progress for ${chainId}`);
  try {
    const chain = listChain(chainId);
    const latest = chain.at(-1);
    if (!latest) throw new UsageError(`unknown run: ${rawId}`);
    const latestResult = readJson(completion(latest.dir));
    if (!latestResult) {
      throw new UsageError(supervised(latest.run) ? `run ${latest.id} is still running` : `run ${latest.id} has not finalized; run wait first`);
    }
    let session = null;
    for (let i = chain.length - 1; i >= 0; i--) {
      const s = readJson(completion(chain[i].dir))?.session;
      if (s) {
        session = s;
        break;
      }
    }
    if (!session) throw new UsageError(`run ${latest.id} has no session id`);
    let base = null, memberBases = {};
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
    const prompt = mode === "answer" ? rawText.startsWith("CONSULT-ANSWER:") ? rawText : `CONSULT-ANSWER: ${rawText}` : rawText;
    const launcherStarted = selfStart();
    const { id, dir } = claimAttempt(chainId, latest.num + 1);
    const run = {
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
      started: (/* @__PURE__ */ new Date()).toISOString(),
      dispatch_session: ownSession() ?? firstRun.dispatch_session ?? null,
      executable,
      resume_session: session,
      ...firstRun.account ? { account: firstRun.account } : {}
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
var question = (report) => report.match(/^CONSULT:[\s\S]*/m)?.[0].trim() ?? null;
function printResult(result) {
  const esc = result.escalations === null ? "unknown" : result.escalations.length ? String(result.escalations.length) : "none";
  const denialsPart = result.denials?.length ? ` denials=${result.denials.length}` : "";
  console.log(`${result.id} ${result.status} commit=${result.commit?.slice(0, 7) ?? "none"} escalations=${esc}${denialsPart}`);
  if (result.error) console.log(`error: ${result.error}`);
  if (result.notice) console.log(`notice: ${result.notice}`);
  if (result.commit_error) console.log(`commit_error: ${result.commit_error}`);
  for (const cmd of result.escalations ?? []) console.log(`escalation: ${cmd}`);
  for (const line of result.denials ?? []) console.log(`denial: ${line}`);
  const status = (readText(result.report) ?? "").split(/\r?\n/).reverse().find((line) => line.startsWith("Status:"));
  if (status) console.log(status);
  if (result.consult) console.log(result.consult);
  return result.status === "completed" ? 0 : 1;
}
async function wait(args) {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { timeout: { type: "string" } } });
  if (positionals.length !== 1) throw new UsageError(USAGE);
  const timeout = values.timeout === void 0 ? Infinity : Number(values.timeout);
  if (values.timeout !== void 0 && (!values.timeout.trim() || !Number.isFinite(timeout) || timeout < 0)) throw new UsageError("timeout must be seconds");
  const { dir } = findRun(positionals[0]);
  const deadline = Date.now() + timeout * 1e3;
  for (; ; ) {
    const result = readJson(completion(dir));
    if (result) return printResult(result);
    const run = readJson(manifest(dir));
    if (!supervised(run)) return printResult(await finalize(dir, run, { exit: null, error: null }, true));
    if (Date.now() >= deadline) return 3;
    await delay(Math.min(POLL_MS, deadline - Date.now()));
  }
}
async function stop(args) {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { reason: { type: "string" } } });
  if (positionals.length !== 1) throw new UsageError(USAGE);
  const { dir } = findRun(positionals[0]);
  const result = locked(
    runLock(dir),
    () => {
      const existing = readJson(completion(dir));
      if (existing) return existing;
      const run = readJson(manifest(dir));
      const file = stopFile(dir);
      const previous = readJson(file);
      const stop2 = previous ?? { reason: values.reason ?? null };
      if (!previous) writeJson(file, stop2);
      const childError = killRecordedChild(run);
      if (childError && childError !== stop2.child_error) writeJson(file, { ...stop2, child_error: childError });
      return null;
    },
    RUN_LOCK_WAIT_MS
  );
  if (result) {
    printResult(result);
    return 0;
  }
  const deadline = Date.now() + STOP_MS;
  for (; ; ) {
    const ended = readJson(completion(dir));
    if (ended) {
      printResult(ended);
      return 0;
    }
    if (Date.now() >= deadline) {
      printResult(await finalize(dir, readJson(manifest(dir)), { exit: null, error: null }));
      return 0;
    }
    await delay(Math.min(POLL_MS, deadline - Date.now()));
  }
}
function list(args) {
  const { values } = parseArgs({ args, options: { all: { type: "boolean" } } });
  if (!fs.existsSync(runs())) return 0;
  const project = currentProject();
  for (const entry of fs.readdirSync(runs(), { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name, void 0, { numeric: true }))) {
    if (!entry.isDirectory()) continue;
    const dir = path.join(runs(), entry.name);
    const run = readJson(manifest(dir));
    if (!run || !values.all && !samePath(projectStateRoot(projectRoot(run.project) ?? run.project), project)) continue;
    const result = readJson(completion(dir));
    const status = result?.status ?? (supervised(run) ? "running" : "lost");
    const age = Math.max(0, Math.floor((Date.now() - Date.parse(run.started)) / 1e3));
    console.log(`${run.id} ${status} ${run.model} ${age}s`);
  }
  return 0;
}
function harnesses(root, args) {
  if (args.length) throw new UsageError(USAGE);
  for (const row of harnessStatus()) {
    const found = row.exe ?? `missing: ${row.missing}`;
    console.log(`${row.name} ${row.on ? "on" : "off"} ${found}`);
  }
  console.log(`change: ${configCommand(root, Object.keys(HARNESS_TABLE))}`);
  return 0;
}
async function main(argv) {
  const [command, ...args] = argv;
  try {
    switch (command) {
      case "start":
        process.exitCode = await start(PLUGIN_ROOT, process.argv[1], args);
        break;
      case "answer":
        process.exitCode = await resume("answer", PLUGIN_ROOT, process.argv[1], args);
        break;
      case "continue":
        process.exitCode = await resume("continue", PLUGIN_ROOT, process.argv[1], args);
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
        await supervise(args[0]);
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

// plugins/agent-pm-kit/skills/delegation-orchestrator/scripts/worker_run.mjs
await main(process.argv.slice(2));
//# sourceMappingURL=worker_run.mjs.map
