// Run the source suite or, with --built, the hook and CLI suites against .build/plugin.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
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
  "account", "codex_pm", "config", "config_links", "dispatch_log", "docs_snap", "doctor", "hook_errors", "hooks", "language",
  "memory", "notes_stop", "pace", "personal", "project_rules", "project_state", "quota_report_skill", "statusline", "update", "worker_run", "worktree_set",
];
const builtFiles = [...builtSuites.map((suite) => `${TESTS}/test_${suite}.mjs`), "tools/test_built_plugin.mjs"];
const ARTIFACT = path.join(ROOT, ".build", "plugin");
/** Relative path -> content hash of every file in the artifact. */
function artifactFiles() {
  const files = fs.readdirSync(ARTIFACT, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.join(e.parentPath, e.name));
  return new Map(files.map((f) => [path.relative(ARTIFACT, f), createHash("sha256").update(fs.readFileSync(f)).digest("hex")]));
}
const before = built ? artifactFiles() : null;
if (built) {
  env.AGENT_PM_KIT_TEST_ROOT = ARTIFACT;
  env.PYTHONDONTWRITEBYTECODE = "1";
}
const result = spawnSync(process.execPath, ["--test", "--test-concurrency", CONCURRENT_FILES, ...(built ? builtFiles : sourceFiles)], {
  cwd: ROOT,
  env,
  stdio: "inherit",
});
if (result.error) console.error(result.error.message);
process.exitCode = result.status ?? 1;
if (before) {  // release publishes only the tree it tested: a test that writes into it must fail here, not at the tag
  const after = artifactFiles();
  const changed = [...new Set([...before.keys(), ...after.keys()])].filter((f) => before.get(f) !== after.get(f)).sort();
  if (changed.length) {
    console.error(`FAIL the tests changed the built tree: ${changed.join(", ")}`);
    process.exitCode = 1;
  }
}
