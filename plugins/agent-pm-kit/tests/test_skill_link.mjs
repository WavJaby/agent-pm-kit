// SPDX-License-Identifier: MIT
// A skill script run through a link to its skill dir (Codex: ~/.agents/skills/<skill> -> repo) finds the plugin's lib: an entry that resolves it from the link's path fails.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { PLUGIN, withHome } from "./harness.mjs";

test("route --help through a dir link", () =>
  withHome((h) => {
    const link = path.join(h.home, "skills", "delegation-orchestrator");
    fs.mkdirSync(path.dirname(link));
    fs.symlinkSync(path.join(PLUGIN, "skills", "delegation-orchestrator"), link, "junction"); // rmSync removes the link, never its target
    const r = h.run(path.join(link, "scripts", "route.mjs"), ["--help"], { cwd: h.home });
    assert.equal(r.rc, 0, r.err);
    assert.match(r.out, /^usage: route rank KIND /);
  }));
