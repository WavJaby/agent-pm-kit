// Run the source suite or, with --built, the hook and CLI suites against .build/plugin.
// usage: node tools/test_plugin.mjs [--built | --source-only] [--runtime node|bun] [test files]
// --source-only: the source suite without the files the built suite also runs (ci_local.ts, beside a --built run).
// Whole suites run one at a time per OS user (run_limits.ts); named files start at once.
// Default: mutating
import { execSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { isMain } from "./repo_cli.ts";
import { joinTurn, limitLoad, takeTurn } from "./run_limits.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const TESTS = "plugins/agent-pm-kit/tests";
// Hook fixtures launch Node and Git under real hook deadlines. Parent suites can also run concurrently in local CI.
const CONCURRENT_FILES = "2";
// Hook and CLI subprocesses use the artifact. Module imports and fixtures come from the checkout.
const builtSuites = [
  "account",
  "codex_pm",
  "config",
  "config_links",
  "dispatch_log",
  "docs_snap",
  "doctor",
  "hook_errors",
  "hooks",
  "lang",
  "language",
  "memory",
  "notes_stop",
  "pace",
  "personal",
  "plugin_root",
  "project_rules",
  "project_state",
  "quota_report_data",
  "quota_report_skill",
  "quota_sample",
  "run_tool",
  "statusline",
  "update",
  "worker_run",
  "worktree_set",
];
/** Test files of each suite, relative to root: { source, built, cli, shared: in both, sourceOnly: the rest of source }. A new file is in source, and in built too when under cli/ or named in builtSuites. */
export function suites(root = ROOT) {
  const tests = (dir) =>
    fs
      .readdirSync(path.join(root, dir))
      .filter((f) => /^test_.*\.mjs$/.test(f))
      .sort()
      .map((f) => `${dir}/${f}`);
  const cli = tests(`${TESTS}/cli`); // black-box tests through tests/tool.mjs
  const source = [...tests(TESTS), ...cli, "tools/test_repo_tools.mjs"];
  const built = [...builtSuites.map((suite) => `${TESTS}/test_${suite}.mjs`), ...cli, "tools/test_built_plugin.mjs"];
  return { source, built, cli, shared: source.filter((f) => built.includes(f)), sourceOnly: source.filter((f) => !built.includes(f)) };
}
const ARTIFACT = path.join(ROOT, ".build", "plugin");
/** Relative path -> content hash of every file in the artifact. */
function artifactFiles() {
  const files = fs
    .readdirSync(ARTIFACT, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => path.join(e.parentPath, e.name));
  return new Map(files.map((f) => [path.relative(ARTIFACT, f), createHash("sha256").update(fs.readFileSync(f)).digest("hex")]));
}

async function main() {
  const {
    values: { built, "source-only": sourceOnly, runtime },
    positionals,
  } = parseArgs({
    options: { built: { type: "boolean", default: false }, "source-only": { type: "boolean", default: false }, runtime: { type: "string" } },
    allowPositionals: true,
  });
  if (runtime && runtime !== "node" && runtime !== "bun") throw new Error(`--runtime: expected node or bun, got ${runtime}`);
  if (sourceOnly && (built || positionals.length || runtime)) throw new Error("--source-only takes neither --built, --runtime nor test files");
  limitLoad();
  if (!positionals.length) takeTurn(ROOT);
  const before = built ? artifactFiles() : null;
  const env = { ...process.env }; // after limitLoad and takeTurn: both add to it
  if (built) env.AGENT_PM_KIT_TEST_ROOT = ARTIFACT;
  if (runtime === "bun") {
    env.AGENT_PM_KIT_TEST_BUN = execSync("bun -p process.execPath", { encoding: "utf8" }).trim(); // through a shell: npm installs bun.cmd on Windows, which spawn cannot start; the tests start the binary
    env.BUN_RUNTIME_TRANSPILER_CACHE_PATH = "0"; // keep bun's transpiler cache out of temp test homes
  } else delete env.AGENT_PM_KIT_TEST_BUN;
  const files = positionals.length ? positionals : suites()[runtime === "bun" ? "cli" : built ? "built" : sourceOnly ? "sourceOnly" : "source"];
  const runner = spawn(process.execPath, ["--test", "--test-concurrency", CONCURRENT_FILES, ...files], {
    cwd: ROOT,
    env,
    stdio: "inherit",
  });
  const ended = once(runner, "exit"); // rejects when node cannot start
  if (!positionals.length && runner.pid) joinTurn(runner.pid); // it outlives this process when that is killed
  process.exitCode = (await ended)[0] ?? 1;
  if (before) {
    // release publishes only the tree it tested: a test that writes into it must fail here, not at the tag
    const after = artifactFiles();
    const changed = [...new Set([...before.keys(), ...after.keys()])].filter((f) => before.get(f) !== after.get(f)).sort();
    if (changed.length) {
      console.error(`FAIL the tests changed the built tree: ${changed.join(", ")}`);
      process.exitCode = 1;
    }
  }
}

if (isMain(import.meta.url)) await main();
