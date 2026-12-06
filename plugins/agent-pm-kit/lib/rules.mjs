// SPDX-License-Identifier: MIT
// Identity of the installed rule set: sha256 over name NUL bytes NUL per core rules/*.md (sorted), then rules/modules.json, then modules/<name>.md per chosen module the manifest lists (sorted).
// tools/setup.py rules_sha computes the same (tests/test_parity.py); setup records it in <state>/setup.json with the chosen modules, bootstrap compares it to nudge once per version when the set changed.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export function rulesSha(root, modules = []) {
  const dir = path.join(root, "rules");
  const h = crypto.createHash("sha256");
  const put = (name, file) => {
    h.update(Buffer.from(name + "\0"));
    h.update(fs.readFileSync(file));
    h.update(Buffer.from("\0"));
  };
  for (const n of fs.readdirSync(dir).filter((f) => f.endsWith(".md")).sort()) put(n, path.join(dir, n));
  const manifest = path.join(dir, "modules.json");
  put("modules.json", manifest);
  const listed = JSON.parse(fs.readFileSync(manifest, "utf8"));
  for (const m of [...new Set(modules)].filter((m) => Object.hasOwn(listed, m)).sort()) put(`modules/${m}.md`, path.join(dir, "modules", `${m}.md`));
  return h.digest("hex");
}
