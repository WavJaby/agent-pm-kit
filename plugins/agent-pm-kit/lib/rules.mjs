// SPDX-License-Identifier: MIT
// Identity of the shipped rule set: sha256 over name NUL bytes NUL per rules/*.md, sorted by name. tools/setup.py rules_sha computes the same (tests/test_parity.py);
// setup records it in <state>/setup.json, bootstrap compares it to nudge once per version when the rules changed.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export function rulesSha(root) {
  const dir = path.join(root, "rules");
  const h = crypto.createHash("sha256");
  for (const n of fs.readdirSync(dir).filter((f) => f.endsWith(".md")).sort()) {
    h.update(Buffer.from(n + "\0"));
    h.update(fs.readFileSync(path.join(dir, n)));
    h.update(Buffer.from("\0"));
  }
  return h.digest("hex");
}
