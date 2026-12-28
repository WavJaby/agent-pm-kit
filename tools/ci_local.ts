// Runs this repo's whole CI locally in one foreground command and prints only verdict lines.
//
// Steps run in parallel (-j, default cpu count); per-step wall times -> <run dir>/times.txt, total in the verdict line.
// One whole run at a time per OS user, below normal priority (run_limits.ts); it waits for its turn before the first step, outside every step timeout.
// Steps come from `.github/workflows/ci.yml`. Each runs from the repo root through bash (Git Bash on Windows), with the workflow and job env. The local Node and OS stand in for each matrix. Validate uses the installed Claude CLI and is skipped if it is missing.
// The Node jobs share one dependency install that runs before their commands, including under --only. If npm is absent, use bunx npm@11 when available.
// Every run first runs this file's own tests (the `ci_local` cases of test_repo_tools.mjs: parser + runner, temp dirs only), stopping on failure: a broken parser or runner never reports a green local CI.
// A step past STEP_TIMEOUT_S is killed with its process tree: its FAIL line ends `(timeout after N s)`.
// Each step's combined output goes to `.tmp/<task>/ci/<run>/<nn>.log` (<run> = `<yyyymmdd-hhmmss>-<random>`, fresh per run; numbers = position among all steps, stable under --only). Earlier run dirs are deleted first, best-effort: one an orphaned process still holds open stays and gets a `kept: <dir> (in use)` line.
// stdout: one `FAIL <nn> <cmd head> -> <log>` per failing step, then notes, then `ci: <pass>/<total> pass`; exit 1 on any failure.
// The YAML subset ci.yml uses is parsed by hand (no packages): a `run:` that is a block scalar, empty, unclosed-quoted or holds `${{ }}` is an error (exit 2), never a silent skip.
// Reads: .github/workflows/ci.yml. Writes: <repo>/.tmp/<task>/ci/<run>/*.log + times.txt; adds /.tmp/ to the git exclude when missing.
// Default: mutating
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { killProcessTree } from "../plugins/agent-pm-kit/lib/run-tool-core.ts";
import { findExecutable } from "../plugins/agent-pm-kit/lib/which.ts";
import { loadedMs } from "../plugins/agent-pm-kit/tests/harness.mjs";
import { isMain, runGit, usageError } from "./repo_cli.ts";
import { limitLoad, takeTurn } from "./run_limits.ts";
import { suites } from "./test_plugin.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
export const WORKFLOW = path.join(ROOT, ".github", "workflows", "ci.yml");
const NODE_JOBS = ["typecheck", "node-test", "built-tree"];
const JOBS = ["test-linux", "version", ...NODE_JOBS];
const OPTIONAL_JOB = "validate";
// bun-test builds .build/plugin too, so running it in parallel with built-tree would race on that directory.
const SKIPPED_JOBS: Record<string, string> = { "bun-test": "left to GitHub ci (run locally: node tools/test_plugin.mjs --built --runtime bun)", "test-macos": "left to GitHub ci (needs macOS; the same suites as node-test and bun-test)" };
const STEP_ALONE_S = 519; // slowest step (2026-12-25, Windows 11, 20 cpus): node tools/test_plugin.mjs, the slower of two runs alone, 484.9 and 519.4 s with 8 of 20 cpus busy
const STEP_TIMEOUT_S = loadedMs(STEP_ALONE_S) / 1000; // ends a hang; no performance gate
const SETUP_PREFIX = "npm install -g"; // validate's installer step: skipped, claude is already on PATH
export const NODE_SETUP = "npm ci --ignore-scripts";
export const SOURCE_SUITE = "node tools/test_plugin.mjs",
  BUILT_SUITE = "npm run build:test"; // the two whole-suite steps

export class CiError extends Error {}

type Env = Record<string, string>;
type Job = { env: Env; steps: Record<string, string>[] };
/** nn = position among all steps, from 1. */
export type Step = { nn: number; job: string; cmd: string; env: Env };

/** Cuts ` #...` outside quotes; a whole-line comment -> "". */
function stripComment(line: string): string {
  if (line.trimStart().startsWith("#")) return "";
  let quote: string | null = null;
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (quote) {
      if (c === quote) quote = null;
    } else if (c === "'" || c === '"') quote = c;
    else if (c === "#" && i > 0 && " \t".includes(line[i - 1]!)) return line.slice(0, i).trimEnd();
  }
  return line.trimEnd();
}

function scalar(raw: string, where: string): string {
  let v = raw.trim();
  if (v[0] === "'" || v[0] === '"') {
    if (v.length < 2 || v.at(-1) !== v[0]) throw new CiError(`${where}: unclosed quote in '${v}'`);
    v = v.slice(1, -1);
  }
  if (v.includes("${{")) throw new CiError(`${where}: expression \`\${{ }}\` cannot run locally: '${v}'`);
  return v;
}

function kv(content: string, where: string): [key: string, value: string] {
  const m = /^([A-Za-z_][\w-]*):(?:\s+(.*))?$/.exec(content);
  if (!m) throw new CiError(`${where}: not \`key: value\`: '${content}'`);
  return [m[1]!, m[2] ?? ""];
}

/** Workflow env and jobs, job order kept. */
export function parse(text: string): { env: Env; jobs: Map<string, Job> } {
  const env: Env = {};
  const jobs = new Map<string, Job>();
  let top = "",
    sub = "";
  let job: Job | null = null;
  let stepIndent: number | null = null;
  text.split(/\r\n|\r|\n/).forEach((raw, i) => {
    const line = stripComment(raw.replaceAll("\t", "    "));
    const c = line.trim();
    if (!c) return;
    const indent = line.length - line.trimStart().length;
    const where = `ci.yml:${i + 1}`;
    if (indent === 0) {
      [top] = kv(c, where);
      job = null;
      sub = "";
    } else if (top === "env") {
      const [k, v] = kv(c, where);
      env[k] = scalar(v, where);
    } else if (top === "jobs") {
      if (indent === 2) {
        job = { env: {}, steps: [] };
        jobs.set(kv(c, where)[0], job);
        sub = "";
      } else if (!job) {
        throw new CiError(`${where}: outside a job: '${c}'`);
      } else if (indent === 4) {
        [sub] = kv(c, where);
        stepIndent = null;
      } else if (sub === "env") {
        const [k, v] = kv(c, where);
        job.env[k] = scalar(v, where);
      } else if (sub === "steps") {
        stepIndent ??= indent;
        if (indent === stepIndent) {
          if (!c.startsWith("- ")) throw new CiError(`${where}: step list item expected: '${c}'`);
          const [k, v] = kv(c.slice(2).trim(), where);
          job.steps.push({ [k]: v });
        } else if (indent === stepIndent + 2) {
          const [k, v] = kv(c, where);
          job.steps.at(-1)![k] = v;
        } // deeper = `with:` children, not run commands
      }
    }
  });
  for (const step of [...jobs.values()].flatMap((j) => j.steps)) {
    if (step.run === undefined) continue;
    const v = step.run.trim();
    if (!v || "|>".includes(v[0]!)) throw new CiError(`run is a block scalar or empty ('${v}'): not supported, put the command on one line`);
    step.run = scalar(v, "run");
  }
  return { env, jobs };
}

/** What a local run executes, and notes on what it skips; CiError when the workflow and the job lists above disagree. */
export function plan(text: string, haveClaude: boolean): { steps: Step[]; notes: string[] } {
  const { env, jobs } = parse(text);
  const steps: Step[] = [],
    notes: string[] = [];
  let nodeSetup = false;
  for (const name of JOBS) if (!jobs.has(name)) throw new CiError(`job \`${name}\` not found in ci.yml`);
  for (const [name, job] of jobs) {
    if (name === OPTIONAL_JOB && !haveClaude) {
      notes.push("skipped: validate (no claude)");
      continue;
    }
    if (name in SKIPPED_JOBS) {
      notes.push(`skipped: ${name} (${SKIPPED_JOBS[name]})`);
      continue;
    }
    if (!JOBS.includes(name) && name !== OPTIONAL_JOB) throw new CiError(`job \`${name}\` is neither run nor deliberately skipped by ci_local.ts`);
    for (const { run: cmd } of job.steps) {
      if (cmd === undefined || (name === OPTIONAL_JOB && cmd.startsWith(SETUP_PREFIX))) continue;
      if (cmd === NODE_SETUP) {
        if (nodeSetup) continue;
        nodeSetup = true;
      }
      steps.push({ nn: steps.length + 1, job: name, cmd, env: { ...env, ...job.env } });
    }
  }
  return { steps, notes };
}

/** The steps --only names; all without it. */
const chosenBy = (steps: Step[], only: string | undefined): Step[] => steps.filter((st) => !only || st.cmd.includes(only));

/** Whether this run waits for its turn (run_limits.ts): the whole CI, and an --only that names a whole suite, whose wait would otherwise run against its step's timeout. */
export const needsTurn = (steps: Step[], only?: string): boolean => !only || chosenBy(steps, only).some((st) => st.cmd.startsWith(SOURCE_SUITE) || st.cmd === BUILT_SUITE);

/** The plan with the test files both suites run left to the built one, when both are chosen; one note names them. GitHub runs ci.yml as written, every file on both trees.
 *  Built, not source: the bundle is made from the source, so a defect in shipped code shows in both, one of bundling (missing file, path, chunk) only there. Files of one tree stay on it. */
export function oneTree(steps: Step[], only?: string): { steps: Step[]; notes: string[] } {
  const both = [SOURCE_SUITE, BUILT_SUITE].every((cmd) => chosenBy(steps, only).some((st) => st.cmd === cmd));
  if (!both) return { steps, notes: [] };
  const names = suites().shared.map((f) => f.replace(/^.*\/tests\//, "").replace(/test_|\.mjs$/g, ""));
  return {
    steps: steps.map((st) => (st.cmd === SOURCE_SUITE ? { ...st, cmd: `${SOURCE_SUITE} --source-only` } : st)),
    notes: [`left to GitHub ci (--both-trees runs them here): the source-tree run of ${names.length} test files, run here on the built tree only: ${names.join(", ")}`],
  };
}

function which(name: string): string | null {
  const { exe, shim } = findExecutable(name);
  return exe ?? shim;
}

export function bashExe(): string | null {
  const git = process.platform === "win32" ? which("git") : null; // Windows: PATH `bash` may be WSL's System32\bash.exe
  const beside = git && path.join(path.dirname(path.dirname(git)), "bin", "bash.exe");
  return beside && fs.existsSync(beside) ? beside : which("bash");
}

function ensureExclude(root: string): void {
  const r = runGit(root, ["rev-parse", "--git-common-dir"]);
  if (r.status !== 0) return;
  const file = path.join(path.resolve(root, r.stdout.trim()), "info", "exclude");
  const old = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
  if (old.split(/\s+/).includes("/.tmp/")) return;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, `${old && !old.endsWith("\n") ? "\n" : ""}/.tmp/\n`);
}

/** Deletes earlier run dirs under base, best-effort -> one note per dir still held open.
 *  An orphan of an earlier run (a step's backgrounded grandchild, or a run ended by Ctrl-C) may hold one; Windows then refuses the delete. Never fatal: this run writes a fresh dir. */
function pruneRuns(base: string, root: string): string[] {
  return fs
    .readdirSync(base)
    .sort()
    .flatMap((name) => {
      const p = path.join(base, name);
      try {
        fs.rmSync(p, { recursive: true });
        return [];
      } catch {
        return [`kept: ${path.relative(root, p)} (in use)`];
      }
    });
}

/** POSIX process groups of pid's live descendants. A step's own test runner starts its children in new groups, which killing the step's group misses. */
function descendantGroups(pid: number): number[] {
  const rows = (spawnSync("ps", ["-A", "-o", "pid=", "-o", "ppid=", "-o", "pgid="], { encoding: "utf8" }).stdout ?? "")
    .split("\n")
    .map((l) => l.trim().split(/\s+/).map(Number))
    .filter((r) => r.length === 3) as [number, number, number][];
  const family = new Set([pid]);
  for (let size = 0; size !== family.size; ) {
    size = family.size;
    for (const [child, parent] of rows) if (family.has(parent)) family.add(child);
  }
  return [...new Set(rows.filter(([child]) => child !== pid && family.has(child)).map(([, , group]) => group))].filter((g) => g !== pid);
}

function killStep(pid: number): void {
  const groups = process.platform === "win32" ? [] : descendantGroups(pid); // listed before the first kill: a dead parent's children are re-parented
  for (const group of [pid, ...groups]) killProcessTree(group);
}

/** Exit code, signal name, or "timeout". */
type Rc = number | string;

function runStep(bash: string, cmd: string, env: Env, root: string, log: string, timeoutS: number): Promise<{ rc: Rc; seconds: number }> {
  const start = performance.now();
  return new Promise((resolve, reject) => {
    const out = fs.openSync(log, "w");
    // POSIX: own process group, what killProcessTree signals
    const child = spawn(bash, ["-c", cmd], { cwd: root, env: { ...process.env, ...env }, stdio: ["ignore", out, out], detached: process.platform !== "win32", windowsHide: true });
    fs.closeSync(out);
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      killStep(child.pid!);
      child.kill("SIGKILL"); // taskkill may fail; the direct child still ends
    }, timeoutS * 1000);
    child.on("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on("exit", (code, signal) => {
      clearTimeout(timer);
      if (timedOut) fs.appendFileSync(log, `\nci: timeout after ${timeoutS} s, killed: ${cmd}\n`);
      resolve({ rc: timedOut ? "timeout" : (code ?? signal!), seconds: (performance.now() - start) / 1000 });
    });
  });
}

/** Results in input order, at most `limit` running. */
async function pool<T, R>(items: T[], limit: number, run: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = [];
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const i = next++;
      results[i] = await run(items[i]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

const two = (n: number): string => String(n).padStart(2, "0");

function fmtDur(seconds: number): string {
  const total = Math.round(seconds),
    m = Math.floor(total / 60);
  return m ? `${m}m${two(total % 60)}s` : `${total}s`;
}

function stamp(d = new Date()): string {
  return `${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}`;
}

export type RunOptions = { only?: string | undefined; jobs?: number; timeoutS?: number };

/** Runs the plan -> exit code and the verdict lines. */
export async function runSteps(steps: Step[], notes: string[], root: string, task: string, { only, jobs = 1, timeoutS = STEP_TIMEOUT_S }: RunOptions = {}): Promise<{ code: number; lines: string[] }> {
  const bash = bashExe();
  if (!bash) return { code: 2, lines: ["ci: no bash found (Git Bash on Windows)"] };
  const base = path.join(root, ".tmp", task, "ci");
  fs.mkdirSync(base, { recursive: true });
  const allNotes = [...notes, ...pruneRuns(base, root)];
  const logDir = fs.mkdtempSync(path.join(base, `${stamp()}-`)); // unique even beside a kept dir of the same second
  const logOf = (st: Step): string => path.join(logDir, `${two(st.nn)}.log`);
  const npm = !which("npm") && which("bunx") ? "bunx npm@11 " : "npm ";
  const isNode = (st: Step): boolean => NODE_JOBS.includes(st.job);
  const run = async (st: Step) => ({ st, ...(await runStep(bash, st.cmd.replace(/^npm /, npm), st.env, root, logOf(st), timeoutS)) });

  let chosen = chosenBy(steps, only);
  const setup = steps.find((st) => st.cmd === NODE_SETUP);
  const install = setup && (chosen.includes(setup) || chosen.some(isNode)) ? setup : undefined;
  const start = performance.now();
  const results: Awaited<ReturnType<typeof run>>[] = [];
  if (install) {
    chosen = chosen.filter((st) => st !== install);
    const done = await run(install);
    results.push(done);
    if (done.rc !== 0 && chosen.some(isNode)) {
      allNotes.push("skipped: Node jobs (npm ci failed)");
      chosen = chosen.filter((st) => !isNode(st));
    }
  }
  results.push(...(await pool(chosen, Math.max(1, jobs), run)));
  const wall = (performance.now() - start) / 1000;
  fs.writeFileSync(path.join(logDir, "times.txt"), results.map(({ st, rc, seconds }) => `${two(st.nn)} ${seconds.toFixed(1).padStart(7)}s rc=${rc} ${st.cmd.slice(0, 100)}\n`).join(""));
  const failed = results.filter((r) => r.rc !== 0);
  const lines = failed.map(({ st, rc }) => `FAIL ${two(st.nn)} ${st.cmd.slice(0, 70)} -> ${path.relative(root, logOf(st))}${rc === "timeout" ? ` (timeout after ${timeoutS} s)` : ""}`);
  lines.push(...allNotes, `ci: ${results.length - failed.length}/${results.length} pass in ${fmtDur(wall)}`);
  return { code: failed.length ? 1 : 0, lines };
}

/** This file's own tests -> their output when they failed, else null. The pass count is read too: a name pattern that matches nothing also exits 0. */
function ownTests(): string | null {
  const r = spawnSync(process.execPath, ["--test", "--test-reporter=tap", "--test-name-pattern=^ci_local", path.join(ROOT, "tools", "test_repo_tools.mjs")], { cwd: ROOT, encoding: "utf8", maxBuffer: 1 << 28, windowsHide: true });
  const passed = Number(/^# pass (\d+)$/m.exec(r.stdout ?? "")?.[1] ?? 0);
  return r.status === 0 && passed > 0 ? null : `${r.stdout ?? ""}${r.stderr ?? ""}${r.error?.message ?? ""}`;
}

const USAGE = "usage: ci_local.ts [-h] [--task TASK] [--only SUBSTR] [-j JOBS] [--both-trees] [--list]";
const HELP = `${USAGE}

Run the repo's CI steps (from .github/workflows/ci.yml) locally; verdict lines only.

options:
  --task TASK      scratch name: logs go to .tmp/<task>/ci/<run>/ (default ci)
  --only SUBSTR    run only steps whose command contains SUBSTR
  -j, --jobs JOBS  steps run in parallel (default cpu count: measured 2026-12-25, 20 cpus, whole CI, one run each: -j 4 11m21s with 233 processes at once, -j 20 8m57s with 216; the peak comes from inside the built suite, fewer steps do not lower it); per-step times go to <logdir>/times.txt
  --both-trees     also run the test files shared by the source and the built suite on the source tree; without it they run on the built tree only
  --list           print the steps (\`<nn> <cmd>\`) and exit
`;

async function main(argv: string[]): Promise<number> {
  let values;
  try {
    ({ values } = parseArgs({
      args: argv,
      options: { task: { type: "string", default: "ci" }, only: { type: "string" }, jobs: { type: "string", short: "j", default: String(os.cpus().length || 1) }, "both-trees": { type: "boolean" }, list: { type: "boolean" }, help: { type: "boolean", short: "h" } },
    }));
  } catch (e) {
    return usageError(USAGE, (e as Error).message);
  }
  if (values.help) {
    process.stdout.write(HELP);
    return 0;
  }
  if (!/^\d+$/.test(values.jobs)) return usageError(USAGE, `--jobs: not a number: '${values.jobs}'`);
  limitLoad();
  const broken = ownTests();
  if (broken !== null) {
    console.log(`${broken}\nci: ci_local's own tests failed, nothing was run`);
    return 1;
  }
  console.log("selftest: ok");
  let planned;
  try {
    planned = plan(fs.readFileSync(WORKFLOW, "utf8"), which("claude") !== null);
  } catch (e) {
    if (!(e instanceof CiError)) throw e;
    console.log(`ci: unreadable workflow: ${e.message}`);
    return 2;
  }
  const local = values["both-trees"] ? { steps: planned.steps, notes: [] } : oneTree(planned.steps, values.only);
  const steps = local.steps,
    notes = [...planned.notes, ...local.notes];
  if (values.list) {
    for (const line of [...steps.map((st) => `${two(st.nn)} [${st.job}] ${st.cmd}`), ...notes]) console.log(line);
    return 0;
  }
  ensureExclude(ROOT);
  if (needsTurn(steps, values.only)) takeTurn(ROOT); // before the first step starts its clock
  const { code, lines } = await runSteps(steps, notes, ROOT, values.task, { only: values.only, jobs: Number(values.jobs) });
  for (const line of lines) console.log(line);
  return code;
}

if (isMain(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
