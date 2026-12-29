import {
  PLUGIN_ROOT
} from "./chunk-5IZVCS4I.mjs";
import {
  hookErrorLog,
  hookErrorMark,
  projectRoot
} from "./chunk-2PWBDHSI.mjs";

// plugins/agent-pm-kit/lib/hook-errors.ts
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
var KEEP = 200;
var MSG_MAX = 300;
var FRAME_MAX = 200;
var PLUGIN_JSON = join(PLUGIN_ROOT, ".claude-plugin", "plugin.json");
var hookCwd;
function setHookCwd(cwd) {
  hookCwd = cwd || void 0;
}
function currentProject() {
  try {
    return projectRoot(hookCwd || process.cwd()) ?? "";
  } catch {
    return "";
  }
}
function hookError(hook, e) {
  let msg = "";
  let logged = false;
  try {
    msg = oneLine(e?.message ?? e).slice(0, MSG_MAX);
    append(hookErrorLog(), `${JSON.stringify({ t: (/* @__PURE__ */ new Date()).toISOString(), hook, msg, frame: frameOf(e).slice(0, FRAME_MAX), version: pluginVersion(), project: currentProject() })}
`);
    logged = true;
  } catch {
  }
  try {
    process.stderr.write(`${hook} hook: ${msg} (ignored${logged ? `; logged to ${hookErrorLog()}` : "; log not written"})
`);
  } catch {
  }
}
function unreportedHookErrors() {
  const mark = readMark();
  const fresh = parseRows(readLog()).filter((r) => r.t > mark);
  if (!fresh.length) return void 0;
  return { rows: fresh, newest: fresh.reduce((m, r) => r.t > m ? r.t : m, ""), floor: fresh.length >= KEEP };
}
function markHookErrorsReported(t) {
  mkdirSync(dirname(hookErrorMark()), { recursive: true });
  writeFileSync(hookErrorMark(), `${t}
`);
}
function append(file, line) {
  mkdirSync(dirname(file), { recursive: true });
  appendFileSync(file, line);
  try {
    const rows = readFileSync(file, "utf8").split("\n").filter(Boolean);
    if (rows.length > KEEP) writeFileSync(file, `${rows.slice(-KEEP).join("\n")}
`);
  } catch {
  }
}
function readMark() {
  try {
    return readFileSync(hookErrorMark(), "utf8").trim();
  } catch {
    return "";
  }
}
function readLog() {
  try {
    return readFileSync(hookErrorLog(), "utf8");
  } catch (e) {
    if (e.code === "ENOENT") return "";
    throw e;
  }
}
function parseRows(text) {
  const out = [];
  for (const l of text.split("\n")) {
    if (!l) continue;
    try {
      const o = JSON.parse(l);
      if (typeof o?.t === "string") out.push(o);
    } catch {
    }
  }
  return out;
}
function pluginVersion() {
  try {
    return JSON.parse(readFileSync(PLUGIN_JSON, "utf8")).version ?? "";
  } catch {
    return "";
  }
}
function frameOf(e) {
  return String(e?.stack ?? "").split("\n").find((l) => /^\s+at /.test(l))?.trim() ?? "";
}
var oneLine = (s) => String(s).replace(/\s+/g, " ").trim();

export {
  setHookCwd,
  hookError,
  unreportedHookErrors,
  markHookErrorsReported
};
//# sourceMappingURL=chunk-4NKKRRMP.mjs.map
