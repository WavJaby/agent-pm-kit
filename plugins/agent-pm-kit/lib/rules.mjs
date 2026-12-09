// SPDX-License-Identifier: MIT
// Identity of the installed rule set: sha256 over name NUL bytes NUL per core rules/*.md (sorted), then rules/modules.json, then modules/<name>.md per chosen module the manifest lists (sorted).
// tools/setup.py rules_sha computes the same (tests/test_parity.py); setup records it in <state>/setup.json with the chosen modules. bootstrap: texts changed in an unchanged set -> `setup.py sync` (no nudge); set changed -> nudge once.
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

/** True when root ships the rule set setup.json rec installed: rec.offered == the manifest's module names (no new module question) and rec.installed == core names + rec.modules in manifest order.
 *  Then only texts changed: `setup.py sync` applies them and no setup nudge is due. tools/setup.py set_unchanged decides the same (tests/test_parity.py). */
export function setUnchanged(root, rec) {
  if (!["installed", "modules", "offered"].every((k) => Array.isArray(rec?.[k]))) return false;
  const dir = path.join(root, "rules");
  const offered = Object.keys(JSON.parse(fs.readFileSync(path.join(dir, "modules.json"), "utf8")));
  const core = fs.readdirSync(dir).filter((f) => f.endsWith(".md")).sort().map((f) => f.slice(0, -3));
  const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
  return same(rec.offered, offered) && same(rec.installed, [...core, ...offered.filter((m) => rec.modules.includes(m))]);
}

/** Installed names (setup.json rec.installed) whose <state>/rules copy differs from root's file (missing copy included); kept names and names root no longer ships are left out. */
export function staleCopies(root, state, rec) {
  if (!Array.isArray(rec?.installed)) return [];
  const keep = new Set(Array.isArray(rec.keep) ? rec.keep : []);
  const read = (f) => { try { return fs.readFileSync(f); } catch { return null; } };
  return rec.installed.filter((n) => {
    if (keep.has(n)) return false;
    const src = read(path.join(root, "rules", `${n}.md`)) ?? read(path.join(root, "rules", "modules", `${n}.md`)); // = setup.py source_file
    if (src === null) return false;
    const copy = read(path.join(state, "rules", `${n}.md`));
    return copy === null || !copy.equals(src);
  });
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
