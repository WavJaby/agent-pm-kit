// SPDX-License-Identifier: MIT
// Identity of the installed rule set: sha256 over name NUL bytes NUL per core rules/<audience>/*.md ("<audience>/<stem>.md", sorted), then rules/modules.json, then modules/<name>.md per chosen module the manifest lists (sorted).
// tools/setup.py rules_sha computes the same (tests/test_parity.py); setup records it in <state>/setup.json with the chosen modules. bootstrap: texts changed in an unchanged set -> `setup.py sync` (no nudge); set changed -> nudge once.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { manifestOf } from "./modules.ts";

type Audience = "shared" | "pm" | "worker";
type RulePart = { file: string; text: string };
type ModuleOn = (name: string) => boolean;

const AUDIENCES: Audience[] = ["shared", "pm", "worker"]; // one dir each, the same in <state>/rules; only shared/ is linked or generated into a platform's global rules (= setup.py AUDIENCES)
const BINDS_DIR: Record<string, Audience> = { all: "shared", pm: "pm", workers: "worker" }; // a module's binds -> its audience dir (= setup.py BINDS_DIR)

/** Core rule files of root as [installed name "<audience>/<stem>", path], sorted by name (= setup.py rule_files). */
function coreRules(root: string): [string, string][] {
  const files: [string, string][] = AUDIENCES.flatMap((a) => {
    const dir = path.join(root, "rules", a);
    return fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith(".md")).map((f): [string, string] => [`${a}/${f.slice(0, -3)}`, path.join(dir, f)]) : [];
  });
  return files.sort(([a], [b]) => (a < b ? -1 : 1));
}

export function rulesSha(root: string, modules: string[] = []): string {
  const dir = path.join(root, "rules");
  const h = crypto.createHash("sha256");
  const put = (name: string, file: string): void => {
    h.update(Buffer.from(name + "\0"));
    h.update(fs.readFileSync(file));
    h.update(Buffer.from("\0"));
  };
  for (const [n, f] of coreRules(root)) put(`${n}.md`, f);
  const manifest = path.join(dir, "modules.json");
  put("modules.json", manifest);
  const listed = JSON.parse(fs.readFileSync(manifest, "utf8"));
  for (const m of [...new Set(modules)].filter((m) => Object.hasOwn(listed, m)).sort()) put(`modules/${m}.md`, path.join(dir, "modules", `${m}.md`));
  return h.digest("hex");
}

/** sha256 over name NUL bytes NUL per existing input of home's AGENTS.override.md: AGENTS.md, <state>/rules/shared/*.md (sorted), the personal INDEX.md (= tools/setup.py codex_inputs_sha, tests/test_parity.py). */
export function codexInputsSha(state: string, home: string): string {
  const dir = path.join(state, "rules", "shared");
  let names: string[] = [];
  try { names = fs.readdirSync(dir).filter((f) => f.endsWith(".md") && !f.startsWith(".")).sort(); } catch { }
  const h = crypto.createHash("sha256");
  const inputs: [string, string][] = [["AGENTS.md", path.join(home, "AGENTS.md")], ...names.map((n): [string, string] => [`shared/${n}`, path.join(dir, n)]), ["personal/INDEX.md", path.join(state, "personal", "index", "INDEX.md")]];
  for (const [name, file] of inputs) {
    let data: Buffer;
    try { data = fs.readFileSync(file); } catch { continue; }
    h.update(Buffer.from(name + "\0"));
    h.update(data);
    h.update(Buffer.from("\0"));
  }
  return h.digest("hex");
}

/** Codex homes of rec (setup.json, codex imported) whose override inputs changed since it was generated: `sync` = the override is setup's, setup.py sync regenerates it; `blocked` = missing or not setup's, only setup can. */
export function codexStale(state: string, rec: any): { sync: string[]; blocked: string[] } {
  const out = { sync: [] as string[], blocked: [] as string[] };
  const codex = rec?.platforms?.codex;
  if (codex?.choice !== "import") return out;
  for (const [home, h] of Object.entries<any>(codex.homes ?? {})) {
    if (h?.inputs_sha === codexInputsSha(state, home)) continue;
    let head = "";
    try { head = fs.readFileSync(path.join(home, "AGENTS.override.md"), "utf8").replace(/^\uFEFF/, "").split("\n", 1)[0]!.trimEnd(); } catch { }
    out[head.startsWith("<!-- agent-pm-kit:generated ") ? "sync" : "blocked"].push(home);
  }
  return out;
}

/** True when root ships the rule set setup.json rec installed: rec.offered == the manifest's module names (no new module question) and rec.installed == core names + rec.modules in manifest order, each "<audience>/<stem>".
 *  Then only texts changed: `setup.py sync` applies them and no setup nudge is due. tools/setup.py set_unchanged decides the same (tests/test_parity.py). */
export function setUnchanged(root: string, rec: any): boolean {
  if (!["installed", "modules", "offered"].every((k) => Array.isArray(rec?.[k]))) return false;
  const listed = manifestOf(root);
  const offered = Object.keys(listed);
  const same = (a: any[], b: any[]): boolean => a.length === b.length && a.every((x, i) => x === b[i]);
  return same(rec.offered, offered) && same(rec.installed, [...coreRules(root).map(([n]) => n), ...offered.filter((m) => rec.modules.includes(m)).map((m) => `${BINDS_DIR[listed[m]!.binds as string]}/${m}`)]);
}

/** Installed names (setup.json rec.installed) whose <state>/rules copy differs from root's file (missing copy included); kept names and names root no longer ships are left out. Pre-split record -> []: the old copies stay until the migration (= setup.py sync_rules). */
export function staleCopies(root: string, state: string, rec: any): string[] {
  if (!Array.isArray(rec?.installed) || preSplit(rec)) return [];
  const keep = new Set<string>(Array.isArray(rec.keep) ? rec.keep : []);
  const read = (f: string): Buffer | null => { try { return fs.readFileSync(f); } catch { return null; } };
  return rec.installed.filter((n: string) => {
    if (keep.has(n)) return false;
    const src = read(path.join(root, "rules", `${n}.md`)) ?? read(path.join(root, "rules", "modules", `${n.split("/").at(-1)}.md`)); // = setup.py source_file
    if (src === null) return false;
    const copy = read(path.join(state, "rules", `${n}.md`));
    return copy === null || !copy.equals(src);
  });
}

/** A setup record from before the audience split: an installed name without its audience dir (flat <state>/rules/<name>.md; the global rules hold the whole set). Migration 0.1.25_rules_split converts it. tools/setup.py pre_split decides the same (tests/test_parity.py). */
export function preSplit(rec: any): boolean {
  if (rec === null || typeof rec !== "object") return false;
  const platforms: any[] = Object.values(rec.platforms ?? {});
  const lists = Object.hasOwn(rec, "installed") ? [rec.installed, ...platforms.filter((p) => p?.choice === "import").map((p) => p.rules)]
    : [rec.rules, rec.modules, ...platforms.map((p) => p?.rules)];
  return lists.filter(Array.isArray).flat().some((n) => typeof n === "string" && !n.includes("/"));
}

/** Files to read when an older native agent definition omitted the global instructions. */
export function nativeRuleFiles(root: string, state: string, rec: any, on: ModuleOn): string[] {
  const rules = workerRules(root, state, rec, { reached: false, on });
  if (preSplit(rec) && fs.existsSync(path.join(state, "rules", "worker.md"))) {
    const dir = path.join(state, "rules");
    const shared = audienceRules(root, state, "shared", on)
      .map(({ file }) => path.join(dir, path.basename(file))).filter((file) => fs.existsSync(file));
    return [...new Set([...rules.map(({ file }) => file), ...shared])];
  }
  return rules.map(({ file }) => file);
}

const part = (file: string): RulePart => ({ file, text: fs.readFileSync(file, "utf8").trim() });

/** Rules of one audience (shared | pm | worker) as [{file, text}]: the installed copies <state>/rules/<audience>/*.md (files the person added or keeps included), without a module that is off (on(name) false).
 *  None installed (no setup yet) -> root's own: core files, then the modules of that audience that are on. Never empty while root ships the audience. */
export function audienceRules(root: string, state: string, audience: Audience, on: ModuleOn): RulePart[] {
  const listed = manifestOf(root);
  const dir = path.join(state, "rules", audience);
  let names: string[] = [];
  try { names = fs.readdirSync(dir).filter((f) => f.endsWith(".md")).sort(); } catch { }
  if (names.length) return names.filter((f) => !Object.hasOwn(listed, f.slice(0, -3)) || on(f.slice(0, -3))).map((f) => part(path.join(dir, f)));
  const core = coreRules(root).filter(([n]) => n.startsWith(`${audience}/`)).map(([, f]) => part(f));
  return [...core, ...Object.keys(listed).filter((n) => BINDS_DIR[listed[n]!.binds as string] === audience && on(n)).map((n) => part(path.join(root, "rules", "modules", `${n}.md`)))];
}

/** Rules a worker still needs at its start, [{file, text}]. reached = its platform's global rules hold what setup installed: then worker/ only, else worker/ + shared/.
 *  Pre-split record: the old layout until the migration ran. reached -> none (the old global set holds worker.md); else the flat worker.md + the flat worker-binding modules that are on; no flat worker.md -> as with nothing installed. */
export function workerRules(root: string, state: string, rec: any, { reached, on }: { reached: boolean; on: ModuleOn }): RulePart[] {
  if (preSplit(rec)) {
    if (reached) return [];
    const listed = manifestOf(root);
    const flat = ["worker", ...Object.keys(listed).filter((n) => listed[n]!.binds !== "pm" && on(n))].map((n) => path.join(state, "rules", `${n}.md`));
    if (fs.existsSync(flat[0]!)) return flat.filter((f) => fs.existsSync(f)).map(part);
  }
  return [...audienceRules(root, state, "worker", on), ...(reached ? [] : audienceRules(root, state, "shared", on))];
}

// Claude Code moves hook text past 10,000 characters into a file and shows a preview: every rules note stays under this, header included.
export const NOTE_MAX = 9_000;

/** Texts of parts ([{file, text}]) in order, joined by a blank line, within max characters. What does not fit is named by path in a last line, to be read first: a rule is never cut or dropped silently. */
export function fitRules(parts: RulePart[], max: number): string {
  const all = parts.map((p) => p.text).join("\n\n");
  if (all.length <= max) return all;
  const line = (files: string[]) => `Rules past the note limit, read first: ${files.join(", ")}`;
  let room = max - line(parts.map((p) => p.file)).length;
  const inline = parts.filter((p) => {
    const fits = p.text.length + 2 <= room;
    if (fits) room -= p.text.length + 2;
    return fits;
  });
  return [...inline.map((p) => p.text), line(parts.filter((p) => !inline.includes(p)).map((p) => p.file))].join("\n\n");
}
