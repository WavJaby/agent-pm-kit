import {
  NAME,
  stateRoot
} from "./chunk-7VRE7NCW.mjs";
import {
  configDir
} from "./chunk-I6JFOMWZ.mjs";

// plugins/agent-pm-kit/lib/modules.ts
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
var PLUGIN_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
function setupRecord(state = stateRoot()) {
  try {
    return JSON.parse(fs.readFileSync(path.join(state, "setup.json"), "utf8"));
  } catch {
    return null;
  }
}
var isRecord = (r) => r !== null && typeof r === "object" && !Array.isArray(r);
function manifestOf(root = PLUGIN_ROOT) {
  return JSON.parse(fs.readFileSync(path.join(root, "rules", "modules.json"), "utf8"));
}
function counted(name, m, rec) {
  const e = Object.hasOwn(m, name) ? m[name] : {};
  const offered = Array.isArray(rec.offered) ? rec.offered : [];
  if (e.group !== void 0 && !offered.some((o) => Object.hasOwn(m, o) && m[o].group === e.group)) return e.default === true;
  if (!Object.hasOwn(rec, "modules")) return e.group === void 0;
  return Array.isArray(rec.modules) && rec.modules.includes(name);
}
function moduleOn(name, state = stateRoot(), root = PLUGIN_ROOT) {
  const rec = setupRecord(state);
  const m = manifestOf(root);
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
function claudePreSplitImported(state = stateRoot()) {
  return claudeLinkReaches(state, path.join(state, "rules"));
}
function platformImported(platform, state = stateRoot()) {
  return setupRecord(state)?.platforms?.[platform]?.choice === "import";
}

export {
  setupRecord,
  manifestOf,
  moduleOn,
  claudeImported,
  claudePreSplitImported,
  platformImported
};
//# sourceMappingURL=chunk-CKPJHG5R.mjs.map
