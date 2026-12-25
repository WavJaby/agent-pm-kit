import {
  isNoteKey
} from "./chunk-VLGYXELY.mjs";
import {
  BCP47
} from "./chunk-Y7BH2DLB.mjs";
import {
  SECTION_HEAD,
  misplacedPrivate,
  readLedger
} from "./chunk-2RD2VYHF.mjs";
import {
  candidates
} from "./chunk-BAMRVMWH.mjs";
import {
  PLUGIN_ROOT
} from "./chunk-5IZVCS4I.mjs";
import {
  DOCS_TABLE,
  NAME,
  docsPaths,
  home,
  layoutOn,
  optInAt,
  projectRoot,
  projectStateRoot,
  stateOn,
  stateRoot
} from "./chunk-2PWBDHSI.mjs";

// plugins/agent-pm-kit/lib/legacy-state.ts
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
var BRANCH = "0.1.x";
var NEVER_RUN = ["0.1.22_req_citations", "0.1.33_req_record_retire"];
var text = (f) => {
  try {
    return fs.readFileSync(f, "utf8").replace(/^\uFEFF/, "");
  } catch {
    return "";
  }
};
var obj = (v) => v !== null && typeof v === "object" && !Array.isArray(v) ? v : {};
var json = (f) => {
  try {
    return obj(JSON.parse(text(f)));
  } catch {
    return {};
  }
};
var isFile = (f) => {
  try {
    return fs.statSync(f).isFile();
  } catch {
    return false;
  }
};
var isDir = (f) => {
  try {
    return fs.statSync(f).isDirectory();
  } catch {
    return false;
  }
};
function anyFile(dir, pass, skip = () => false) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return false;
  }
  return entries.some((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? !skip(p) && anyFile(p, pass, skip) : e.isFile() && pass(p);
  });
}
var setup = (state) => json(path.join(state, "setup.json"));
var preModules = (rec) => "choice" in rec && (rec["choice"] === "merge" || !("modules" in rec));
function preSplit(rec) {
  const platforms = Object.values(obj(rec["platforms"])).map(obj);
  const lists = "installed" in rec ? [rec["installed"], ...platforms.filter((p) => p["choice"] === "import").map((p) => p["rules"])] : [rec["rules"], rec["modules"], ...platforms.map((p) => p["rules"])];
  return lists.filter(Array.isArray).flat().some((n) => typeof n === "string" && !n.includes("/"));
}
var configDirs = () => candidates().map((c) => c.dir);
function flatLink(state) {
  const links = json(path.join(state, "config-links.json"));
  const group = [links["primary"], ...Array.isArray(links["mirrors"]) ? links["mirrors"] : []].filter((p) => typeof p === "string");
  const real = (p) => {
    try {
      return fs.realpathSync.native(p);
    } catch {
      return null;
    }
  };
  const rules = real(path.join(state, "rules"));
  return rules !== null && [...configDirs(), ...group].some((d) => real(path.join(d, "rules", NAME)) === rules);
}
var RETIRED_KEYS = ["route.pin", "route.forbid", "route.offer", "route.separate", "route.sigma_p_logit", "route.project_min_n", "route.seed_weight_n", "route.trial.ladder", "route.trial.min_n", "route.trial.margin_p", "route.trial.off", "mode"];
function routingKey(state, pass) {
  const user = json(path.join(state, "delegation-orchestrator", "config.json"));
  return [...Object.keys(user), ...Object.keys(obj(user["_temp"]))].some(pass);
}
function oldCost(state) {
  const cost = obj(json(path.join(state, "routing", "benchmarks.local.json"))["cost"]);
  return "anchor" in cost || Array.isArray(cost["table"]) && cost["table"].some((r) => "pct5h" in obj(r));
}
function pluginLanguage(state) {
  if ("reply_language" in json(path.join(state, "options.json"))) return false;
  return Object.entries(obj(json(path.join(path.dirname(state), ".claude", "settings.json"))["pluginConfigs"])).some(([key, v]) => {
    const tag = (v && typeof v.options === "object" ? obj(v.options) : obj(v))["reply_language"];
    return key.split("@")[0] === NAME && typeof tag === "string" && BCP47.test(tag.trim());
  });
}
function publicCorpus(root) {
  const { privateDir } = docsPaths(root);
  const found = misplacedPrivate(root);
  if (isDir(privateDir)) return found.length > 0;
  if (fs.existsSync(privateDir)) return false;
  return found.includes("hidden-note") || found.includes(".project-docs") || found.includes("HANDOFF.md") && found.length > 1;
}
var ledgerRows = (root) => readLedger(docsPaths(root).ledger);
function stateLines(root) {
  if (!stateOn(root) || ledgerRows(root).some((r) => r["t"] === "state" || r["t"] === "away")) return false;
  const { docs, privateDir } = docsPaths(root);
  const skip = /* @__PURE__ */ new Set([path.join(docs, DOCS_TABLE.PAPERS), path.join(privateDir, "archive")]);
  return anyFile(
    privateDir,
    (f) => {
      if (!f.endsWith(".md")) return false;
      let fenced = false, item = false;
      return text(f).split(/\r?\n/).some((line) => {
        if (/^ {0,3}(`{3,}|~{3,})/.test(line)) {
          fenced = !fenced;
          return false;
        }
        if (fenced) return false;
        if (/^#{1,6}\s/.test(line)) {
          item = SECTION_HEAD.test(line);
          return false;
        }
        return item && /^State:/.test(line) || /! AWAY \d{4}-\d{2}-\d{2}: \S/.test(line);
      });
    },
    (d) => skip.has(d) || path.basename(d).startsWith(".")
  );
}
function dottedNoteKeys(root) {
  const { notesHashes, notesIndex } = docsPaths(root);
  const hashes = json(notesHashes);
  return ["symbols", "bodies"].some((part) => Object.keys(obj(hashes[part])).some((k) => !isNoteKey(k))) || Object.entries(json(notesIndex)).some(([key, notes]) => Object.keys(obj(notes)).some((n) => n !== key && !n.startsWith(`${key}#`)));
}
var TABLE = [
  { id: "0.1.18_docs_private", scope: "project", what: "the private docs corpus lies in public docs/, not in docs/.agent/", old: publicCorpus },
  { id: "0.1.19_data_dotfile", scope: "project", what: "the ledger is docs/.agent/data/ledger.jsonl", old: (r) => isFile(path.join(docsPaths(r).privateDir, "data", "ledger.jsonl")) },
  { id: "0.1.19_notes_store", scope: "corpus", what: "hidden notes are held in .pyi / .java stubs", old: (r) => anyFile(docsPaths(r).notes, (f) => /\.(pyi|java)$/.test(f)) },
  { id: "0.1.19_routing_pins", scope: "global", what: "the routing config holds routing.* keys", old: (s) => routingKey(s, (k) => k.startsWith("routing.")) },
  { id: "0.1.19_rules_dir", scope: "global", what: "a CLAUDE.md holds the rules import block", old: () => configDirs().some((d) => text(path.join(d, "CLAUDE.md")).includes(`<!-- ${NAME}:begin -->`)) },
  { id: "0.1.19_rules_modules", scope: "global", what: "setup.json records no rule module set", old: (s) => preModules(setup(s)) },
  { id: "0.1.20_note_keys", scope: "corpus", what: "hidden-note digests or index use dotted keys", old: dottedNoteKeys },
  { id: "0.1.20_state_ledger", scope: "project", what: "item state is held in `State:` lines and `! AWAY` markers of the docs", old: stateLines },
  { id: "0.1.22_optin_row", scope: "project", what: "the ledger holds no opt-in row", old: (r) => stateOn(r) && optInAt(ledgerRows(r)) === null },
  { id: "0.1.23_cost_usd_only", scope: "global", what: "the routing download has the old cost block", old: oldCost },
  { id: "0.1.25_routing_keys", scope: "global", what: "the routing config holds retired route.* or mode.* keys", old: (s) => routingKey(s, (k) => RETIRED_KEYS.some((r) => k === r || k.startsWith(`${r}.`))) },
  {
    id: "0.1.25_rules_split",
    scope: "global",
    what: "the installed rules lie flat in <state>/rules",
    old: (s) => {
      const rec = setup(s);
      return !preModules(rec) && (preSplit(rec) || flatLink(s));
    }
  },
  { id: "0.1.28_reply_language", scope: "global", what: "the reply language is set only as a Claude plugin option", old: pluginLanguage },
  {
    id: "0.1.30_private_repos",
    scope: "project",
    what: "agent tools lie in scripts/.agent/",
    old: (r) => path.resolve(r) !== path.resolve(home()) && anyFile(
      path.join(r, "scripts", ".agent"),
      () => true,
      (d) => [".git", "__pycache__"].includes(path.basename(d))
    )
  },
  {
    id: "0.1.31_codex_memory_global",
    scope: "global",
    what: "setup.json records Codex memory settings per project",
    old: (s) => {
      const p = obj(setup(s)["platforms"]);
      return "memory-codex" in p || "memory-codex-trust" in p;
    }
  },
  { id: "0.1.36_t3_rules_entry", scope: "global", what: "setup.json records rules entries in T3 Code's Antigravity instances", old: (s) => "t3" in obj(obj(setup(s)["platforms"])["antigravity"]) }
];
var IDS = TABLE.map((r) => r.id);
function projectOf(cwd) {
  const own = cwd ? projectRoot(path.resolve(cwd)) : null;
  return own === null ? null : projectStateRoot(own).replace(process.platform === "win32" ? /^[a-z]:/ : /^$/, (d) => d.toUpperCase());
}
function owed(project, { scope, state = stateRoot() } = {}) {
  const layout = project !== null && layoutOn(project);
  return TABLE.filter((r) => {
    if (r.scope === "global") return scope !== "project" && r.old(state);
    return scope !== "global" && project !== null && (r.scope !== "corpus" || layout) && r.old(project);
  }).map(({ id, scope: scope2, what }) => ({ id, scope: scope2, what }));
}
function command(list, project, state, root) {
  const manifest = json(path.join(root, ".claude-plugin", "plugin.json"));
  const url = typeof manifest["repository"] === "string" ? manifest["repository"] : obj(manifest["repository"])["url"];
  const dir = path.join(os.tmpdir(), `${NAME}-${BRANCH}-${Date.now().toString(36)}`).split(path.sep).join("/");
  const inProject = list.some((o) => o.scope !== "global");
  const where = inProject ? `${list.some((o) => o.scope === "global") ? "" : "--scope project "}--project "${project}"` : "--scope global";
  const run = (args) => `uv run --no-project --quiet "${dir}/plugins/${NAME}/tools/migrate.py" ${args}`;
  const record = json(path.join(state, "migrations.json"));
  const declined = [record["global"], inProject ? obj(record["projects"])[project] : null].flatMap((e) => Array.isArray(obj(e)["declined"]) ? obj(e)["declined"] : []);
  return [
    `git clone --quiet --depth 1 --branch ${BRANCH} "${url}" "${dir}"`,
    ...inProject ? NEVER_RUN.filter((id) => !declined.includes(id)).map((id) => run(`decline ${id} --project "${project}"`)) : [],
    ...list.filter((o) => declined.includes(o.id)).map((o) => run(`apply ${o.id} ${where}`)),
    run(`apply --all ${where}`)
  ].join(" && ");
}
function refuseOld(list, project, { state = stateRoot(), root = PLUGIN_ROOT } = {}) {
  if (!list.length) return "";
  const version = json(path.join(root, ".claude-plugin", "plugin.json"))["version"];
  return `${NAME} ${version} has no code for the old layout found ${list.some((o) => o.scope !== "global") ? `in ${project}` : "on this host"}:
${list.map((o) => `- ${o.id} (${o.scope}): ${o.what}`).join("\n")}
Nothing was changed. The last ${BRANCH} release converts it (each step verifies and restores on failure). One command, needs git and uv:
${command(list, project, state, root)}`;
}
var USAGE = "usage: migrate.mjs list|check [--project DIR] [--scope global|project]";
function main(argv) {
  const [verb, ...rest] = argv;
  const opts = {};
  for (let i = 0; i < rest.length; i += 2) opts[rest[i]] = rest[i + 1] ?? "";
  const scope = opts["--scope"];
  if (!["list", "check"].includes(verb ?? "") || Object.entries(opts).some(([k, v]) => !["--project", "--scope"].includes(k) || !v) || scope !== void 0 && scope !== "global" && scope !== "project") {
    console.error(USAGE);
    process.exitCode = 2;
    return;
  }
  const project = projectOf(opts["--project"] ?? process.cwd());
  const list = owed(project, scope ? { scope } : {});
  if (verb === "list") console.log(JSON.stringify(list));
  else if (list.length) {
    console.log(refuseOld(list, project));
    process.exitCode = 1;
  }
}

export {
  projectOf,
  owed,
  refuseOld,
  main
};
//# sourceMappingURL=chunk-OXJ5XQT6.mjs.map
