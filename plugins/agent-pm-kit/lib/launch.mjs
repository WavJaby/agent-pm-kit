// SPDX-License-Identifier: MIT
// Stable entry point for everything started outside Claude: scheduled jobs, statusLine, git hooks.
// The plugin root changes per version and old roots are deleted.
// hooks/bootstrap.mjs copies this file to <state>/launch.mjs and writes the current root to <state>/root at each SessionStart. Self-contained: it runs from the state root.
// usage: node <state>/launch.mjs <statusline|keepalive|sample|route|pre-commit|config-links|hook> [args]
// Default: read-only
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

// name -> [runner, path under the plugin root]
const TABLE = {
  statusline: ["node", "lib/statusline.mjs"],
  keepalive: ["node", "lib/keepalive.mjs"],
  sample: ["python", "skills/delegation-orchestrator/scripts/quota_sample.py"],
  route: ["python", "skills/delegation-orchestrator/scripts/route.py"],
  "pre-commit": ["sh", "skills/project-docs/hooks/pre-commit"],
  "config-links": ["node", "hooks/config-links.mjs"],
  hook: ["node", "hooks/run.mjs"],
};

const here = path.dirname(fileURLToPath(import.meta.url));
// This file lives at <home>/.<name>: the tools it starts use the home this state root belongs to. Same value in a real install;
// a job installed under a temp home (tests) then reads and writes that home's state, not the real one. The variable each OS's homedir reads.
process.env[process.platform === "win32" ? "USERPROFILE" : "HOME"] = path.dirname(here);
const [name, ...args] = process.argv.slice(2);
if (!TABLE[name]) {
  process.stderr.write(`usage: launch.mjs <${Object.keys(TABLE).join("|")}> [args]\n`);
  process.exit(2);
}
let root = "";
try { root = fs.readFileSync(path.join(here, "root"), "utf8").trim(); } catch { }
const [runner, rel] = TABLE[name];
const target = root && path.join(root, rel);
// One check covers pointer missing, pointer stale (old root deleted) and an entry this version does not ship.
if (!target || !fs.existsSync(target)) {
  if (name === "statusline") { // the status line must still show something: the model name from its stdin
    let model = "";
    try { model = JSON.parse(fs.readFileSync(0, "utf8")).model?.display_name ?? ""; } catch { }
    process.stdout.write(model + "\n");
    process.exit(0);
  }
  process.stderr.write(`agent-pm-kit: plugin root unknown or moved (${root || "no pointer"}); start a Claude session to refresh it\n`);
  process.exit(1);
}
let argv, env = process.env;
const runTool = () => import(pathToFileURL(path.join(root, "lib", "run-tool.mjs")).href);
if (runner === "node") argv = [process.execPath, target, ...args];
else if (runner === "python") argv = (await runTool()).toolArgv(target, args);
else { // sh scripts start Python tools too: hand them the uv run-tool.mjs resolves (tools.json, then PATH), so one rule finds uv under a minimal PATH (GUI git clients, jobs)
  argv = ["sh", target, ...args];
  env = { ...env, AGENT_PM_KIT_UV: (await runTool()).uv() };
}
const r = spawnSync(argv[0], argv.slice(1), { stdio: "inherit", env });
if (r.error) process.stderr.write(`agent-pm-kit: ${argv[0]}: ${r.error.message}\n`);
process.exit(r.status ?? 1);
