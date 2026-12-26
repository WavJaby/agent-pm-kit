import {
  configDir2 as configDir
} from "./chunk-G4PVGOS6.mjs";
import {
  PLUGIN_ROOT
} from "./chunk-5IZVCS4I.mjs";
import {
  NAME,
  stateRoot
} from "./chunk-2PWBDHSI.mjs";

// plugins/agent-pm-kit/lib/modules.ts
import fs from "node:fs";
import path from "node:path";
function setupRecord(state = stateRoot()) {
  try {
    return JSON.parse(fs.readFileSync(path.join(state, "setup.json"), "utf8"));
  } catch {
    return null;
  }
}
var isRecord = (r) => r !== null && typeof r === "object" && !Array.isArray(r);
function manifestOf(root = PLUGIN_ROOT, modDir = path.join(root, "rules")) {
  return JSON.parse(fs.readFileSync(path.join(modDir, "modules.json"), "utf8"));
}
function counted(name, m, rec) {
  const e = Object.hasOwn(m, name) ? m[name] : {};
  const offered = Array.isArray(rec.offered) ? rec.offered : [];
  if (e.group !== void 0 && !offered.some((o) => Object.hasOwn(m, o) && m[o].group === e.group)) return e.default === true;
  if (!Object.hasOwn(rec, "modules")) return e.group === void 0;
  return Array.isArray(rec.modules) && rec.modules.includes(name);
}
function moduleOn(name, state = stateRoot(), root = PLUGIN_ROOT, m = manifestOf(root)) {
  const rec = setupRecord(state);
  if (!isRecord(rec) || !Object.hasOwn(rec, "modules")) return counted(name, m, {});
  return rec.choice === "import" && counted(name, m, rec);
}
function claudeLinkReaches(_state, target) {
  try {
    const link = fs.realpathSync(path.join(configDir(), "rules", NAME));
    const actual = fs.realpathSync(target);
    const key = (p) => process.platform === "win32" ? path.normalize(p).toLowerCase() : path.normalize(p);
    return key(link) === key(actual);
  } catch {
    return false;
  }
}
function claudeImported(state = stateRoot()) {
  return claudeLinkReaches(state, path.join(state, "rules", "shared"));
}
function platformImported(platform, state = stateRoot()) {
  return setupRecord(state)?.platforms?.[platform]?.choice === "import";
}

export {
  manifestOf,
  counted,
  moduleOn,
  claudeImported,
  platformImported
};
//# sourceMappingURL=chunk-BZ65AQKH.mjs.map
