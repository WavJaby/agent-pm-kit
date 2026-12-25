import {
  DRY_RUN,
  runCli,
  say
} from "./chunk-5RCVHQXE.mjs";
import {
  corpusDocs,
  gitRecords,
  isOwn,
  ownRoots,
  prose,
  readDoc,
  relPosix,
  repoTop,
  requireRoot,
  writeDoc
} from "./chunk-2RD2VYHF.mjs";

// plugins/agent-pm-kit/lib/project-docs/data.ts
import fs from "node:fs";
import path from "node:path";
var HELP = `usage: docs_data.mjs [--write] [DOC ...]

Regenerate markdown tables from the data files they cite. Dry-run by default.

A measurement is a data file (\`.csv\` / \`.jsonl\`, usually in the working set's \`evidence/\`) plus the command that produced it; the table a reader sees is generated from it, so a hand-copied number cannot drift from its source. Only the block between the markers is written; a hand edit inside is overwritten:

    <!-- data:begin evidence/runs.csv cols=host,ms where=arm=b -->
    | host | ms |
    ...
    <!-- data:end -->

Path: relative to the doc, inside docs/. Args, each optional, space separated:
  cols=a,b,c        columns in this order (default: all; csv = header order, jsonl = keys in first-seen order)
  where=col=value   keep rows whose \`col\` equals \`value\` as text; repeatable, all must hold

Provenance, required: a csv's first line \`# <command>\`, or \`<stem>.cmd\` beside the data file holding the command. A data file with neither is refused: an extracted table with no command is the same hand copy under another name.

Refused (listed, exit 1, the doc untouched): a marker with no \`data:end\`, a path outside docs/ or missing, an unknown suffix or arg, an unknown column in cols= or where=, no provenance, a malformed jsonl line. A changed data file marks its citing section stale in \`docs_graph\`.

Reads: docs/**/*.md and the data files their markers name
Default: dry-run

  DOC      docs-relative .md file; default: every doc carrying a data:begin marker. The project's own docs (.external-roots) are read-only
  --write  apply; default prints the plan
`;
var BEGIN = /^<!-- data:begin (\S+)((?: [^ ]+)*) -->[ \t]*$/;
var END = "<!-- data:end -->";
var SUFFIXES = [".csv", ".jsonl"];
var ARGS = ["cols", "where"];
var DATA_LINK = /(?<!!)\[[^\]\n]*\]\(([^)\s#]+\.(?:csv|jsonl))\)/g;
var DataError = class extends Error {
};
var isFile = (p) => fs.statSync(p, { throwIfNoEntry: false })?.isFile() ?? false;
var stem = (file) => path.basename(file, path.extname(file));
function target(doc, name) {
  if (/^(?:\/|[A-Za-z]:)/.test(name)) return null;
  const p = path.posix.join(path.posix.dirname(doc), name);
  return p === ".." || p.startsWith("../") ? null : p;
}
function markers(lines) {
  const blocks = [], problems = [];
  let open = null;
  const unclosed = () => {
    if (open) problems.push({ line: open.begin + 1, why: "`data:begin` with no `data:end`" });
  };
  lines.forEach((line, i) => {
    const m = BEGIN.exec(line);
    if (m) {
      unclosed();
      open = { begin: i, name: m[1], args: m[2].trim() };
    } else if (line.trim() === END) {
      if (open) blocks.push({ ...open, end: i });
      else problems.push({ line: i + 1, why: "`data:end` with no `data:begin`" });
      open = null;
    }
  });
  unclosed();
  return { blocks, problems };
}
function dataRefs(doc, text) {
  const lines = text.split("\n");
  const named = [...markers(lines).blocks.map((b) => ({ line: b.begin + 1, name: b.name })), ...lines.flatMap((l, i) => [...l.matchAll(DATA_LINK)].map((m) => ({ line: i + 1, name: m[1] })))];
  return named.flatMap(({ line, name }) => {
    const to = target(doc, name);
    return to === null ? [] : [{ line, target: to }];
  });
}
function provenance(file) {
  const first = path.extname(file) === ".csv" ? /^# (.*)/.exec(fs.readFileSync(file, "utf8"))?.[1].trim() : "";
  const cmd = path.join(path.dirname(file), `${stem(file)}.cmd`);
  return first || (isFile(cmd) ? fs.readFileSync(cmd, "utf8").trim() : "");
}
function csvRecords(text) {
  const records = [];
  let record = [];
  for (const [, quoted, plain, end] of text.matchAll(/(?:"([^"]*(?:""[^"]*)*)(?:"|$))?([^,\n]*)(,|\n|$)/g)) {
    record.push((quoted?.replaceAll('""', '"') ?? "") + plain);
    if (end === ",") continue;
    if (record.length > 1 || record[0] !== "" || quoted !== void 0) records.push(record);
    record = [];
  }
  return records;
}
function csvTable(text) {
  const [cols = [], ...records] = csvRecords(text.replace(/^#.*\n?/, ""));
  return { cols, rows: records.map((r) => new Map(cols.map((c, i) => [c, r[i] ?? ""]))) };
}
var JSON_TOKEN = /"(?:[^"\\]|\\.)*"|[\w.+-]+|\S/g;
var NOT_FINITE = /* @__PURE__ */ new Set(["NaN", "Infinity", "-Infinity"]);
function numeral(token) {
  if (/^-?\d+$/.test(token)) return String(BigInt(token));
  const n = Number(token);
  if (!Number.isFinite(n)) return String(n);
  const [digits, exp] = n.toExponential().split("e");
  if (n !== 0 && (Number(exp) < -4 || Number(exp) > 15)) return `${digits}e${exp[0]}${exp.slice(1).padStart(2, "0")}`;
  const s = Object.is(n, -0) ? "-0" : String(n);
  return s.includes(".") ? s : `${s}.0`;
}
function spelled(token) {
  if (token[0] === '"') return JSON.stringify(JSON.parse(token)).replace(/[\x7f-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
  return token === "," || token === ":" ? `${token} ` : /^-?\d/.test(token) ? numeral(token) : token;
}
function jsonRow(line) {
  const tokens = line.match(JSON_TOKEN) ?? [];
  try {
    JSON.parse(tokens.map((t) => NOT_FINITE.has(t) ? "null" : t).join(" "));
  } catch (e) {
    throw new DataError(`not JSON (${e.message})`);
  }
  if (tokens[0] !== "{") throw new DataError("not a JSON object");
  const row = /* @__PURE__ */ new Map();
  let depth = 0, from = 1;
  tokens.forEach((t, i) => {
    if (depth === 1 && (t === "," || t === "}") && i > from) {
      const value = tokens.slice(from + 2, i);
      row.set(JSON.parse(tokens[from]), value[0][0] === '"' ? JSON.parse(value[0]) : value.map(spelled).join(""));
      from = i + 1;
    }
    if (t === "{" || t === "[") depth++;
    else if (t === "}" || t === "]") depth--;
  });
  return row;
}
function jsonlTable(text) {
  const rows = text.split("\n").flatMap((line, i) => {
    if (!line.trim()) return [];
    try {
      return [jsonRow(line)];
    } catch (e) {
      throw e instanceof DataError ? new DataError(`line ${i + 1}: ${e.message}`) : e;
    }
  });
  return { cols: [...new Set(rows.flatMap((r) => [...r.keys()]))], rows };
}
function parseBlockArgs(args) {
  let cols = null;
  const where = [];
  for (const arg of args.split(/\s+/).filter(Boolean)) {
    const [, key, value] = /^([^=]*)=(.+)$/.exec(arg) ?? [];
    if (!value || !ARGS.includes(key)) throw new DataError(`arg \`${arg}\`: expected one of ${ARGS.map((a) => `${a}=`).join(", ")}`);
    if (key === "cols") cols = value.split(",");
    else {
      const eq = value.indexOf("=");
      if (eq < 0) throw new DataError(`arg \`${arg}\`: where= needs col=value`);
      where.push([value.slice(0, eq), value.slice(eq + 1)]);
    }
  }
  return { cols, where };
}
function render(file, args) {
  const name = path.basename(file), suffix = path.extname(file);
  if (!SUFFIXES.includes(suffix)) throw new DataError(`\`${name}\`: suffix not one of ${SUFFIXES.join(", ")}`);
  if (!isFile(file)) throw new DataError(`\`${name}\`: no such file`);
  if (!provenance(file)) throw new DataError(`\`${name}\`: no provenance -- first line \`# <command>\` (csv) or \`${stem(file)}.cmd\` beside it`);
  const { cols: named, where } = parseBlockArgs(args), { text } = readDoc(file);
  const { cols: have, rows } = suffix === ".csv" ? csvTable(text) : jsonlTable(text);
  const unknown = [...named ?? [], ...where.map(([c]) => c)].filter((c) => !have.includes(c));
  if (unknown.length) throw new DataError(`\`${name}\`: no column ${unknown.join(", ")} (has ${have.join(", ")})`);
  const cols = named ?? have;
  const line = (cells) => `| ${cells.map((c) => c.replaceAll("|", "\\|").replaceAll("\n", " ")).join(" | ")} |`;
  const kept = rows.filter((r) => where.every(([c, v]) => (r.get(c) ?? "") === v));
  return [line(cols), `|${" --- |".repeat(cols.length)}`, ...kept.map((r) => line(cols.map((c) => r.get(c) ?? "")))];
}
function regenerate(root, doc, text) {
  const lines = text.split("\n"), { blocks, problems } = markers(lines);
  const refused = problems.map(({ line, why }) => `${doc}:${line}: ${why}`);
  for (const { begin, end, name, args } of blocks.reverse()) {
    try {
      const rel = target(doc, name);
      if (rel === null) throw new DataError(`\`${name}\`: outside docs/`);
      lines.splice(begin + 1, end - begin - 1, ...render(path.join(root, "docs", rel), args));
    } catch (e) {
      if (!(e instanceof DataError)) throw e;
      refused.push(`${doc}:${begin + 1}: ${e.message}`);
    }
  }
  return { next: refused.length ? text : lines.join("\n"), refused };
}
var TABLE_RULE = /^\s*\|?\s*:?-{3,}/;
var NUMBER = /^[~≈<>±+\-−]?\s*\d[\d,]*(?:\.\d+)?\s*(?:%|x|×|[a-zA-Zµ/]{1,4})?(?:\s*[±/]\s*[\d.]+\s*%?)?$/;
var EMPTY_CELLS = /* @__PURE__ */ new Set(["", "-", "\u2014", "\u2013", "?", "n/a"]);
function tables(text) {
  const lines = prose(text, { spans: false }).split("\n"), found = [];
  const { blocks } = markers(lines), row = (i) => lines[i]?.trimStart().startsWith("|") ?? false;
  for (let i = 0; i < lines.length; i++) {
    if (!row(i) || !TABLE_RULE.test(lines[i + 1] ?? "") || blocks.some((b) => b.begin <= i && i <= b.end)) continue;
    const line = i + 1, body = [];
    for (i += 2; row(i); i++)
      body.push(
        lines[i].trim().replace(/^\|+|\|+$/g, "").split("|").map(
          (c) => c.trim().replace(/^[`*]+|[`*]+$/g, "").trim()
        )
      );
    found.push({ line, body });
    i--;
  }
  return found;
}
var DATA_TABLE_SHARE = 0.5;
function numericShare(body) {
  const cells = body.flatMap((row) => row.slice(1)).filter((c) => !EMPTY_CELLS.has(c));
  return cells.length ? cells.filter((c) => NUMBER.test(c)).length / cells.length : 0;
}
var PATHSPEC_BUDGET = 12e3;
function chunks(rels) {
  const out = [];
  let size = Infinity;
  for (const rel of rels) {
    if (size + rel.length > PATHSPEC_BUDGET) {
      out.push([]);
      size = 0;
    }
    out.at(-1).push(rel);
    size += rel.length + 1;
  }
  return out;
}
async function changeTimes(files) {
  const out = /* @__PURE__ */ new Map(), repos = /* @__PURE__ */ new Map();
  for (const file of files) {
    const stat = fs.statSync(file, { throwIfNoEntry: false }), top = stat?.isFile() ? repoTop(path.dirname(file)) : null;
    out.set(file, stat?.isFile() ? stat.mtimeMs / 1e3 : null);
    if (top !== null) repos.set(top, (repos.get(top) ?? /* @__PURE__ */ new Map()).set(relPosix(file, top), file));
  }
  for (const [top, members] of repos) {
    for (const chunk of chunks([...members.keys()].sort())) {
      const status = await gitRecords(top, ["status", "--porcelain", "-z", "--no-renames", "--untracked-files=all", "--", ...chunk]);
      if (status === null) continue;
      const dirty = new Set(status.map((r) => r.slice(3)));
      for (const [rel, time] of await commitTimes(
        top,
        chunk.filter((r) => !dirty.has(r))
      ))
        out.set(members.get(rel), time);
    }
  }
  return out;
}
async function commitTimes(top, rels) {
  const found = /* @__PURE__ */ new Map();
  const log = rels.length ? await gitRecords(top, ["log", "--cc", "--no-renames", "--name-only", "-z", "--format=%x01%ct", "--", ...rels]) : null;
  let time = 0;
  for (const record of (log ?? []).map((r) => r.replace(/^\n+/, ""))) {
    if (record.startsWith("")) time = Number(record.slice(1));
    else if (record && !found.has(record)) found.set(record, time);
  }
  return found;
}
function changedAfter(doc, data, when) {
  const at = when.get(data) ?? null;
  return at === null ? null : at > when.get(doc);
}
var main = (argv) => runCli(HELP, { write: { type: "boolean" } }, argv, ({ values, positionals }) => {
  const root = requireRoot(), docs = path.join(root, "docs"), own = ownRoots(root);
  const rels = positionals.length ? positionals.map((d) => path.posix.normalize(d.replaceAll("\\", "/"))) : corpusDocs(root).filter((f) => fs.readFileSync(f, "utf8").includes("<!-- data:begin")).map((f) => relPosix(f, docs));
  const planned = [], refused = [];
  for (const rel of rels) {
    if (rel.startsWith("../") || !isFile(path.join(docs, rel))) {
      refused.push(`${rel}: no such doc under docs/`);
      continue;
    }
    if (isOwn(rel, own)) {
      refused.push(`${rel}: the project's own docs (an own-docs root in .external-roots) are read-only`);
      continue;
    }
    const { text, newline } = readDoc(path.join(docs, rel)), r = regenerate(root, rel, text);
    refused.push(...r.refused);
    if (r.next !== text) planned.push({ rel, next: r.next, newline });
  }
  for (const { rel } of planned) say(`  ${rel}: regenerate`);
  for (const line of refused) say(`  REFUSED ${line}`);
  say(`
${planned.length} doc(s) to regenerate, ${refused.length} refused.`);
  if (values.write) {
    for (const { rel, next, newline } of planned) writeDoc(path.join(docs, rel), next, newline);
    say(`regenerated ${planned.length} doc(s).`);
  } else say(DRY_RUN);
  return refused.length ? 1 : 0;
});

export {
  dataRefs,
  regenerate,
  tables,
  DATA_TABLE_SHARE,
  numericShare,
  changeTimes,
  changedAfter,
  main
};
//# sourceMappingURL=chunk-CJN7CFZO.mjs.map
