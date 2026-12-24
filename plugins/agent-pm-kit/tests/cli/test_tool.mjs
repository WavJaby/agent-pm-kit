// SPDX-License-Identifier: MIT
// tests/tool.mjs: which implementation runs, observed from the process it starts. Fake plugin roots; impl is always passed, so --impl on this run changes nothing.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { withHome } from "../harness.mjs";
import { tool } from "../tool.mjs";

const PY = 'import sys\nprint("py " + " ".join(sys.argv[1:]))\n';
const MJS = 'console.log("mjs " + process.argv.slice(2).join(" "));\n';
const TOOL = fileURLToPath(new URL("../tool.mjs", import.meta.url));
const RUNNER = fileURLToPath(new URL("../../../../tools/test_plugin.mjs", import.meta.url));

const withRoot = (files, fn) => withHome((h) => {
  for (const [rel, text] of Object.entries(files)) h.write(`root/${rel}`, text);
  const root = path.join(h.home, "root");
  const said = (impl) => {
    const [cmd, ...pre] = tool("demo", { root, impl });
    const r = h.exec(cmd, [...pre, "a", "b"]);
    assert.equal(r.rc, 0, r.err);
    return r.out.trim();
  };
  return fn({ ...h, root, said });
});

test("tool: only .py -> Python", () => withRoot({ "skills/s/scripts/demo.py": PY }, ({ said }) => assert.equal(said(""), "py a b")));
test("tool: only .mjs -> Node", () => withRoot({ "tools/demo.mjs": MJS }, ({ said }) => assert.equal(said(""), "mjs a b")));
test("tool: both -> Node; forced -> the forced one", () => withRoot({ "skills/s/tools/demo.py": PY, "skills/s/tools/demo.mjs": MJS }, ({ said }) => {
  assert.equal(said(""), "mjs a b");
  assert.equal(said("py"), "py a b");
  assert.equal(said("mjs"), "mjs a b");
}));
test("tool: forced and missing, absent, in two directories, unknown implementation -> throws", () => withRoot({ "tools/demo.py": PY, "tools/two.py": PY, "skills/s/scripts/two.py": PY }, ({ root }) => {
  assert.throws(() => tool("demo", { root, impl: "mjs" }), /tool demo \(mjs\): not found/);
  assert.throws(() => tool("none", { root, impl: "" }), /tool none \(mjs or py\): not found/);
  assert.throws(() => tool("two", { root, impl: "" }), /tool two .*: in /);
  assert.throws(() => tool("demo", { root, impl: "rb" }), /unknown implementation rb/);
}));

test("tools/test_plugin.mjs --impl reaches tool(): forced py passes, forced and missing mjs fails the run", () => withRoot({ "tools/demo.py": PY }, ({ write, root }) => {
  const file = write("test_probe.mjs", `import { test } from "node:test";\nimport { tool } from ${JSON.stringify(pathToFileURL(TOOL).href)};\ntest("probe", () => { console.log(tool("demo", { root: ${JSON.stringify(root)} })[0]); });\n`);
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT; // set in this child of `node --test`; inherited, the inner runner reports to it and prints nothing
  const run = (impl) => spawnSync(process.execPath, [RUNNER, "--impl", impl, file], { env, encoding: "utf8" });
  const py = run("py");
  assert.equal(py.status, 0, py.stdout + py.stderr);
  const mjs = run("mjs");
  assert.equal(mjs.status, 1, mjs.stdout + mjs.stderr);
  assert.match(mjs.stdout, /tool demo \(mjs\): not found/);
}));
