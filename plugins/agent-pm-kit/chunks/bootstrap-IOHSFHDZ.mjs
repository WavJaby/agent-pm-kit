import {
  memoryNotice,
  ownSections
} from "./chunk-SJPYB4QZ.mjs";
import {
  skillsDue
} from "./chunk-NKQAEVWY.mjs";
import "./chunk-M36OHHO3.mjs";
import "./chunk-E4ME4FE5.mjs";
import {
  SPARSE_FILE,
  SPARSE_MEMBER,
  privateRepos
} from "./chunk-WLKDUEDZ.mjs";
import "./chunk-YQRWFHOC.mjs";
import {
  codexStale,
  rulesChanged,
  rulesSha,
  setUnchanged,
  staleCopies
} from "./chunk-U7LJWD5X.mjs";
import "./chunk-O2P4C7YV.mjs";
import {
  startDetached
} from "./chunk-LHWIBPF6.mjs";
import {
  t3Thread
} from "./chunk-3OU2EXRD.mjs";
import "./chunk-WMZM3QGK.mjs";
import "./chunk-A2RWQFUF.mjs";
import "./chunk-MK7TTCB5.mjs";
import "./chunk-7BD7PJFE.mjs";
import "./chunk-X4QKC55J.mjs";
import "./chunk-CPVQB5ZM.mjs";
import "./chunk-6V7HAGVA.mjs";
import "./chunk-5U2VHOV4.mjs";
import "./chunk-JTHPENGS.mjs";
import {
  writeFileAtomic
} from "./chunk-ENPIDIIG.mjs";
import {
  PM,
  callEvent,
  contextOutput,
  replyIsRead,
  role,
  sticky
} from "./chunk-2TJH4FP6.mjs";
import "./chunk-NZAMWIVQ.mjs";
import {
  hookError
} from "./chunk-4NKKRRMP.mjs";
import {
  PLUGIN_ROOT
} from "./chunk-5IZVCS4I.mjs";
import {
  DOCS_TABLE,
  NAME,
  findRoot,
  layoutOn,
  mainCheckout,
  projectRoot,
  projectStateRoot,
  stateRoot,
  t3AntigravityInstances
} from "./chunk-2PWBDHSI.mjs";
import "./chunk-FLGC65SR.mjs";

// plugins/agent-pm-kit/lib/bootstrap.ts
import { createHash } from "node:crypto";
import fs2 from "node:fs";
import path2 from "node:path";

// plugins/agent-pm-kit/lib/changelog.ts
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

// plugins/agent-pm-kit/lib/personal.ts
import fs from "node:fs";
import path from "node:path";
var mtime = (f) => {
  try {
    return fs.statSync(f).mtimeMs;
  } catch {
    return null;
  }
};
function indexStale(state) {
  const store = path.join(state, "personal");
  let names = [];
  try {
    names = fs.readdirSync(path.join(store, "entries")).filter((n) => n.endsWith(".md"));
  } catch {
    return false;
  }
  if (!names.length) return false;
  const index = mtime(path.join(store, "index", "INDEX.md"));
  const newest = Math.max(...names.map((n) => mtime(path.join(store, "entries", n)) ?? 0));
  return index === null || newest > index;
}
function syncIfStale(state, root) {
  if (!indexStale(state)) return false;
  startDetached(process.execPath, [path.join(root, "tools", "personal.mjs"), "sync"]);
  return true;
}

// plugins/agent-pm-kit/lib/bootstrap.ts
function sync(file, bytes) {
  try {
    if (fs2.readFileSync(file).equals(bytes)) return;
  } catch {
  }
  writeFileAtomic(file, bytes);
}
var readJson = (f) => {
  try {
    return JSON.parse(fs2.readFileSync(f, "utf8"));
  } catch {
    return {};
  }
};
function nudge(state, root) {
  const version = readJson(path2.join(root, ".claude-plugin", "plugin.json")).version ?? "";
  const done = readJson(path2.join(state, "setup.json"));
  if (!rulesChanged(root, done)) return null;
  const shipped = rulesSha(root, Array.isArray(done.modules) ? done.modules : []);
  const mark = path2.join(state, "setup-nudged");
  let last = "";
  try {
    last = fs2.readFileSync(mark, "utf8").trim();
  } catch {
  }
  if (last === shipped) return null;
  const what = !done.rules_sha ? "agent-pm-kit is installed but its setup has not run." : done.rules === "declined" ? `The rules shipped by agent-pm-kit (version ${version}) changed since the Manager reviewed and declined them.` : `The rules shipped by agent-pm-kit (version ${version}) changed since setup last recorded them.`;
  const text = `${what} Tell the Manager once, in this turn's closing message: run \`/agent-pm-kit:setup\` to review the rules against their CLAUDE.md and link the chosen ones into the config dir's rules/ (it backs up CLAUDE.md and settings.json first and cuts from CLAUDE.md only sections they choose to move${done.rules_sha ? "; recorded answers are kept, only what is new is asked" : ""}). Do not run setup yourself.`;
  return { text, mark: () => sync(mark, Buffer.from(shipped, "utf8")) };
}
function syncRules(state, root) {
  const done = readJson(path2.join(state, "setup.json"));
  const shipped = rulesSha(root, Array.isArray(done.modules) ? done.modules : []);
  const imports = [done.choice === "import" ? done.rules_sha : shipped, ...Object.keys(PLATFORM_NAME).map((p) => done.platforms?.[p]?.choice === "import" ? done.platforms[p].rules_sha : shipped)];
  const codex = Array.isArray(done.installed) && (codexStale(state, done).sync.length > 0 || skillsDue(root, done.platforms?.codex));
  if (!codex && !staleCopies(root, state, done).length && !(setUnchanged(root, done) && imports.some((s) => s !== shipped))) return false;
  startDetached(process.execPath, [path2.join(root, "tools", "setup.mjs"), "sync"]);
  return true;
}
var PLATFORM_NAME = { antigravity: "Antigravity", codex: "Codex" };
function t3HooksLacking(instances) {
  return instances.filter(({ dir }) => {
    const own = readJson(path2.join(dir, "config", "hooks.json"))?.[NAME];
    return !(own && typeof own === "object" && !Array.isArray(own) && own.enabled !== false);
  }).map(({ id }) => id);
}
function oncePer(mark, basis, text) {
  const digest = basis ? createHash("sha256").update(basis).digest("hex") : "";
  let last = "";
  try {
    last = fs2.readFileSync(mark, "utf8").trim();
  } catch {
  }
  return { text: digest && last !== digest ? text : "", mark: () => digest ? sync(mark, Buffer.from(digest, "utf8")) : fs2.rmSync(mark, { force: true }) };
}
function platformNudge(state, root) {
  const done = readJson(path2.join(state, "setup.json"));
  const shipped = rulesSha(root, Array.isArray(done.modules) ? done.modules : []);
  const details = /* @__PURE__ */ new Set();
  for (const [p, name] of Object.entries(PLATFORM_NAME)) {
    const rec = done.platforms?.[p];
    if (rec?.choice !== "import") continue;
    if (rec.rules_sha !== shipped && !setUnchanged(root, done)) details.add(`${name}: rules written from an earlier rule set`);
    if (p === "codex" && codexStale(state, done).blocked.length) details.add(`${name}: AGENTS.override.md is missing or not setup's, and its inputs changed`);
  }
  const agyHooks = done.platforms?.["antigravity-hooks"];
  if (agyHooks && typeof agyHooks === "object" && Object.keys(agyHooks).length) {
    for (const id of t3HooksLacking(t3AntigravityInstances())) details.add(`Antigravity: T3 Code instance ${id.slice(0, 8)} does not have the agent-pm-kit hooks`);
  }
  const list = [...details].join("; ");
  return oncePer(path2.join(state, "platform-nudged"), list, `The rules agent-pm-kit installed for Codex or Antigravity are stale: ${list}. Tell the Manager once, in this turn's closing message: run \`/agent-pm-kit:setup\` to refresh them (recorded answers are kept). Do not run setup yourself.`);
}
function ownRulesNudge(state) {
  const done = readJson(path2.join(state, "setup.json"));
  if (!done.rules_sha) return null;
  const open = ownSections().filter((s) => s.state !== "answered"), files = [...new Set(open.map((s) => s.target.paths[0]))].join(", ");
  const basis = !open.length ? "" : done.own_rules ? open.map((s) => `${s.key} ${s.sha}`).join("\n") : "never answered";
  return oncePer(
    path2.join(state, "own-rules-nudged"),
    basis,
    `Own rules: ${open.length} section(s) of the Manager's own instruction files new or changed since their last answer (${files}). Tell the Manager once, in this turn's closing message: run \`/agent-pm-kit:setup\` (own rules step; recorded answers are kept). Do not run setup yourself.`
  );
}
function updateNotice(state, root) {
  const installed = readJson(path2.join(root, ".claude-plugin", "plugin.json")).version;
  if (!installed) return null;
  const mark = path2.join(state, "plugin-version");
  let recorded = "";
  try {
    recorded = fs2.readFileSync(mark, "utf8").trim();
  } catch {
  }
  if (!recorded) recorded = readJson(path2.join(state, "setup.json")).version ?? "";
  if (recorded === installed) return null;
  let items = [];
  if (recorded) {
    try {
      items = actionSince(fs2.readFileSync(path2.join(root, "CHANGELOG.md"), "utf8"), recorded, installed);
    } catch {
    }
  }
  const text = items.length ? `agent-pm-kit is now ${installed} (was ${recorded}). Action needed for the Manager:
${items.map((i) => `- ${i}`).join("\n")}
Relay each item to the Manager once, in this turn's closing message. Do not act on them yourself.` : "";
  return {
    text,
    mark: () => {
      if (recorded) sync(path2.join(state, "plugin-version.prev"), Buffer.from(`${JSON.stringify({ version: recorded, updated_at: (/* @__PURE__ */ new Date()).toISOString() })}
`, "utf8"));
      sync(mark, Buffer.from(installed + "\n", "utf8"));
    }
  };
}
function memory(state, cwd, root) {
  const project = cwd ? projectRoot(path2.resolve(cwd)) : null;
  return project !== null && layoutOn(project) ? memoryNotice(state, projectStateRoot(project), root) : null;
}
var isDirectory = (p) => fs2.existsSync(p) && fs2.statSync(p).isDirectory();
var hasPaperSources = (papers) => isDirectory(papers) && fs2.readdirSync(papers).some((name) => isDirectory(path2.join(papers, name, "source")));
function sparseNotice(corpus) {
  if (fs2.existsSync(path2.join(corpus, "t3.json")) || !hasPaperSources(path2.join(corpus, "papers"))) return null;
  const json = JSON.stringify({ worktreeSparsePatternsPath: SPARSE_FILE });
  return `docs/${DOCS_TABLE.PRIVATE} has paper sources and no t3.json: commit both files in docs/${DOCS_TABLE.PRIVATE} before registering it: t3.json = ${json}, and ${SPARSE_FILE} with the lines ${SPARSE_MEMBER.join(" and ")} (add other large data folders workers do not need). Otherwise T3 copies the paper sources into every worktree.`;
}
function t3Registration(cwd) {
  if (!cwd || !t3Thread()) return null;
  const checkout = findRoot(cwd, [".git"]);
  if (!checkout) return null;
  const main2 = mainCheckout(checkout);
  const paths = privateRepos(main2).map((repo) => path2.join(main2, repo));
  if (!paths.length) return null;
  const lines = [
    `T3 worktree registration. Compare \`t3_project_read\` \`trackedFolders\` paths with these private repos of the main checkout: ${JSON.stringify(paths)}`,
    "If every path is registered, continue. If any are missing, ask the Manager to switch this PM thread to Full access for one turn. In that turn call `t3_project_update` with the existing `trackedFolders` plus the missing repos (the field replaces the list), then ask the Manager to switch back to Auto."
  ];
  const sparse = sparseNotice(path2.join(main2, "docs", DOCS_TABLE.PRIVATE));
  if (sparse) lines.push(sparse);
  return { text: lines.join("\n") };
}
var guarded = (fn) => {
  try {
    return fn();
  } catch (e) {
    hookError("bootstrap", e);
    return null;
  }
};
function main(call) {
  try {
    const root = PLUGIN_ROOT;
    const state = stateRoot();
    fs2.mkdirSync(state, { recursive: true });
    sync(path2.join(state, "launch.mjs"), fs2.readFileSync(path2.join(root, "lib", "launch.mjs")));
    sync(path2.join(state, "root"), Buffer.from(root, "utf8"));
    let p;
    try {
      p = callEvent(call);
    } catch {
    }
    if (p?.event !== "SessionStart") return "";
    const { cwd } = p;
    const pm = replyIsRead(call.platform) && role(p) === PM;
    guarded(() => syncRules(state, root));
    if (pm) {
      const setupNudges = [() => nudge(state, root), () => platformNudge(state, root), () => ownRulesNudge(state)];
      const notices = [() => updateNotice(state, root), () => memory(state, cwd, root), ...setupNudges, () => t3Registration(cwd)].map(guarded).filter((n) => Boolean(n));
      const texts = notices.filter((n) => n.text).map((n) => sticky("bootstrap", PM, n.text));
      guarded(() => syncIfStale(state, root));
      return {
        out: texts.length ? contextOutput(p, texts.join("\n\n")) : "",
        delivered: () => {
          for (const n of notices) if (n.mark) guarded(n.mark);
        }
      };
    }
  } catch (e) {
    hookError("bootstrap", e);
  }
  return "";
}
export {
  main
};
//# sourceMappingURL=bootstrap-IOHSFHDZ.mjs.map
