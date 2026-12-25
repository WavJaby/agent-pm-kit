// SPDX-License-Identifier: MIT
// The one place a black-box test picks a tool's implementation: a test names the tool, never a suffix.
import fs from "node:fs";
import path from "node:path";
import { PLUGIN } from "./harness.mjs";

// Commands of a half ported tool that run in Python under every --impl; a command leaves the list with its port.
const PYTHON_ONLY = { docs_state: ["rec", "init"] };
const RUN = { mjs: [process.execPath], py: ["uv", "run", "--no-project", "--quiet"] };

/** Command words that start tool `name` of the plugin at root: `const [cmd, ...pre] = tool("lease")`. Looks in tools/ and each skill's scripts/ and tools/; <name>.mjs before <name>.py.
 *  impl (tools/test_plugin.mjs --impl) forces one; a forced one that is missing throws, so the test fails instead of passing on the other implementation.
 *  command: the first argument of the call, for a half ported tool. */
export function tool(name, { root = PLUGIN, impl = process.env.AGENT_PM_KIT_TEST_IMPL, command } = {}) {
  if (impl && !Object.hasOwn(RUN, impl)) throw new Error(`tool ${name}: unknown implementation ${impl}`);
  const skills = path.join(root, "skills");
  const dirs = [path.join(root, "tools"), ...(fs.existsSync(skills) ? fs.readdirSync(skills) : []).flatMap((s) => [path.join(skills, s, "scripts"), path.join(skills, s, "tools")])];
  const wanted = PYTHON_ONLY[name]?.includes(command) ? ["py"] : impl ? [impl] : Object.keys(RUN);
  const homes = dirs.filter((d) => wanted.some((x) => fs.existsSync(path.join(d, `${name}.${x}`))));
  if (homes.length !== 1) throw new Error(`tool ${name} (${wanted.join(" or ")}): ${homes.length ? `in ${homes.join(", ")}` : `not found under ${root}`}`);
  const suffix = wanted.find((x) => fs.existsSync(path.join(homes[0], `${name}.${x}`)));
  return [...RUN[suffix], path.join(homes[0], `${name}.${suffix}`)];
}
