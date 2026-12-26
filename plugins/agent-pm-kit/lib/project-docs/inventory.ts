// SPDX-License-Identifier: MIT
// The runnable-tool inventory (entry: skills/project-docs/tools/tool_inventory.mjs): path, purpose, options and runner are derived from the code on every call, nothing is stored.
//
// What code cannot say is declared where the reader of the file sees it, as trailing `Key: value` lines of its header (Python: module docstring; JS/TS: first comment).
// A tool parses its arguments and is run directly: a property of the file, never of its directory or a list of names.
//   Python: `__main__` + at least one add_argument, positional included.
//   JS/TS:  reads process.argv (or calls parseArgs) itself + has a `#!` line, a main guard, or exports nothing: such a module can only be run.
// No list of "mutating" option names: a list misses the next word (`--overwrite`), so every tool declares `Default:`.
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { Node } from "web-tree-sitter";
import { SKILLS_DIR, projectRoot, realPath } from "../paths.ts";
import { PLUGIN_ROOT } from "../plugin-root.ts";
import { parseOptions, say, exitCode, type Command } from "./cli.ts";
import { backendFor, languageFor, MODULE, readTree } from "./lang/index.ts";
import { stringValue } from "./lang/python.ts";
import { field, nodes } from "./lang/symbol.ts";
import { codeFiles, gitRecords, instructionFiles, linkedWorktree, ONE_LINE_MAX_WORDS, readDoc, relPosix, requireRoot, walkTree, writeDoc } from "./project.ts";

const HELP = `usage: tool_inventory.mjs [--json | --flags | --check [--staged] | --skill DIR]

The runnable-tool inventory, derived instead of maintained: path, purpose, options and how to run each tool, read from the code on every call.

A tool is a file that parses its arguments and is run directly.
  Python: \`__main__\` and at least one add_argument
  JS/TS:  reads process.argv or calls parseArgs, and has a #! line or a main guard, or exports nothing

What code cannot say is declared as the last lines of the file's header (Python: module docstring; JS/TS: first comment after the #! and licence lines):
  Reads:   which shared data source it reads
  Default: read-only | dry-run | mutating

options:
  --json       machine-readable, for another tool
  --flags      also list every option of every tool
  --check      exit 1 on anything a human still has to declare, and on a flag the instruction file names that no tool has
  --staged     with --check, only tools staged for commit
  --skill DIR  create or rewrite DIR/SKILL.md (a \`.agents/skills/<name>\` dir): the listing between the tools markers and the frontmatter description, from the dir's tools; existing marked SKILL.md files also refresh automatically on snap and land

Default: read-only
`;

const COMMAND = {
  usage: "tool_inventory.mjs [--json | --flags | --check [--staged] | --skill DIR]",
  options: { json: { type: "boolean" }, flags: { type: "boolean" }, check: { type: "boolean" }, staged: { type: "boolean" }, skill: { type: "string" } },
} as const satisfies Command;

/** Keys = the --json output. category: its directory, `.` for the root; default, reads: "" when not declared. */
type Tool = { path: string; category: string; one_line: string; flags: string[]; positional: string[]; runner: string; reads: string; default: string };
type Read = { header: string; flags: Iterable<string>; positional: Iterable<string>; runner: string };

const SUFFIXES: readonly string[] = [".py", ".js", ".mjs", ".cjs", ".ts", ".mts", ".cts"];
const DEFAULTS: readonly string[] = ["dry-run", "mutating", "read-only"];
const FIELD = /^([A-Z][A-Za-z]+):\s+(.*)$/;
const LONG_OPTION = /^--[a-z][\w-]*/;

const words = (s: string): string[] => s.split(/\s+/).filter(Boolean);
const unique = (names: Iterable<string>): string[] => [...new Set(names)].sort();
const stemOf = (file: string): string => path.posix.parse(file).name;

// --- one file ---

async function readPython(file: string, text: string): Promise<Read | null> {
  if (!text.includes("__main__") || !text.includes("add_argument")) return null; // before the grammar: most files end here
  let header: string;
  try {
    header = (await backendFor(file))!.parse(text).get(MODULE)!.doc?.value ?? "";
  } catch (e) {
    if (e instanceof SyntaxError) return null;
    throw e;
  }
  const names = (await readTree(file, text, pythonArguments))!;
  if (!names.length) return null;
  return {
    header,
    flags: names.filter((n) => n.startsWith("--")),
    positional: names.filter((n) => !n.startsWith("-")),
    runner: /^# \/\/\/ script\s*$/m.test(text) ? "uv run" : "uv run python", // PEP 723 block: the script resolves its own dependencies
  };
}

/** The plain string literals every `x.add_argument(...)` call takes by position. */
function pythonArguments(root: Node): string[] {
  return root
    .descendantsOfType("call")
    .filter((c) => field(c, "function")?.type === "attribute" && field(field(c, "function"), "attribute")?.text === "add_argument")
    .flatMap((c) => field(c, "arguments")?.namedChildren ?? [])
    .filter((a) => (a.type === "string" ? [a] : a.type === "concatenated_string" ? a.namedChildren : [null]).every((l) => l !== null && /^[ru]?["']/i.test(l.text)))
    .map(stringValue);
}

const ARGV = new Set(["process.argv", "Bun.argv", "Deno.args"]);
const PARSES_ARGV = /(?:^|\.)(?:parse|parseAsync|hideBin)$/; // commander, yargs: they take the bare array
const LOOKS_UP = new Set(["includes", "indexOf", "startsWith", "has", "get", "option", "requiredOption"]);
const literal = (n: Node | null | undefined): string | null => (n?.type === "string" ? n.text.slice(1, -1) : null);

/** The file takes arguments of its command line: element 0 and 1 are the runtime and the script, and the bare array handed on is the callee's business (a hook entry's `platformOf(process.argv)`). */
function readsArguments(root: Node): boolean {
  return root.descendantsOfType(["member_expression", "call_expression"]).some((n) => {
    if (n.type === "call_expression") return field(n, "function")!.text.replace(/^.*\./, "") === "parseArgs";
    if (!ARGV.has(n.text)) return false;
    const up = n.parent;
    if (n.text === "Deno.args") return true;
    if (up?.type === "subscript_expression") return !/^[01]$/.test(field(up, "index")?.text ?? "");
    if (up?.type === "arguments") return PARSES_ARGV.test(field(up.parent, "function")?.text ?? "");
    return true;
  });
}

const GUARD = /\bimport\.meta\b|\brequire\.main\b|\bprocess\.argv\s*\[\s*1\s*\]/;

function runDirectly(root: Node): boolean {
  const top = root.namedChildren;
  if (top[0]?.type === "hash_bang_line") return true;
  if (top.some((n) => n.type === "if_statement" && GUARD.test(field(n, "condition")!.text))) return true;
  const exported = (n: Node): boolean => n.type === "export_statement" || n.descendantsOfType("assignment_expression").some((a) => /^(?:module\.exports|exports)\b/.test(field(a, "left")!.text));
  return !top.some(exported);
}

/** Long options: keys of parseArgs option objects (`{ write: { type: "boolean" } }`), and `--x` literals that are compared, looked up or registered. A literal in any other place is another program's (`["diff", "--cached"]`). */
function scriptOptions(root: Node): string[] {
  const out: string[] = [];
  for (const n of nodes(root)) {
    if (n.type === "pair" && field(n, "value")?.type === "object") {
      const type = field(n, "value")!.namedChildren.find((p) => p.type === "pair" && field(p, "key")!.text === "type");
      const key = field(n, "key")!;
      if (/^["'](?:boolean|string)["']/.test(field(type, "value")?.text ?? "")) out.push(`--${literal(key) ?? key.text}`);
    } else if (n.type === "string") {
      const option = LONG_OPTION.exec(literal(n)!)?.[0],
        up = n.parent;
      const callee = up?.type === "arguments" ? field(up.parent, "function") : null;
      if (option && (up?.type === "switch_case" || (up?.type === "binary_expression" && /^[!=]==?$/.test(field(up, "operator")?.text ?? "")) || LOOKS_UP.has(field(callee, "property")?.text ?? ""))) out.push(option);
    }
  }
  return out;
}

const LICENCE = /^(?:SPDX-|copyright\b|\(c\)|@license\b|licen[sc]ed?\b|@ts-|eslint\b|biome-|prettier-|<reference\b)/i;

/** Text of the first comment that is no licence or directive line, before any code: a block, or `//` lines that follow each other. */
function scriptHeader(root: Node): string {
  let lines: string[] = [],
    last = -2;
  for (const n of root.namedChildren) {
    if (n.type === "hash_bang_line") continue;
    if (n.type !== "comment") break;
    const line = n.text.startsWith("//"),
      row = n.startPosition.row;
    if (lines.length && (!line || row !== last + 1)) break;
    const text = line
      ? [n.text.replace(/^\/\/+ ?/, "").trimEnd()]
      : n.text
          .slice(2, -2)
          .split("\n")
          .map((l) =>
            l
              .trim()
              .replace(/^\*+ ?/, "")
              .trimEnd(),
          );
    while (text.length && !text[0]!.trim()) text.shift();
    if (!lines.length && (!text.length || LICENCE.test(text[0]!.trim()))) continue;
    lines.push(...(text.length ? text : [""]));
    if (!line) break;
    last = row;
  }
  lines = lines.map((l, i) => (i ? l : l.replace(/^@(?:file|fileoverview|overview)\s+/, "")));
  return lines.join("\n").trim();
}

/** The interpreter a `#!` line names, with its arguments (`bun`, `deno run -A`); node when there is none: it runs `.ts` too. */
function scriptRunner(text: string): string {
  const [exe = "", ...args] = words(/^#!(.*)/.exec(text)?.[1] ?? "");
  const command = path.posix.basename(exe) === "env" ? args.filter((a, i) => i || a !== "-S") : [path.posix.basename(exe), ...args];
  return command.join(" ") || "node";
}

async function readScript(file: string, text: string): Promise<Read | null> {
  if (!/\bargv\b|\bparseArgs\b|\bDeno\.args\b/.test(text)) return null;
  const found = await readTree(file, text, (root) =>
    !readsArguments(root) || !runDirectly(root)
      ? null
      : {
          header: scriptHeader(root),
          flags: scriptOptions(root),
          imports: root.namedChildren
            .filter((n) => n.type === "import_statement")
            .flatMap((n) => literal(field(n, "source")) ?? [])
            .filter((s) => /^\.\.?\//.test(s)),
        },
  );
  if (!found) return null;
  const { header, flags, imports } = found;
  // An entry that hands its arguments to a module holds no option itself: they are that module's.
  if (!flags.length) {
    for (const source of imports.flatMap((s) => moduleFile(path.resolve(path.dirname(file), s)) ?? [])) flags.push(...(await readTree(source, sourceText(source) ?? "", scriptOptions))!);
  }
  return { header, flags, positional: [], runner: scriptRunner(text) };
}

const isFile = (p: string): boolean => fs.statSync(p, { throwIfNoEntry: false })?.isFile() ?? false;
/** The file an import names: as written, with a suffix added, or the `.ts` a compiled `.js` name stands for. */
const moduleFile = (target: string): string | null => [target, ...SUFFIXES.map((s) => target + s), target.replace(/\.([cm]?)js$/, ".$1ts")].find((p) => languageFor(p) !== null && isFile(p)) ?? null;

function sourceText(file: string): string | null {
  try {
    return fs
      .readFileSync(file, "utf8")
      .replace(/^\ufeff/, "")
      .replace(/\r\n?/g, "\n");
  } catch {
    return null;
  }
}

/** The tool a file is, null for any other file. */
async function toolOf(file: string, checkout: string): Promise<Tool | null> {
  const text = sourceText(file);
  const read = text === null ? null : await (file.endsWith(".py") ? readPython : readScript)(file, text);
  if (!read) return null;
  const lines = read.header.split("\n"),
    declared = new Map<string, string>();
  for (const line of lines.toReversed()) {
    // the trailing block only: a `Key: value` line inside prose is prose
    if (!line.trim()) {
      if (declared.size) break;
      continue;
    }
    const m = FIELD.exec(line.trim());
    if (!m) break;
    declared.set(m[1]!, m[2]!.trim());
  }
  const rel = relPosix(file, checkout);
  return {
    path: rel,
    category: path.posix.dirname(rel),
    one_line: lines[0]!.trim(),
    flags: unique(read.flags),
    positional: unique(read.positional),
    runner: `${read.runner} ${rel}`,
    reads: declared.get("Reads") ?? "",
    default: declared.get("Default") ?? "",
  };
}

async function toolsIn(files: Iterable<string>, checkout: string): Promise<Tool[]> {
  const out: Tool[] = [];
  for (const file of new Set(files)) {
    if (relPosix(file, checkout).split("/").includes("node_modules")) continue; // other people's code; .agents/ is swept without its ignore rules
    const tool = await toolOf(file, checkout);
    if (tool) out.push(tool);
  }
  return out.sort((a, b) => (a.path < b.path ? -1 : 1));
}

// --- skills: SKILL.md of a `.agents/skills/<name>/` dir is derived from its tools (listing between the markers + frontmatter description); marked files refresh automatically on snap and land ---
const [BEGIN, END] = ["<!-- agent-pm-kit:tools:begin -->", "<!-- agent-pm-kit:tools:end -->"];
// Claude Code truncates each skill's frontmatter description at 1,536 chars in the list shown to agents.
export const MAX_DESCRIPTION = 1536;

const skillFiles = (skill: string): string[] => walkTree(skill, SUFFIXES).files.filter((f) => path.basename(f) !== "__init__.py");

/** Skill dirs of the checkout: the private .agents repo, which the code repo's listing may leave out. */
function skillDirs(checkout: string): string[] {
  const home = path.join(checkout, SKILLS_DIR);
  return fs.existsSync(home)
    ? fs
        .readdirSync(home)
        .sort()
        .map((d) => path.join(home, d))
        .filter((d) => fs.statSync(d, { throwIfNoEntry: false })?.isDirectory())
    : [];
}

/** What a listing line shows of a tool. */
type Listed = Pick<Tool, "path" | "one_line">;

/** The dir's tools + the block's own lines for files that still exist but are not recognised as tools (a .ps1, a script reading sys.argv): dropping those would hide them from every agent. */
function listed(body: string, tools: readonly Tool[], checkout: string): Listed[] {
  const block = hasMarkers(body) ? body.slice(body.indexOf(BEGIN), body.indexOf(END)) : "",
    known = new Set(tools.map((t) => t.path));
  const kept = [...block.matchAll(/^- `([^`]+)`(?: -- (.*))?$/gm)].map((m) => ({ path: m[1]!, one_line: m[2] ?? "" })).filter((t) => !known.has(t.path) && isFile(path.join(checkout, t.path)));
  return [...tools, ...kept].sort((a, b) => (a.path < b.path ? -1 : 1));
}

const listing = (tools: readonly Listed[]): string => tools.map((t) => `- \`${t.path}\` -- ${t.one_line || stemOf(t.path)}\n`).join("");

function trimWords(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max + 1),
    space = cut.lastIndexOf(" ");
  return space > 0 ? cut.slice(0, space).replace(/[\s,;:-]+$/, "") : "";
}

/** Frontmatter description from the tools' purposes, grouped by the first word of the file stem; a group of 2+ is named by its longest shared words (`ctx_optimum_*`). Over MAX_DESCRIPTION, purposes shorten evenly at word boundaries so every group's label stays visible. */
export function describe(tools: readonly Listed[]): string {
  const groups = new Map<string, Listed[]>();
  for (const t of tools) {
    const first = stemOf(t.path).split(/[_-]/)[0]!;
    groups.set(first, [...(groups.get(first) ?? []), t]);
  }
  const entries = [...groups.values()].map((group) => {
    const stems = group.map((t) => stemOf(t.path)),
      split = stems.map((s) => s.split(/[_-]/));
    let shared = 0;
    while (split.every((s) => shared < s.length && s[shared] === split[0]![shared])) shared++;
    const prefix = split[0]!.slice(0, shared).join("_").length;
    const label = group.length > 1 ? `${stems[0]!.slice(0, prefix)}${stems.map((s) => s[prefix]).find(Boolean) ?? "_"}*` : stems[0]!;
    return { label, purposes: group.map((t) => t.one_line.replace(/\.+$/, "") || stemOf(t.path)) };
  });
  const format = (cap?: number): string =>
    entries
      .map(({ label, purposes }) => {
        const parts = cap === undefined ? purposes : purposes.map((p) => trimWords(p, cap)).filter(Boolean);
        return parts.length ? `${label}: ${parts.join(" / ")}.` : `${label}.`;
      })
      .join(" ");
  const full = format();
  if (full.length <= MAX_DESCRIPTION) return full;
  let lo = 0,
    hi = Math.max(0, ...entries.flatMap((e) => e.purposes.map((p) => p.length)));
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (format(mid).length <= MAX_DESCRIPTION) lo = mid;
    else hi = mid - 1;
  }
  const fitted = format(lo);
  return fitted.length <= MAX_DESCRIPTION ? fitted : fitted.slice(0, MAX_DESCRIPTION);
}

/** [frontmatter block, body]; ["", text] when there is none. */
function frontAndBody(text: string): [string, string] {
  const m = /^---\n([^]*?)\n---\n/.exec(text);
  return m ? [m[1]!, text.slice(m[0].length)] : ["", text];
}

function descriptionOf(front: string): string {
  const value = /^description:[ \t]*(.*)$/m.exec(front)?.[1]!.trim() ?? "";
  if (!value.startsWith('"')) return value.replace(/^'+|'+$/g, "");
  try {
    return String(JSON.parse(value));
  } catch {
    return value.replace(/^"+|"+$/g, "");
  }
}

function withDescription(front: string, description: string): string {
  const kept = `${front}\n`.replace(/^description:.*(?:\n[ \t]+.*)*\n?/gm, "").replace(/\n+$/, "");
  return `${kept && `${kept}\n`}description: ${JSON.stringify(description)}`;
}

const hasMarkers = (body: string): boolean => {
  const begin = body.indexOf(BEGIN),
    end = body.indexOf(END);
  return begin >= 0 && end > begin;
};

function withListing(body: string, tools: readonly Listed[]): string {
  const block = `${BEGIN}\n${listing(tools)}${END}`,
    begin = body.indexOf(BEGIN),
    end = body.indexOf(END);
  return begin >= 0 && end > begin ? body.slice(0, begin) + block + body.slice(end + END.length) : `${body.replace(/\n+$/, "")}\n\n${block}\n`;
}

/** Renders SKILL.md with updated listing and description; keeps existing frontmatter when tools yield no listing. */
function renderSkill(text: string, found: readonly Tool[], checkout: string): string {
  const [front, body] = frontAndBody(text),
    tools = listed(body, found, checkout);
  const nextFront = tools.length ? withDescription(front, describe(tools)) : front;
  const nextBody = withListing(body, tools);
  return nextFront ? `---\n${nextFront}\n---\n${nextBody}` : nextBody;
}

/** Regenerates skill/SKILL.md -> its path; a missing one is created, named after the dir. */
async function rewriteSkill(skill: string, checkout: string): Promise<string> {
  const target = path.join(skill, "SKILL.md"),
    name = path.basename(skill);
  const tools = await toolsIn(skillFiles(skill), checkout);
  const { text, newline } = isFile(target) ? readDoc(target) : { text: `---\nname: ${name}\n---\n\n# ${name}\n\nPaths are relative to the project root.\n`, newline: "\n" as const };
  writeDoc(target, renderSkill(text, tools, checkout), newline);
  return target;
}

/** Refreshes every marked SKILL.md under checkout's .agents/skills -> paths written. Unmarked (hand-written) and missing files are left alone; unchanged files are not written. */
export async function refreshSkills(checkout: string): Promise<string[]> {
  const written: string[] = [];
  for (const skill of skillDirs(checkout)) {
    const target = path.join(skill, "SKILL.md");
    if (!isFile(target)) continue;
    const { text, newline } = readDoc(target);
    if (!hasMarkers(frontAndBody(text)[1])) continue;
    const next = renderSkill(text, await toolsIn(skillFiles(skill), checkout), checkout);
    if (next === text) continue;
    writeDoc(target, next, newline);
    written.push(target);
  }
  return written;
}

const SOURCE_NAME = /[\w./-]+\.(?:py|[cm]?[jt]s)\b/g;
const escaped = (s: string): string => s.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");

/** Per SKILL.md: listing drift, a script named by a path not relative to the root, a missing description, a description that is a list of file names. */
async function skillProblems(checkout: string): Promise<string[]> {
  const out: string[] = [];
  for (const skill of skillDirs(checkout)) {
    const target = path.join(skill, "SKILL.md"),
      rel = `${SKILLS_DIR}/${path.basename(skill)}`,
      files = skillFiles(skill);
    const tools = await toolsIn(files, checkout),
      fix = `\`tool_inventory.mjs --skill ${rel}\``;
    if (!isFile(target)) {
      if (tools.length) out.push(`${rel}: tools but no SKILL.md (${fix} writes it)`);
      continue;
    }
    const [front, body] = frontAndBody(readDoc(target).text),
      description = descriptionOf(front);
    if (!description) out.push(`${rel}/SKILL.md: no frontmatter description`);
    else {
      const own = new Set(files.map((f) => path.basename(f))); // `Node.js` is a word unless the skill holds such a file
      const names = new Set((description.match(SOURCE_NAME) ?? []).filter((n) => n.endsWith(".py") || own.has(path.posix.basename(n))));
      const rest = description.replace(SOURCE_NAME, (n) => (names.has(n) ? "" : n));
      if (names.size >= 2 || (names.size && (rest.match(/[A-Za-z]{3,}/g) ?? []).length < 3)) out.push(`${rel}/SKILL.md: description is a list of file names, not what the skill does`);
    }
    if (tools.length && withListing(body, listed(body, tools, checkout)) !== body) out.push(`${rel}/SKILL.md: tool listing is stale (${fix})`);
    for (const t of tools) {
      const name = path.posix.basename(t.path);
      const named = body.match(new RegExp(`[\\w./-]*${escaped(name)}(?![\\p{L}\\p{N}_])`, "gu")) ?? [];
      // `x-fit.mjs` ends in `fit.mjs`: another file's name, not this one's path
      if (named.some((n) => n !== t.path && (n === name || n.endsWith(`/${name}`)))) out.push(`${rel}/SKILL.md: \`${name}\` is not named by its root-relative path \`${t.path}\``);
    }
  }
  return out;
}

// --- flags the instruction files claim ---
const INVENTORY = /^#{2,3}\s+Script inventory\s*$/m;
const FLAG = /--[a-z][\w-]{2,}/g;
// A sentence saying a flag is gone is the document working, not drifting.
const RETIRED = /\b(?:deleted|removed|no longer|there is no|is gone|dropped|never existed)\b/i;

/** Options of this skill's own tools: an instruction file may name them. A .mjs tool is asked for its help, since its options sit in bundled modules; a Python one is read. */
async function ownFlags(): Promise<string[]> {
  const files = walkTree(path.join(PLUGIN_ROOT, "skills", "project-docs", "tools"), [".py", ".mjs"]).files;
  const flags = await Promise.all(
    files.map(async (f) =>
      f.endsWith(".py")
        ? (await readTree(f, sourceText(f) ?? "", pythonArguments))!.filter((a) => a.startsWith("--"))
        : new Promise<string[]>((resolve, reject) => {
            execFile(process.execPath, [f, "--help"], { encoding: "utf8", windowsHide: true }, (e, out) => {
              if (e) reject(e);
              else resolve(out.match(FLAG) ?? []);
            });
          }),
    ),
  );
  return flags.flat();
}

/** Options an instruction file's inventory section names and no tool has: a phantom one reads as a check that runs.
 * No list of exceptions, which would age as the entries do: the section is the scope, a backtick span that opens with a command is a command, a sentence that says the flag is gone is believed. */
async function ghostFlags(root: string, tools: readonly Tool[]): Promise<string[]> {
  const real = new Set(["--help", ...tools.flatMap((t) => t.flags)]);
  let ghosts: { name: string; flag: string }[] = [];
  for (const doc of instructionFiles(root)) {
    const text = fs.readFileSync(doc, "utf8").replace(/\r\n?/g, "\n"),
      start = INVENTORY.exec(text);
    if (!start) continue;
    const after = text.slice(start.index + start[0].length),
      next = after.search(/^##\s+\S/m);
    const section = (next < 0 ? after : after.slice(0, next)).replace(/^```[^]*?^```/gm, "");
    for (const sentence of section.split(/(?<=[.!?])\s+|\n\n/)) {
      if (RETIRED.test(sentence)) continue;
      const claimed = new Set(sentence.match(FLAG));
      for (const [, span] of sentence.matchAll(/`([^`\n]+)`/g)) if (!span!.trimStart().startsWith("-")) for (const f of span!.match(FLAG) ?? []) claimed.delete(f);
      for (const flag of claimed) if (!real.has(flag)) ghosts.push({ name: relPosix(doc, root), flag });
    }
  }
  if (ghosts.length) {
    // only then: one process per tool
    const own = new Set(await ownFlags());
    ghosts = ghosts.filter((g) => !own.has(g.flag));
  }
  return unique(ghosts.map(({ name, flag }) => `${name}: \`${flag}\` is named here but no tool defines it`));
}

// --- report ---

/** What a human still has to write: nothing here can be read off the code. */
function problems(tools: readonly Tool[]): string[] {
  return tools.flatMap((t) => {
    const n = words(t.one_line).length,
      out: string[] = [];
    if (!n) out.push(`${t.path}: no ${t.path.endsWith(".py") ? "module docstring" : "header comment"}, so it has no one-line purpose`);
    else if (n > ONE_LINE_MAX_WORDS) out.push(`${t.path}: first ${t.path.endsWith(".py") ? "docstring" : "header"} line is ${n} words, over ${ONE_LINE_MAX_WORDS}`);
    if (!t.default) out.push(`${t.path}: declares no \`Default:\` -- whether it is safe to run is the one thing a reader needs first, and no flag name can be trusted to say it`);
    else if (!DEFAULTS.includes(t.default)) out.push(`${t.path}: Default: '${t.default}' is not one of ${DEFAULTS.join(", ")}`);
    return out;
  });
}

/** Options only on request: which of them matter is a judgement, and all fourteen of a tool bury the line that answers "is there already something for this". */
function markdown(tools: readonly Tool[], flags: boolean): string {
  const groups = new Map<string, Tool[]>();
  for (const t of tools) groups.set(t.category, [...(groups.get(t.category) ?? []), t]);
  return [...groups]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([category, group]) =>
      [
        `### \`${category}/\`\n`,
        ...group.flatMap((t) => [`- \`${path.posix.basename(t.path)}\` — ${t.one_line || (t.path.endsWith(".py") ? "**no docstring**" : "**no header**")}${t.default && ` · **${t.default}**`}${t.reads && ` · reads \`${t.reads}\``}`, ...(flags && t.flags.length ? [`  ${t.flags.map((f) => `\`${f}\``).join(" ")}`] : [])]),
      ].join("\n"),
    )
    .join("\n\n");
}

export const main = (argv: readonly string[]): Promise<number> =>
  exitCode(async () => {
    const parsed = parseOptions(argv, COMMAND);
    if (!parsed) {
      process.stdout.write(HELP);
      return 0;
    }
    const v = parsed.values;
    // The corpus and its instruction files belong to the main checkout; code and the staged set to the checkout this runs in.
    const checkout = realPath(linkedWorktree() ?? projectRoot(process.cwd()) ?? process.cwd());
    if (typeof v.skill === "string") {
      say(await rewriteSkill(path.resolve(checkout, v.skill), checkout));
      return 0;
    }
    const root = requireRoot();
    let tools = await toolsIn([...(await codeFiles(checkout, SUFFIXES)), ...skillDirs(checkout).flatMap(skillFiles)], checkout);
    if (v.staged) {
      // a commit must not fail over a file it does not touch
      const staged = new Set(await gitRecords(checkout, ["diff", "--cached", "--name-only", "--diff-filter=ACM", "-z"]));
      tools = tools.filter((t) => staged.has(t.path));
    }
    if (v.json) {
      say(JSON.stringify(tools, null, 2));
      return 0;
    }
    const found = problems(tools);
    if (!v.check) {
      say(`${markdown(tools, Boolean(v.flags))}\n`);
      if (found.length) say(`\n${new Set(found.map((f) => f.split(":", 1)[0])).size} tool(s) need a declaration; run --check for the list.`);
      return 0;
    }
    if (!v.staged) found.push(...(await skillProblems(checkout))); // private skills and instruction files are no part of a commit
    const ghosts = v.staged ? [] : await ghostFlags(root, tools);
    if (ghosts.length) say([`${ghosts.length} flag(s) named in the instruction file that no tool defines`, ...ghosts.map((g) => `  ${g}`)].join("\n"));
    say([`${tools.length} tools; ${found.length} need a declaration`, ...found.map((f) => `  ${f}`)].join("\n"));
    return found.length || ghosts.length ? 1 : 0;
  });
