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

/** Worker rule set, the text a native pm-kit worker agent gets in place of CLAUDE.md: rules/worker.md + each module of rules/modules.json (manifest order) whose binds is workers | all and that is on for this person (moduleOn).
 *  worker.md always: it is the worker contract (role table), also pasted into a non-Claude worker's brief whatever the module choice. Parts joined by a blank line. */
export function workerRules(root, on) {
  const dir = path.join(root, "rules");
  const parts = [fs.readFileSync(path.join(dir, "worker.md"), "utf8").trim()];
  const listed = JSON.parse(fs.readFileSync(path.join(dir, "modules.json"), "utf8"));
  for (const [name, m] of Object.entries(listed)) if ((m.binds === "workers" || m.binds === "all") && on(name)) parts.push(fs.readFileSync(path.join(dir, "modules", `${name}.md`), "utf8").trim());
  return parts.join("\n\n");
}
