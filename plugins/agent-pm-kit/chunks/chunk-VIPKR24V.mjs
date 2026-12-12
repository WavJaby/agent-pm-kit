import {
  manifestOf
} from "./chunk-UHX7G33O.mjs";

// plugins/agent-pm-kit/lib/rules.mjs
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
var AUDIENCES = ["shared", "pm", "worker"];
var BINDS_DIR = { all: "shared", pm: "pm", workers: "worker" };
function coreRules(root) {
  const files = AUDIENCES.flatMap((a) => {
    const dir = path.join(root, "rules", a);
    return fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith(".md")).map((f) => [`${a}/${f.slice(0, -3)}`, path.join(dir, f)]) : [];
  });
  return files.sort(([a], [b]) => a < b ? -1 : 1);
}
function rulesSha(root, modules = []) {
  const dir = path.join(root, "rules");
  const h = crypto.createHash("sha256");
  const put = (name, file) => {
    h.update(Buffer.from(name + "\0"));
    h.update(fs.readFileSync(file));
    h.update(Buffer.from("\0"));
  };
  for (const [n, f] of coreRules(root)) put(`${n}.md`, f);
  const manifest = path.join(dir, "modules.json");
  put("modules.json", manifest);
  const listed = JSON.parse(fs.readFileSync(manifest, "utf8"));
  for (const m of [...new Set(modules)].filter((m2) => Object.hasOwn(listed, m2)).sort()) put(`modules/${m}.md`, path.join(dir, "modules", `${m}.md`));
  return h.digest("hex");
}
function setUnchanged(root, rec) {
  if (!["installed", "modules", "offered"].every((k) => Array.isArray(rec?.[k]))) return false;
  const listed = manifestOf(root);
  const offered = Object.keys(listed);
  const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
  return same(rec.offered, offered) && same(rec.installed, [...coreRules(root).map(([n]) => n), ...offered.filter((m) => rec.modules.includes(m)).map((m) => `${BINDS_DIR[listed[m].binds]}/${m}`)]);
}
function staleCopies(root, state, rec) {
  if (!Array.isArray(rec?.installed) || preSplit(rec)) return [];
  const keep = new Set(Array.isArray(rec.keep) ? rec.keep : []);
  const read = (f) => {
    try {
      return fs.readFileSync(f);
    } catch {
      return null;
    }
  };
  return rec.installed.filter((n) => {
    if (keep.has(n)) return false;
    const src = read(path.join(root, "rules", `${n}.md`)) ?? read(path.join(root, "rules", "modules", `${n.split("/").at(-1)}.md`));
    if (src === null) return false;
    const copy = read(path.join(state, "rules", `${n}.md`));
    return copy === null || !copy.equals(src);
  });
}
function preSplit(rec) {
  if (rec === null || typeof rec !== "object") return false;
  const platforms = Object.values(rec.platforms ?? {});
  const lists = Object.hasOwn(rec, "installed") ? [rec.installed, ...platforms.filter((p) => p?.choice === "import").map((p) => p.rules)] : [rec.rules, rec.modules, ...platforms.map((p) => p?.rules)];
  return lists.filter(Array.isArray).flat().some((n) => typeof n === "string" && !n.includes("/"));
}
function nativeRuleFiles(root, state, rec, on) {
  const rules = workerRules(root, state, rec, { reached: false, on });
  if (preSplit(rec) && fs.existsSync(path.join(state, "rules", "worker.md"))) {
    const dir = path.join(state, "rules");
    const shared = audienceRules(root, state, "shared", on).map(({ file }) => path.join(dir, path.basename(file))).filter((file) => fs.existsSync(file));
    return [.../* @__PURE__ */ new Set([...rules.map(({ file }) => file), ...shared])];
  }
  return rules.map(({ file }) => file);
}
var part = (file) => ({ file, text: fs.readFileSync(file, "utf8").trim() });
function audienceRules(root, state, audience, on) {
  const listed = manifestOf(root);
  const dir = path.join(state, "rules", audience);
  let names = [];
  try {
    names = fs.readdirSync(dir).filter((f) => f.endsWith(".md")).sort();
  } catch {
  }
  if (names.length) return names.filter((f) => !Object.hasOwn(listed, f.slice(0, -3)) || on(f.slice(0, -3))).map((f) => part(path.join(dir, f)));
  const core = coreRules(root).filter(([n]) => n.startsWith(`${audience}/`)).map(([, f]) => part(f));
  return [...core, ...Object.keys(listed).filter((n) => BINDS_DIR[listed[n].binds] === audience && on(n)).map((n) => part(path.join(root, "rules", "modules", `${n}.md`)))];
}
function workerRules(root, state, rec, { reached, on }) {
  if (preSplit(rec)) {
    if (reached) return [];
    const listed = manifestOf(root);
    const flat = ["worker", ...Object.keys(listed).filter((n) => listed[n].binds !== "pm" && on(n))].map((n) => path.join(state, "rules", `${n}.md`));
    if (fs.existsSync(flat[0])) return flat.filter((f) => fs.existsSync(f)).map(part);
  }
  return [...audienceRules(root, state, "worker", on), ...reached ? [] : audienceRules(root, state, "shared", on)];
}
var NOTE_MAX = 9e3;
function fitRules(parts, max) {
  const all = parts.map((p) => p.text).join("\n\n");
  if (all.length <= max) return all;
  const line = (files) => `Rules past the note limit, read first: ${files.join(", ")}`;
  let room = max - line(parts.map((p) => p.file)).length;
  const inline = parts.filter((p) => {
    const fits = p.text.length + 2 <= room;
    if (fits) room -= p.text.length + 2;
    return fits;
  });
  return [...inline.map((p) => p.text), line(parts.filter((p) => !inline.includes(p)).map((p) => p.file))].join("\n\n");
}

export {
  rulesSha,
  setUnchanged,
  staleCopies,
  preSplit,
  nativeRuleFiles,
  audienceRules,
  workerRules,
  NOTE_MAX,
  fitRules
};
//# sourceMappingURL=chunk-VIPKR24V.mjs.map
