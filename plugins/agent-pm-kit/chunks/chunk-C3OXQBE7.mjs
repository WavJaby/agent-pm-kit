import {
  Refusal,
  byText,
  canon,
  configDirs,
  isFile,
  kitSections,
  mdFiles,
  norm,
  normLines,
  readText,
  record,
  spans
} from "./chunk-7GVNUOU6.mjs";
import {
  defaults
} from "./chunk-I3RYAIOW.mjs";
import {
  candidates
} from "./chunk-XSZ73KCW.mjs";
import {
  writeFileAtomic
} from "./chunk-ENPIDIIG.mjs";
import {
  configDir,
  tools,
  tools2,
  tools3,
  userFiles
} from "./chunk-G4PVGOS6.mjs";
import {
  NAME,
  codexHomes,
  nodeRun,
  pluginTools,
  projectKey,
  stateRoot
} from "./chunk-2PWBDHSI.mjs";

// plugins/agent-pm-kit/lib/memory.ts
import fs from "node:fs";
import path from "node:path";
var readText2 = (f) => {
  try {
    return fs.readFileSync(f, "utf8").replace(/^﻿/, "");
  } catch {
    return "";
  }
};
var readJson = (f) => {
  try {
    return JSON.parse(readText2(f));
  } catch {
    return null;
  }
};
var PROJECT_SETTINGS = ["settings.json", "settings.local.json"];
var memoryStore = (dir, root) => path.join(dir, "projects", projectKey(root), "memory");
function claudeMemory(root, env = process.env) {
  const envOff = !["", "0", "false"].includes(env.CLAUDE_CODE_DISABLE_AUTO_MEMORY ?? "");
  return candidates().map(({ dir }) => {
    const store = memoryStore(dir, root);
    let files = [];
    try {
      files = fs.readdirSync(store).filter((f) => fs.statSync(path.join(store, f)).isFile()).sort();
    } catch {
    }
    const layers = [path.join(dir, "settings.json"), ...PROJECT_SETTINGS.map((f) => path.join(root, ".claude", f))];
    return { dir, on: !envOff && !layers.some((f) => readJson(f)?.autoMemoryEnabled === false), files };
  });
}
var CODEX_KEYS = ["features.memories", "memories.use_memories", "memories.generate_memories"];
function tomlFlat(toml) {
  const out = {};
  let table = "";
  for (const raw of toml.split(/\r?\n/)) {
    const line = raw.replace(/\s+#[^'"]*$/, "").replace(/^#.*/, "").trim();
    const t = line.match(/^\[([^[\]]+)\]$/);
    if (t) {
      table = t[1].trim();
      continue;
    }
    const kv = line.match(/^([\w-]+)\s*=\s*(.+)$/);
    if (kv) out[`${table}.${kv[1]}`] = kv[2].trim();
  }
  return out;
}
function codexMemoryOn(env = process.env) {
  return codexHomes(env).filter((d) => {
    const user = tomlFlat(readText2(path.join(d, "config.toml")));
    return CODEX_KEYS.some((k) => user[k] === "true");
  });
}
function memoryNotice(state, root, pluginRoot, env = process.env) {
  if (!root) return null;
  const file = path.join(state, "memory-notice.json");
  const rec = readJson(file) ?? {};
  if (rec.projects?.[root]) return null;
  const claude = claudeMemory(root, env);
  const on = claude.filter((c) => c.on).map((c) => c.dir);
  const stored = claude.filter((c) => c.files.length).map((c) => `${c.dir} (${c.files.length} files)`);
  const codex = codexMemoryOn(env);
  if (!on.length && !stored.length && !codex.length) return null;
  const mark = () => {
    const cur = readJson(file) ?? {};
    writeFileAtomic(file, JSON.stringify({ ...cur, projects: { ...cur.projects, [root]: true } }, null, 2) + "\n");
  };
  const parts = [on.length && `Claude Code auto-memory is on (global) in: ${on.join(", ")}.`, stored.length && `Claude memory files of this project: ${stored.join(", ")}.`, codex.length && `Codex memories are on in: ${codex.join(", ")}.`].filter(Boolean);
  const text = `Project facts of ${root} belong in docs/.agent, where every platform's PM reads them; a platform's own memory hides them from the others. ${parts.join(" ")} Tell the Manager once, in this turn's closing message: the setup step "Project memory" (\`/agent-pm-kit:setup\`; status: \`${nodeRun(pluginTools(pluginRoot).setupMjs, `memory status --project "${root}"`)}\`) turns it off per platform and archives the store into docs/.agent, on their yes. Do not act yourself.`;
  return { text, mark };
}

// plugins/agent-pm-kit/lib/own-rules.ts
import crypto from "node:crypto";
import fs2 from "node:fs";
import path2 from "node:path";
var PLATFORMS = ["claude", "antigravity", "codex"];
function ownFiles() {
  const state = canon(stateRoot()) + path2.sep, rules = path2.join(configDir(), "rules");
  return [
    ...configDirs().flatMap((d) => [path2.join(d, "CLAUDE.md"), ...mdFiles(path2.join(d, "rules"), { deep: true }).filter((f) => !canon(f).startsWith(state))].map((f) => ["claude", d, f])),
    ...codexHomes().map((h) => ["codex", h, path2.join(h, "AGENTS.md")]),
    ...[...userFiles(), ...mdFiles(rules).filter((f) => !path2.basename(f).startsWith(`${NAME}-`))].map((f) => ["antigravity", configDir(), f])
  ];
}
function targets() {
  const out = /* @__PURE__ */ new Map();
  for (const [platform, home, p] of ownFiles().filter(([, , p2]) => isFile(p2))) {
    const { dev, ino } = fs2.statSync(p, { bigint: true }), id = `${platform}:${dev}:${ino}`, t = out.get(id) ?? { platform, homes: [], paths: [] };
    if (!t.homes.includes(home)) t.homes.push(home);
    if (!t.paths.some((x) => canon(x) === canon(p))) t.paths.push(p);
    out.set(id, t);
  }
  return [...out.values()];
}
function keysOf({ platform, paths }) {
  const seen = /* @__PURE__ */ new Map();
  return (title) => {
    const name = norm(title), nth = (seen.get(name) ?? 0) + 1;
    seen.set(name, nth);
    return `${filePrefix({ platform, paths })}${name}${nth > 1 ? `~${nth}` : ""}`;
  };
}
var filePrefix = ({ platform, paths }) => `${platform}:${canon(paths[0])}#`;
function ownSections(files = targets(), answers = record().own_rules ?? {}) {
  return files.flatMap((target) => {
    const file = target.paths[0], keyOf = keysOf(target);
    let lines;
    try {
      lines = readText(file).split("\n");
    } catch (e) {
      if (e instanceof TypeError) throw new Refusal(`${file} is not UTF-8 text`);
      throw e;
    }
    return spans(lines).flatMap(({ title, head, start: from, end }) => {
      const body = normLines(lines.slice(from, end)), start = head ?? from;
      if (!body.length) return [];
      const key = keyOf(title), text = lines.slice(start, end).join("\n").replace(/^\n+|\n+$/g, "");
      const sha = crypto.createHash("sha256").update(body.join(" ")).digest("hex"), answer = answers[key];
      return [{ key, target, title, sha, text, start, end, recorded: answer?.answer ?? null, state: !answer ? "new" : answer.sha === sha ? "answered" : "changed" }];
    });
  });
}
var toolNames = (tools4) => Object.values(tools4).flat().filter((n) => /_|[a-z][A-Z]/.test(n));
var SIGNALS = {
  claude: [...toolNames(tools2), ".claude", "CLAUDE.md"],
  codex: [...toolNames(tools3), ".codex", "AGENTS.md", "AGENTS.override.md"],
  antigravity: [...toolNames(tools), ".gemini", "AGENTS.md", "GEMINI.md"]
};
var esc = (s) => s.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
var W = "\\p{L}\\p{N}_";
function signalsOf(text, platform, models) {
  const named = PLATFORMS.filter((p) => p !== platform).flatMap(
    (other) => [...new Set(SIGNALS[other])].filter((n) => !SIGNALS[platform].includes(n) && new RegExp(`(?<![${W}])${esc(n)}(?![${W}-])`, "u").test(text)).sort(byText).map((name) => ({ kind: "platform", platform: other, name }))
  );
  return [...named, ...[...new Set([...text.matchAll(models)].map((m) => m[1].toLowerCase()))].sort(byText).map((name) => ({ kind: "model", name }))];
}
function modelPattern() {
  const families = [...new Set(Object.keys(defaults("delegation-orchestrator")["route.trust"].value).map((m) => m.split("-")[0]))].sort(byText);
  return new RegExp(`(?<![${W}./\\\\-])(${families.map(esc).join("|")})(?![${W}/\\\\]|\\.[${W}])`, "giu");
}
function scan() {
  const models = modelPattern(), files = targets(), kit = new Map(files.map((t) => [t, new Map(kitSections(t.paths[0]).map((x) => [x.start, x.rule]))]));
  const rows = ownSections(files);
  return rows.map(({ target, start, end: _, ...r }) => {
    const rule = r.title ? kit.get(target).get(start) : void 0;
    return {
      ...r,
      platform: target.platform,
      paths: target.paths,
      signals: [...signalsOf(r.text, target.platform, models), ...rule ? [{ kind: "kit", rule }] : []],
      twins: rows.filter((o) => o.key !== r.key && o.sha === r.sha).map((o) => o.key),
      rivals: rows.filter((o) => r.title && norm(o.title) === norm(r.title) && o.sha !== r.sha).map((o) => o.key)
    };
  });
}

export {
  memoryStore,
  claudeMemory,
  CODEX_KEYS,
  tomlFlat,
  memoryNotice,
  targets,
  keysOf,
  filePrefix,
  ownSections,
  scan
};
//# sourceMappingURL=chunk-C3OXQBE7.mjs.map
