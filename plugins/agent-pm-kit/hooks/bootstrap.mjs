import "../chunks/chunk-JLRO7XXL.mjs";
import {
  preSplit,
  rulesSha,
  setUnchanged,
  staleCopies
} from "../chunks/chunk-VIPKR24V.mjs";
import {
  startDetached
} from "../chunks/chunk-LNXNTMWL.mjs";
import "../chunks/chunk-A2FJXY6R.mjs";
import {
  writeFileAtomic
} from "../chunks/chunk-OINTL2ZZ.mjs";
import {
  replyLanguage
} from "../chunks/chunk-BNYLRYS2.mjs";
import "../chunks/chunk-UHX7G33O.mjs";
import {
  candidates
} from "../chunks/chunk-OS2FXXSY.mjs";
import {
  runTool,
  toolArgv
} from "../chunks/chunk-2YKTLJUS.mjs";
import {
  PM,
  addContext,
  readPayload,
  replyIsRead,
  role,
  sticky
} from "../chunks/chunk-77LYFTOV.mjs";
import {
  hookError
} from "../chunks/chunk-XFH2R724.mjs";
import {
  canonPath,
  codexHomes,
  home,
  layoutOn,
  projectRoot,
  stateRoot
} from "../chunks/chunk-5OSVYZTX.mjs";

// plugins/agent-pm-kit/hooks/bootstrap.mjs
import { createHash as createHash2 } from "node:crypto";
import fs4 from "node:fs";
import path4 from "node:path";
import { fileURLToPath } from "node:url";

// plugins/agent-pm-kit/lib/changelog.mjs
var HEAD = /^## \[(\d+(?:\.\d+)*)\]/;
function cmpVersion(a, b) {
  const x = a.split(".").map(Number), y = b.split(".").map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d) return d;
  }
  return 0;
}
function actionSince(text, recorded, installed) {
  const out = [];
  let version = null, action = false;
  for (const line of text.split(/\r?\n/)) {
    const h = HEAD.exec(line);
    if (h) {
      version = h[1];
      action = false;
      continue;
    }
    if (line.startsWith("## ")) {
      version = null;
      continue;
    }
    if (line.startsWith("### ")) {
      action = line === "### Action needed";
      continue;
    }
    if (version && action && line.startsWith("- ") && cmpVersion(version, recorded) > 0 && cmpVersion(version, installed) <= 0) out.push(`${version}: ${line.slice(2)}`);
  }
  return out;
}

// plugins/agent-pm-kit/lib/migrations.mjs
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
var readJson = (f) => {
  try {
    return JSON.parse(fs.readFileSync(f, "utf8"));
  } catch {
    return {};
  }
};
var installedVersion = (root2) => readJson(path.join(root2, ".claude-plugin", "plugin.json")).version;
var recordFile = (state) => path.join(state, "migrations.json");
var projectOf = (cwd) => {
  const p = projectRoot(path.resolve(cwd));
  return p !== null && process.platform === "win32" ? p.replace(/^[a-z]:/, (d) => d.toUpperCase()) : p;
};
function registryKey(root2) {
  const version = installedVersion(root2);
  if (!version) return "";
  let names = [];
  try {
    names = fs.readdirSync(path.join(root2, "migrations")).filter((n) => n.endsWith(".py") && !n.startsWith("_")).sort();
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
  }
  return `${version}+${createHash("sha256").update(names.join("\0")).digest("hex").slice(0, 12)}`;
}
var HOOK_TIMEOUT_MS = 1e4;
var BOOTSTRAP_REST_MS = 2e3;
var CHECK_TIMEOUT_MS = HOOK_TIMEOUT_MS - BOOTSTRAP_REST_MS;
var declined = (entry, m) => Array.isArray(entry.declined) && entry.declined.includes(m.id);
var owed = (entry, key) => entry?.checked === key ? (entry.pending ?? []).filter((m) => !declined(entry, m)) : [];
var entries = (rec, project) => [rec.global, project === null ? void 0 : rec.projects?.[project]];
function checkNow(state, root2, cwd) {
  const key = registryKey(root2);
  if (!key || !cwd) return;
  const project = projectOf(cwd);
  const [global, own] = entries(readJson(recordFile(state)), project);
  if (global?.checked === key && (project === null || own?.checked === key)) return;
  const dir = path.join(state, "cache");
  fs.mkdirSync(dir, { recursive: true });
  const logs = [path.join(dir, "migrate-check.out"), path.join(dir, "migrate-check.err")];
  const fds = logs.map((f) => fs.openSync(f, "w"));
  let r;
  try {
    r = runTool(path.join(root2, "tools", "migrate.py"), ["list", "--record", key, ...project === null ? [] : ["--project", project]], { timeout: CHECK_TIMEOUT_MS, stdio: ["ignore", ...fds], windowsHide: true });
  } finally {
    for (const fd of fds) fs.closeSync(fd);
  }
  if (r.error || r.status !== 0) {
    const last = [logs[1], logs[0]].map((f) => fs.readFileSync(f, "utf8").trim().split(/\r?\n/).pop()).find(Boolean) ?? "";
    hookError("bootstrap", new Error(`migrate.py list --record: ${r.error ? r.error.code : `exit ${r.status}`}${last ? `: ${last}` : ""}`));
  }
}
var byVersion = (a, b) => cmpVersion(a.id.split("_")[0], b.id.split("_")[0]) || a.id.localeCompare(b.id);
function deliverNotice(state, root2, cwd) {
  const key = registryKey(root2);
  if (!key || !cwd) return null;
  const project = projectOf(cwd);
  const layout = project !== null && layoutOn(project);
  const [global, own] = entries(readJson(recordFile(state)), project).map((e) => owed(e, key).filter((m) => m.scope !== "corpus" || layout));
  const list = [...global, ...own].sort(byVersion);
  if (!list.length) return null;
  const where = !own.length ? "--scope global" : `${global.length ? "" : "--scope project "}--project "${project}"`;
  const script = path.join(root2, "tools", "migrate.py");
  const cmd = (verb, id) => `\`uv run --no-project --quiet "${script}" ${verb} ${id} ${where}\``;
  const decline = (id) => `\`uv run --no-project --quiet "${script}" decline ${id}${project === null ? "" : ` --project "${project}"`}\``;
  const all = list.length > 1 ? ` All ${list.length} as one set, version order, stopping at the first failure: preview ${cmd("plan", "--all")}, apply ${cmd("apply", "--all")}.` : "";
  const options = (m) => m.options?.length ? ` Options, the Manager picks one (never pick for them): ${m.options.join("; ")}.` : "";
  const text = `agent-pm-kit ${installedVersion(root2)} has migrations pending for ${own.length ? project : "this host (global)"}:
${list.map((m) => `- ${m.id} (${m.scope}): ${m.summary} Until it runs: ${m.while_pending} Preview: ${cmd("plan", m.id)}${options(m)}`).join("\n")}
Run the preview, then ask the Manager in this turn's closing message whether to apply (one with options: which option); apply only after a yes: ${cmd("apply", "<id>")}.${all} After a no, or a pick that means later, run ${decline("<id>")}: the notice stops for that id. Until then it is shown at every PM session start. Declined: things stay as "Until it runs" says; setup step 2 (\`migrate.py list\`) still lists it.`;
  return { text };
}

// plugins/agent-pm-kit/lib/memory.mjs
import fs2 from "node:fs";
import path2 from "node:path";
var readText = (f) => {
  try {
    return fs2.readFileSync(f, "utf8").replace(/^﻿/, "");
  } catch {
    return "";
  }
};
var readJson2 = (f) => {
  try {
    return JSON.parse(readText(f));
  } catch {
    return null;
  }
};
var projectKey = (root2) => path2.resolve(root2).replace(/[^A-Za-z0-9]/g, "-");
var PROJECT_SETTINGS = ["settings.json", "settings.local.json"];
function claudeMemory(root2, env = process.env) {
  const envOff = !["", "0", "false"].includes(env.CLAUDE_CODE_DISABLE_AUTO_MEMORY ?? "");
  return candidates().map(({ dir }) => {
    const store = path2.join(dir, "projects", projectKey(root2), "memory");
    let files = [];
    try {
      files = fs2.readdirSync(store).filter((f) => fs2.statSync(path2.join(store, f)).isFile()).sort();
    } catch {
    }
    const layers = [path2.join(dir, "settings.json"), ...PROJECT_SETTINGS.map((f) => path2.join(root2, ".claude", f))];
    return { dir, on: !envOff && !layers.some((f) => readJson2(f)?.autoMemoryEnabled === false), files };
  });
}
var CODEX_KEYS = ["features.memories", "memories.use_memories", "memories.generate_memories"];
function tomlFlat(toml) {
  const out = {};
  let table = "";
  for (const raw of toml.split(/\r?\n/)) {
    const line = raw.replace(/\s+#[^'"]*$/, "").replace(/^#.*/, "").trim();
    const t = line.match(/^\[([^\[\]]+)\]$/);
    if (t) {
      table = t[1].trim();
      continue;
    }
    const kv = line.match(/^([\w-]+)\s*=\s*(.+)$/);
    if (kv) out[`${table}.${kv[1]}`] = kv[2].trim();
  }
  return out;
}
function trustedRoots(flat) {
  const out = [];
  for (const [k, v] of Object.entries(flat)) {
    const m = k.match(/^projects\.(?:'([^']*)'|("(?:[^"\\]|\\.)*"))\.trust_level$/);
    if (m && v === '"trusted"') out.push(m[1] ?? JSON.parse(m[2]));
  }
  return out;
}
var norm = (p) => process.platform === "win32" ? path2.resolve(p).toLowerCase() : path2.resolve(p);
function codexMemoryOn(root2, env = process.env) {
  const proj = tomlFlat(readText(path2.join(root2, ".codex", "config.toml")));
  return codexHomes(env).filter((d) => {
    const user = tomlFlat(readText(path2.join(d, "config.toml")));
    const trusted = trustedRoots(user).some((r) => norm(r) === norm(root2));
    return CODEX_KEYS.some((k) => (trusted && proj[k] !== void 0 ? proj[k] : user[k]) === "true");
  });
}
function memoryNotice(state, root2, pluginRoot, env = process.env) {
  if (!root2) return null;
  const file = path2.join(state, "memory-notice.json");
  const rec = readJson2(file) ?? {};
  if (rec.projects?.[root2]) return null;
  const claude = claudeMemory(root2, env);
  const on = claude.filter((c) => c.on).map((c) => c.dir);
  const stored = claude.filter((c) => c.files.length).map((c) => `${c.dir} (${c.files.length} files)`);
  const codex = codexMemoryOn(root2, env);
  if (!on.length && !stored.length && !codex.length) return null;
  const mark = () => {
    const cur = readJson2(file) ?? {};
    writeFileAtomic(file, JSON.stringify({ ...cur, projects: { ...cur.projects, [root2]: true } }, null, 2) + "\n");
  };
  const tool = path2.join(pluginRoot, "tools", "setup.py");
  const parts = [
    on.length && `Claude Code auto-memory is on (global) in: ${on.join(", ")}.`,
    stored.length && `Claude memory files of this project: ${stored.join(", ")}.`,
    codex.length && `Codex memories are on for this project in: ${codex.join(", ")}.`
  ].filter(Boolean);
  const text = `Project facts of ${root2} belong in docs/.agent, where every platform's PM reads them; a platform's own memory hides them from the others. ${parts.join(" ")} Tell the Manager once, in this turn's closing message: the setup step "Project memory" (\`/agent-pm-kit:setup\`; status: \`uv run --no-project --quiet "${tool}" memory status --project "${root2}"\`) turns it off per platform and archives the store into docs/.agent, on their yes. Do not act yourself.`;
  return { text, mark };
}

// plugins/agent-pm-kit/lib/personal.mjs
import fs3 from "node:fs";
import path3 from "node:path";
var mtime = (f) => {
  try {
    return fs3.statSync(f).mtimeMs;
  } catch {
    return null;
  }
};
function indexStale(state) {
  const store = path3.join(state, "personal");
  let names = [];
  try {
    names = fs3.readdirSync(path3.join(store, "entries")).filter((n) => n.endsWith(".md"));
  } catch {
    return false;
  }
  if (!names.length) return false;
  const index = mtime(path3.join(store, "index", "INDEX.md"));
  const newest = Math.max(...names.map((n) => mtime(path3.join(store, "entries", n)) ?? 0));
  return index === null || newest > index;
}
function syncIfStale(state, root2) {
  if (!indexStale(state)) return false;
  const [cmd, ...args] = toolArgv(path3.join(root2, "tools", "personal.py"), ["sync"]);
  startDetached(cmd, args);
  return true;
}

// plugins/agent-pm-kit/hooks/bootstrap.mjs
var root = path4.resolve(path4.dirname(fileURLToPath(import.meta.url)), "..");
function sync(file, bytes) {
  try {
    if (fs4.readFileSync(file).equals(bytes)) return;
  } catch {
  }
  writeFileAtomic(file, bytes);
}
var readJson3 = (f) => {
  try {
    return JSON.parse(fs4.readFileSync(f, "utf8"));
  } catch {
    return {};
  }
};
var RULES_SPLIT_MIGRATION = "0.1.25_rules_split";
var rulesSplitPending = (state, done) => {
  const pending = readJson3(path4.join(state, "migrations.json")).global?.pending;
  return preSplit(done) || Array.isArray(pending) && pending.some((m) => m.id === RULES_SPLIT_MIGRATION);
};
function nudge(state) {
  const version = readJson3(path4.join(root, ".claude-plugin", "plugin.json")).version ?? "";
  const done = readJson3(path4.join(state, "setup.json"));
  if (rulesSplitPending(state, done)) return null;
  const shipped = rulesSha(root, Array.isArray(done.modules) ? done.modules : []);
  if (done.rules_sha === shipped) return null;
  if (done.choice === "import" && setUnchanged(root, done)) return null;
  const mark = path4.join(state, "setup-nudged");
  let last = "";
  try {
    last = fs4.readFileSync(mark, "utf8").trim();
  } catch {
  }
  if (last === shipped) return null;
  const what = !done.rules_sha ? "agent-pm-kit is installed but its setup has not run." : done.rules === "declined" ? `The rules shipped by agent-pm-kit (version ${version}) changed since the Manager reviewed and declined them.` : `The rules shipped by agent-pm-kit (version ${version}) changed since setup last recorded them.`;
  const text = `${what} Tell the Manager once, in this turn's closing message: run \`/agent-pm-kit:setup\` to review the rules against their CLAUDE.md and link the chosen ones into the config dir's rules/ (it backs up CLAUDE.md and settings.json first and never writes CLAUDE.md). Do not run setup yourself.`;
  return { text, mark: () => sync(mark, Buffer.from(shipped, "utf8")) };
}
function syncRules(state) {
  const done = readJson3(path4.join(state, "setup.json"));
  if (rulesSplitPending(state, done)) return false;
  const shipped = rulesSha(root, Array.isArray(done.modules) ? done.modules : []);
  const imports = [done.choice === "import" ? done.rules_sha : shipped, ...Object.keys(PLATFORM_NAME).map((p) => done.platforms?.[p]?.choice === "import" ? done.platforms[p].rules_sha : shipped)];
  if (!staleCopies(root, state, done).length && !(setUnchanged(root, done) && imports.some((s) => s !== shipped))) return false;
  const [cmd, ...args] = toolArgv(path4.join(root, "tools", "setup.py"), ["sync"]);
  startDetached(cmd, args);
  return true;
}
var PLATFORM_NAME = { antigravity: "Antigravity", codex: "Codex" };
var agentsSha = (home2) => {
  try {
    return createHash2("sha256").update(fs4.readFileSync(path4.join(home2, "AGENTS.md"))).digest("hex");
  } catch {
    return null;
  }
};
function t3Lacking() {
  const base = path4.join(home(), ".t3", "userdata", "providers", "antigravity");
  const key = (p) => process.platform === "win32" ? canonPath(p).toLowerCase() : canonPath(p);
  const want = key(path4.join(home(), ".gemini", "config", "rules"));
  let ids = [];
  try {
    ids = fs4.readdirSync(base, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort();
  } catch {
  }
  return ids.filter((id) => {
    const cfg = path4.join(base, id, "config");
    if (fs4.existsSync(path4.join(cfg, "rules"))) return false;
    const { entries: entries2 } = readJson3(path4.join(cfg, "rules.json"));
    return !(Array.isArray(entries2) && entries2.some((e) => typeof e?.path === "string" && key(e.path) === want));
  });
}
function platformNudge(state) {
  const done = readJson3(path4.join(state, "setup.json"));
  if (rulesSplitPending(state, done)) return null;
  const shipped = rulesSha(root, Array.isArray(done.modules) ? done.modules : []);
  const mark = path4.join(state, "platform-nudged");
  const details = /* @__PURE__ */ new Set();
  for (const [p, name] of Object.entries(PLATFORM_NAME)) {
    const rec = done.platforms?.[p];
    if (rec?.choice !== "import") continue;
    if (rec.rules_sha !== shipped && !setUnchanged(root, done)) details.add(`${name}: rules written from an earlier rule set`);
    for (const [home2, h] of Object.entries(rec.homes ?? {})) if (h?.agents_md_sha !== agentsSha(home2)) details.add(`${name}: AGENTS.md changed since setup wrote its override`);
    if (p === "antigravity") for (const id of t3Lacking()) details.add(`${name}: T3 Code instance ${id.slice(0, 8)} does not load the rules`);
  }
  const list = [...details].join("; ");
  const digest = list ? createHash2("sha256").update(list).digest("hex") : "";
  let last = "";
  try {
    last = fs4.readFileSync(mark, "utf8").trim();
  } catch {
  }
  const text = list && last !== digest ? `The rules agent-pm-kit installed for Codex or Antigravity are stale: ${list}. Tell the Manager once, in this turn's closing message: run \`/agent-pm-kit:setup\` to refresh them. Do not run setup yourself.` : "";
  return { text, mark: () => digest ? sync(mark, Buffer.from(digest, "utf8")) : fs4.rmSync(mark, { force: true }) };
}
function updateNotice(state, root2) {
  const installed = readJson3(path4.join(root2, ".claude-plugin", "plugin.json")).version;
  if (!installed) return null;
  const mark = path4.join(state, "plugin-version");
  let recorded = "";
  try {
    recorded = fs4.readFileSync(mark, "utf8").trim();
  } catch {
  }
  if (!recorded) recorded = readJson3(path4.join(state, "setup.json")).version ?? "";
  if (recorded === installed) return null;
  let items = [];
  if (recorded) {
    try {
      items = actionSince(fs4.readFileSync(path4.join(root2, "CHANGELOG.md"), "utf8"), recorded, installed);
    } catch {
    }
  }
  const text = items.length ? `agent-pm-kit is now ${installed} (was ${recorded}). Action needed for the Manager:
${items.map((i) => `- ${i}`).join("\n")}
Relay each item to the Manager once, in this turn's closing message. Do not act on them yourself.` : "";
  return { text, mark: () => sync(mark, Buffer.from(installed + "\n", "utf8")) };
}
function memory(state, cwd) {
  const project = cwd ? projectRoot(path4.resolve(cwd)) : null;
  return project !== null && layoutOn(project) ? memoryNotice(state, project, root) : null;
}
var guarded = (fn) => {
  try {
    return fn();
  } catch (e) {
    hookError("bootstrap", e);
    return null;
  }
};
try {
  const state = stateRoot();
  fs4.mkdirSync(state, { recursive: true });
  sync(path4.join(state, "launch.mjs"), fs4.readFileSync(path4.join(root, "lib", "launch.mjs")));
  sync(path4.join(state, "root"), Buffer.from(root, "utf8"));
  const v = process.env.CLAUDE_PLUGIN_OPTION_REPLY_LANGUAGE;
  sync(path4.join(state, "probe.json"), Buffer.from(JSON.stringify({ reply_language_env: v === void 0 ? "absent" : v === "" ? "empty" : "set" }) + "\n"));
  let p = {};
  try {
    p = readPayload();
  } catch {
  }
  if (p.hook_event_name === "SessionStart") sync(path4.join(state, "options.json"), Buffer.from(JSON.stringify({ reply_language: replyLanguage() }) + "\n"));
  if (p.hook_event_name === "SessionStart") guarded(() => syncRules(state));
  if (p.hook_event_name === "SessionStart" && replyIsRead() && role(p) === PM) {
    guarded(() => checkNow(state, root, p.cwd));
    const notices = [() => updateNotice(state, root), () => deliverNotice(state, root, p.cwd), () => memory(state, p.cwd), () => nudge(state), () => platformNudge(state)].map(guarded).filter(Boolean);
    const texts = notices.filter((n) => n.text).map((n) => sticky("bootstrap", PM, n.text));
    if (texts.length) addContext("SessionStart", texts.join("\n\n"));
    for (const n of notices) if (n.mark) guarded(n.mark);
    syncIfStale(state, root);
  }
} catch (e) {
  hookError("bootstrap", e);
}
//# sourceMappingURL=bootstrap.mjs.map
