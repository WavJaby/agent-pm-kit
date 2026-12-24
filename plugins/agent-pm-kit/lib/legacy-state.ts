// SPDX-License-Identifier: MIT
// Old layouts this version has no code for, and the one refusal about them. Row = 0.1.x migration id, scope, layout check. Read-only; the conversion lives on branch 0.1.x only.
// In the table: a migration whose absence leaves data where, or in a form, this version does not read. Not in it: one that only appends `close` / `msg` ledger rows, changes a value read the same without it,
// homes content by judgement (guided), or whose old form this version still converts (the pre-commit shim: git_hooks.py --init).
// Each check reads the layout, never <state>/migrations.json, and is true only where the 0.1.x probe of the same id is: the printed command always clears what is refused.
// Callers: bootstrap (PM session start notice), tools/setup.py and docs_state.py through tools/migrate.mjs check.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { candidates } from "./account-core.ts";
import { BCP47 } from "./options.ts";
import { DOCS_TABLE, NAME, docsPaths, home, layoutOn, optInAt, projectRoot, projectStateRoot, stateOn, stateRoot, uvRun } from "./paths.ts";
import { PLUGIN_ROOT } from "./plugin-root.ts";
import { isNoteKey } from "./project-docs/lang/index.ts";

export type Scope = "global" | "project" | "corpus"; // corpus = a project row owed only while its docs layout is on
export type Owed = { id: string; scope: Scope; what: string };
type Row = Owed & { old: (root: string) => boolean }; // root = <state> for global, the main checkout for the others

const BRANCH = "0.1.x";
// 0.1.x migrations that only append `close` rows, judged from citations: `apply --all` would close unfinished requests a plan merely cites, so the command declines them first.
const NEVER_RUN = ["0.1.22_req_citations", "0.1.33_req_record_retire"];

const text = (f: string): string => { try { return fs.readFileSync(f, "utf8").replace(/^\uFEFF/, ""); } catch { return ""; } };
const obj = (v: unknown): Record<string, any> => (v !== null && typeof v === "object" && !Array.isArray(v) ? v as Record<string, any> : {});
const json = (f: string): Record<string, any> => { try { return obj(JSON.parse(text(f))); } catch { return {}; } };
const isFile = (f: string): boolean => { try { return fs.statSync(f).isFile(); } catch { return false; } };
const isDir = (f: string): boolean => { try { return fs.statSync(f).isDirectory(); } catch { return false; } };

/** A file below dir whose docs-relative path passes; links not followed, dirs named in skip not entered. */
function anyFile(dir: string, pass: (file: string) => boolean, skip: (dir: string) => boolean = () => false): boolean {
  let entries: fs.Dirent[];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return false; }
  return entries.some((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? !skip(p) && anyFile(p, pass, skip) : e.isFile() && pass(p);
  });
}
const present = (p: string): boolean => isFile(p) || anyFile(p, () => true); // an empty directory counts as absent

// --- global: root = <state> ---
const setup = (state: string) => json(path.join(state, "setup.json"));
const preModules = (rec: Record<string, any>): boolean => "choice" in rec && (rec["choice"] === "merge" || !("modules" in rec));

/** An installed rule name without its audience dir (flat <state>/rules/<name>.md). */
function preSplit(rec: Record<string, any>): boolean {
  const platforms = Object.values(obj(rec["platforms"])).map(obj);
  const lists = "installed" in rec ? [rec["installed"], ...platforms.filter((p) => p["choice"] === "import").map((p) => p["rules"])] : [rec["rules"], rec["modules"], ...platforms.map((p) => p["rules"])];
  return lists.filter(Array.isArray).flat().some((n) => typeof n === "string" && !n.includes("/"));
}

const configDirs = (): string[] => candidates().map((c) => c.dir);

/** A config dir (config-links group included) whose rules link still resolves to <state>/rules itself. */
function flatLink(state: string): boolean {
  const links = json(path.join(state, "config-links.json"));
  const group = [links["primary"], ...(Array.isArray(links["mirrors"]) ? links["mirrors"] : [])].filter((p): p is string => typeof p === "string");
  const real = (p: string): string | null => { try { return fs.realpathSync.native(p); } catch { return null; } };
  const rules = real(path.join(state, "rules"));
  return rules !== null && [...configDirs(), ...group].some((d) => real(path.join(d, "rules", NAME)) === rules);
}

const RETIRED_KEYS = ["route.pin", "route.forbid", "route.offer", "route.separate", "route.sigma_p_logit", "route.project_min_n", "route.seed_weight_n", "route.trial.ladder", "route.trial.min_n", "route.trial.margin_p", "route.trial.off", "mode"];
/** The delegation-orchestrator user config holds a key that passes, permanent or under _temp. */
function routingKey(state: string, pass: (key: string) => boolean): boolean {
  const user = json(path.join(state, "delegation-orchestrator", "config.json"));
  return [...Object.keys(user), ...Object.keys(obj(user["_temp"]))].some(pass);
}

function oldCost(state: string): boolean {
  const cost = obj(json(path.join(state, "routing", "benchmarks.local.json"))["cost"]);
  return "anchor" in cost || (Array.isArray(cost["table"]) && cost["table"].some((r) => "pct5h" in obj(r)));
}

/** reply_language set only as the retired Claude plugin option of the default config dir. */
function pluginLanguage(state: string): boolean {
  if ("reply_language" in json(path.join(state, "options.json"))) return false;
  return Object.entries(obj(json(path.join(path.dirname(state), ".claude", "settings.json"))["pluginConfigs"])).some(([key, v]) => {
    const tag = (v && typeof v.options === "object" ? obj(v.options) : obj(v))["reply_language"];
    return key.split("@")[0] === NAME && typeof tag === "string" && BCP47.test(tag.trim());
  });
}

// --- project: root = the main checkout ---
const PRIVATE_DIRS = ["memory", "report", "plan", "papers", "archive"];
const PRIVATE_FILES = ["HANDOFF.md", "hidden-note", ".project-docs"];

/** docs/ entries the project declared its own documentation (.external-roots inside docs/, outside docs/.agent); a dispatch-only project owns all of docs/. = _project.own_roots */
function ownDocs(root: string): (rel: string) => boolean {
  if (stateOn(root) && !layoutOn(root)) return () => true;
  const { docs, privateDir } = docsPaths(root);
  const under = (p: string, dir: string): boolean => p === dir || p.startsWith(dir + path.sep);
  const roots = text(path.join(docs, DOCS_TABLE.EXTERNAL_ROOTS)).split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith("#"))
    .map((l) => path.resolve(root, l)).filter((p) => under(p, docs) && !under(p, privateDir));
  return (rel) => roots.some((r) => under(path.join(docs, rel), r));
}

/** The private corpus at docs/ top level. Without docs/.agent, HANDOFF.md alone is no evidence (a common name in foreign projects, and this notice cannot be declined): a private dir beside it is. */
function publicCorpus(root: string): boolean {
  const { docs, privateDir } = docsPaths(root);
  const own = ownDocs(root);
  const has = (rel: string): boolean => !own(rel) && present(path.join(docs, rel));
  if (isDir(privateDir)) return [...PRIVATE_DIRS, ...PRIVATE_FILES].some(has);
  if (fs.existsSync(privateDir)) return false;
  return has("hidden-note") || has(".project-docs") || (has("HANDOFF.md") && PRIVATE_DIRS.some(has));
}

const ledgerRows = (root: string): any[] => text(docsPaths(root).ledger).split("\n").flatMap((l) => { try { return [obj(JSON.parse(l))]; } catch { return []; } });

const ITEM = /^#{2,3}\s+[*_`~ ]*[A-Z]\d+[a-z]?(?:-[A-Za-z0-9]+)*(?![A-Za-z0-9])/; // an id'd section heading (_project.HEADING_* + SECTION_ID_*)
/** Item state still in doc lines: a `State:` line in an id'd section or an `! AWAY` marker of a live private doc, while the ledger holds no such row. Rows present = the ledger is already the home, a later `State:` line is prose. */
function stateLines(root: string): boolean {
  if (!stateOn(root) || ledgerRows(root).some((r) => r["t"] === "state" || r["t"] === "away")) return false;
  const { docs, privateDir } = docsPaths(root);
  const skip = new Set([path.join(docs, DOCS_TABLE.PAPERS), path.join(privateDir, "archive")]);
  return anyFile(privateDir, (f) => {
    if (!f.endsWith(".md")) return false;
    let fenced = false, item = false;
    return text(f).split(/\r?\n/).some((line) => {
      if (/^ {0,3}(`{3,}|~{3,})/.test(line)) { fenced = !fenced; return false; }
      if (fenced) return false;
      if (/^#{1,6}\s/.test(line)) { item = ITEM.test(line); return false; }
      return (item && /^State:/.test(line)) || /! AWAY \d{4}-\d{2}-\d{2}: \S/.test(line);
    });
  }, (d) => skip.has(d) || path.basename(d).startsWith("."));
}

function dottedNoteKeys(root: string): boolean {
  const { notesHashes, notesIndex } = docsPaths(root);
  const hashes = json(notesHashes);
  return ["symbols", "bodies"].some((part) => Object.keys(obj(hashes[part])).some((k) => !isNoteKey(k)))
    || Object.entries(json(notesIndex)).some(([key, notes]) => Object.keys(obj(notes)).some((n) => n !== key && !n.startsWith(`${key}#`)));
}

/** Version order (the 0.1.x runner's order). */
const TABLE: readonly Row[] = [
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
  { id: "0.1.25_rules_split", scope: "global", what: "the installed rules lie flat in <state>/rules", old: (s) => { const rec = setup(s); return !preModules(rec) && (preSplit(rec) || flatLink(s)); } },
  { id: "0.1.28_reply_language", scope: "global", what: "the reply language is set only as a Claude plugin option", old: pluginLanguage },
  { id: "0.1.30_private_repos", scope: "project", what: "agent tools lie in scripts/.agent/", old: (r) => path.resolve(r) !== path.resolve(home()) && anyFile(path.join(r, "scripts", ".agent"), () => true, (d) => [".git", "__pycache__"].includes(path.basename(d))) },
  { id: "0.1.31_codex_memory_global", scope: "global", what: "setup.json records Codex memory settings per project", old: (s) => { const p = obj(setup(s)["platforms"]); return "memory-codex" in p || "memory-codex-trust" in p; } },
  { id: "0.1.36_t3_rules_entry", scope: "global", what: "setup.json records rules entries in T3 Code's Antigravity instances", old: (s) => "t3" in obj(obj(setup(s)["platforms"])["antigravity"]) },
];
export const IDS = TABLE.map((r) => r.id);

/** The main checkout of the project at cwd (its ledger and corpus are the ones that count), null without a project root. Drive letter upper-cased: the key 0.1.x records under. */
export function projectOf(cwd: string | null | undefined): string | null {
  const own = cwd ? projectRoot(path.resolve(cwd)) : null;
  return own === null ? null : projectStateRoot(own).replace(process.platform === "win32" ? /^[a-z]:/ : /^$/, (d) => d.toUpperCase());
}

/** Old layouts on this host and in project (null = host only). scope: only the host's (global) or only the project's. */
export function owed(project: string | null, { scope, state = stateRoot() }: { scope?: "global" | "project"; state?: string } = {}): Owed[] {
  const layout = project !== null && layoutOn(project);
  return TABLE.filter((r) => {
    if (r.scope === "global") return scope !== "project" && r.old(state);
    return scope !== "global" && project !== null && (r.scope !== "corpus" || layout) && r.old(project);
  }).map(({ id, scope, what }) => ({ id, scope, what }));
}

/** One shell line (bash, PowerShell 7): clones branch 0.1.x into a new temp dir, runs its migrations for the listed scopes. A declined id is skipped by --all, so each owed one is named first. */
function command(list: readonly Owed[], project: string | null, state: string, root: string): string {
  const manifest = json(path.join(root, ".claude-plugin", "plugin.json"));
  const url = typeof manifest["repository"] === "string" ? manifest["repository"] : obj(manifest["repository"])["url"];
  const dir = path.join(os.tmpdir(), `${NAME}-${BRANCH}-${Date.now().toString(36)}`).split(path.sep).join("/");
  const inProject = list.some((o) => o.scope !== "global");
  const where = inProject ? `${list.some((o) => o.scope === "global") ? "" : "--scope project "}--project "${project}"` : "--scope global";
  const run = (args: string): string => uvRun(`${dir}/plugins/${NAME}/tools/migrate.py`, args);
  const record = json(path.join(state, "migrations.json")); // only to word the command: 0.1.x keeps its declined marks here
  const declined = [record["global"], inProject ? obj(record["projects"])[project!] : null].flatMap((e) => (Array.isArray(obj(e)["declined"]) ? obj(e)["declined"] as unknown[] : []));
  return [`git clone --quiet --depth 1 --branch ${BRANCH} "${url}" "${dir}"`,
    ...(inProject ? NEVER_RUN.filter((id) => !declined.includes(id)).map((id) => run(`decline ${id} --project "${project}"`)) : []),
    ...list.filter((o) => declined.includes(o.id)).map((o) => run(`apply ${o.id} ${where}`)),
    run(`apply --all ${where}`)].join(" && ");
}

/** The one refusal text; "" when nothing is owed. */
export function refuseOld(list: readonly Owed[], project: string | null, { state = stateRoot(), root = PLUGIN_ROOT }: { state?: string; root?: string } = {}): string {
  if (!list.length) return "";
  const version = json(path.join(root, ".claude-plugin", "plugin.json"))["version"];
  return `${NAME} ${version} has no code for the old layout found ${list.some((o) => o.scope !== "global") ? `in ${project}` : "on this host"}:\n${list.map((o) => `- ${o.id} (${o.scope}): ${o.what}`).join("\n")}\n`
    + `Nothing was changed. The last ${BRANCH} release converts it (each step verifies and restores on failure). One command, needs git and uv:\n${command(list, project, state, root)}`;
}

const USAGE = "usage: migrate.mjs list|check [--project DIR] [--scope global|project]";
/** list: JSON [{id, scope, what}], exit 0. check: nothing and exit 0, or the refusal text on stdout and exit 1. --project: any dir in the project, default the current one. Exit 2: usage. */
export function main(argv: readonly string[] = process.argv.slice(2)): void {
  const [verb, ...rest] = argv;
  const opts: Record<string, string> = {};
  for (let i = 0; i < rest.length; i += 2) opts[rest[i]!] = rest[i + 1] ?? "";
  const scope = opts["--scope"];
  if (!["list", "check"].includes(verb ?? "") || Object.entries(opts).some(([k, v]) => !["--project", "--scope"].includes(k) || !v) || (scope !== undefined && scope !== "global" && scope !== "project")) {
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
