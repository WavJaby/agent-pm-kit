// SPDX-License-Identifier: MIT
// The installed rule set and Claude's link to it: which modules are chosen, the copies in <state>/rules/{shared,pm,worker}, the person's own and kept files among them, <config>/rules/agent-pm-kit{,-personal}.
// Every platform installs this one set; how it reaches Codex and Antigravity is in setup-platform.ts.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { candidates } from "./account-core.ts";
import { readJson } from "./config.ts";
import { counted, manifestOf, type ModuleManifest } from "./modules.ts";
import { NAME, stateRoot } from "./paths.ts";
import { PLUGIN_ROOT } from "./plugin-root.ts";
import { BINDS_DIR, coreRules, rulesSha, setUnchanged } from "./rules.ts";
import { Refusal, byText, canon, isDir, isFile, keyOf, linkTarget, mdFiles, message, norm, normLines, present, readBytes, readText, record, removeLink, sections, spans, updateRecord, withRecordLock, writeIfChanged, writeRecord, type Json } from "./setup-files.ts";
import { findExecutable } from "./which.ts";

// ---- the shipped set

let modDir = path.join(PLUGIN_ROOT, "rules");
/** Tests only (--fake-modules): dir holds modules.json + modules/ in place of rules/. */
export const useModules = (dir: string): void => {
  modDir = path.resolve(dir);
};

const quote = (s: unknown): string => `'${s}'`;
const FIELDS: Record<string, (v: unknown) => boolean> = { question: isText, example: isText, binds: isText, settings_keys: Array.isArray };
const OPTIONAL: Record<string, (v: unknown) => boolean> = { group: isText, default: (v) => typeof v === "boolean", label: isText };
function isText(v: unknown): v is string {
  return typeof v === "string";
}
const moduleFile = (name: string): string => path.join(modDir, "modules", `${name}.md`);
export const coreNames = (): string[] => coreRules(PLUGIN_ROOT).map(([n]) => n);
export const moduleName = (name: string, m: ModuleManifest): string => `${BINDS_DIR[m[name]!.binds as string]}/${name}`;

function entryProblem(name: string, e: any, core: ReadonlySet<string>): string | null {
  const isObject = e !== null && typeof e === "object" && !Array.isArray(e);
  const bad = [...Object.keys(FIELDS).filter((k) => !isObject || !FIELDS[k]!(e[k])), ...Object.keys(OPTIONAL).filter((k) => isObject && Object.hasOwn(e, k) && !OPTIONAL[k]!(e[k]))];
  if (bad.length) return `fields ${bad.join(", ")} missing or of the wrong type`;
  if (!Object.hasOwn(BINDS_DIR, e.binds)) return `binds ${quote(e.binds)} not one of pm, workers, all`;
  if (e.default !== undefined && e.group === undefined) return "default without group";
  if (e.group !== undefined && !e.group.trim()) return "group name empty";
  if (core.has(`${BINDS_DIR[e.binds]}/${name}`)) return "a core rule of its audience dir has this name";
  return isFile(moduleFile(name)) ? null : `no ${moduleFile(name)}`;
}
function groupProblem(names: readonly string[], m: ModuleManifest): string | null {
  if (new Set(names.map((n) => m[n]!.question)).size > 1) return "members with different questions";
  const bare = names.filter((n) => !m[n]!.label),
    defaults = names.filter((n) => m[n]!.default === true).length;
  if (bare.length) return `members without a label: ${bare.join(", ")}`;
  return defaults === 1 ? null : `${defaults} members with default true, needs exactly one`;
}
/** rules/modules.json, checked entry by entry and group by group; broken -> Refusal naming the entry or the group. */
export function manifest(): ModuleManifest {
  const file = path.join(modDir, "modules.json"),
    stop = (why: string): never => {
      throw new Refusal(`${file}: ${why}`);
    };
  let m: ModuleManifest;
  try {
    m = manifestOf(PLUGIN_ROOT, modDir);
  } catch (e) {
    return stop(message(e));
  }
  if (m === null || typeof m !== "object" || Array.isArray(m)) stop("not an object");
  const core = new Set(coreNames());
  for (const [name, e] of Object.entries(m)) {
    const why = entryProblem(name, e, core);
    if (why) stop(`module ${quote(name)}: ${why}`);
  }
  for (const g of new Set(
    Object.values(m)
      .map((e) => e.group)
      .filter((g) => g !== undefined),
  )) {
    const why = groupProblem(
      Object.keys(m).filter((n) => m[n]!.group === g),
      m,
    );
    if (why) stop(`group ${quote(g)}: ${why}`);
  }
  return m;
}

/** The chosen modules in manifest order; an unknown name or two members of one group -> Refusal. */
function pickModules(names: readonly string[]): string[] {
  const m = manifest(),
    unknown = names.filter((n) => !Object.hasOwn(m, n)),
    groups = new Map<unknown, string>();
  if (unknown.length) throw new Refusal(`unknown module(s): ${unknown.join(", ")}; known: ${Object.keys(m).join(", ") || "none"}`);
  return Object.keys(m)
    .filter((n) => names.includes(n))
    .map((n) => {
      const g = m[n]!.group;
      if (groups.has(g)) throw new Refusal(`group ${quote(g)}: two members chosen (${groups.get(g)}, ${n}); pick one`);
      if (g !== undefined) groups.set(g, n);
      return n;
    });
}
/** The set setup.json counts, one per person and every platform; no record -> the fresh-install default. */
export function recordedModules(): string[] {
  const m = manifest(),
    rec = record();
  return Object.keys(m).filter((n) => counted(n, m, rec));
}

export const versionAndSha = (mods: string[]): { version: string; rules_sha: string } => ({ version: readJson(path.join(PLUGIN_ROOT, ".claude-plugin", "plugin.json")).version, rules_sha: rulesSha(PLUGIN_ROOT, mods, modDir) });

// ---- installed names "<audience>/<stem>" and their files

export const installedDir = (): string => path.join(stateRoot(), "rules");
export const installedPath = (rule: string): string => `${path.join(installedDir(), ...rule.split("/"))}.md`;
/** The plugin's file of an installed name: the core rule, else the module of that stem. */
export function sourceFile(rule: string): string {
  const core = `${path.join(PLUGIN_ROOT, "rules", ...rule.split("/"))}.md`;
  return isFile(core) ? core : moduleFile(rule.split("/").at(-1)!);
}
/** Core rules, then the chosen modules in manifest order. */
export function installedNames(mods: readonly string[]): string[] {
  const m = manifest();
  return [...coreNames(), ...mods.map((n) => moduleName(n, m))];
}
const list = (v: unknown): any[] => (Array.isArray(v) ? v : []);

/** The file at a kit rule's name is the person's: setup never installed it, it is not kept, and its bytes are not the shipped ones. */
const isTheirs = (rule: string, installed: readonly string[], keep: readonly string[]): boolean => !keep.includes(rule) && !installed.includes(rule) && isFile(installedPath(rule)) && !readBytes(installedPath(rule))!.equals(readBytes(sourceFile(rule)) ?? Buffer.alloc(0));

/** Installs core + mods into <state>/rules and records them. Removes only what an earlier setup installed and the set no longer holds; a kept file that exists stays.
 *  The person's file under a wanted name -> Refusal before any write. Files and record under one lock: a session start's sync rewrites the same copies. */
export function copyRules(mods: readonly string[], keep: readonly string[]): void {
  const want = installedNames(mods);
  updateRecord((rec) => {
    const prev = list(rec.installed),
      theirs = want.filter((r) => isTheirs(r, prev, keep));
    if (theirs.length) throw new Refusal(`${theirs.join(", ")} in ${installedDir()} is your own file under a plugin rule name: rename it, or keep it (apply --keep), then rerun`);
    for (const r of want) if (!keep.includes(r) || !isFile(installedPath(r))) writeIfChanged(installedPath(r), fs.readFileSync(sourceFile(r)));
    for (const r of prev) if (!want.includes(r) && isFile(installedPath(r))) fs.unlinkSync(installedPath(r));
    return { ...rec, installed: want };
  });
}

/** Kept names in installed order; names null = the recorded ones still in the set. A given name outside the set -> Refusal. */
export function pickKeep(names: readonly string[] | null, mods: readonly string[]): string[] {
  const known = installedNames(mods),
    given = names?.map((n) => n.replace(/\.md$/, "")) ?? list(record().keep);
  const unknown = names === null ? [] : given.filter((n) => !known.includes(n));
  if (unknown.length) throw new Refusal(`--keep: not in the installed rule set: ${unknown.join(", ")}; installed: ${known.join(", ")}`);
  return known.filter((n) => given.includes(n));
}
export const saveKeep = (keep: string[]): void => updateRecord(({ keep: _, ...rec }) => ({ ...rec, ...(keep.length ? { keep } : {}) }));

/** Stem of every rule the kit has, module chosen or not, in any audience. */
export const kitStems = (): string[] => installedNames(Object.keys(manifest())).map((n) => n.split("/").at(-1)!);
const stems = (rules: readonly string[]): string[] => rules.filter((n) => n.startsWith("shared/")).map((n) => n.slice("shared/".length));
/** Stems of the person's own files in <state>/rules/shared: under no kit name, chosen or not. */
export function ownShared(): string[] {
  const kit = stems(installedNames(Object.keys(manifest())));
  return mdFiles(path.join(installedDir(), "shared"))
    .map((f) => path.basename(f, ".md"))
    .filter((s) => !kit.includes(s));
}
/** Stems every platform's global rules carry: the set's shared rules + ownShared(). */
export const sharedDelivered = (mods: readonly string[]): string[] => [...new Set([...stems(installedNames(mods)), ...ownShared()])].sort(byText);

// ---- kit text in the person's files

type Source = { rule: string; file: string; module: boolean };
/** Every core rule, then every module, chosen or not. */
function allSources(): Source[] {
  const m = manifest();
  return [...coreRules(PLUGIN_ROOT).map(([rule, file]) => ({ rule, file, module: false })), ...Object.keys(m).map((n) => ({ rule: moduleName(n, m), file: moduleFile(n), module: true }))];
}

export type KitSection = { section: string; rule: string; match: "same" | "differs"; found: number; total: number; start: number; end: number };
/** Sections of a file under a kit rule's heading. "same": at least half of the lines are the kit's (a heading alone counts); "differs" (only with every): fewer, so perhaps the person's own.
 *  Rules of several audiences share a heading: their lines count together, rule = the one that holds most of them. */
export function kitSections(file: string, { every = false }: { every?: boolean } = {}): KitSection[] {
  const byTitle = new Map<string, { rule: string; lines: Set<string> }[]>();
  for (const { rule, file: f } of allSources()) for (const { title, body } of sections(readText(f))) byTitle.set(norm(title), [...(byTitle.get(norm(title)) ?? []), { rule, lines: new Set(normLines(body)) }]);
  const lines = readText(file).split("\n");
  return spans(lines).flatMap(({ title, head, start, end }) => {
    const parts = byTitle.get(norm(title));
    if (head === null || !parts) return [];
    const mine = normLines(lines.slice(start, end)),
      hits = parts.map((p) => mine.filter((l) => p.lines.has(l)).length);
    const found = mine.filter((l) => parts.some((p) => p.lines.has(l))).length,
      match = 2 * found >= mine.length ? ("same" as const) : ("differs" as const);
    return every || match === "same" ? [{ section: title, rule: parts[hits.indexOf(Math.max(...hits))]!.rule, match, found, total: mine.length, start: head, end }] : [];
  });
}

/** One row per rule section against <config>/CLAUDE.md: new | same | differs | imported; then the person's files in <state>/rules: foreign, or shadowed (under a kit name). Read-only. */
export function compare(cfg: string): Json[] {
  const own = readText(path.join(cfg, "CLAUDE.md")),
    ownRaw = own.split("\n"),
    ownLines = new Set(normLines(ownRaw));
  const bodies = new Map(
    sections(own)
      .filter((s) => s.title)
      .map((s) => [norm(s.title), s.body.join("\n").trim()]),
  );
  const names = installedNames(recordedModules()),
    rec = record(),
    installed = list(rec.installed),
    keep = list(rec.keep);
  const linked = rulesLinked(cfg); // pm/ and worker/ come from the role-rules hook while the shared/ link is ours
  const imported = new Set([...linkedRules(cfg, "rules").map((n) => `shared/${n}`), ...(linked ? names.filter((n) => !n.startsWith("shared/")) : [])]);
  const rows: Json[] = allSources().flatMap(({ rule, file, module }) =>
    sections(readText(file)).flatMap(({ title, body }) => {
      const lines = normLines(body),
        found = lines.filter((l) => ownLines.has(l)).length,
        theirs = bodies.get(norm(title));
      if (!lines.length) return [];
      const row = { rule, section: title, found, total: lines.length, ...(module ? { module } : {}), ...(names.includes(rule) && keep.includes(rule) && isFile(installedPath(rule)) ? { kept: true } : {}) };
      if (imported.has(rule)) return [{ ...row, status: "imported" }];
      if (found === lines.length) return [{ ...row, status: "same" }];
      if (theirs === undefined && !found) return [{ ...row, status: "new" }];
      return [{ ...row, status: "differs", rule_text: body.join("\n").trim(), user_text: theirs ?? ownRaw.filter((l) => lines.includes(norm(l))).join("\n") }];
    }),
  );
  for (const f of mdFiles(installedDir(), { deep: true })) {
    const rule = path.relative(installedDir(), f).slice(0, -3).replaceAll(path.sep, "/");
    if (!installed.includes(rule) && !names.includes(rule)) rows.push({ rule, status: "foreign", path: f });
  }
  return [...rows, ...names.filter((n) => isTheirs(n, installed, keep)).map((n) => ({ rule: n, status: "shadowed", path: installedPath(n) }))];
}

// ---- the personal store

export const personalStore = (): string => path.join(stateRoot(), "personal");
export const personalIndex = (): string => path.join(personalStore(), "index", "INDEX.md");
export const INDEX_HEAD =
  "<!-- generated by personal.mjs sync from ../entries/*.md; never edit by hand -->\n# Personal memory index\nA line that bears on the task -> read `entries/<slug>.md` beside this index first; each entry is what was true when written, so check it against its source. Repeated errors or confusing behaviour mid-task -> scan this index again.\n";

/** Creates the store when nothing is there: entries/, an empty index, a local git repo with one commit. -> created. */
export function initStore(): boolean {
  const store = personalStore(),
    git = findExecutable("git").exe;
  if (present(store)) return false;
  fs.mkdirSync(path.join(store, "entries"), { recursive: true });
  writeIfChanged(personalIndex(), INDEX_HEAD);
  for (const args of git
    ? [
        ["init", "-q"],
        ["add", "-A"],
        ["-c", "user.name=personal.mjs", "-c", "user.email=personal@localhost", "commit", "-q", "-m", "init"],
      ]
    : []) {
    const r = spawnSync(git!, ["-C", store, ...args], { encoding: "utf8", windowsHide: true });
    if (r.status !== 0) throw new Refusal(`git ${args.at(-1) === "init" ? "commit" : args[0]} in ${store} failed: ${r.error?.message ?? r.stderr.trim()}`);
  }
  return true;
}

// ---- Claude's links: Claude Code loads every <config>/rules/**/*.md, through a junction too

type Kind = "rules" | "personal";
type LinkStatus = "absent" | "ours" | "foreign" | "real";
const linkPath = (cfg: string, kind: Kind): string => path.join(cfg, "rules", kind === "rules" ? NAME : `${NAME}-personal`);
const linkDir = (kind: Kind): string => (kind === "rules" ? path.join(installedDir(), "shared") : path.dirname(personalIndex()));
function reaches(p: string, target: string): boolean {
  const t = linkTarget(p);
  return t !== null && (t === keyOf(target) || (fs.existsSync(p) && fs.existsSync(target) && canon(p) === canon(target)));
}
/** ours = points to linkDir(kind), resolving or not; foreign = a link elsewhere; real = no link. */
function linkStatus(cfg: string, kind: Kind): { status: LinkStatus; target: string | null } {
  const p = linkPath(cfg, kind),
    target = linkTarget(p);
  if (!present(p)) return { status: "absent", target };
  return { status: target === null ? "real" : reaches(p, linkDir(kind)) ? "ours" : "foreign", target };
}
/** Every shared rule file loads in this config dir. */
export const rulesLinked = (cfg: string): boolean => linkStatus(cfg, "rules").status === "ours";
const linkedRules = (cfg: string, kind: Kind): string[] => (linkStatus(cfg, kind).status === "ours" ? mdFiles(linkPath(cfg, kind)).map((f) => path.basename(f, ".md")) : []);

/** Every Claude config dir: the discovered ones, then the config-links group's. */
export function configDirs(): string[] {
  const links = readJson(path.join(stateRoot(), "config-links.json"));
  const dirs = [...candidates().map((c) => c.dir), links.primary, ...list(links.mirrors)].filter((d) => typeof d === "string");
  return [...new Map(dirs.toReversed().map((d) => [canon(d), d])).values()].toReversed();
}
/** cfg, then the other dirs of its config-links group: they share CLAUDE.md by hard link but not rules/, so each gets the link. */
export function linkGroup(cfg: string): string[] {
  const m = readJson(path.join(stateRoot(), "config-links.json")),
    group: string[] = m.primary ? [m.primary, ...list(m.mirrors)] : [];
  const others = group.filter((d) => canon(d) !== canon(cfg));
  return others.length < group.length ? [cfg, ...others] : [cfg];
}
const conflicts = (dirs: readonly string[], kind: Kind): Json[] =>
  dirs
    .map((dir) => ({ dir, path: linkPath(dir, kind), ...linkStatus(dir, kind) }))
    .filter((r) => r.status === "real" || r.status === "foreign")
    .map((r) => ({ ...r, detail: "not ours: never replaced; move it aside or move pm-kit rules into ~/.agent-pm-kit/rules/shared/ (PMs and workers), ~/.agent-pm-kit/rules/pm/ (PMs), or ~/.agent-pm-kit/rules/worker/ (workers), then rerun" }));

/** Links every dir (conflicts checked before), verifies that exactly the target's files load; a failure puts every link back and throws. -> the links made. */
function link(dirs: readonly string[], kind: Kind): string[] {
  const target = linkDir(kind),
    want = mdFiles(target).map((f) => path.basename(f, ".md"));
  const todo = dirs
      .map((d) => linkPath(d, kind))
      .filter((p) => !reaches(p, target))
      .map((p) => ({ p, was: linkTarget(p) })),
    done: typeof todo = [],
    made: string[] = [];
  const make = (to: string, p: string): void => fs.symlinkSync(to, p, "junction"); // a Windows symlink needs a privilege, a junction none
  try {
    for (const t of todo) {
      const dir = path.dirname(t.p);
      if (!isDir(dir)) {
        fs.mkdirSync(dir, { recursive: true });
        made.push(dir);
      }
      done.push(t);
      if (t.was !== null) removeLink(t.p);
      make(target, t.p);
    }
    for (const d of dirs) {
      const got = linkedRules(d, kind);
      if (got.join("\n") !== want.join("\n")) throw new Error(`${linkPath(d, kind)}: verify failed: loads ${got.join(", ")}; want ${want.join(", ")}`);
    }
  } catch (e) {
    for (const { p, was } of done) {
      if (linkTarget(p) !== null) removeLink(p);
      if (was !== null) make(was, p);
    }
    for (const d of made) if (isDir(d) && !fs.readdirSync(d).length) fs.rmdirSync(d);
    throw e;
  }
  return todo.map((t) => t.p);
}
/** Our link goes from each group dir, never what it points to; a real dir or a foreign link stays and is listed. */
export function unlink(cfg: string, kind: Kind): { removed: string[]; kept: Json[] } {
  const out = { removed: [] as string[], kept: [] as Json[] };
  for (const d of linkGroup(cfg)) {
    const p = linkPath(d, kind),
      { status } = linkStatus(d, kind);
    if (status === "ours") {
      removeLink(p);
      out.removed.push(p);
    } else if (status !== "absent") out.kept.push({ path: p, status });
  }
  return out;
}

// ---- apply (Claude) and sync

const OTHER_STEPS = ["installed", "own_rules", "settings", "t3", "antigravity", "platforms"]; // records that outlive a rules choice
/** Installs and records the set, then links it (import) or takes our links away (skip). modules, keep null = as recorded. */
export function applyClaude(cfg: string, choice: "import" | "skip", modules: readonly string[] | null, keepNames: readonly string[] | null): Json {
  const mods = modules === null ? recordedModules() : pickModules(modules),
    keep = pickKeep(keepNames, mods),
    dirs = linkGroup(cfg),
    importing = choice === "import";
  const blocked = importing ? [...conflicts(dirs, "rules"), ...conflicts(dirs, "personal")] : [];
  if (blocked.length) return { conflicts: blocked };
  copyRules(mods, keep);
  const linked = importing ? link(dirs, "rules") : [];
  if (!importing) unlink(cfg, "rules");
  // the index loads with the rules: without the personal-memory rule it would be an unexplained list
  const personal = importing ? { personal: { store_created: initStore(), linked: isDir(linkDir("personal")) ? link(dirs, "personal") : [] } } : {};
  const rec = { ...versionAndSha(mods), choice, rules: importing ? installedNames(mods) : "declined", modules: mods, offered: Object.keys(manifest()), ...(keep.length ? { keep } : {}) };
  updateRecord((cur) => ({ ...rec, ...Object.fromEntries(Object.entries(cur).filter(([k]) => OTHER_STEPS.includes(k))) }));
  return { linked, ...personal, ...rec };
}

/** The installed copies follow this plugin; `deliver` then brings the other platforms' files up to date (under the record's lock: writeRecord only) and returns the Codex overrides it wrote.
 *  A group the record never offered: its default member joins now, unless its file is the person's. The shipped sha is recorded only for an unchanged set: a changed one stays for the setup nudge. */
export function syncRules(deliver: (delivered: string[]) => string[]): { written: string[]; codex: string[]; recorded: boolean } {
  const nothing = { written: [], codex: [], recorded: false };
  if (!Array.isArray(record().installed)) return nothing; // before the lock: it would create <state>
  return withRecordLock(() => {
    const rec = record(),
      keep = list(rec.keep),
      m = manifest(),
      mods = recordedModules();
    if (!Array.isArray(rec.installed)) return nothing;
    const fresh = Array.isArray(rec.modules) ? mods.map((n) => moduleName(n, m)).filter((n) => !rec.installed.includes(n) && !isTheirs(n, rec.installed, keep)) : [];
    const installed: string[] = [...rec.installed, ...fresh];
    if (fresh.length) writeRecord({ ...rec, installed });
    const written = installed.filter((r) => !keep.includes(r) && isFile(sourceFile(r)) && writeIfChanged(installedPath(r), fs.readFileSync(sourceFile(r))));
    const codex = deliver(sharedDelivered(mods));
    const now = record(),
      recorded = setUnchanged(PLUGIN_ROOT, now, m); // read again: deliver records what it wrote
    if (recorded) {
      const { rules_sha } = versionAndSha(now.modules),
        stamp = (r: any): any => (r?.choice === "import" ? { ...r, rules_sha } : r);
      writeRecord({ ...stamp(now), ...(now.platforms ? { platforms: Object.fromEntries(Object.entries<any>(now.platforms).map(([p, r]) => [p, stamp(r)])) } : {}) });
    }
    return { written, codex, recorded };
  });
}
