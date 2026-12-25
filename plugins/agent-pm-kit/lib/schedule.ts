// SPDX-License-Identifier: MIT
// Installs, removes and reports the plugin's scheduled jobs (entry: tools/schedule.mjs).
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { POLL_S } from "./keepalive-core.ts";
import { locked, writeFileAtomic } from "./lockfile.ts";
import { NAME, home, stateRoot } from "./paths.ts";
import { PLUGIN_ROOT } from "./plugin-root.ts";
import { findExecutable } from "./which.ts";

export type Os = "windows" | "darwin" | "linux";
export type JobName = "sample" | "keepalive" | "weekly";
type Job = { intervalS: number; limitS: number; args: string[]; tools: string[]; optional?: string[]; runAtLoad?: boolean; cron?: string; desc: string };
type Tools = Record<string, string>;
export type Ctx = { tools: Tools; launch: string; windir?: string };
type Result = { rc: number; out: string; err: string };
/** What install, uninstall and status ask of the machine; tests pass their own. */
export type Host = { run: (cmd: readonly string[], timeoutMs?: number) => Result; which: (name: string) => string | null };

export const WEEK_S = 7 * 86400;
// intervalS: sample = the smallest cadence of quota/sample.ts (claude, 60 s). limitS: sample = the sample job's 3 min run bound; keepalive = one t3 send (60 s timeout in keepalive-core.ts).
export const JOBS: Readonly<Record<JobName, Job>> = {
  sample: { intervalS: 60, limitS: 180, args: ["sample", "--write"], tools: ["node", "claude"], optional: ["codex"], desc: "agent-pm-kit quota sampler: every platform at its own cadence" },
  keepalive: { intervalS: POLL_S, limitS: 60, args: ["keepalive", "tick"], tools: ["node"], desc: "agent-pm-kit cache keep-alive: wakes armed idle T3 sessions" },
  // runAtLoad false: a login does not start a network refresh; cron has no interval: its line is `cron` (minute hour dom month dow)
  weekly: { intervalS: WEEK_S, limitS: 600, args: ["route", "refresh"], tools: ["node"], optional: ["agy"], runAtLoad: false, cron: "17 4 * * 1", desc: "agent-pm-kit routing refresh: offered model list (agy) and benchmark values (when downloaded), weekly" },
};
const JOB_NAMES = Object.keys(JOBS) as JobName[];
const POSIX_BASE_PATH = ["/usr/local/bin", "/usr/bin", "/bin"]; // appended after the tool dirs: sh, env, git
const WIN_START = "2026-01-01T00:00:00"; // any past local time: repetition runs from it, aligned to the minute
// Every job has a hard time limit -> it must not run demoted. Task Scheduler default = 7 (BelowNormal CPU class): on a host at 100 % CPU a starved
// sampler start-up chain of four processes took 200 s vs 15 s at 5 and hit the 3 min limit every run. 5 = Normal class, what a hand run gets.
const WIN_PRIORITY = 5;
const MAC_PROCESS_TYPE = "Standard"; // not Background: launchd's heavy CPU / I/O throttling, the macOS form of the same starvation. systemd / cron: nice 0 by default

const HELP = `usage: schedule.mjs {install,uninstall,status,render} [--job {${JOB_NAMES.join(",")}}] [--prefix PREFIX] [--os {windows,darwin,linux,cron}]

Installs, removes and reports the plugin's scheduled jobs (quota sampler, cache keep-alive, weekly routing refresh).

Jobs: quota sampler every 60 s, cache keep-alive tick every ${POLL_S} s, routing refresh weekly (\`route.mjs refresh\`: offered list from agy, benchmark values when downloaded).

Each job runs \`node <state>/launch.mjs <entry> ...\`: the stable launcher, so a plugin update needs no reinstall.
Windows: Task Scheduler task from XML, action \`conhost.exe --headless node ...\` (no console window flashes), user level, no elevation, Normal priority (not the scheduler's BelowNormal default).
macOS: LaunchAgent plist in ~/Library/LaunchAgents, loaded with launchctl bootstrap gui/<uid>.
Linux: systemd user service + timer in $XDG_CONFIG_HOME/systemd/user; no systemd user manager -> prints the crontab lines and exits 1.
Linux linger: user timers stop at logout unless linger is on; install and status print it, enabling it is the user's decision.
launchd / systemd start jobs with a minimal PATH -> the job sets PATH to the directories of node and claude; install also stores their absolute paths in <state>/tools.json.

Reads: PATH (node, claude), the OS scheduler, loginctl (linger, Linux)
Writes: install / uninstall change the OS scheduler, <state>/tools.json and the job files above; status and render are read-only

options:
  --job JOB        job to act on (repeatable); install needs it (one job per offer), other modes default to all
  --prefix PREFIX  task name / label prefix (default ${NAME})
  --os OS          render only: target OS (default this host)
  -h, --help       this text
`;

class ScheduleError extends Error {}

export const osKind = (): Os => (process.platform === "win32" ? "windows" : process.platform === "darwin" ? "darwin" : "linux");
const isoDuration = (s: number): string => (s % 60 === 0 ? `PT${s / 60}M` : `PT${s}S`);
const jobName = (prefix: string, job: JobName, kind: Os): string => (kind === "darwin" ? `${prefix}.${job}` : `${prefix}-${job}`);
const xml = (s: string): string => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
const shQuote = (s: string): string => (/^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replaceAll("'", `'"'"'`)}'`);
/** One argument of a Windows command line, as the C runtime splits it: backslashes count only before a quote. */
const winQuote = (s: string): string => {
  const t = s.replace(/(\\*)"/g, '$1$1\\"');
  return s === "" || /[ \t]/.test(s) ? `"${t.replace(/\\+$/, "$&$&")}"` : t;
};

function posixPath(ctx: Ctx): string {
  const dirs = ["node", "claude"].flatMap((t) => {
    const f = ctx.tools[t],
      i = f?.lastIndexOf("/") ?? -1;
    return f ? [i === 0 ? "/" : f.slice(0, Math.max(i, 0))] : [];
  });
  return [...new Set([...dirs, ...POSIX_BASE_PATH])].join(":");
}

const argvOf = (ctx: Ctx, job: JobName): string[] => [ctx.tools.node!, ctx.launch, ...JOBS[job].args];

/** {file name: text} of one job for one OS. */
export function render(kind: Os, job: JobName, ctx: Ctx, prefix = NAME): Record<string, string> {
  const j = JOBS[job],
    name = jobName(prefix, job, kind),
    argv = argvOf(ctx, job);
  if (kind === "windows")
    return {
      [`${name}.xml`]: `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.3" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo>
    <Description>${xml(j.desc)}</Description>
  </RegistrationInfo>
  <Principals>
    <Principal id="Author">
      <LogonType>InteractiveToken</LogonType>
      <RunLevel>LeastPrivilege</RunLevel>
    </Principal>
  </Principals>
  <Settings>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <ExecutionTimeLimit>${isoDuration(j.limitS)}</ExecutionTimeLimit>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <StartWhenAvailable>true</StartWhenAvailable>
    <Priority>${WIN_PRIORITY}</Priority>
  </Settings>
  <Triggers>
    <TimeTrigger>
      <StartBoundary>${WIN_START}</StartBoundary>
      <Repetition>
        <Interval>${isoDuration(j.intervalS)}</Interval>
      </Repetition>
    </TimeTrigger>
  </Triggers>
  <Actions Context="Author">
    <Exec>
      <Command>${xml(`${ctx.windir}\\System32\\conhost.exe`)}</Command>
      <Arguments>${xml(["--headless", ...argv].map(winQuote).join(" "))}</Arguments>
    </Exec>
  </Actions>
</Task>
`,
    };
  if (kind === "darwin")
    return {
      [`${name}.plist`]: `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${xml(name)}</string>
  <key>ProgramArguments</key>
  <array>
${argv.map((a) => `    <string>${xml(a)}</string>`).join("\n")}
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>${xml(posixPath(ctx))}</string>
  </dict>
  <key>StartInterval</key>
  <integer>${j.intervalS}</integer>
  <key>RunAtLoad</key>
  <${j.runAtLoad ?? true}/>
  <key>ProcessType</key>
  <string>${MAC_PROCESS_TYPE}</string>
</dict>
</plist>
`,
    };
  // systemd: ExecStart words double-quoted; a `%` would be a specifier -> doubled
  const exec = argv.map((a) => `"${a.replaceAll("\\", "\\\\").replaceAll('"', '\\"').replaceAll("%", "%%")}"`).join(" ");
  return {
    [`${name}.service`]: `[Unit]
Description=${j.desc}

[Service]
Type=oneshot
Environment="PATH=${posixPath(ctx)}"
ExecStart=${exec}
TimeoutStartSec=${j.limitS}
`,
    [`${name}.timer`]: `[Unit]
Description=${j.desc} (timer)

[Timer]
OnActiveSec=${j.intervalS}
OnUnitActiveSec=${j.intervalS}
AccuracySec=1s

[Install]
WantedBy=timers.target
`,
  };
}

/** crontab line for a host without a systemd user manager; cron resolution = 1 min. A job's `cron` field replaces the interval form. */
export function cronLine(job: JobName, ctx: Ctx): string {
  const m = JOBS[job].intervalS / 60,
    sched = JOBS[job].cron ?? (m === 1 ? "* * * * *" : `*/${m} * * * *`);
  return `${sched} PATH=${shQuote(posixPath(ctx))} ${argvOf(ctx, job).map(shQuote).join(" ")}`;
}

/** Text of a system command. Not UTF-8 -> Windows wrote its console code page (schtasks prints localized states). */
function decode(b: Buffer): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(b);
  } catch {}
  const page = /\d+/.exec(spawnSync("chcp", { shell: true, windowsHide: true }).stdout?.toString("latin1") ?? "")?.[0] ?? "";
  const label = ({ 950: "big5", 936: "gbk", 932: "shift_jis", 949: "euc-kr", 866: "ibm866" } as Record<string, string>)[page] ?? `windows-${page}`;
  try {
    return new TextDecoder(label).decode(b);
  } catch {
    return b.toString("latin1");
  }
}

export const HOST: Host = {
  // stdin never inherited: bootstrap reads its payload from it, and an open pipe would make install wait for its end
  run: ([cmd, ...args], timeoutMs) => {
    const r = spawnSync(cmd!, args, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true, timeout: timeoutMs });
    if ((r.error as NodeJS.ErrnoException | undefined)?.code === "ETIMEDOUT") throw r.error; // no answer is not "not installed"
    return { rc: r.status ?? 1, out: decode(r.stdout ?? Buffer.alloc(0)), err: r.error?.message ?? decode(r.stderr ?? Buffer.alloc(0)) };
  },
  which: (name) => {
    const { exe, shim } = findExecutable(name);
    return exe ?? shim;
  },
};

/** Capability probe: a reachable systemd user manager. */
const hasSystemdUser = (host: Host): boolean => host.which("systemctl") !== null && host.run(["systemctl", "--user", "show-environment"]).rc === 0;

/** Report line of Linux install and status: user timers stop at logout unless linger is on. A "no" names the fix; the user runs it or not (never this tool). unknown = no loginctl, no user name or no answer. */
export function lingerLine(host: Host = HOST): string {
  let user = process.env.USER ?? "";
  try {
    user ||= os.userInfo().username;
  } catch {}
  const r = user && host.which("loginctl") !== null ? host.run(["loginctl", "show-user", user, "-p", "Linger"]) : null;
  const state = (r?.rc === 0 && /^Linger=(yes|no)$/.exec(r.out.trim())?.[1]) || "unknown";
  return `linger: ${state}${state === "yes" ? "" : " (user timers stop at logout; `loginctl enable-linger $USER` keeps them running, if you agree)"}`;
}

function resolveTools(jobs: readonly JobName[], host: Host): Tools {
  const need = [...new Set(jobs.flatMap((j) => JOBS[j].tools))].sort(),
    out: Tools = {};
  // optional: a platform the job samples only when installed; stored when found, since the job's PATH is minimal
  for (const t of [...need, ...jobs.flatMap((j) => JOBS[j].optional ?? [])]) {
    const p = host.which(t);
    if (p) out[t] = path.resolve(p);
  }
  const missing = need.filter((t) => !out[t]);
  if (missing.length) throw new ScheduleError(`not on PATH: ${missing.join(", ")} (install them, then run install again)`);
  return out;
}

function writeTools(tools: Tools): void {
  const f = path.join(stateRoot(), "tools.json");
  locked(`${f}.lock`, () => {
    // read-modify-write: setup.mjs `antigravity yes` adds "agy" to the same file
    let cur: unknown;
    try {
      cur = JSON.parse(fs.readFileSync(f, "utf8"));
    } catch {}
    writeFileAtomic(f, JSON.stringify({ ...(cur && typeof cur === "object" && !Array.isArray(cur) ? cur : {}), ...tools }, null, 1));
  });
}

const ctxFor = (tools: Tools): Ctx => ({ tools, launch: path.join(stateRoot(), "launch.mjs"), windir: process.env.SystemRoot || process.env.WINDIR || "C:\\Windows" });
const unitDir = (kind: Os): string => (kind === "darwin" ? path.join(home(), "Library", "LaunchAgents") : path.join(process.env.XDG_CONFIG_HOME || path.join(home(), ".config"), "systemd", "user"));
const guiDomain = (): string => `gui/${process.getuid?.()}`;

/** Hands one rendered job to the OS scheduler. */
function register(kind: Os, name: string, files: Record<string, string>, host: Host): Result {
  if (kind === "windows") {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "schedule-"));
    try {
      const file = path.join(dir, `${name}.xml`);
      fs.writeFileSync(file, `\ufeff${files[`${name}.xml`]!.replaceAll("\n", "\r\n")}`, "utf16le");
      return host.run(["schtasks", "/create", "/tn", name, "/xml", file, "/f"]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
  const dir = unitDir(kind);
  fs.mkdirSync(dir, { recursive: true });
  for (const [file, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, file), text);
  if (kind === "darwin") {
    host.run(["launchctl", "bootout", `${guiDomain()}/${name}`]); // reinstall: unload the old definition first
    return host.run(["launchctl", "bootstrap", guiDomain(), path.join(dir, `${name}.plist`)]);
  }
  host.run(["systemctl", "--user", "daemon-reload"]);
  return host.run(["systemctl", "--user", "enable", "--now", `${name}.timer`]);
}

export function install(kind: Os, jobs: readonly JobName[], prefix: string, host: Host = HOST): number {
  const tools = resolveTools(jobs, host),
    ctx = ctxFor(tools);
  const boot = host.run([tools.node!, path.join(PLUGIN_ROOT, "hooks", "bootstrap.mjs"), "--platform", "claude"]); // one implementation of the launcher copy + root pointer
  if (boot.rc !== 0 || !fs.existsSync(ctx.launch)) throw new ScheduleError(`bootstrap failed: ${boot.err.trim() || "no launch.mjs written"}`);
  writeTools(tools);
  if (kind === "linux" && !hasSystemdUser(host)) {
    console.log(["schedule: no systemd user manager; add these lines with `crontab -e`:", ...jobs.map((j) => cronLine(j, ctx))].join("\n"));
    return 1;
  }
  for (const j of jobs) {
    const name = jobName(prefix, j, kind),
      r = register(kind, name, render(kind, j, ctx, prefix), host);
    if (r.rc !== 0) throw new ScheduleError(`${name}: ${(r.err || r.out).trim()}`);
    console.log(`installed ${name}: every ${JOBS[j].intervalS} s`);
  }
  if (kind === "linux") console.log(lingerLine(host));
  return 0;
}

export function uninstall(kind: Os, jobs: readonly JobName[], prefix: string, host: Host = HOST): number {
  let rc = 0;
  for (const j of jobs) {
    const name = jobName(prefix, j, kind);
    let ok: boolean;
    if (kind === "windows") ok = host.run(["schtasks", "/delete", "/tn", name, "/f"]).rc === 0;
    else {
      const systemd = kind === "linux" && host.which("systemctl") !== null;
      if (kind === "darwin") host.run(["launchctl", "bootout", `${guiDomain()}/${name}`]);
      else if (systemd) host.run(["systemctl", "--user", "disable", "--now", `${name}.timer`]);
      const files = (kind === "darwin" ? [".plist"] : [".service", ".timer"]).map((ext) => path.join(unitDir(kind), name + ext)).filter((f) => fs.existsSync(f));
      for (const f of files) fs.rmSync(f);
      ok = files.length > 0;
      if (ok && systemd) host.run(["systemctl", "--user", "daemon-reload"]);
    }
    console.log(`${ok ? "removed" : "not installed"} ${name}`);
    if (!ok) rc = 1;
  }
  return rc;
}

/** One job on this OS. A cron-only host reports not installed (its crontab is not read). */
export function probe(kind: Os, job: JobName, prefix = NAME, host: Host = HOST): { installed: boolean; line: string } {
  const name = jobName(prefix, job, kind),
    found = (text: string) => ({ installed: true, line: `${name}: ${text}` });
  if (kind === "windows") {
    const r = host.run(["schtasks", "/query", "/tn", name, "/fo", "csv", "/v", "/nh"]);
    // column order is fixed, names are localized: 2 next run, 3 status, 5 last run, 6 last result; every field is quoted
    const row = [...(r.out.trim().split(/\r?\n/)[0] ?? "").matchAll(/"((?:[^"]|"")*)"/g)].map((m) => m[1]!.replaceAll('""', '"'));
    if (r.rc === 0) return found(`${row[3]}, next ${row[2]}, last ${row[5]} rc ${row[6]}`);
  } else if (kind === "darwin") {
    const r = host.run(["launchctl", "print", `${guiDomain()}/${name}`]);
    if (r.rc === 0)
      return found(
        r.out
          .split("\n")
          .map((l) => l.trim())
          .filter((l) => /^(state|last exit code|runs) =/.test(l))
          .join(", "),
      );
  } else if (host.which("systemctl") !== null && fs.existsSync(path.join(unitDir(kind), `${name}.timer`))) {
    const r = host.run(["systemctl", "--user", "show", `${name}.timer`, `${name}.service`, "-p", "ActiveState,LastTriggerUSec,Result,ExecMainStatus"]);
    if (r.rc === 0) return found(r.out.split("\n").filter(Boolean).join(", "));
  }
  return { installed: false, line: `${name}: not installed` };
}

/** One line per job; exit 1 when any is not installed. */
export function status(kind: Os, jobs: readonly JobName[], prefix: string, host: Host = HOST): number {
  const probes = jobs.map((j) => probe(kind, j, prefix, host));
  for (const p of probes) console.log(p.line);
  if (kind === "linux" && hasSystemdUser(host)) console.log(lingerLine(host));
  return probes.every((p) => p.installed) ? 0 : 1;
}

/** CLI: argv after the script name -> exit code (2 = usage error). */
export function main(argv: string[], host: Host = HOST): number {
  const bad = (msg: string): number => {
    process.stderr.write(`${HELP.split("\n")[0]}\nschedule.mjs: error: ${msg}\n`);
    return 2;
  };
  let parsed;
  try {
    parsed = parseArgs({ args: argv, options: { job: { type: "string", multiple: true }, prefix: { type: "string", default: NAME }, os: { type: "string" }, help: { type: "boolean", short: "h" } }, allowPositionals: true, strict: true });
  } catch (e) {
    return bad((e as Error).message);
  }
  const {
      values,
      positionals: [mode, ...extra],
    } = parsed,
    prefix = values.prefix!;
  if (values.help) {
    process.stdout.write(HELP);
    return 0;
  }
  const wrong = values.job?.find((j) => !Object.hasOwn(JOBS, j));
  if (mode === undefined || !["install", "uninstall", "status", "render"].includes(mode) || extra.length) return bad("one mode: install, uninstall, status or render");
  if (wrong !== undefined) return bad(`--job ${wrong}: one of ${JOB_NAMES.join(", ")}`);
  if (values.os !== undefined && !["windows", "darwin", "linux", "cron"].includes(values.os)) return bad(`--os ${values.os}: windows, darwin, linux or cron`);
  // each job is offered on its own (setup SKILL step 7): a bare install would add one nobody agreed to
  if (mode === "install" && !values.job) return bad(`install needs --job ${JOB_NAMES.join(" or --job ")}: one per command`);
  const jobs = (values.job as JobName[] | undefined) ?? JOB_NAMES,
    kind = osKind();
  if (mode === "render") {
    const ctx = ctxFor(Object.fromEntries(["node", "claude"].map((t) => [t, host.which(t) ?? t])));
    const target = (values.os ?? kind) as Os | "cron";
    for (const j of jobs)
      process.stdout.write(
        target === "cron"
          ? `${cronLine(j, ctx)}\n`
          : Object.entries(render(target, j, ctx, prefix))
              .map(([f, text]) => `--- ${f}\n${text}`)
              .join(""),
      );
    return 0;
  }
  try {
    return { install, uninstall, status }[mode as "install" | "uninstall" | "status"](kind, jobs, prefix, host);
  } catch (e) {
    if (!(e instanceof ScheduleError)) throw e;
    process.stderr.write(`schedule: ${e.message}\n`);
    return 1;
  }
}
