// SPDX-License-Identifier: MIT
// The one place a black-box test picks a tool's implementation: a test names the tool, never a suffix.
import fs from "node:fs";
import path from "node:path";
import { PLUGIN } from "./harness.mjs";

// Python only until their slice lands: a ported tool's tests also call these, so --impl mjs runs them as they are. A name leaves the list with its port; one listed and ported fails.
const PYTHON_ONLY = new Set(["docs_data", "docs_drift", "docs_graph", "docs_landed", "docs_links", "docs_state"]);
const RUN = { mjs: [process.execPath], py: ["uv", "run", "--no-project", "--quiet"] };

/** Command words that start tool `name` of the plugin at root: `const [cmd, ...pre] = tool("lease")`. Looks in tools/ and each skill's scripts/ and tools/; <name>.mjs before <name>.py.
 *  impl (tools/test_plugin.mjs --impl) forces one; a forced one that is missing throws, so the test fails instead of passing on the other implementation. */
export function tool(name, { root = PLUGIN, impl = process.env.AGENT_PM_KIT_TEST_IMPL } = {}) {
  if (impl && !Object.hasOwn(RUN, impl)) throw new Error(`tool ${name}: unknown implementation ${impl}`);
  const skills = path.join(root, "skills");
  const dirs = [path.join(root, "tools"), ...(fs.existsSync(skills) ? fs.readdirSync(skills) : []).flatMap((s) => [path.join(skills, s, "scripts"), path.join(skills, s, "tools")])];
  const ported = dirs.some((d) => fs.existsSync(path.join(d, `${name}.mjs`)));
  if (ported && PYTHON_ONLY.has(name)) throw new Error(`tool ${name}: ported, take it off PYTHON_ONLY`);
  const wanted = PYTHON_ONLY.has(name) ? ["py"] : impl ? [impl] : Object.keys(RUN);
  const homes = dirs.filter((d) => wanted.some((x) => fs.existsSync(path.join(d, `${name}.${x}`))));
  if (homes.length !== 1) throw new Error(`tool ${name} (${wanted.join(" or ")}): ${homes.length ? `in ${homes.join(", ")}` : `not found under ${root}`}`);
  const suffix = wanted.find((x) => fs.existsSync(path.join(homes[0], `${name}.${x}`)));
  return [...RUN[suffix], path.join(homes[0], `${name}.${suffix}`)];
}
