// SPDX-License-Identifier: MIT
// tests/tool.mjs on fake plugin roots: the tool it finds runs; none or two is an error, not a guess.
import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { withHome } from "../harness.mjs";
import { tool } from "../tool.mjs";

const MJS = 'console.log("mjs " + process.argv.slice(2).join(" "));\n';
const withRoot = (files, fn) =>
  withHome((h) => {
    for (const rel of files) h.write(`root/${rel}`, MJS);
    return fn({ ...h, root: path.join(h.home, "root") });
  });

test("tool: found in tools/, a skill's scripts/ or its tools/, and runs with Node", () => {
  for (const rel of ["tools/demo.mjs", "skills/s/scripts/demo.mjs", "skills/s/tools/demo.mjs"])
    withRoot([rel], ({ exec, root }) => {
      const [cmd, ...pre] = tool("demo", root),
        r = exec(cmd, [...pre, "a", "b"]);
      assert.deepEqual([r.rc, r.out.trim()], [0, "mjs a b"], r.err);
    });
});
test("tool: absent or in two directories -> throws", () =>
  withRoot(["tools/two.mjs", "skills/s/scripts/two.mjs"], ({ root }) => {
    assert.throws(() => tool("none", root), /tool none: not found/);
    assert.throws(() => tool("two", root), /tool two: in /);
  }));
