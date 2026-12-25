#!/usr/bin/env python
"""Installs, removes and reports the plugin's scheduled jobs (quota sampler, cache keep-alive, weekly routing refresh).

Jobs: quota sampler every 60 s, cache keep-alive tick every 240 s, routing refresh weekly (`route.py refresh`: offered list from agy, benchmark values when downloaded).
The weekly job's interval is also the threshold of the routing reminder (`route.py notice`): one constant, read from JOBS.

Each job runs `node <state>/launch.mjs <entry> ...`: the stable launcher, so a plugin update needs no reinstall.
Windows: Task Scheduler task from XML, action `conhost.exe --headless node ...` (no console window flashes), user level, no elevation, Normal priority (not the scheduler's BelowNormal default).
macOS: LaunchAgent plist in ~/Library/LaunchAgents, loaded with launchctl bootstrap gui/<uid>.
Linux: systemd user service + timer in $XDG_CONFIG_HOME/systemd/user; no systemd user manager -> prints the crontab lines and exits 1.
Linux linger: user timers stop at logout unless linger is on; install and status print `loginctl show-user $USER -p Linger`, enabling it is the user's decision (skills/setup).
launchd / systemd start jobs with a minimal PATH -> the job sets PATH to the directories of node, uv and claude (claude may be a `#!/usr/bin/env node` shim);
install also stores their absolute paths in <state>/tools.json, read by lib/run-tool.mjs and scripts/_paths.py.
install first runs hooks/bootstrap.mjs so <state>/launch.mjs and the root pointer exist before any Claude session started.

Reads: PATH (node, uv, claude), the OS scheduler, loginctl (linger, Linux)
Writes: install / uninstall change the OS scheduler, <state>/tools.json and the job files above; status and render are read-only
Default: mutating
"""
import argparse, csv, getpass, json, os, platform, posixpath, shlex, shutil, subprocess, sys, tempfile
from xml.sax.saxutils import escape

PLUGIN_ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
sys.path.insert(0, os.path.join(PLUGIN_ROOT, "skills", "delegation-orchestrator", "scripts"))
from _paths import NAME, locked, replace, state_root  # the one Python home of the name and the state root (lib/paths.ts is the other)

# interval_s: sample = the smallest cadence of lib/quota/sample.ts (claude, 60 s); keepalive = lib/keepalive.mjs POLL_S (tests/test_parity.py).
# limit_s: sample = the sample job's 3 min run bound; keepalive = one t3 send (60 s timeout in keepalive.mjs).
WEEK_S = 7 * 86400
JOBS = {
    "sample": dict(interval_s=60, limit_s=180, args=["sample", "--write"], tools=("node", "uv", "claude"), optional=("codex",),
                   desc="agent-pm-kit quota sampler: every platform at its own cadence"),
    "keepalive": dict(interval_s=240, limit_s=60, args=["keepalive", "tick"], tools=("node",),
                      desc="agent-pm-kit cache keep-alive: wakes armed idle T3 sessions"),
    # run_at_load False: a login does not start a network refresh; cron has no interval: its line is `cron` (minute hour dom month dow)
    "weekly": dict(interval_s=WEEK_S, limit_s=600, args=["route", "refresh"], tools=("node", "uv"), optional=("agy",), run_at_load=False, cron="17 4 * * 1",
                   desc="agent-pm-kit routing refresh: offered model list (agy) and benchmark values (when downloaded), weekly"),
}
POSIX_BASE_PATH = ["/usr/local/bin", "/usr/bin", "/bin"]  # appended after the tool dirs: sh, env, git
WIN_START = "2026-01-01T00:00:00"  # any past local time: repetition runs from it, aligned to the minute
# Every job has a hard time limit -> it must not run demoted. Task Scheduler default = 7 (BelowNormal CPU class): on a host at 100 % CPU a starved
# sampler start-up chain (node -> uv -> python -> child) took 200 s vs 15 s at 5 and hit the 3 min limit every run. 5 = Normal class, what a hand run gets.
WIN_PRIORITY = 5
MAC_PROCESS_TYPE = "Standard"  # not Background: launchd's heavy CPU / I/O throttling, the macOS form of the same starvation. systemd / cron: nice 0 by default


def os_kind():
    return {"Windows": "windows", "Darwin": "darwin"}.get(platform.system(), "linux")


def iso_duration(s):
    return f"PT{s // 60}M" if s % 60 == 0 else f"PT{s}S"


def job_name(prefix, job, kind):
    return f"{prefix}.{job}" if kind == "darwin" else f"{prefix}-{job}"


def posix_path(ctx):
    dirs = []
    for d in [posixpath.dirname(ctx["tools"][t]) for t in ("node", "uv", "claude") if ctx["tools"].get(t)] + POSIX_BASE_PATH:
        if d not in dirs:
            dirs.append(d)
    return ":".join(dirs)


def argv(ctx, job):
    return [ctx["tools"]["node"], ctx["launch"]] + JOBS[job]["args"]


def render(kind, job, ctx, prefix=NAME):
    """-> {file name: text} of one job for one OS. ctx: tools {node, uv, claude}, launch (abs path), windir (Windows)."""
    j, name = JOBS[job], job_name(prefix, job, kind)
    if kind == "windows":
        conhost = ctx["windir"] + "\\System32\\conhost.exe"
        args = subprocess.list2cmdline(["--headless"] + argv(ctx, job))
        return {f"{name}.xml": f"""<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.3" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo>
    <Description>{escape(j["desc"])}</Description>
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
    <ExecutionTimeLimit>{iso_duration(j["limit_s"])}</ExecutionTimeLimit>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <StartWhenAvailable>true</StartWhenAvailable>
    <Priority>{WIN_PRIORITY}</Priority>
  </Settings>
  <Triggers>
    <TimeTrigger>
      <StartBoundary>{WIN_START}</StartBoundary>
      <Repetition>
        <Interval>{iso_duration(j["interval_s"])}</Interval>
      </Repetition>
    </TimeTrigger>
  </Triggers>
  <Actions Context="Author">
    <Exec>
      <Command>{escape(conhost)}</Command>
      <Arguments>{escape(args)}</Arguments>
    </Exec>
  </Actions>
</Task>
"""}
    if kind == "darwin":
        items = "\n".join(f"    <string>{escape(a)}</string>" for a in argv(ctx, job))
        load = "true" if j.get("run_at_load", True) else "false"
        return {f"{name}.plist": f"""<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>{escape(name)}</string>
  <key>ProgramArguments</key>
  <array>
{items}
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>{escape(posix_path(ctx))}</string>
  </dict>
  <key>StartInterval</key>
  <integer>{j["interval_s"]}</integer>
  <key>RunAtLoad</key>
  <{load}/>
  <key>ProcessType</key>
  <string>{MAC_PROCESS_TYPE}</string>
</dict>
</plist>
"""}
    # systemd: ExecStart words double-quoted; a `%` would be a specifier -> doubled
    exec_start = " ".join('"' + a.replace("\\", "\\\\").replace('"', '\\"').replace("%", "%%") + '"' for a in argv(ctx, job))
    return {
        f"{name}.service": f"""[Unit]
Description={j["desc"]}

[Service]
Type=oneshot
Environment="PATH={posix_path(ctx)}"
ExecStart={exec_start}
TimeoutStartSec={j["limit_s"]}
""",
        f"{name}.timer": f"""[Unit]
Description={j["desc"]} (timer)

[Timer]
OnActiveSec={j["interval_s"]}
OnUnitActiveSec={j["interval_s"]}
AccuracySec=1s

[Install]
WantedBy=timers.target
""",
    }


def cron_line(job, ctx):
    """crontab line for a host without a systemd user manager; cron resolution = 1 min. A job's `cron` field replaces the interval form."""
    m = JOBS[job]["interval_s"] // 60
    sched = JOBS[job].get("cron") or ("* * * * *" if m == 1 else f"*/{m} * * * *")
    return f"{sched} PATH={shlex.quote(posix_path(ctx))} " + " ".join(shlex.quote(a) for a in argv(ctx, job))


def run(cmd, check=False):
    return subprocess.run(cmd, stdin=subprocess.DEVNULL, capture_output=True, text=True, check=check)  # never inherit stdin: bootstrap reads its payload from it


def has_systemd_user():
    """Capability probe: a reachable systemd user manager."""
    return bool(shutil.which("systemctl")) and run(["systemctl", "--user", "show-environment"]).returncode == 0


def linger():
    """systemd user timers stop at logout unless linger is on. -> "yes" | "no" | "unknown" (no loginctl, no answer); None off Linux."""
    if os_kind() != "linux":
        return None
    if not shutil.which("loginctl"):
        return "unknown"
    try:
        user = os.environ.get("USER") or getpass.getuser()
    except Exception:  # no user name: nothing to ask about
        return "unknown"
    r = run(["loginctl", "show-user", user, "-p", "Linger"])
    value = r.stdout.strip().partition("=")[2] if r.returncode == 0 else ""
    return value if value in ("yes", "no") else "unknown"


def linger_line():
    """Report line for Linux install and status: a "no" names the fix; the user runs it or not (never this tool)."""
    state = linger()
    if state is None:
        return None
    hint = "" if state == "yes" else " (user timers stop at logout; `loginctl enable-linger $USER` keeps them running, if you agree)"
    return f"linger: {state}{hint}"


def which(tool):
    """shutil.which with the suffix in lower case: Windows returns PATHEXT's spelling (node.EXE), lib/schedule.ts the usual one; both write the same job file."""
    p = shutil.which(tool)
    return p and (os.path.splitext(p)[0] + os.path.splitext(p)[1].lower() if os.name == "nt" else p)


def resolve_tools(jobs):
    need = sorted({t for j in jobs for t in JOBS[j]["tools"]})
    found = {t: which(t) for t in need}
    missing = [t for t, p in found.items() if not p]
    if missing:
        sys.exit(f"schedule: not on PATH: {', '.join(missing)} (install them, then run install again)")
    # optional: a platform the job samples only when installed (codex); stored when found, since the job's PATH is minimal
    found.update({t: p for j in jobs for t in JOBS[j].get("optional", ()) if (p := which(t))})
    return {t: os.path.abspath(p) for t, p in found.items()}


def write_tools(tools):
    f = os.path.join(state_root(), "tools.json")
    with locked(f):  # read-modify-write: setup.mjs `antigravity yes` adds "agy" to the same file
        try:
            with open(f, encoding="utf-8") as fh:
                cur = json.load(fh)
            cur = cur if isinstance(cur, dict) else {}
        except (OSError, ValueError):
            cur = {}
        cur.update(tools)
        tmp = f + f".{os.getpid()}.tmp"
        with open(tmp, "w", encoding="utf-8") as fh:
            json.dump(cur, fh, indent=1)
        replace(tmp, f)


def ctx_for(tools):
    return dict(tools=tools, launch=os.path.join(state_root(), "launch.mjs"), windir=os.environ.get("SystemRoot") or os.environ.get("WINDIR") or "C:\\Windows")


def unit_dir(kind):
    if kind == "darwin":
        return os.path.expanduser("~/Library/LaunchAgents")
    return os.path.join(os.environ.get("XDG_CONFIG_HOME") or os.path.expanduser("~/.config"), "systemd", "user")


def install(kind, jobs, prefix):
    tools = resolve_tools(jobs)
    r = run([tools["node"], os.path.join(PLUGIN_ROOT, "hooks", "bootstrap.mjs"), "--platform", "claude"])  # one implementation of the launcher copy + root pointer
    ctx = ctx_for(tools)
    if r.returncode != 0 or not os.path.isfile(ctx["launch"]):
        sys.exit(f"schedule: bootstrap failed: {r.stderr.strip() or 'no launch.mjs written'}")
    write_tools(tools)
    if kind == "linux" and not has_systemd_user():
        print("schedule: no systemd user manager; add these lines with `crontab -e`:")
        for j in jobs:
            print(cron_line(j, ctx))
        return 1
    for j in jobs:
        files, name = render(kind, j, ctx, prefix), job_name(prefix, j, kind)
        if kind == "windows":
            ((fname, text),) = files.items()
            with tempfile.TemporaryDirectory() as d:
                p = os.path.join(d, fname)
                with open(p, "w", encoding="utf-16") as fh:
                    fh.write(text)
                r = run(["schtasks", "/create", "/tn", name, "/xml", p, "/f"])
        else:
            os.makedirs(unit_dir(kind), exist_ok=True)
            for fname, text in files.items():
                with open(os.path.join(unit_dir(kind), fname), "w", encoding="utf-8", newline="\n") as fh:
                    fh.write(text)
            if kind == "darwin":
                dom = f"gui/{os.getuid()}"
                run(["launchctl", "bootout", f"{dom}/{name}"])  # reinstall: unload the old definition first
                r = run(["launchctl", "bootstrap", dom, os.path.join(unit_dir(kind), f"{name}.plist")])
            else:
                run(["systemctl", "--user", "daemon-reload"])
                r = run(["systemctl", "--user", "enable", "--now", f"{name}.timer"])
        if r.returncode != 0:
            sys.exit(f"schedule: {name}: {(r.stderr or r.stdout).strip()}")
        print(f"installed {name}: every {JOBS[j]['interval_s']} s")
    if kind == "linux" and (text := linger_line()):  # systemd path only: the cron path returned above
        print(text)
    return 0


def uninstall(kind, jobs, prefix):
    rc = 0
    for j in jobs:
        name = job_name(prefix, j, kind)
        if kind == "windows":
            r = run(["schtasks", "/delete", "/tn", name, "/f"])
            ok = r.returncode == 0
        elif kind == "darwin":
            run(["launchctl", "bootout", f"gui/{os.getuid()}/{name}"])
            p = os.path.join(unit_dir(kind), f"{name}.plist")
            ok = os.path.exists(p)
            if ok:
                os.remove(p)
        else:
            if shutil.which("systemctl"):
                run(["systemctl", "--user", "disable", "--now", f"{name}.timer"])
            ok = False
            for ext in (".service", ".timer"):
                p = os.path.join(unit_dir(kind), name + ext)
                if os.path.exists(p):
                    os.remove(p)
                    ok = True
            if ok and shutil.which("systemctl"):
                run(["systemctl", "--user", "daemon-reload"])
        print(f"{'removed' if ok else 'not installed'} {name}")
        rc |= 0 if ok else 1
    return rc


def probe(kind, job, prefix=NAME):
    """-> (installed, status line) of one job on this OS. A cron-only host reports not installed (its crontab is not read). `status` prints the line; the routing notice reads installed."""
    name = job_name(prefix, job, kind)
    if kind == "windows":
        r = run(["schtasks", "/query", "/tn", name, "/fo", "csv", "/v", "/nh"])
        if r.returncode == 0:
            row = next(csv.reader(r.stdout.strip().splitlines()))
            # column order is fixed, names are localized: 2 next run, 3 status, 5 last run, 6 last result
            return True, f"{name}: {row[3]}, next {row[2]}, last {row[5]} rc {row[6]}"
    elif kind == "darwin":
        r = run(["launchctl", "print", f"gui/{os.getuid()}/{name}"])
        if r.returncode == 0:
            keep = [l.strip() for l in r.stdout.splitlines() if l.strip().startswith(("state =", "last exit code =", "runs ="))]
            return True, f"{name}: " + ", ".join(keep)
    elif shutil.which("systemctl") and os.path.exists(os.path.join(unit_dir(kind), f"{name}.timer")):
        r = run(["systemctl", "--user", "show", f"{name}.timer", f"{name}.service", "-p", "ActiveState,LastTriggerUSec,Result,ExecMainStatus"])
        if r.returncode == 0:
            return True, f"{name}: " + ", ".join(l for l in r.stdout.splitlines() if l)
    return False, f"{name}: not installed"


def status(kind, jobs, prefix):
    """One line per job; exit 1 when any is not installed."""
    rc = 0
    for j in jobs:
        installed, line = probe(kind, j, prefix)
        if not installed:
            rc = 1
        print(line)
    if kind == "linux" and has_systemd_user() and (text := linger_line()):
        print(text)
    return rc


def main():
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("mode", choices=["install", "uninstall", "status", "render"])
    ap.add_argument("--job", action="append", choices=list(JOBS), help="job to act on (repeatable); install needs it (one job per offer), other modes default to all")
    ap.add_argument("--prefix", default=NAME, help=f"task name / label prefix (default {NAME}); tests use their own so a real install is never touched")
    ap.add_argument("--os", choices=["windows", "darwin", "linux", "cron"], help="render only: target OS (default this host)")
    a = ap.parse_args()
    if a.mode == "install" and not a.job:  # each job is offered on its own (setup SKILL step 7): a bare install would add one nobody agreed to
        ap.error(f"install needs --job {' or --job '.join(JOBS)}: one per command")
    jobs, kind = a.job or list(JOBS), os_kind()
    if a.mode == "render":
        ctx = ctx_for({t: which(t) or t for t in ("node", "uv", "claude")})
        for j in jobs:
            if (a.os or kind) == "cron":
                print(cron_line(j, ctx))
                continue
            for fname, text in render(a.os or kind, j, ctx, a.prefix).items():
                print(f"--- {fname}\n{text}", end="")
        return 0
    return {"install": install, "uninstall": uninstall, "status": status}[a.mode](kind, jobs, a.prefix)


if __name__ == "__main__":
    sys.exit(main())
