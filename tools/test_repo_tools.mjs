// Tests of the repo's own tools: version_check, release_branch, run_limits, test_plugin, ci_local. Throwaway repositories and a local bare origin only; nothing leaves the machine.
// Test names start with the tool's name: ci_local.ts runs its own cases first by the pattern ^ci_local. No ci_local case may start ci_local.ts itself: it would run these again without end.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { loadedMs } from "../plugins/agent-pm-kit/tests/harness.mjs";
import { bashExe, BUILT_SUITE, CiError, needsTurn, NODE_SETUP, oneTree, parse, plan, runSteps, SOURCE_SUITE, WORKFLOW } from "./ci_local.ts";
import { ARTIFACT, checkDrift, driftTag, isLatest, PLUGIN_PREFIX, publish, RELEASE_REF, ReleaseError, snapshot } from "./release_branch.ts";
import { suites } from "./test_plugin.mjs";
import { CHANGELOG, changelog, check, forwardPorted, MANIFEST, notes, PLUGIN } from "./version_check.ts";

const TOOLS = path.dirname(fileURLToPath(import.meta.url));
const dirs = [];
after(() => {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5 });
});
function tempDir() {
  const d = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "repo-tools-")));
  dirs.push(d);
  return d;
}

const IDENTITY = ["-c", "commit.gpgsign=false", "-c", "tag.gpgsign=false", "-c", "user.name=selftest", "-c", "user.email=selftest@example.invalid"];
function git(repo, ...args) {
  const r = spawnSync("git", [...IDENTITY, ...args], { cwd: repo, encoding: "utf8" });
  assert.equal(r.status, 0, `git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}
function write(root, files) {
  for (const [rel, text] of Object.entries(files)) {
    const f = path.join(root, rel);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, text);
  }
  return root;
}
/** A tool as the workflows start it. */
function cli(tool, args, cwd, env = {}) {
  const r = spawnSync(process.execPath, [tool, ...args], { cwd, encoding: "utf8", env: { ...process.env, ...env } });
  return { rc: r.status, out: r.stdout, err: r.stderr };
}

// version_check

const manifest = (version) => ({ [MANIFEST]: JSON.stringify({ name: "agent-pm-kit", version }) + "\n" });
const content = (text) => ({ [`${PLUGIN}/x.md`]: text });
function repoWith(...commits) {
  const repo = tempDir();
  git(repo, "init", "-q", "-b", "main");
  for (const c of commits) commit(repo, ...c);
  return repo;
}
function commit(repo, files, tag) {
  write(repo, files);
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "x");
  if (tag) git(repo, "tag", tag);
}

const FIRST = [{ ...manifest("0.1.0"), ...content("a\n") }, "v0.1.0"];
for (const [name, ok, verdict, ...commits] of [
  ["no tag: passes", true, /no release tag yet/, [{ ...manifest("0.1.0"), ...content("a\n") }], [content("b\n")]],
  ["between releases, version same: passes", true, /between releases/, FIRST, [content("b\n")]],
  ["version above the tag, not tagged: passes", true, /release in preparation: v0\.1\.1 not tagged/, FIRST, [{ ...manifest("0.1.1"), ...content("b\n") }]],
  ["release tagged, content after it: passes", true, /version 0\.1\.1 as at v0\.1\.1/, FIRST, [{ ...manifest("0.1.1"), ...content("b\n") }, "v0.1.1"], [content("c\n")]],
  ["bump untagged, content after it: passes (the tag may sit on a later commit)", true, /release in preparation/, FIRST, [{ ...manifest("0.1.1"), ...content("b\n") }], [content("c\n")]],
  ["version below the tag's: fails", false, /0\.1\.9 is below 0\.1\.10 of v0\.1\.10/, [{ ...manifest("0.1.10"), ...content("a\n") }, "v0.1.10"], [manifest("0.1.9")]],
  ["tag without plugin.json: passes", true, /absent at v0\.1\.0/, [content("a\n"), "v0.1.0"], [manifest("0.1.0")]],
]) {
  test(`version_check policy: ${name}`, () => {
    const [got, line] = check(repoWith(...commits));
    assert.equal(got, ok, line);
    assert.match(line, verdict);
  });
}

test("version_check policy: --base names the revision; a tag on HEAD's own version is reported", () => {
  const repo = repoWith(FIRST, [{ ...manifest("0.1.1"), ...content("b\n") }, "v0.1.1"]);
  assert.deepEqual(check(repo, "v0.1.0"), [true, "pass: version 0.1.1 above 0.1.0 of v0.1.0, tagged v0.1.1"]);
});

const BODY = "### Added\n- a\n\n### Fixed\nNone.\n\n### Action needed\nNone.\n";
const LOG = `# Changelog\n\n## [0.1.0] - 2026-12-01\n\n${BODY}`;
const tree = (log, version = "0.1.0") => write(tempDir(), { ...manifest(version), ...(log === null ? {} : { [CHANGELOG]: log }) });

test("version_check changelog: a section for the manifest's version with the three subsections", () => {
  assert.equal(changelog(tree(LOG))[0], true);
  assert.equal(changelog(tree(LOG.replaceAll("\n", "\r\n")))[0], true, "a CRLF checkout");
  for (const [log, why] of [
    [LOG.replace("0.1.0", "0.0.9"), /no `## \[0\.1\.0\]` section/],
    [LOG.replace("### Action needed\nNone.\n", ""), /lacks ### Action needed/],
    [null, /is missing/],
  ]) {
    const [ok, line] = changelog(tree(log));
    assert.equal(ok, false, line);
    assert.match(line, why);
  }
});

test("version_check notes: the section body of the tag's version, up to the next version", () => {
  assert.deepEqual(notes(tree(LOG), "v0.1.0"), [true, BODY]);
  assert.deepEqual(notes(tree(`${LOG}\n## [0.0.9] - 2026-11-01\n\nold\n`), "v0.1.0"), [true, BODY]);
});

test("version_check notes: another version in plugin.json, or no section: fails", () => {
  for (const [root, tag, why] of [
    [tree(LOG), "v0.1.1", /plugin\.json says 0\.1\.0/],
    [tree("# Changelog\n"), "v0.1.0", /the release for v0\.1\.0 needs it/],
  ]) {
    const [ok, line] = notes(root, tag);
    assert.equal(ok, false, line);
    assert.match(line, why);
  }
});

test("version_check lanes: main needs the section of every v0.1.* tag of the patch branch", () => {
  const log = (...versions) => ({ [CHANGELOG]: "# Changelog\n" + versions.map((v) => `\n## [${v}] - 2026-12-01\n`).join("") });
  const repo = repoWith([{ ...manifest("0.1.0"), ...log("0.1.0") }, "v0.1.0"]);
  git(repo, "branch", "main-lane");
  commit(repo, { ...manifest("0.1.1"), ...log("0.1.1", "0.1.0") }, "v0.1.1");
  git(repo, "tag", "v0.1.1-dist");
  assert.equal(forwardPorted(repo)[0], true, "the patch branch itself");
  git(repo, "checkout", "-q", "main-lane");
  assert.equal(forwardPorted(repo)[0], true, "HEAD older on the patch's own line");
  commit(repo, { ...manifest("0.2.0"), ...log("0.2.0", "0.1.0") }, "v0.2.0");
  const [ok, line] = forwardPorted(repo);
  assert.equal(ok, false, "the patch's section is not on main");
  assert.match(line, /released v0\.1\.1: copy it/);
  commit(repo, log("0.2.0", "0.1.1", "0.1.0"));
  assert.equal(forwardPorted(repo)[0], true, "section copied to main");
});

test("version_check command line: verdict lines and exit codes, --notes on stdout, usage errors exit 2", () => {
  const repo = repoWith([{ ...manifest("0.1.0"), [CHANGELOG]: LOG }, "v0.1.0"]);
  for (const f of ["version_check.ts", "repo_cli.ts"]) write(repo, { [`tools/${f}`]: fs.readFileSync(path.join(TOOLS, f)), "package.json": '{"type":"module"}\n' });
  const run = (...args) => cli(path.join(repo, "tools", "version_check.ts"), args, os.tmpdir()); // its own repository, whatever the current directory
  const plain = run();
  assert.equal(plain.rc, 0, plain.err);
  assert.deepEqual(
    plain.out
      .trimEnd()
      .split("\n")
      .map((l) => l.slice(0, 6)),
    ["pass: ", "pass: ", "pass: "],
  );
  const body = run("--notes", "v0.1.0");
  assert.deepEqual([body.rc, body.out], [0, BODY]);
  const wrong = run("--notes", "v0.1.1");
  assert.deepEqual([wrong.rc, wrong.out], [1, ""], "a failure leaves the notes file empty");
  assert.match(wrong.err, /^FAIL: tag v0\.1\.1/m);
  assert.equal(run("--nope").rc, 2);
  write(repo, { [CHANGELOG]: "# Changelog\n" });
  assert.equal(run().rc, 1, "one failing check fails the run");
});

// release_branch

/** A source repository with a bare origin. release(tag, base) = one source commit on base, tagged, built and published. */
function releaseFixture() {
  const tmp = tempDir();
  const repo = path.join(tmp, "source"),
    origin = path.join(tmp, "origin.git");
  fs.mkdirSync(repo);
  git(tmp, "init", "--quiet", "--bare", origin);
  git(repo, "init", "--quiet", "-b", "main");
  git(repo, "remote", "add", "origin", origin);
  git(repo, "config", "user.name", "Release selftest"); // publish commits with the repository's identity: a CI runner has none
  git(repo, "config", "user.email", "release@example.invalid");
  git(repo, "config", "maintenance.auto", "false"); // the check after each commit and fetch costs a process and has nothing to do here
  const build = (text, root = repo) => write(root, { [`${ARTIFACT}/bundle.mjs`]: text });
  const tag = (name, base) => {
    if (base) git(repo, "checkout", "--quiet", "--detach", base);
    git(repo, "commit", "--quiet", "--allow-empty", "-m", `source of ${name}`);
    git(repo, "tag", "-a", name, "-m", name);
    build(name);
  };
  const tip = (ref) => git(origin, "rev-parse", ref);
  const dist = (name) => tip(`refs/tags/${name}-dist`);
  const release = (name, base) => {
    tag(name, base);
    publish(repo, name, snapshot(repo));
    return dist(name);
  };
  const parents = (oid) => git(origin, "rev-list", "--parents", "-n", "1", oid).split(" ").slice(1);
  return { tmp, repo, origin, build, tag, tip, dist, release, parents };
}
const refuses = (run, why) => assert.throws(run, (e) => e instanceof ReleaseError && why.test(e.message));

describe("release_branch one lane", () => {
  const fx = releaseFixture();
  const { repo, origin, build, tag, tip, dist, release, parents } = fx;
  let first, second;

  test("no release branch: no drift tag", () => assert.equal(driftTag(repo), null));

  test("the first release is a root commit holding the built tree under the install path", () => {
    first = release("v1.0.9");
    assert.equal(tip(RELEASE_REF), first);
    assert.deepEqual(parents(first), []);
    assert.equal(git(origin, "show", `${first}:${PLUGIN_PREFIX}bundle.mjs`), "v1.0.9");
    assert.equal(git(origin, "show", "-s", "--format=%s", first), `release v1.0.9 from ${git(repo, "rev-parse", "HEAD")}`);
  });

  test("an artifact changed after its tests is refused and nothing is pushed", () => {
    tag("v1.0.10");
    const tested = snapshot(repo);
    build("changed after testing\n");
    refuses(() => publish(repo, "v1.0.10", tested), /built tree changed since testing/);
    assert.equal(tip(RELEASE_REF), first);
    assert.equal(git(origin, "tag", "--list", "v1.0.10-dist"), "");
    build("v1.0.10");
    publish(repo, "v1.0.10", tested);
    second = dist("v1.0.10");
    assert.equal(tip(RELEASE_REF), second);
    assert.deepEqual(parents(second), [first]);
  });

  test("a rerun of the newest release changes nothing; another tree under its name is refused", () => {
    assert.match(publish(repo, "v1.0.10", snapshot(repo)), /v1\.0\.10-dist already published at/);
    assert.equal(tip(RELEASE_REF), second);
    build("other\n");
    refuses(() => publish(repo, "v1.0.10", snapshot(repo)), /already names a different tree/);
    build("v1.0.10");
  });

  test("drift: the rebuilt tree against origin/release, a difference names the file", () => {
    git(repo, "fetch", "--quiet", "origin");
    assert.equal(driftTag(repo), "v1.0.10");
    assert.match(checkDrift(repo), /matches origin\/release/);
    build("drift\n");
    refuses(() => checkDrift(repo), new RegExp(`${PLUGIN_PREFIX}bundle\\.mjs`));
  });

  test("a rerun of an older release leaves both refs", () => {
    git(repo, "checkout", "--quiet", "--detach", "v1.0.9");
    build("v1.0.9");
    publish(repo, "v1.0.9", snapshot(repo));
    assert.equal(tip(RELEASE_REF), second);
    assert.equal(dist("v1.0.9"), first);
    refuses(() => publish(repo, "v1.0.10", snapshot(repo)), /check out the source tag v1\.0\.10/);
  });
});

describe("release_branch two lanes: v1.1.0 is out, then the 1.0 line gets a patch", () => {
  const { tmp, repo, origin, build, tip, dist, release, parents } = releaseFixture();
  let old, minor, patch, newest;

  test("a lower tag gets only its distribution tag, on the newest distribution below it", () => {
    old = release("v1.0.10");
    minor = release("v1.1.0", "v1.0.10");
    assert.equal(tip(RELEASE_REF), minor);
    patch = release("v1.0.11", "v1.0.10");
    assert.equal(tip(RELEASE_REF), minor, "a lower tag moved the release branch");
    assert.deepEqual(parents(patch), [old]);
  });

  test("its rerun is a no-op", () => {
    assert.match(publish(repo, "v1.0.11", snapshot(repo)), /already published/);
    assert.deepEqual([tip(RELEASE_REF), dist("v1.0.11")], [minor, patch]);
  });

  test("no distribution below: a root commit", () => assert.deepEqual(parents(release("v1.0.1", "v1.0.10")), []));

  test("the next highest tag advances the release branch", () => {
    newest = release("v1.1.1", "v1.1.0");
    assert.equal(tip(RELEASE_REF), newest);
    assert.deepEqual(parents(newest), [minor]);
  });

  test("only the highest published version is latest; an unpublished one has no answer", () => {
    assert.deepEqual(
      ["v1.1.1", "v1.1.0", "v1.0.11"].map((t) => isLatest(repo, t)),
      [true, false, false],
    );
    refuses(() => isLatest(repo, "v1.1.2"), /v1\.1\.2-dist is not published/);
    refuses(() => isLatest(repo, "v1.1"), /expected a source version tag/);
  });

  test("the newest distribution outside the release branch is refused", () => {
    git(repo, "checkout", "--quiet", "--detach", "v1.1.1");
    build("v1.1.1");
    git(origin, "update-ref", RELEASE_REF, minor);
    refuses(() => publish(repo, "v1.1.1", snapshot(repo)), /outside release branch history/);
    git(origin, "update-ref", RELEASE_REF, newest);
  });

  test("drift as the workflow runs it: this tool, from outside, on the worktree of a tag that lacks it", () => {
    const tool = path.join(TOOLS, "release_branch.ts");
    git(repo, "fetch", "--quiet", "origin");
    git(repo, "checkout", "--quiet", "main");
    build("build of main\n");
    const found = cli(tool, ["drift-tag"], repo);
    assert.deepEqual([found.rc, found.out], [0, "v1.1.1\n"]);
    const source = path.join(tmp, "tag-source");
    git(repo, "worktree", "add", "--quiet", "--detach", source, "refs/tags/v1.1.1");
    assert.equal(fs.existsSync(path.join(source, "tools")), false);
    build("v1.1.1", source);
    const same = cli(tool, ["check-drift"], source);
    assert.deepEqual([same.rc, same.out], [0, "release drift: rebuilt tree matches origin/release\n"], same.err);
    const differs = cli(tool, ["check-drift"], repo);
    assert.deepEqual([differs.rc, differs.out], [1, ""]);
    assert.match(differs.err, /^release: rebuilt release differs from origin\/release:\nM\t/m);
  });
});

test("release_branch command line: ids and answers alone on stdout, refusals exit 1, usage errors exit 2", () => {
  const { repo, tag, dist } = releaseFixture();
  const run = (...args) => cli(path.join(TOOLS, "release_branch.ts"), args, repo);
  const none = run("drift-tag");
  assert.deepEqual([none.rc, none.out], [0, ""]);
  assert.match(none.err, /no release branch yet/);
  assert.equal(run("snapshot").rc, 1, "nothing built");
  tag("v1.0.0");
  const id = run("snapshot");
  assert.match(id.out, /^[0-9a-f]{40}\n$/);
  const pushed = run("publish", "v1.0.0", id.out.trim());
  assert.deepEqual([pushed.rc, pushed.out], [0, `release: published v1.0.0-dist at ${dist("v1.0.0")}\n`], pushed.err);
  const latest = run("is-latest", "v1.0.0");
  assert.deepEqual([latest.rc, latest.out], [0, "true\n"]);
  for (const args of [[], ["nope"], ["publish", "v1.0.0"], ["snapshot", "x"]]) assert.equal(run(...args).rc, 2, args.join(" "));
});

// the workflows that call the tools

const workflow = (name) => fs.readFileSync(path.join(TOOLS, "..", ".github", "workflows", name), "utf8").replaceAll("\r\n", "\n");

test("workflows lanes: neither release line runs ci on its push, release runs queue, the latest mark is the tool's answer", () => {
  const ignored = /branches-ignore: \[(.*?)\]/.exec(workflow("ci.yml"))[1];
  assert.deepEqual(
    ignored.split(",").map((s) => s.trim().replaceAll('"', "")),
    ["main", "0.1.x"],
  );
  const release = workflow("release.yml");
  assert.match(release, /^concurrency:\n {2}group: release\s.*\n {2}cancel-in-progress: false\n {2}queue: max\s/m);
  assert.match(release, /latest=\$\(node tools\/release_branch\.ts is-latest "\$GITHUB_REF_NAME"\)/);
  for (const call of ["edit", "create"]) assert.match(release, new RegExp(`gh release ${call} .*--latest="\\$latest"`));
});

test("workflows lanes: drift builds the tag in its own worktree and runs this branch's tool on it", () => {
  const steps = workflow("release-drift.yml").split(/^ {6}- /m);
  const last = steps.at(-1);
  assert.match(last, /working-directory: \$\{\{ runner\.temp \}\}\/source/);
  assert.match(last, /run: node "\$GITHUB_WORKSPACE\/tools\/release_branch\.ts" check-drift/);
});

test("workflows: node is set up before the first call of a tool in each job", () => {
  for (const name of ["ci.yml", "release.yml", "release-drift.yml"]) {
    for (const job of workflow(name).split(/^ {2}(?=[\w-]+:)/m)) {
      const call = job.search(/node "?(?:\$GITHUB_WORKSPACE\/)?tools\//);
      if (call >= 0) assert.ok(job.lastIndexOf("actions/setup-node@", call) >= 0, `${name}: ${job.split("\n", 1)[0]}`);
    }
  }
});

// run_limits: every case under a temp home, never this user's lock

const LIMITS = `import { limitLoad, takeTurn } from ${JSON.stringify(pathToFileURL(path.join(TOOLS, "run_limits.ts")).href)};\n`;
const TURN_MS = loadedMs(3); // two node starts + two start-time queries, 3 s alone (2026-12-25, Windows 11, 20 cpus); ends a hang, no performance gate
const homeEnv = (home) => {
  const env = { ...process.env, HOME: home, USERPROFILE: home };
  delete env.NODE_TEST_CONTEXT;
  return env;
}; // that variable makes an inner `node --test` skip its files
/** A started node: until(re) -> stdout once it matches; stop() kills it. */
function started(args, env) {
  const child = spawn(process.execPath, args, { env, stdio: ["ignore", "pipe", "inherit"], windowsHide: true });
  const p = { child, out: "", ended: once(child, "exit") };
  child.stdout.setEncoding("utf8").on("data", (s) => {
    p.out += s;
  });
  p.until = async (re) => {
    for (const end = Date.now() + TURN_MS; !re.test(p.out); ) {
      assert.ok(Date.now() < end && child.exitCode === null, `no ${re} in: ${p.out}`);
      await sleep(50);
    }
    return p.out;
  };
  p.stop = async () => {
    child.kill("SIGKILL");
    await p.ended;
  };
  return p;
}
/** A process that takes the turn for checkout, prints `held`, runs then, and stays. */
const holder = (home, checkout, then = "") => started(["--input-type=module", "-e", `${LIMITS}takeTurn(${JSON.stringify(checkout)});\nconsole.log("held");\n${then}\nsetInterval(() => {}, 1000);`], homeEnv(home));

test("run_limits turn: a second run waits, names the holder once, and goes on when the holder is killed", async () => {
  const home = tempDir(),
    first = holder(home, home);
  let second;
  try {
    await first.until(/^held$/m);
    second = holder(home, TOOLS);
    const line = await second.until(/\n/);
    assert.ok(line.startsWith(`waiting for the test run of pid ${first.child.pid} in ${home} (`), line);
    await sleep(1000); // twenty polls
    assert.equal(second.out, line);
    await first.stop();
    assert.equal(await second.until(/^held$/m), `${line}held\n`);
  } finally {
    await first.stop();
    await second?.stop();
  }
});

test("run_limits turn: a run the holder starts does not wait; the turn is free when the holder ends", () => {
  const home = tempDir();
  const inner = `${LIMITS}takeTurn("inner"); console.log("inner ran");`;
  const outer = `import { spawnSync } from "node:child_process";\n${LIMITS}takeTurn("outer");
const r = spawnSync(process.execPath, ["--input-type=module", "-e", ${JSON.stringify(inner)}], { encoding: "utf8", timeout: ${TURN_MS / 2} });
console.log(r.stdout + r.stderr);`;
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", outer], { env: homeEnv(home), encoding: "utf8", timeout: TURN_MS });
  assert.equal(r.stdout.trim(), "inner ran", r.stderr);
  assert.deepEqual(fs.readdirSync(path.join(home, ".agent-pm-kit")), []);
});

test("run_limits turn: a killed holder's PID that now names another process holds nothing", async () => {
  const home = tempDir();
  write(home, { ".agent-pm-kit/test-run.lock": `${process.pid}\n${home}\n${process.pid} 1\n` }); // this process lives, but did not start at 1
  const run = holder(home, home);
  try {
    assert.equal(await run.until(/\n/), "held\n");
  } finally {
    await run.stop();
  }
});

test("run_limits load: below normal priority, a refusal is no error, git maintenance off beside the caller's own git config", () => {
  const probe = (arg) => {
    const code = `import os from "node:os";\nimport { spawnSync } from "node:child_process";\n${LIMITS}try { os.setPriority(0); } catch {}\nlimitLoad(${arg});
const git = (k) => spawnSync("git", ["config", k], { encoding: "utf8" }).stdout.trim();
const child = Number(spawnSync(process.execPath, ["-p", "os.getPriority()"], { encoding: "utf8" }).stdout);
console.log(JSON.stringify([child, git("maintenance.auto"), git("fixture.own")]));`;
    const r = spawnSync(process.execPath, ["--input-type=module", "-e", code], { env: { ...homeEnv(tempDir()), GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "fixture.own", GIT_CONFIG_VALUE_0: "kept" }, encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout);
  };
  const [priority, ...config] = probe("");
  assert.ok(priority >= os.constants.priority.PRIORITY_BELOW_NORMAL, `priority ${priority}`);
  assert.deepEqual(config, ["false", "kept"]);
  assert.deepEqual(probe('() => { throw new Error("refused"); }').slice(1), ["false", "kept"]);
});

// test_plugin

test("test_plugin turn: a whole suite waits for the holder, named files run at once", async () => {
  const home = tempDir(),
    run = path.join(TOOLS, "test_plugin.mjs");
  const file = path.join(write(home, { "test_one.mjs": 'import { test } from "node:test";\ntest("one", () => {});\n' }), "test_one.mjs");
  const first = holder(home, home);
  const whole = [];
  try {
    await first.until(/^held$/m);
    const named = spawnSync(process.execPath, [run, file], { env: homeEnv(home), encoding: "utf8", timeout: TURN_MS });
    assert.equal(named.status, 0, named.stdout + named.stderr);
    assert.match(named.stdout, /^\S+ pass 1$/m);
    assert.doesNotMatch(named.stdout, /waiting/);
    for (const args of [[run], [run, "--source-only"], [run, "--built"]]) {
      whole.push(started(args, homeEnv(home)));
      assert.match(await whole.at(-1).until(/\n/), /^waiting for the test run of pid /, args.join(" "));
    }
  } finally {
    for (const p of [...whole, first]) await p.stop(); // the waiting ones first: a freed turn would start a suite
  }
});

// Windows ends a node child with its node parent (libuv's job object), not one started through bash, as ci_local starts its steps.
for (const [outermost, nested, skip] of [
  ["test_plugin itself", false, process.platform === "win32" && "its suite dies with it"],
  ["a runner that started test_plugin through bash", true, false],
]) {
  test(`test_plugin turn: ${outermost} is killed alone -> the next run starts its suite only when the old suite ended`, { skip }, async () => {
    const home = tempDir(),
      root = tempDir(),
      T = "plugins/agent-pm-kit/tests";
    for (const f of ["tools/test_plugin.mjs", "tools/run_limits.ts", "tools/repo_cli.ts", "plugins/agent-pm-kit/lib"]) fs.cpSync(path.join(TOOLS, "..", f), path.join(root, f), { recursive: true });
    // Each suite logs its start, and its end once the file `stop` is there.
    write(root, {
      [`${T}/cli/test_x.mjs`]: "",
      "tools/test_repo_tools.mjs": "",
      [`${T}/test_slow.mjs`]: `import fs from "node:fs";
fs.appendFileSync("log", "start\\n");
fs.writeFileSync("suite.pid", String(process.pid));
const end = Date.now() + ${2 * TURN_MS};
const timer = setInterval(() => { if (fs.existsSync("stop") || Date.now() > end) { clearInterval(timer); fs.appendFileSync("log", "end\\n"); } }, 50);\n`,
    });
    const log = () => fs.readFileSync(path.join(root, "log"), "utf8").trim().split("\n");
    const run = path.join(root, "tools", "test_plugin.mjs");
    const first = nested ? holder(home, root, `import { spawn } from "node:child_process";\nspawn(${JSON.stringify(bashExe())}, ["-c", '"$NODE" "$RUN"; true'], { env: { ...process.env, NODE: process.execPath, RUN: ${JSON.stringify(run)} }, stdio: "ignore" });`) : started([run], homeEnv(home));
    let second;
    try {
      for (const end = Date.now() + TURN_MS; !fs.existsSync(path.join(root, "log")); await sleep(50)) assert.ok(Date.now() < end, "the first suite did not start");
      const lock = path.join(home, ".agent-pm-kit", "test-run.lock");
      const joined = () => fs.readFileSync(lock, "utf8").trim().split("\n").length;
      for (const end = Date.now() + TURN_MS; joined() < (nested ? 7 : 5); await sleep(50)) assert.ok(Date.now() < end, "the suite did not join the turn");
      await first.stop();
      assert.ok(process.kill(Number(fs.readFileSync(path.join(root, "suite.pid"), "utf8")), 0), "the old suite outlives its runner");
      second = started([run], homeEnv(home));
      assert.match(await second.until(/\n/), /^waiting for the test run of pid /);
      await sleep(1000); // twenty polls
      assert.deepEqual(log(), ["start"]);
      write(root, { stop: "" });
      await second.ended;
      assert.equal(second.child.exitCode, 0, second.out);
      assert.deepEqual(log(), ["start", "end", "start", "end"]);
    } finally {
      write(root, { stop: "" });
      await first.stop();
      await second?.stop();
    }
  });
}

test("test_plugin suites: a file only one suite has is never left out of the split run", () => {
  const T = "plugins/agent-pm-kit/tests";
  const root = write(tempDir(), Object.fromEntries([`${T}/test_new.mjs`, `${T}/test_hooks.mjs`, `${T}/harness.mjs`, `${T}/cli/test_tool_new.mjs`].map((f) => [f, ""])));
  const planted = suites(root);
  assert.deepEqual(planted.sourceOnly, [`${T}/test_new.mjs`, "tools/test_repo_tools.mjs"]);
  assert.deepEqual(planted.shared, [`${T}/test_hooks.mjs`, `${T}/cli/test_tool_new.mjs`]);
  const { source, built, shared, sourceOnly } = suites();
  assert.deepEqual(new Set([...sourceOnly, ...built]), new Set([...source, ...built]), "every file runs");
  assert.deepEqual(
    sourceOnly.filter((f) => built.includes(f)),
    [],
  );
  assert.ok(built.includes("tools/test_built_plugin.mjs") && !shared.includes("tools/test_built_plugin.mjs"));
  // A case that runs on the source tree only would run nowhere in ci_local: it belongs in a source-only file.
  for (const f of shared) assert.doesNotMatch(fs.readFileSync(path.join(TOOLS, "..", f), "utf8"), /skip: *(PLUGIN !== SOURCE_PLUGIN|BUILT\b)/, f);
});

// ci_local

const FIXTURE = `\
name: fx
on:
  push:
env:
  GREETING: "hi there"  # trailing comment
jobs:
  test-linux:
    strategy:
      matrix:
        os: [a, b]
    steps:
      - uses: actions/checkout@v4
        with:
          node-version: 22
      # whole-line comment
      - run: echo "$GREETING # not a comment" && test "$GREETING" = "hi there"  # comment
      - name: named
        run: echo 'x # y'
  version:
    env:
      JOBVAR: j
    steps:
      - run: test "$JOBVAR" = j
      - run: exit 3
      - run: true
  typecheck:
    steps: []
  node-test:
    steps: []
  built-tree:
    steps: []
  validate:
    steps:
      - run: npm install -g thing
      - run: claude --version
`;
const step = (nn, job, cmd, env = {}) => ({ nn, job, cmd, env });

test("ci_local parse: env, comments, quotes, named steps", () => {
  const { env, jobs } = parse(FIXTURE);
  assert.deepEqual(env, { GREETING: "hi there" });
  assert.deepEqual(
    ["test-linux", "version", "validate"].map((j) => jobs.get(j).steps.length),
    [3, 3, 2],
  );
  assert.equal(jobs.get("test-linux").steps[1].run, 'echo "$GREETING # not a comment" && test "$GREETING" = "hi there"');
  assert.equal(jobs.get("test-linux").steps[2].run, "echo 'x # y'");
});

test("ci_local plan: validate only with claude, its installer dropped", () => {
  const without = plan(FIXTURE, false);
  assert.equal(without.steps.length, 5);
  assert.deepEqual(without.notes, ["skipped: validate (no claude)"]);
  const { steps, notes: none } = plan(FIXTURE, true);
  assert.deepEqual(steps.map((s) => s.cmd).slice(4), ["true", "claude --version"]);
  assert.deepEqual(none, []);
  assert.deepEqual(steps[2].env, { GREETING: "hi there", JOBVAR: "j" });
});

test("ci_local plan: what it cannot run is an error, never a silent skip", () => {
  const one = (run) => `jobs:\n  test-linux:\n    steps:\n      - ${run}\n`;
  for (const [bad, why] of [
    [one("run: |\n          x"), /block scalar/],
    [one("run: echo ${{ matrix.os }}"), /expression/],
    [one("run: 'echo"), /unclosed quote/],
    [one("bogus line"), /not `key: value`/],
    ["jobs:\n  version:\n    steps: []\n", /job `test-linux` not found/],
    [`${FIXTURE}  other:\n    steps: []\n`, /job `other` is neither run nor deliberately skipped/],
  ])
    assert.throws(
      () => plan(bad, true),
      (e) => e instanceof CiError && why.test(e.message),
      String(why),
    );
});

test("ci_local plan: agrees with this repository's ci.yml", () => {
  const { steps } = plan(fs.readFileSync(WORKFLOW, "utf8"), false);
  assert.equal(steps.filter((s) => s.cmd === NODE_SETUP).length, 1, "the Node jobs share one dependency install");
  const sourceRuns = steps.filter((s) => s.cmd === "node tools/test_plugin.mjs" || s.cmd.startsWith("node --test "));
  assert.deepEqual(
    sourceRuns.map((s) => s.job),
    ["node-test"],
    "the source Node suite runs once",
  );
  // GitHub runs both suites whole: every file on both trees.
  assert.deepEqual(
    [SOURCE_SUITE, BUILT_SUITE].map((cmd) => steps.filter((s) => s.cmd === cmd).length),
    [1, 1],
  );
});

test("ci_local plan: the files both suites run stay on the built tree, only when that suite runs too", () => {
  const steps = [step(1, "version", "true"), step(2, "node-test", SOURCE_SUITE), step(3, "built-tree", BUILT_SUITE)];
  const {
    steps: local,
    notes: [note, ...more],
  } = oneTree(steps);
  assert.deepEqual(
    local.map((s) => s.cmd),
    ["true", `${SOURCE_SUITE} --source-only`, BUILT_SUITE],
  );
  assert.deepEqual(more, []);
  assert.match(note, /^left to GitHub ci .*\bhooks\b.*\bcli\/config\b/);
  assert.doesNotMatch(note, /built_plugin|repo_tools|entries/);
  for (const only of ["test_plugin", "build:test"]) assert.deepEqual(oneTree(steps, only), { steps, notes: [] }, only);
  assert.deepEqual(oneTree(steps.slice(0, 2)), { steps: steps.slice(0, 2), notes: [] });
});

test("ci_local turn: the whole CI and a chosen whole suite wait, other --only runs do not", () => {
  const steps = [step(1, "version", "true"), step(2, "node-test", `${SOURCE_SUITE} --source-only`), step(3, "built-tree", BUILT_SUITE)];
  assert.deepEqual(
    [undefined, "true", "test_plugin", "build:test", "no such"].map((only) => needsTurn(steps, only)),
    [true, false, true, true, false],
  );
});

test("ci_local run: verdict lines, logs, --only numbering, old run dirs pruned or reported", async () => {
  const root = tempDir();
  const base = path.join(root, ".tmp", "st", "ci");
  const runs = () =>
    fs
      .readdirSync(base)
      .sort()
      .map((d) => path.join(base, d));
  const { steps, notes: planNotes } = plan(FIXTURE, false);
  const all = await runSteps(steps, planNotes, root, "st", { jobs: 3 });
  const [run1] = runs();
  assert.equal(all.code, 1);
  assert.deepEqual(all.lines.slice(0, 2), [`FAIL 04 exit 3 -> ${path.relative(root, path.join(run1, "04.log"))}`, "skipped: validate (no claude)"]);
  assert.match(all.lines[2], /^ci: 4\/5 pass in \d+s$/);
  assert.deepEqual(fs.readdirSync(run1).sort(), ["01.log", "02.log", "03.log", "04.log", "05.log", "times.txt"]);
  assert.match(fs.readFileSync(path.join(run1, "01.log"), "utf8"), /hi there/);
  assert.match(fs.readFileSync(path.join(run1, "times.txt"), "utf8"), /^04 +\d+\.\ds rc=3 exit 3$/m);

  assert.equal((await runSteps(steps, planNotes, root, "st", { only: "JOBVAR" })).code, 0);
  const [run2, ...more] = runs();
  assert.deepEqual(more, [], "the earlier run dir is pruned");
  assert.notEqual(run2, run1);
  assert.deepEqual(fs.readdirSync(run2).sort(), ["03.log", "times.txt"], "the filter keeps the numbers");

  // An orphan of the earlier run: its working directory is that run dir, which Windows refuses to delete and POSIX does not.
  const holder = spawn(process.execPath, ["-e", "console.log('up'); setTimeout(() => {}, 60000)"], { cwd: run2, stdio: ["ignore", "pipe", "ignore"] });
  try {
    await once(holder.stdout, "data");
    const { code, lines } = await runSteps(steps, planNotes, root, "st", { only: "JOBVAR" });
    assert.equal(code, 0, lines.join("\n"));
    assert.equal(lines.includes(`kept: ${path.relative(root, run2)} (in use)`), process.platform === "win32", lines.join("\n"));
    const [run3, ...rest] = runs().filter((d) => d !== run2);
    assert.deepEqual(rest, []);
    assert.deepEqual(fs.readdirSync(run3).sort(), ["03.log", "times.txt"]);
  } finally {
    holder.kill();
    await once(holder, "exit");
  }
});

test("ci_local run: a failed dependency install skips the Node jobs and says so", async () => {
  const root = write(tempDir(), { "shadow.sh": "npm() { exit 7; }\nbunx() { exit 7; }\n" });
  const env = { BASH_ENV: path.join(root, "shadow.sh") }; // sourced by bash -c: the functions shadow whatever npm or bunx the host has
  const steps = [step(1, "version", "true"), step(2, "typecheck", NODE_SETUP, env), step(3, "typecheck", "echo never")];
  const { code, lines } = await runSteps(steps, [], root, "st");
  assert.equal(code, 1);
  assert.match(lines[0], /^FAIL 02 npm ci --ignore-scripts -> /);
  assert.equal(lines[1], "skipped: Node jobs (npm ci failed)");
  assert.match(lines[2], /^ci: 1\/2 pass in/);
});

// A hung step whose grandchild sits in a process group of its own, as the steps' test runners start theirs.
test("ci_local run: a step past the bound dies with its whole process tree", async () => {
  const root = write(tempDir(), {
    "beat.mjs": "import fs from 'node:fs';\nsetInterval(() => fs.appendFileSync('beat', 'x'), 100);\n",
    "hang.mjs": "import { spawn } from 'node:child_process';\nspawn(process.execPath, ['beat.mjs'], { detached: process.platform !== 'win32', stdio: 'ignore' });\nsetInterval(() => {}, 1000);\n",
  });
  const timeoutS = 10; // long enough for bash + two nodes to start on a loaded host
  const { code, lines } = await runSteps([step(1, "test", '"$NODE" hang.mjs; true', { NODE: process.execPath })], [], root, "st", { timeoutS });
  assert.equal(code, 1);
  assert.match(lines[0], /\(timeout after 10 s\)$/);
  const beat = path.join(root, "beat");
  const size = fs.statSync(beat).size;
  await sleep(1000); // ten beats
  assert.ok(size > 0);
  assert.equal(fs.statSync(beat).size, size, "the hung step's grandchild outlived the timeout");
  const [run] = fs.readdirSync(path.join(root, ".tmp", "st", "ci"));
  assert.match(fs.readFileSync(path.join(root, ".tmp", "st", "ci", run, "01.log"), "utf8"), /ci: timeout after 10 s, killed: /);
});
