// SPDX-License-Identifier: MIT
// The one place a black-box test finds a tool: a test names the tool, never its directory.
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { PLUGIN } from "./harness.mjs";

const BUN = process.env.AGENT_PM_KIT_TEST_BUN; // path of the bun binary (tools/test_plugin.mjs --runtime bun)
export const RUNTIME = BUN ? "bun" : "node";

/** Command words that start tool `name` of the plugin at root: `const [cmd, ...pre] = tool("lease")`. Looks in tools/ and each skill's scripts/ and tools/. */
export function tool(name, root = PLUGIN, { preload } = {}) {
  const skills = path.join(root, "skills");
  const dirs = [path.join(root, "tools"), ...(fs.existsSync(skills) ? fs.readdirSync(skills) : []).flatMap((s) => [path.join(skills, s, "scripts"), path.join(skills, s, "tools")])];
  const files = dirs.map((d) => path.join(d, `${name}.mjs`)).filter((f) => fs.existsSync(f));
  if (files.length !== 1) throw new Error(`tool ${name}: ${files.length ? `in ${files.join(", ")}` : `not found under ${root}`}`);
  const pre = preload ? (RUNTIME === "bun" ? ["--preload", preload] : ["--import", pathToFileURL(preload).href]) : [];
  return [BUN || process.execPath, ...pre, files[0]];
}
