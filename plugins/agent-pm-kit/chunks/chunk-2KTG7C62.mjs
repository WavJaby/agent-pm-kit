import {
  hookHandler,
  olderText,
  platformRecord
} from "./chunk-T6M2CWKD.mjs";
import {
  Refusal,
  byText,
  installedPath,
  isDir,
  isFile,
  manifest,
  mdFiles,
  ownShared,
  personalIndex,
  readBytes,
  recordedModules,
  sharedDelivered,
  sourceFile,
  writeSet
} from "./chunk-7GVNUOU6.mjs";
import {
  findExecutable
} from "./chunk-E4ME4FE5.mjs";
import {
  configDir,
  userFiles
} from "./chunk-G4PVGOS6.mjs";
import {
  NAME,
  antigravityHomes,
  home,
  stateRoot
} from "./chunk-2PWBDHSI.mjs";

// plugins/agent-pm-kit/lib/platform/antigravity-setup.ts
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { isDeepStrictEqual as equal } from "node:util";
var MAX = 24e3;
var PERSONAL = "personal";
var PREFIX = `${NAME}-`;
var root = () => path.dirname(configDir());
var rulesDir = () => path.join(configDir(), "rules");
var sha = (data) => crypto.createHash("sha256").update(data).digest("hex");
var importText = (rule) => `---
trigger: always_on
---

@[${rule}](${path.resolve(rule === PERSONAL ? personalIndex() : installedPath(`shared/${rule}`)).replaceAll(path.sep, "/")})
`;
function ruleFiles(delivered = sharedDelivered(recordedModules())) {
  const recorded = Object.values(platformRecord("antigravity")?.files ?? {}), wanted = [...delivered, PERSONAL];
  const there = mdFiles(rulesDir()).map((f) => path.basename(f, ".md")).filter((n) => n.startsWith(PREFIX)).map((n) => n.slice(PREFIX.length));
  return [.../* @__PURE__ */ new Set([...wanted, ...Object.keys(manifest()), ...there])].sort(byText).map((rule) => {
    const file = path.join(rulesDir(), `${PREFIX}${rule}.md`), data = readBytes(file), text = importText(rule);
    const status = data === null ? "absent" : data.equals(Buffer.from(text)) || recorded.includes(sha(data)) ? "ours" : "conflict";
    return { rule, path: file, status, want: wanted.includes(rule) ? text : null };
  });
}
function check(mods, keep) {
  const state = path.resolve(stateRoot()), own = ownShared();
  if (/[)\r\n]/.test(state)) throw new Refusal(`${state} holds ")" or a line break: Antigravity's include @[label](path) would end the path there and load nothing; answer skip for Antigravity (the import needs a home path without ")")`);
  const loads = sharedDelivered(mods).map((rule) => {
    const name = `shared/${rule}`, copy = installedPath(name);
    return { rule, size: fs.statSync(own.includes(rule) || keep.includes(name) && isFile(copy) ? copy : sourceFile(name)).size };
  });
  const big = loads.filter((x) => x.size > MAX).map((x) => `${x.rule}.md (${x.size} B)`);
  if (big.length) throw new Refusal(`over Antigravity's ${MAX} B per-file cap (would be truncated): ${big.join(", ")}`);
  return {
    conflicts: ruleFiles().filter((f) => f.status === "conflict" && f.want !== null).map((f) => ({ path: f.path, status: f.status, detail: "not ours: never replaced; move it aside, then rerun" })),
    report: { agy_bytes: loads.reduce((n, x) => n + x.size, 0) }
  };
}
function deliver(delivered) {
  if (!isDir(root()) || delivered.some((r) => !isFile(installedPath(`shared/${r}`)))) return { written: [], entry: {} };
  const files = ruleFiles(delivered).filter((f) => f.status !== "conflict"), written = writeSet(files.map((f) => [f.path, f.want]));
  return { written, entry: { dir: root(), files: Object.fromEntries(files.flatMap((f) => f.want === null ? [] : [[path.basename(f.path), sha(f.want)]])) } };
}
function compare() {
  const own = ownShared(), rec = platformRecord("antigravity");
  return {
    present: true,
    dir: root(),
    files: ruleFiles().map(({ want: _, ...f }) => ({ ...f, ...own.includes(f.rule) ? { own: true } : {} })),
    older_pm_kit: olderText(userFiles()),
    recorded: rec ? { choice: rec.choice ?? null, rules: rec.rules ?? null } : null
  };
}
function agyPath() {
  const { exe, shim } = findExecutable("agy", { toolsJson: true });
  const installed = process.platform === "win32" ? path.join(process.env.LOCALAPPDATA || path.join(home(), "AppData", "Local"), "agy", "bin", "agy.exe") : path.join(home(), ".local", "bin", "agy");
  return exe ?? shim ?? (isFile(installed) ? installed : null);
}
var EVENTS = ["SessionStart", "PreInvocation", "PreToolUse", "PostToolUse", "Stop"];
var TOOL_EVENTS = ["PreToolUse", "PostToolUse"];
var hooks = () => Object.fromEntries(
  EVENTS.map((e) => {
    const handler = hookHandler("antigravity", e);
    return [e, [TOOL_EVENTS.includes(e) ? { matcher: "", hooks: [handler] } : handler]];
  })
);
function editHooks(doc, was, remove) {
  const now = doc[NAME], recorded = was !== void 0 && equal(now, was), mine = hooks();
  if (remove) {
    if (recorded) delete doc[NAME];
    return { row: { status: recorded ? "removed" : "absent" }, mine: void 0, changed: recorded };
  }
  if (equal(now, mine)) return { row: { status: "same" }, mine, changed: false };
  if (Object.hasOwn(doc, NAME) && !recorded) return { conflict: `${NAME} key exists and was not written by setup` };
  doc[NAME] = mine;
  return { row: { status: recorded ? "replaced" : "added" }, mine, changed: true };
}
var setup = {
  name: "antigravity",
  present: () => isDir(root()),
  userFiles,
  targets: () => ruleFiles().map((f) => f.path),
  compare,
  check,
  deliver,
  owned: () => ruleFiles().map(({ path: file, status }) => ({ path: file, status })),
  hookHomes: antigravityHomes,
  // T3 Code reads only its instance's file
  hookFile: (home2) => path.join(home2, "config", "hooks.json"),
  editHooks
};

export {
  agyPath,
  setup
};
//# sourceMappingURL=chunk-2KTG7C62.mjs.map
