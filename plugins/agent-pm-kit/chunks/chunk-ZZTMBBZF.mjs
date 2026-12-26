import {
  NOTE_MAX,
  fitRules
} from "./chunk-A3J7NFQV.mjs";
import {
  callEvent,
  contextOutput,
  platformAdapter,
  role,
  sticky
} from "./chunk-G4PVGOS6.mjs";
import {
  hookError
} from "./chunk-MSMOFQSU.mjs";
import {
  AGENTS_MD,
  DOCS_TABLE,
  NAME,
  RULES_DIR,
  SKILLS_DIR,
  findRoot,
  projectRoot
} from "./chunk-2PWBDHSI.mjs";

// plugins/agent-pm-kit/lib/project-rules.ts
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
var GENERATED_HEAD = `<!-- ${NAME}:generated from .agents by project_rules; edit the sources there, not this file -->`;
var CLAUDE_MD = ".claude/CLAUDE.md";
var MANIFEST = ".claude/.project-rules.json";
var copyOf = (name) => `.claude/skills/${name}/SKILL.md`;
var USAGE = `Usage:
  project_rules [ROOT] [--check]   write ROOT's .claude outputs from ROOT's .agents (default: the checkout of the current dir); --check writes nothing, exit 1 on drift or a problem`;
var lf = (text) => text.replace(/^﻿/, "").replace(/\r\n/g, "\n");
function read(file) {
  try {
    return fs.readFileSync(file);
  } catch (e) {
    if (e.code === "ENOENT" || e.code === "ENOTDIR") return null;
    throw e;
  }
}
function list(dir) {
  try {
    return fs.readdirSync(dir).sort();
  } catch (e) {
    if (e.code === "ENOENT") return [];
    throw e;
  }
}
var unquote = (v) => v.length > 1 && v.startsWith('"') && v.endsWith('"') ? v.slice(1, -1) : v.length > 1 && v.startsWith("'") && v.endsWith("'") ? v.slice(1, -1).replace(/''/g, "'") : v;
function frontmatter(text) {
  const all = lf(text);
  const match = /^---\n([\s\S]*?)\n---[ \t]*(?:\n|$)/.exec(all);
  if (!match) return { fields: {}, body: all.trim() };
  const raw = {};
  let key = "";
  for (const line of match[1].split("\n")) {
    const head = /^([A-Za-z_][\w-]*):(.*)$/.exec(line);
    if (head) raw[key = head[1]] = { first: head[2].trim(), more: [] };
    else if (key && /^(\s|-)/.test(line) && line.trim()) raw[key].more.push(line.trim());
  }
  const fields = Object.fromEntries(
    Object.entries(raw).map(([k, { first, more }]) => {
      if (!first && more[0]?.startsWith("-")) return [k, more.map((m) => unquote(m.replace(/^-\s*/, ""))).join(", ")];
      if (first.startsWith("[") && first.endsWith("]"))
        return [
          k,
          first.slice(1, -1).split(",").map((v) => unquote(v.trim())).filter(Boolean).join(", ")
        ];
      return [k, unquote([.../^[|>][+-]?$/.test(first) ? [] : [first], ...more].join(" ").trim())];
    })
  );
  return { fields, body: all.slice(match[0].length).trim() };
}
function sources(root) {
  if (!fs.statSync(path.join(root, ".agents"), { throwIfNoEntry: false })?.isDirectory()) return null;
  const out = { agents: lf(read(path.join(root, AGENTS_MD))?.toString("utf8") ?? "").trim(), always: [], index: [], skills: [], problems: [] };
  for (const name of list(path.join(root, RULES_DIR)).filter((n) => n.endsWith(".md"))) {
    const file = `${RULES_DIR}/${name}`;
    const data = read(path.join(root, file));
    if (data === null) continue;
    const {
      fields: { trigger, description, globs },
      body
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
var problemLine = (problems) => `Project rules not loaded, fix their frontmatter: ${problems.join(", ")}`;
function compose(root, max = NOTE_MAX) {
  const s = sources(root);
  if (!s) return "";
  const parts = [
    { file: AGENTS_MD, text: s.agents },
    ...s.always.map((r) => ({ file: r.file, text: r.body })),
    { file: RULES_DIR, text: s.index.join("\n") },
    { file: SKILLS_DIR, text: s.skills.length ? ["Project skills, read the SKILL.md before the task it covers:", ...s.skills.map((k) => `- ${k.name}${k.description ? `: ${k.description}` : ""} (${SKILLS_DIR}/${k.name}/SKILL.md)`)].join("\n") : "" },
    { file: RULES_DIR, text: s.problems.length ? problemLine(s.problems) : "" }
  ].filter((p) => p.text);
  if (!parts.length) return "";
  const head = `Project rules from .agents/ of this checkout; paths are relative to ${root.split(path.sep).join("/")}.`;
  return fitRules([{ file: "", text: head }, ...parts], max);
}
function claudeMd(s) {
  const blocks = [s.agents ? `@../${AGENTS_MD}` : "", s.always.map((r) => `@../${r.file}`).join("\n"), s.index.join("\n"), s.problems.length ? problemLine(s.problems) : ""].filter(Boolean);
  return blocks.length ? `${[GENERATED_HEAD, ...blocks].join("\n\n")}
` : "";
}
function manifestSkills(root) {
  const data = read(path.join(root, MANIFEST));
  if (data === null) return [];
  const names = JSON.parse(data.toString("utf8")).skills;
  if (!Array.isArray(names) || !names.every((n) => typeof n === "string" && n !== "." && n !== ".." && /^[^\\/]+$/.test(n))) throw new Error(`${MANIFEST}: not a list of skill names`);
  return names;
}
function generate(root, { check = false } = {}) {
  const out = { written: [], removed: [], problems: [] };
  const s = sources(root);
  if (!s) return out;
  out.problems.push(...s.problems);
  const at = (rel) => path.join(root, rel);
  const same = (a, b) => lf(a.toString("utf8")) === lf(b.toString("utf8"));
  const put = (rel, data) => {
    const old2 = read(at(rel));
    if (old2 !== null && same(old2, data)) return;
    out.written.push(rel);
    if (check) return;
    fs.mkdirSync(path.dirname(at(rel)), { recursive: true });
    fs.writeFileSync(at(rel), data);
  };
  const drop = (rel) => {
    if (read(at(rel)) === null) return;
    out.removed.push(rel);
    if (!check) fs.rmSync(at(rel));
  };
  const foreign = (rel) => out.problems.push(`${rel} (not generated: move what it holds into .agents, then delete it)`);
  const text = claudeMd(s);
  const old = read(at(CLAUDE_MD));
  const ours = old !== null && lf(old.toString("utf8")).split("\n", 1)[0] === GENERATED_HEAD;
  if (old !== null && !ours) foreign(CLAUDE_MD);
  else if (text) put(CLAUDE_MD, Buffer.from(text));
  else drop(CLAUDE_MD);
  const owned = manifestSkills(root);
  const copied = [];
  for (const { name } of s.skills) {
    const source = read(at(`${SKILLS_DIR}/${name}/SKILL.md`));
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
    if (!check && fs.existsSync(dir) && !fs.readdirSync(dir).length) fs.rmdirSync(dir);
  }
  if (copied.length) put(MANIFEST, Buffer.from(`${JSON.stringify({ skills: copied })}
`));
  else drop(MANIFEST);
  return out;
}
function checkoutRoot(dir) {
  return findRoot(dir, [DOCS_TABLE.ROOT_MARKERS[1]]) ?? projectRoot(dir) ?? path.resolve(dir);
}
function hook(call) {
  try {
    if (!platformAdapter(call.platform).projectRulesByHook) return "";
    const ev = callEvent(call);
    const r = role(ev);
    const text = compose(checkoutRoot(ev.cwd ?? process.cwd()), NOTE_MAX - sticky("project-rules", r, "").length);
    if (text) return contextOutput({ platform: ev.platform, event: "SessionStart" }, sticky("project-rules", r, text));
  } catch (e) {
    hookError("project-rules", e);
  }
  return "";
}
function main(argv) {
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
    const root = positionals[0] === void 0 ? checkoutRoot(process.cwd()) : path.resolve(positionals[0]);
    if (!fs.statSync(root, { throwIfNoEntry: false })?.isDirectory()) throw new Error(`not a directory: ${root}`);
    const out = generate(root, { check: values.check });
    console.log(JSON.stringify(out));
    if (out.problems.length || values.check && (out.written.length || out.removed.length)) process.exitCode = 1;
  } catch (e) {
    console.error(`project_rules: ${e instanceof Error ? e.message : String(e)}`);
    process.exitCode = e?.code?.startsWith("ERR_PARSE_ARGS") ? 2 : 1;
  }
}

export {
  GENERATED_HEAD,
  compose,
  generate,
  hook,
  main
};
//# sourceMappingURL=chunk-ZZTMBBZF.mjs.map
