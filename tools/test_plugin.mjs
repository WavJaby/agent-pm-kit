// Run the source suite or, with --built, the hook and CLI suites against .build/plugin.
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const TESTS = "plugins/agent-pm-kit/tests";
const built = process.argv.includes("--built");
// Hook fixtures launch uv and Git under real hook deadlines. Parent suites can also run concurrently in local CI.
const CONCURRENT_FILES = "2";
const env = { ...process.env };
const sourceFiles = [`${TESTS}/*.mjs`];
// Hook and CLI subprocesses use the artifact. Module imports and fixtures come from the checkout.
const builtSuites = [
  "account", "config", "config_links", "dispatch_log", "docs_snap", "doctor", "hook_errors", "hooks", "language",
  "memory", "notes_stop", "pace", "personal", "project_state", "quota_report_skill", "statusline", "update", "worker_run",
];
const builtFiles = [...builtSuites.map((suite) => `${TESTS}/test_${suite}.mjs`), "tools/test_built_plugin.mjs"];
if (built) {
  env.AGENT_PM_KIT_TEST_ROOT = path.join(ROOT, ".build", "plugin");
  env.PYTHONDONTWRITEBYTECODE = "1";
}
const result = spawnSync(process.execPath, ["--test", "--test-concurrency", CONCURRENT_FILES, ...(built ? builtFiles : sourceFiles)], {
  cwd: ROOT,
  env,
  stdio: "inherit",
});
if (result.error) console.error(result.error.message);
process.exitCode = result.status ?? 1;
