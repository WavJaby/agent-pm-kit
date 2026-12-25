// SPDX-License-Identifier: MIT
// lib/schedule.ts in process: job files of all three OS against hand-written fixtures; install, status and linger with a fake Host on a temp home. The host's scheduler is never touched.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { JOBS, cronLine, install, lingerLine, main, osKind, probe, render, status } from "../lib/schedule.ts";
import { lib, loadedMs, withHome } from "./harness.mjs";

const FIX = fileURLToPath(new URL("fixtures/schedule", import.meta.url));
const names = Object.keys(JOBS);
const CTX = {
  windows: { tools: { node: "C:\\Program Files\\nodejs\\node.exe", claude: "C:\\Users\\runner\\.local\\bin\\claude.exe" }, launch: "C:\\Users\\runner\\.agent-pm-kit\\launch.mjs", windir: "C:\\Windows" },
  darwin: { tools: { node: "/opt/homebrew/bin/node", claude: "/Users/runner/.local/bin/claude" }, launch: "/Users/runner/.agent-pm-kit/launch.mjs" },
  linux: { tools: { node: "/usr/bin/node", claude: "/home/runner/.local/bin/claude" }, launch: "/home/runner/.agent-pm-kit/launch.mjs" },
};
const fixture = (kind, name) => fs.readFileSync(path.join(FIX, kind, name), "utf8").replaceAll("\r\n", "\n"); // a CRLF checkout compares equal
const done = (out = "", rc = 0, err = "") => ({ rc, out, err });
/** Fake machine: answers by command line, every command recorded. */
const fake = (answer = () => done(), which = (name) => `/x/${name}`) => {
  const calls = [];
  return {
    calls,
    which,
    run: (cmd) => {
      calls.push([...cmd]);
      return answer(cmd);
    },
  };
};
/** fn(home, lines): process home = a temp home that holds launch.mjs when launcher is set; lines = what was printed. */
const onHome = (t, launcher, fn) =>
  withHome(({ home, state, write }) => {
    const env = { HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: path.join(home, "xdg"), CLAUDE_CONFIG_DIR: undefined };
    const saved = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
    const set = (vars) => {
      for (const [k, v] of Object.entries(vars))
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
    };
    const lines = [],
      log = t.mock.method(console, "log", (s) => {
        lines.push(s);
      });
    set(env);
    try {
      if (launcher) write(".agent-pm-kit/launch.mjs", "");
      return fn({ home, state, lines, units: path.join(home, "xdg", "systemd", "user") });
    } finally {
      set(saved);
      log.mock.restore();
    }
  });

test("job files equal the fixtures, no fixture left unchecked", () => {
  for (const [kind, ctx] of Object.entries(CTX)) {
    const files = Object.assign({}, ...names.map((j) => render(kind, j, ctx)));
    for (const [name, text] of Object.entries(files)) assert.equal(text, fixture(kind, name), `${kind} ${name}`);
    assert.deepEqual(
      Object.keys(files).sort(),
      fs
        .readdirSync(path.join(FIX, kind))
        .filter((f) => f !== "crontab.txt")
        .sort(),
      kind,
    );
  }
  assert.equal(names.map((j) => `${cronLine(j, CTX.linux)}\n`).join(""), fixture("linux", "crontab.txt"));
});

test("a prefix renames every job file", () => {
  for (const kind of Object.keys(CTX)) {
    const files = names.flatMap((j) => Object.keys(render(kind, j, CTX[kind], "t-x")));
    assert.ok(files.length && files.every((n) => n.startsWith("t-x") && !n.includes("agent-pm-kit")), files.join());
  }
});

test("time-limited jobs are not demoted: under full CPU load a demoted start-up took 200 s, not 15 s, and hit the limit every run", () => {
  for (const job of names) {
    assert.match(render("windows", job, CTX.windows)[`agent-pm-kit-${job}.xml`], /<Priority>[456]<\/Priority>/, job); // 4-6 = Normal class; absent = 7 (BelowNormal)
    assert.doesNotMatch(render("darwin", job, CTX.darwin)[`agent-pm-kit.${job}.plist`], /<string>Background<\/string>/, job);
  }
});

test("systemd: quotes and % in a path are escaped", () => {
  const unit = render("linux", "sample", { ...CTX.linux, launch: '/home/runner/a "b" 50%/launch.mjs' })["agent-pm-kit-sample.service"];
  assert.ok(unit.includes('"/home/runner/a \\"b\\" 50%%/launch.mjs"'), unit);
});

test("weekly: interval, arguments and no start at login, per OS", () => {
  assert.equal(JOBS.weekly.intervalS, 7 * 86400);
  const xml = render("windows", "weekly", CTX.windows)["agent-pm-kit-weekly.xml"];
  assert.ok(xml.includes("<Interval>PT10080M</Interval>") && xml.includes("<Arguments>--headless") && xml.includes("route refresh"), xml);
  const plist = render("darwin", "weekly", CTX.darwin)["agent-pm-kit.weekly.plist"];
  assert.ok(plist.includes("<key>RunAtLoad</key>\n  <false/>") && plist.includes("<integer>604800</integer>"), plist); // a login does not start a network refresh
  assert.ok(render("linux", "weekly", CTX.linux)["agent-pm-kit-weekly.timer"].includes("OnUnitActiveSec=604800"));
  assert.equal(cronLine("weekly", CTX.linux).split(" PATH=")[0], "17 4 * * 1");
});

test("probe and status on Windows: not installed, then the state of the task", (t) => {
  assert.deepEqual(
    probe(
      "windows",
      "weekly",
      undefined,
      fake(() => done("", 1, "ERROR: not found")),
    ),
    { installed: false, line: "agent-pm-kit-weekly: not installed" },
  );
  const row = '"HOST","\\agent-pm-kit-weekly","2027-01-21 04:17:00","Ready","Interactive only","2027-01-14 04:17:00","0"\r\n';
  assert.deepEqual(
    probe(
      "windows",
      "weekly",
      undefined,
      fake(() => done(row)),
    ),
    { installed: true, line: "agent-pm-kit-weekly: Ready, next 2027-01-21 04:17:00, last 2027-01-14 04:17:00 rc 0" },
  );
  onHome(t, false, ({ lines }) => {
    const host = fake((cmd) => (cmd.includes("agent-pm-kit-sample") ? done(row) : done("", 1)));
    assert.equal(status("windows", ["sample", "keepalive"], "agent-pm-kit", host), 1); // one is missing
    assert.equal(lines[1], "agent-pm-kit-keepalive: not installed");
    assert.ok(
      host.calls.every(([cmd, mode]) => cmd === "schtasks" && mode === "/query"),
      JSON.stringify(host.calls),
    ); // reads only; loginctl is Linux's
  });
});

test("install on Linux writes and enables the units, stores the job's tools beside the ones already there", (t) =>
  onHome(t, true, ({ state, lines, units }) => {
    fs.writeFileSync(path.join(state, "tools.json"), JSON.stringify({ kept: "/k" }));
    const host = fake((cmd) => done(cmd[0] === "loginctl" ? "Linger=yes\n" : ""));
    assert.equal(install("linux", ["weekly"], "t-test", host), 0);
    assert.equal(lines[0], "installed t-test-weekly: every 604800 s");
    assert.deepEqual(fs.readdirSync(units).sort(), ["t-test-weekly.service", "t-test-weekly.timer"]);
    assert.ok(host.calls.some((c) => c.join(" ") === "systemctl --user enable --now t-test-weekly.timer"));
    const tools = JSON.parse(fs.readFileSync(path.join(state, "tools.json"), "utf8"));
    assert.equal(tools.agy, path.resolve("/x/agy")); // the optional tool the job uses is stored for its minimal PATH
    assert.equal(tools.kept, "/k");
  }));

test("install on Windows hands schtasks a UTF-16 file with a BOM and CRLF, then removes it", (t) =>
  onHome(t, true, ({ lines }) => {
    let xml, file;
    const host = fake((cmd) => {
      if (cmd[0] === "schtasks") {
        file = cmd[cmd.indexOf("/xml") + 1];
        xml = fs.readFileSync(file);
      }
      return done();
    });
    assert.equal(install("windows", ["sample"], "t-test", host), 0);
    assert.deepEqual([...xml.subarray(0, 2)], [0xff, 0xfe]);
    assert.match(xml.toString("utf16le"), /encoding="UTF-16"\?>\r\n<Task /);
    assert.ok(!fs.existsSync(file));
    assert.deepEqual(lines, ["installed t-test-sample: every 60 s"]);
  }));

test("Linux without a systemd user manager: the bootstrap runs, one cron line per job, exit 1, no unit written", (t) =>
  onHome(t, false, ({ home, state, lines, units }) => {
    const host = fake((cmd) => {
      if (!cmd[1]?.endsWith("bootstrap.mjs")) return done("", 1);
      const r = spawnSync(process.execPath, cmd.slice(1), { stdio: ["ignore", "pipe", "pipe"], encoding: "utf8" });
      return done(r.stdout, r.status, r.stderr);
    });
    assert.equal(install("linux", names, "agent-pm-kit", host), 1);
    const launch = path.join(state, "launch.mjs");
    assert.ok(fs.statSync(launch).isFile()); // the printed lines point at a real file
    assert.equal(lines.join("\n").split(launch).length - 1, names.length);
    assert.ok(!fs.existsSync(units) && !fs.existsSync(path.join(home, ".config")));
    assert.ok(!fs.existsSync(path.join(state, "setup-nudged"))); // this bootstrap run does not use up the setup nudge
  }));

test("install --job sample installs that job only; a missing tool is named and nothing is registered", (t) => {
  onHome(t, true, () => {
    const host = fake((cmd) => done(cmd[0] === "loginctl" ? "Linger=yes\n" : ""));
    assert.equal(main(["install", "--job", "sample"], host), 0);
    const said = JSON.stringify(host.calls);
    assert.ok(said.includes(osKind() === "darwin" ? "agent-pm-kit.sample" : "agent-pm-kit-sample") && !/keepalive|weekly/.test(said), said);
  });
  onHome(t, true, () => {
    const err = t.mock.method(process.stderr, "write", () => true),
      host = fake(undefined, () => null);
    try {
      assert.equal(main(["install", "--job", "sample"], host), 1);
      assert.match(err.mock.calls[0].arguments[0], /not on PATH: claude, node \(/);
    } finally {
      err.mock.restore();
    }
    assert.deepEqual(host.calls, []);
  });
});

test("a system command never inherits stdin: bootstrap would wait for the end of an open pipe", async () => {
  const code = `import { HOST } from ${JSON.stringify(pathToFileURL(lib("schedule.ts")).href)};
    console.log(HOST.run([process.execPath, "-e", "process.stdin.on('end', () => console.log('eof')).resume()"]).out.trim());`;
  const child = spawn(process.execPath, ["--input-type=module", "-e", code], { stdio: ["pipe", "pipe", "inherit"] }); // stdin stays open
  let out = "";
  child.stdout.on("data", (b) => {
    out += b;
  });
  const timer = setTimeout(() => child.kill(), loadedMs(2));
  await new Promise((resolve) => child.on("close", resolve));
  clearTimeout(timer);
  assert.equal(out.trim(), "eof");
});

test("linger line: the state from loginctl, unknown without an answer; the fix is named unless it is on", (t) =>
  onHome(t, false, () => {
    const saved = process.env.USER;
    process.env.USER = "runner";
    try {
      for (const [out, want] of [
        ["Linger=yes\n", "yes"],
        ["Linger=no\n", "no"],
        ["garbage", "unknown"],
      ]) {
        const host = fake(() => done(out)),
          line = lingerLine(host);
        assert.match(line, new RegExp(`^linger: ${want}`));
        assert.equal(line.includes("loginctl enable-linger $USER"), want !== "yes", line);
        assert.deepEqual(host.calls, [["loginctl", "show-user", "runner", "-p", "Linger"]]);
      }
      assert.match(lingerLine(fake(() => done("", 1, "no bus"))), /^linger: unknown/);
      const none = fake(undefined, () => null);
      assert.match(lingerLine(none), /^linger: unknown/);
      assert.deepEqual(none.calls, []);
    } finally {
      if (saved === undefined) delete process.env.USER;
      else process.env.USER = saved;
    }
  }));
