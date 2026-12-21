// plugins/agent-pm-kit/lib/node-guard.ts
var NODE_MIN = 22;
var major = Number(process.versions.node.split(".")[0]);
if (major < NODE_MIN) {
  process.stderr.write(`agent-pm-kit: Node ${NODE_MIN} or newer is required (found v${process.versions.node}); hooks are off until Node is updated: https://nodejs.org
`);
  process.exit(1);
}

// plugins/agent-pm-kit/lib/launch.mjs
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
var TABLE = {
  statusline: ["node", "lib/statusline.mjs"],
  keepalive: ["node", "lib/keepalive.mjs"],
  sample: ["python", "skills/delegation-orchestrator/scripts/quota_sample.py"],
  route: ["python", "skills/delegation-orchestrator/scripts/route.py"],
  "pre-commit": ["sh", "skills/project-docs/hooks/pre-commit"],
  "config-links": ["node", "hooks/config-links.mjs"],
  hook: ["node", "hooks/run.mjs"]
};
var here = path.dirname(fileURLToPath(import.meta.url));
process.env[process.platform === "win32" ? "USERPROFILE" : "HOME"] = path.dirname(here);
var [name, ...args] = process.argv.slice(2);
if (!TABLE[name]) {
  process.stderr.write(`usage: launch.mjs <${Object.keys(TABLE).join("|")}> [args]
`);
  process.exit(2);
}
var root = "";
try {
  root = fs.readFileSync(path.join(here, "root"), "utf8").trim();
} catch {
}
var [runner, rel] = TABLE[name];
var target = root && path.join(root, rel);
if (!target || !fs.existsSync(target)) {
  if (name === "statusline") {
    let model = "";
    try {
      model = JSON.parse(fs.readFileSync(0, "utf8")).model?.display_name ?? "";
    } catch {
    }
    process.stdout.write(model + "\n");
    process.exit(0);
  }
  process.stderr.write(`agent-pm-kit: plugin root unknown or moved (${root || "no pointer"}); start a Claude session to refresh it
`);
  process.exit(1);
}
var argv;
var env = process.env;
var runTool = () => import(pathToFileURL(path.join(root, "lib", "run-tool.mjs")).href);
if (runner === "node") argv = [process.execPath, target, ...args];
else if (runner === "python") argv = (await runTool()).toolArgv(target, args);
else {
  argv = ["sh", target, ...args];
  env = { ...env, AGENT_PM_KIT_UV: (await runTool()).uv() };
}
var r = spawnSync(argv[0], argv.slice(1), { stdio: "inherit", env });
if (r.error) process.stderr.write(`agent-pm-kit: ${argv[0]}: ${r.error.message}
`);
process.exit(r.status ?? 1);
//# sourceMappingURL=launch.mjs.map
