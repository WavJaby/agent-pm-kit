// SPDX-License-Identifier: MIT
// Private project rules of one checkout, read from its own files: <root>/.agents/AGENTS.md, .agents/rules/*.md (Antigravity trigger frontmatter), .agents/skills/<name>/SKILL.md.
// One trigger mapping, two readers; Antigravity reads .agents natively and needs neither:
//   compose: the text a platform with no file of its own gets by SessionStart hook (Codex). Nothing written, never stale.
//   generate: <root>/.claude/CLAUDE.md (imports + index lines) + .claude/skills/<name>/SKILL.md copies (Claude reads no .agents file). Committing them is the caller's.
// always_on -> inlined / imported; model_decision, glob -> one index line; manual -> omitted. A rule that cannot be mapped is named in both outputs, never dropped silently.
// Ownership: only what generate wrote is overwritten or deleted: CLAUDE.md by its first line, skill copies by the manifest .claude/.project-rules.json.
// CLI: tools/project_rules.mjs; hook: hook().
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { hookError } from "./hook-errors.ts";
import { AGENTS_MD, DOCS_TABLE, findRoot, NAME, projectRoot, RULES_DIR, SKILLS_DIR } from "./paths.ts";
import { platformAdapter, callEvent } from "./platform/index.ts";
import type { HookCall } from "./platform/types.ts";
import { NOTE_MAX, fitRules } from "./rules.ts";
import { contextOutput, role, sticky } from "./sticky.ts";

export const GENERATED_HEAD = `<!-- ${NAME}:generated from .agents by project_rules; edit the sources there, not this file -->`;
const CLAUDE_MD = ".claude/CLAUDE.md";
const MANIFEST = ".claude/.project-rules.json";
const copyOf = (name: string): string => `.claude/skills/${name}/SKILL.md`;
const USAGE = `Usage:
  project_rules [ROOT] [--check]   write ROOT's .claude outputs from ROOT's .agents (default: the checkout of the current dir); --check writes nothing, exit 1 on drift or a problem`;

type Rule = { file: string; body: string };
type Skill = { name: string; description: string };
type Sources = { agents: string; always: Rule[]; index: string[]; skills: Skill[]; problems: string[] };
export type Outputs = { written: string[]; removed: string[]; problems: string[] };

const lf = (text: string): string => text.replace(/^﻿/, "").replace(/\r\n/g, "\n");

function read(file: string): Buffer | null {
  try {
    return fs.readFileSync(file);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT" || (e as NodeJS.ErrnoException).code === "ENOTDIR") return null;
    throw e;
  }
}

function list(dir: string): string[] {
  try {
    return fs.readdirSync(dir).sort();
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw e;
  }
}

const unquote = (v: string): string => (v.length > 1 && v.startsWith('"') && v.endsWith('"') ? v.slice(1, -1) : v.length > 1 && v.startsWith("'") && v.endsWith("'") ? v.slice(1, -1).replace(/''/g, "'") : v);

// The YAML subset rule and skill files use: `key: value`, quoted, inline [list], block list, block / continued scalar. Values come back as one line.
function frontmatter(text: string): { fields: Record<string, string>; body: string } {
  const all = lf(text);
  const match = /^---\n([\s\S]*?)\n---[ \t]*(?:\n|$)/.exec(all);
  if (!match) return { fields: {}, body: all.trim() };
  const raw: Record<string, { first: string; more: string[] }> = {};
  let key = "";
  for (const line of match[1]!.split("\n")) {
    const head = /^([A-Za-z_][\w-]*):(.*)$/.exec(line);
    if (head) raw[(key = head[1]!)] = { first: head[2]!.trim(), more: [] };
    else if (key && /^(\s|-)/.test(line) && line.trim()) raw[key]!.more.push(line.trim());
  }
  const fields = Object.fromEntries(
    Object.entries(raw).map(([k, { first, more }]) => {
      if (!first && more[0]?.startsWith("-")) return [k, more.map((m) => unquote(m.replace(/^-\s*/, ""))).join(", ")];
      if (first.startsWith("[") && first.endsWith("]"))
        return [
          k,
          first
            .slice(1, -1)
            .split(",")
            .map((v) => unquote(v.trim()))
            .filter(Boolean)
            .join(", "),
        ];
      return [k, unquote([...(/^[|>][+-]?$/.test(first) ? [] : [first]), ...more].join(" ").trim())];
    }),
  );
  return { fields, body: all.slice(match[0].length).trim() };
}

/** The mapping: what of <root>/.agents is inlined, indexed or reported. null: root has no .agents dir, so there is no source to speak for. */
function sources(root: string): Sources | null {
  if (!fs.statSync(path.join(root, ".agents"), { throwIfNoEntry: false })?.isDirectory()) return null;
  const out: Sources = { agents: lf(read(path.join(root, AGENTS_MD))?.toString("utf8") ?? "").trim(), always: [], index: [], skills: [], problems: [] };
  for (const name of list(path.join(root, RULES_DIR)).filter((n) => n.endsWith(".md"))) {
    const file = `${RULES_DIR}/${name}`;
    const data = read(path.join(root, file));
    if (data === null) continue;
    const {
      fields: { trigger, description, globs },
      body,
    } = frontmatter(data.toString("utf8"));
    if (trigger === "always_on") out.always.push({ file, body });
    else if (trigger === "model_decision" && description) out.index.push(`- read ${file} when ${description}`);
    else if (trigger === "glob" && globs) out.index.push(`- read ${file} when editing ${globs}`);
    else if (trigger !== "manual") {
      const why = !trigger ? "no trigger" : trigger === "model_decision" ? "model_decision without description" : trigger === "glob" ? "glob without globs" : `unknown trigger ${trigger}`;
      out.problems.push(`${file} (${why})`);
    }
  }
  for (const name of list(path.join(root, SKILLS_DIR))) {
    const data = fs.statSync(path.join(root, SKILLS_DIR, name), { throwIfNoEntry: false })?.isDirectory() ? read(path.join(root, SKILLS_DIR, name, "SKILL.md")) : null;
    if (data !== null) out.skills.push({ name, description: frontmatter(data.toString("utf8")).fields.description ?? "" });
  }
  return out;
}

const problemLine = (problems: string[]): string => `Project rules not loaded, fix their frontmatter: ${problems.join(", ")}`;

/** Hook text of the checkout at root, within max characters (what does not fit is named to be read first); "" when it has no project rules or skills.
 *  Skills index: Codex lists a skill of a nested private .agents repo without its description, so it would not be picked. */
export function compose(root: string, max: number = NOTE_MAX): string {
  const s = sources(root);
  if (!s) return "";
  const parts = [
    { file: AGENTS_MD, text: s.agents },
    ...s.always.map((r) => ({ file: r.file, text: r.body })),
    { file: RULES_DIR, text: s.index.join("\n") },
    { file: SKILLS_DIR, text: s.skills.length ? ["Project skills, read the SKILL.md before the task it covers:", ...s.skills.map((k) => `- ${k.name}${k.description ? `: ${k.description}` : ""} (${SKILLS_DIR}/${k.name}/SKILL.md)`)].join("\n") : "" },
    { file: RULES_DIR, text: s.problems.length ? problemLine(s.problems) : "" },
  ].filter((p) => p.text);
  if (!parts.length) return "";
  const head = `Project rules from .agents/ of this checkout; paths are relative to ${root.split(path.sep).join("/")}.`;
  return fitRules([{ file: "", text: head }, ...parts], max);
}

function claudeMd(s: Sources): string {
  const blocks = [s.agents ? `@../${AGENTS_MD}` : "", s.always.map((r) => `@../${r.file}`).join("\n"), s.index.join("\n"), s.problems.length ? problemLine(s.problems) : ""].filter(Boolean);
  return blocks.length ? `${[GENERATED_HEAD, ...blocks].join("\n\n")}\n` : "";
}

// Names become paths that are deleted: one segment each.
function manifestSkills(root: string): string[] {
  const data = read(path.join(root, MANIFEST));
  if (data === null) return [];
  const names: unknown = JSON.parse(data.toString("utf8")).skills;
  if (!Array.isArray(names) || !names.every((n) => typeof n === "string" && n !== "." && n !== ".." && /^[^\\/]+$/.test(n))) throw new Error(`${MANIFEST}: not a list of skill names`);
  return names;
}

/** Writes (check: only reports) the Claude outputs of the checkout at root. A file generate did not write is never replaced: it is a problem. No .agents dir: nothing is read or touched. */
export function generate(root: string, { check = false }: { check?: boolean } = {}): Outputs {
  const out: Outputs = { written: [], removed: [], problems: [] };
  const s = sources(root);
  if (!s) return out;
  out.problems.push(...s.problems);
  const at = (rel: string) => path.join(root, rel);
  // line endings are the repo's (autocrlf), not drift
  const same = (a: Buffer, b: Buffer) => lf(a.toString("utf8")) === lf(b.toString("utf8"));
  const put = (rel: string, data: Buffer) => {
    const old = read(at(rel));
    if (old !== null && same(old, data)) return;
    out.written.push(rel);
    if (check) return;
    fs.mkdirSync(path.dirname(at(rel)), { recursive: true });
    fs.writeFileSync(at(rel), data);
  };
  const drop = (rel: string) => {
    if (read(at(rel)) === null) return;
    out.removed.push(rel);
    if (!check) fs.rmSync(at(rel));
  };
  const foreign = (rel: string) => out.problems.push(`${rel} (not generated: move what it holds into .agents, then delete it)`);

  const text = claudeMd(s);
  const old = read(at(CLAUDE_MD));
  const ours = old !== null && lf(old.toString("utf8")).split("\n", 1)[0] === GENERATED_HEAD;
  if (old !== null && !ours) foreign(CLAUDE_MD);
  else if (text) put(CLAUDE_MD, Buffer.from(text));
  else drop(CLAUDE_MD);

  const owned = manifestSkills(root);
  const copied: string[] = [];
  for (const { name } of s.skills) {
    const source = read(at(`${SKILLS_DIR}/${name}/SKILL.md`))!;
    const have = read(at(copyOf(name)));
    if (have !== null && !owned.includes(name) && !same(have, source)) {
      foreign(copyOf(name));
      continue;
    }
    put(copyOf(name), source);
    copied.push(name);
  }
  for (const name of owned.filter((n) => !s.skills.some((k) => k.name === n))) {
    drop(copyOf(name));
    const dir = path.dirname(at(copyOf(name)));
    if (!check && fs.existsSync(dir) && !fs.readdirSync(dir).length) fs.rmdirSync(dir); // files a person added keep the dir
  }
  if (copied.length) put(MANIFEST, Buffer.from(`${JSON.stringify({ skills: copied })}\n`));
  else drop(MANIFEST);
  return out;
}

// The session's own checkout: nearest dir with .git (linked worktrees keep their own root; docs/.agent's own .git excluded by findRoot), else projectRoot (non-git host folder), else cwd.
function checkoutRoot(dir: string): string {
  return findRoot(dir, [DOCS_TABLE.ROOT_MARKERS[1]]) ?? projectRoot(dir) ?? path.resolve(dir);
}

/** SessionStart hook (startup|clear|compact): PM and worker alike; silent on a platform that reads the rules from files. */
export function hook(call: HookCall): string {
  try {
    const adapter = platformAdapter(call.platform);
    if (!adapter.projectRulesByHook) return "";
    const ev = callEvent(call);
    const r = role(ev);
    const text = compose(checkoutRoot(ev.cwd ?? process.cwd()), (adapter.sessionNoteMax ?? NOTE_MAX) - sticky("project-rules", r, "").length);
    if (text) return contextOutput({ platform: ev.platform, event: "SessionStart" }, sticky("project-rules", r, text));
  } catch (e) {
    hookError("project-rules", e);
  }
  return "";
}

/** project_rules.mjs CLI entry. */
export function main(argv: string[]): void {
  try {
    const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: { check: { type: "boolean" }, help: { type: "boolean", short: "h" } } });
    if (values.help) {
      console.log(USAGE);
      return;
    }
    if (positionals.length > 1) {
      console.error(USAGE);
      process.exitCode = 2;
      return;
    }
    const root = positionals[0] === undefined ? checkoutRoot(process.cwd()) : path.resolve(positionals[0]);
    if (!fs.statSync(root, { throwIfNoEntry: false })?.isDirectory()) throw new Error(`not a directory: ${root}`);
    const out = generate(root, { check: values.check });
    console.log(JSON.stringify(out));
    if (out.problems.length || (values.check && (out.written.length || out.removed.length))) process.exitCode = 1;
  } catch (e) {
    console.error(`project_rules: ${e instanceof Error ? e.message : String(e)}`);
    process.exitCode = (e as NodeJS.ErrnoException)?.code?.startsWith("ERR_PARSE_ARGS") ? 2 : 1;
  }
}
