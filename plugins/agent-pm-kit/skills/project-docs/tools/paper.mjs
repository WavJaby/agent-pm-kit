#!/usr/bin/env node
import "../../../chunks/chunk-JLRO7XXL.mjs";
import {
  UsageError,
  exitCode,
  parseCommand,
  say
} from "../../../chunks/chunk-5RCVHQXE.mjs";
import {
  cmdArgv,
  findExecutable
} from "../../../chunks/chunk-E4ME4FE5.mjs";
import {
  Refusal,
  materialize,
  relPosix,
  requireRoot,
  walkTree
} from "../../../chunks/chunk-2RD2VYHF.mjs";
import "../../../chunks/chunk-ENPIDIIG.mjs";
import "../../../chunks/chunk-6RCMHGIC.mjs";
import {
  DOCS_TABLE
} from "../../../chunks/chunk-2PWBDHSI.mjs";
import "../../../chunks/chunk-FLGC65SR.mjs";

// plugins/agent-pm-kit/lib/project-docs/paper.ts
import { spawn } from "node:child_process";
import fs from "node:fs";
import path2 from "node:path";
import { gunzipSync } from "node:zlib";

// plugins/agent-pm-kit/lib/project-docs/untar.ts
import path from "node:path";
var BLOCK = 512;
var TYPES = { "1": "a hard link", "2": "a symbolic link", "3": "a character device", "4": "a block device", "6": "a FIFO" };
var NOT_ON_WINDOWS = /[<>:"|?*]|[. ]$/;
var text = (b) => {
  const end = b.indexOf(0);
  return b.toString("utf8", 0, end < 0 ? b.length : end);
};
function number(b) {
  if (b[0] & 128) return b.subarray(1).reduce((n, byte) => n * 256 + byte, b[0] & 127);
  const digits = text(b).trim();
  return /^[0-7]*$/.test(digits) ? parseInt(digits || "0", 8) : NaN;
}
function isTar(data) {
  if (data.length < BLOCK) return false;
  const h = data.subarray(0, BLOCK);
  const sum = h.reduce((n, byte, i) => n + (i >= 148 && i < 156 ? 32 : byte), 0);
  return h[0] !== 0 && number(h.subarray(148, 156)) === sum;
}
function paxRecords(data) {
  const out = /* @__PURE__ */ new Map();
  for (let at = 0; at < data.length; ) {
    const space = data.indexOf(32, at), length = Number(data.toString("latin1", at, space)), equals = data.indexOf(61, space);
    if (space < 0 || equals < 0 || !Number.isInteger(length) || at + length > data.length || equals >= at + length) throw new Refusal("damaged archive: unreadable pax header");
    out.set(data.toString("utf8", space + 1, equals), data.toString("utf8", equals + 1, at + length - 1));
    at += length;
  }
  return out;
}
function safeName(raw) {
  const refuse = (why) => {
    throw new Refusal(`unsafe archive, nothing written: member ${JSON.stringify(raw)} ${why}`);
  };
  if (path.win32.isAbsolute(raw) || /^[A-Za-z]:/.test(raw)) refuse("has an absolute path");
  if (/[\\\x00-\x1f]/.test(raw)) refuse("has a backslash or a control character in its name");
  const parts = raw.split("/").filter((p) => p && p !== ".");
  if (parts.includes("..")) refuse("leaves the target directory (`..`)");
  if (process.platform === "win32" && parts.some((p) => NOT_ON_WINDOWS.test(p))) refuse("has a name Windows cannot store");
  return parts.join("/");
}
function readTar(archive) {
  const out = [];
  let long = null, pax = /* @__PURE__ */ new Map();
  for (let at = 0; at + BLOCK <= archive.length && archive[at] !== 0; ) {
    const h = archive.subarray(at, at + BLOCK);
    if (!isTar(h)) throw new Refusal(`damaged archive: no valid header at byte ${at}`);
    const type = String.fromCharCode(h[156] || 48), size = Number(pax.get("size") ?? number(h.subarray(124, 136)));
    const start = at + BLOCK, data = archive.subarray(start, start + size);
    if (!Number.isSafeInteger(size) || size < 0 || start + size > archive.length) throw new Refusal("damaged archive: a member runs past its end");
    at = start + Math.ceil(size / BLOCK) * BLOCK;
    if (type === "x") pax = paxRecords(data);
    else if (type === "L") long = text(data);
    if (["x", "L", "K", "g"].includes(type)) continue;
    const prefix = h.toString("latin1", 257, 263) === "ustar\0" ? text(h.subarray(345, 500)) : "";
    const own = text(h.subarray(0, 100)), raw = pax.get("path") ?? long ?? (prefix ? `${prefix}/${own}` : own);
    if ([...pax.keys()].some((k) => k.startsWith("GNU.sparse."))) throw new Refusal(`unsafe archive, nothing written: member ${JSON.stringify(raw)} is a sparse file`);
    if (type !== "0" && type !== "5") throw new Refusal(`unsafe archive, nothing written: member ${JSON.stringify(raw)} is ${TYPES[type] ?? `of unknown type ${JSON.stringify(type)}`}`);
    const name = safeName(raw), directory = type === "5" || raw.endsWith("/");
    if (name) out.push({ name, directory, data: directory ? Buffer.alloc(0) : data });
    [long, pax] = [null, /* @__PURE__ */ new Map()];
  }
  return out;
}

// plugins/agent-pm-kit/lib/project-docs/paper.ts
var { PAPERS } = DOCS_TABLE;
var HELP = `usage: paper.mjs COMMAND ...

Fetch a paper's own source into docs/${PAPERS}/ and read it locally.

An abstract is a search result, never evidence. This tool gets the source, so questions are answered from it and not by a remote reader that answers only what it was asked.

commands:
  fetch ID [--slug NAME] [--force]               arXiv id or URL -> docs/${PAPERS}/<slug>_<id>/source/, then what is readable. --force: replace an existing source/
  status PAPER                                   what is readable, without downloading again
  outline PAPER                                  section tree across every .tex, in \\input order, with labels
  tables PAPER [--captions]                      every table, figure and algorithm float: label, file:line, caption
  figures PAPER [--match TEXT] [--extract] [--dpi N]
                                                 per figure file, which tier reaches its numbers. --extract: print tier-2 text, render tier-3 files (N dpi, default 150)
                                                 --match: only figures whose path contains TEXT

PAPER = slug, directory name, or path under docs/${PAPERS}/.

The recovery tiers, cheapest first; stop at the one that answers:
  1  .tex text        prose, tabular, and TikZ/pgfplots coordinates
  2  figure text      a chart exported from matplotlib keeps labels and values as text (pdftotext)
  3  render and look  glyphs placed absolutely come back shattered: render, then Read the image (pdftoppm)

Tiers 2 and 3 use pdftotext and pdftoppm from PATH. Where one is missing, figures prints a uv command that does the same.

Default: mutating
`;
var COMMANDS = {
  fetch: { usage: "fetch ID [--slug NAME] [--force]", options: { slug: { type: "string" }, force: { type: "boolean" } }, args: [1, 1] },
  status: { usage: "status PAPER", args: [1, 1] },
  outline: { usage: "outline PAPER", args: [1, 1] },
  tables: { usage: "tables PAPER [--captions]", options: { captions: { type: "boolean" } }, args: [1, 1] },
  figures: { usage: "figures PAPER [--match TEXT] [--extract] [--dpi N]", options: { extract: { type: "boolean" }, dpi: { type: "string" }, match: { type: "string" } }, args: [1, 1] }
};
var ARXIV_ID = /\d{4}\.\d{4,5}(?:v\d+)?|[a-z-]+(?:\.[A-Z]{2})?\/\d{7}(?:v\d+)?/;
var USER_AGENT = "project-docs-paper/1.0 (agent tooling; one e-print per invocation)";
var DOWNLOAD_MS = 12e4;
var UNPACKED_MAX = 2 ** 30;
var PDF_TOOL_MS = 6e4;
var isDir = (p) => fs.statSync(p, { throwIfNoEntry: false })?.isDirectory() ?? false;
var read = (file) => fs.readFileSync(file, "utf8").replaceAll("\uFFFD", "").replace(/\r\n?/g, "\n");
var oneLine = (s) => s.replace(/\s+/g, " ").trim();
function braceAfter(text2, start) {
  const open = text2.indexOf("{", start);
  if (open < 0) return "";
  let level = 0;
  for (let i = open; i < text2.length; i++) {
    if (text2[i] === "{") level++;
    else if (text2[i] === "}" && --level === 0) return oneLine(text2.slice(open + 1, i));
  }
  return oneLine(text2.slice(open + 1));
}
var Paper = class {
  name;
  source;
  render;
  tex;
  constructor(dir) {
    this.name = path2.basename(dir);
    this.source = path2.join(dir, "source");
    this.render = path2.join(dir, "render");
    this.tex = walkTree(this.source, [".tex"]).files;
  }
  rel(file) {
    return relPosix(file, this.source);
  }
  figures() {
    return walkTree(this.source).files.filter((f) => /\.(?:pdf|png|jpe?g|eps)$/i.test(f));
  }
  /** Main file first, then each \input / \include where it is pulled in, then the rest: an appendix or a commented-out section shows where it sits. */
  ordered() {
    const known = new Set(this.tex), seen = /* @__PURE__ */ new Set();
    const walk = (file) => {
      if (seen.has(file)) return;
      seen.add(file);
      for (const [, name] of read(file).matchAll(/^[^%\n]*\\(?:input|include)\{([^}]+)\}/gm)) {
        const target = [path2.dirname(file), this.source].flatMap((d) => [path2.resolve(d, name), path2.resolve(d, `${name}.tex`)]).find((p) => known.has(p));
        if (target) walk(target);
      }
    };
    const root = this.tex.find((f) => read(f).includes("\\begin{document}"));
    if (root) walk(root);
    return [...seen, ...this.tex.filter((f) => !seen.has(f))];
  }
  floats() {
    return this.ordered().flatMap((file) => {
      const text2 = read(file);
      return [...text2.matchAll(/\\begin\{(table\*?|figure\*?|algorithm)\}/g)].map((m) => {
        const start = m.index + m[0].length, end = text2.indexOf(`\\end{${m[1]}}`, start), body = text2.slice(start, end < 0 ? void 0 : end);
        const caption = body.indexOf("\\caption");
        return { file: this.rel(file), line: text2.slice(0, m.index).split("\n").length, env: m[1], label: /\\label\{([^}]+)\}/.exec(body)?.[1] ?? "", caption: caption < 0 ? "" : braceAfter(body, caption) };
      });
    });
  }
};
async function opened(root, dir) {
  const home = path2.join(root, "docs", PAPERS);
  if (path2.relative(home, path2.resolve(dir)) === path2.basename(dir)) await materialize(root, [`${PAPERS}/${path2.basename(dir)}`]);
  return new Paper(dir);
}
async function findPaper(root, name) {
  const home = path2.join(root, "docs", PAPERS);
  const papers = new Set(await materialize(root, [PAPERS], { write: false }));
  if (isDir(home)) {
    for (const d of fs.readdirSync(home)) if (isDir(path2.join(home, d, "source"))) papers.add(d);
  }
  for (const dir of [path2.resolve(home, name), path2.resolve(name)]) {
    if (path2.dirname(dir) === home && papers.has(path2.basename(dir)) || isDir(path2.join(dir, "source"))) return opened(root, dir);
  }
  const all = [...papers].sort(), matches = all.filter((p) => p.toLowerCase().includes(name.toLowerCase()));
  if (matches.length === 1) return opened(root, path2.join(home, matches[0]));
  const listed = (names) => names.map((n) => `
  ${n}`).join("") || "\n  (none)";
  throw new Refusal(matches.length ? `'${name}' matches ${matches.length} papers:${listed(matches)}` : `no paper source for '${name}'. Fetched papers:${listed(all)}`);
}
function unpack(payload) {
  let data = payload;
  if (payload[0] === 31 && payload[1] === 139) {
    try {
      data = gunzipSync(payload, { maxOutputLength: UNPACKED_MAX });
    } catch (e) {
      throw new Refusal(`the e-print does not unpack: ${e.message}`);
    }
  }
  if (isTar(data)) return readTar(data);
  if (data.subarray(0, 5).toString("latin1") === "%PDF-") throw new Refusal("the e-print is a PDF: the authors published no LaTeX source. Read it with a remote PDF reader.");
  if (data === payload || data.includes(0)) throw new Refusal("the e-print is neither a tar archive nor one gzipped .tex file");
  return [{ name: "main.tex", directory: false, data }];
}
function writeSource(source, members) {
  const part = `${source}.part`;
  fs.rmSync(part, { recursive: true, force: true });
  fs.mkdirSync(part, { recursive: true });
  try {
    for (const { name, directory, data } of members) {
      const file = path2.join(part, name);
      fs.mkdirSync(directory ? file : path2.dirname(file), { recursive: true });
      if (!directory) fs.writeFileSync(file, data);
    }
    fs.rmSync(source, { recursive: true, force: true });
    fs.renameSync(part, source);
  } catch (e) {
    throw new Refusal(`the e-print cannot be stored: ${e.message}`);
  } finally {
    fs.rmSync(part, { recursive: true, force: true });
  }
}
async function fetchPaper(root, identifier, slug, force) {
  const id = ARXIV_ID.exec(identifier)?.[0];
  if (!id) throw new Refusal(`no arXiv id in '${identifier}'. Pass an id (2606.22417) or an arXiv URL.
A paper with no e-print is the one case for a remote PDF reader.`);
  if (slug !== void 0 && !/^[\p{L}\p{N}_][\p{L}\p{N}_.-]*$/u.test(slug)) throw new UsageError(`--slug '${slug}': letters, digits, '.', '_' and '-' only; it names a directory`);
  const dir = path2.join(root, "docs", PAPERS, `${slug ? `${slug}_` : ""}${id.replace("/", "_")}`);
  const source = path2.join(dir, "source");
  const present = await opened(root, dir);
  if (isDir(source) && !force) {
    say(`${relPosix(dir, root)} already fetched; --force to replace`);
    return status(present);
  }
  const url = `https://arxiv.org/e-print/${id}`;
  let payload;
  try {
    const reply = await fetch(url, { headers: { "User-Agent": USER_AGENT }, signal: AbortSignal.timeout(DOWNLOAD_MS) });
    if (!reply.ok) throw new Refusal(`${url} -> HTTP ${reply.status}. No e-print available; this is the case where a remote PDF reader is the right tool.`);
    payload = Buffer.from(await reply.arrayBuffer());
  } catch (e) {
    if (e instanceof Refusal) throw e;
    const { message, cause } = e;
    throw new Refusal(`${url}: ${message}${cause instanceof Error ? ` (${cause.message})` : ""}`);
  }
  writeSource(source, unpack(payload));
  say(`${url} -> ${relPosix(source, root)} (${payload.length.toLocaleString("en-US")} bytes)`);
  status(new Paper(dir));
}
function status(paper) {
  const body = paper.tex.map(read).join("\n"), count = (re) => body.match(re)?.length ?? 0;
  const includes = count(/\\includegraphics/g), plots = count(/\\begin\{(?:tikzpicture|axis|semilogxaxis|loglogaxis|ybar)/g);
  say(`${paper.name}: ${paper.tex.length} tex, ${paper.floats().length} floats, ${plots} inline plot envs, ${includes} includegraphics, ${paper.figures().length} figure files`);
  say(includes ? `  tier 1 for text and tables; ${includes} figures need \`figures\` (tier 2/3)` : "  tier 1 -- every figure is inline TikZ/pgfplots; coordinates are in the source");
}
var DEPTH = { section: 0, subsection: 1, subsubsection: 2, appendix: 0 };
function outline(paper) {
  for (const file of paper.ordered()) {
    const lines = read(file).split("\n"), out = [];
    for (const [i, line] of lines.entries()) {
      const m = /^\s*\\(section|subsection|subsubsection|appendix)\*?(?=[{\s]|$)/.exec(line);
      if (!m) continue;
      const kind = m[1], title = kind === "appendix" ? "(appendix)" : braceAfter(line, m[0].length);
      const label = /\\label\{([^}]+)\}/.exec(line + (lines[i + 1] ?? ""))?.[1];
      out.push(`  ${"  ".repeat(DEPTH[kind])}${String(i + 1).padStart(5)}  ${title}${label ? `  [${label}]` : ""}`);
    }
    if (out.length) say([`
${paper.rel(file)}`, ...out].join("\n"));
  }
}
function tables(paper, captions) {
  for (const { file, line, env, label, caption } of paper.floats()) {
    say(`${env.padEnd(9)} ${(label || "(no label)").padEnd(28)} ${file}:${line}${captions ? `
    ${caption.slice(0, 400)}` : ""}`);
  }
}
var WHOLE = /[A-Za-z]{3,}|\d+\.\d+/g;
var SCRAMBLED_BELOW = 0.2;
var READABLE_ABOVE = 0.35;
var PYMUPDF = "uv run --no-project --with pymupdf python -c";
var TEXT_COMMAND = (file) => `${PYMUPDF} "import pymupdf,sys; [say(p.get_text()) for p in pymupdf.open(sys.argv[1])]" "${file}"`;
var RENDER_COMMAND = (file, out, dpi) => `${PYMUPDF} "import pymupdf,sys; pymupdf.open(sys.argv[1])[0].get_pixmap(dpi=${dpi}).save(sys.argv[2])" "${file}" "${out}"`;
async function pdfTool(name, args) {
  const { exe, shim } = findExecutable(name), found = exe ?? shim;
  if (!found) return { failed: `no ${name} on PATH` };
  const argv = cmdArgv(found, args);
  if (!argv) return { failed: `${name} is a .cmd shim that cannot take this path` };
  return new Promise((resolve) => {
    const child = spawn(argv[0], argv.slice(1), { stdio: ["ignore", "pipe", "pipe"], windowsHide: true, windowsVerbatimArguments: argv[0] !== found, timeout: PDF_TOOL_MS });
    const text2 = ["", ""];
    [child.stdout, child.stderr].forEach(
      (s, i) => s.setEncoding("utf8").on("data", (d) => {
        text2[i] += d;
      })
    );
    child.on("error", (e) => resolve({ failed: `${name}: ${e.message}` }));
    child.on("close", (rc, signal) => resolve(rc === 0 ? { out: text2[0] } : { failed: `${name}: ${oneLine(text2[1]) || `exit ${rc ?? signal}`}` }));
  });
}
async function figures(root, paper, extract, dpi, match) {
  const cited = /* @__PURE__ */ new Map();
  for (const tex of paper.tex) {
    for (const [, name] of read(tex).matchAll(/\\includegraphics(?:\[[^\]]*\])?\{([^}]+)\}/g)) {
      const base = path2.posix.basename(name.trim());
      if (!cited.has(base)) cited.set(base, paper.rel(tex));
    }
  }
  const selected = paper.figures().filter((f) => !match || paper.rel(f).includes(match));
  if (!selected.length) return say(`no figure files under ${relPosix(paper.source, root)}${match ? ` matching '${match}'` : ""}`);
  for (const file of selected) {
    const rel = paper.rel(file), suffix = path2.extname(file).toLowerCase(), base = path2.basename(file);
    say(`${rel}  [${cited.get(base) ?? cited.get(path2.parse(base).name) ?? "(not cited)"}]`);
    if (suffix === ".eps") {
      say("    tier 3  EPS -- convert it first (epstopdf, ps2pdf), then read the PDF");
      continue;
    }
    let text2 = "", share = 0;
    if (suffix === ".pdf") {
      const layer = await pdfTool("pdftotext", ["-enc", "UTF-8", file, "-"]);
      if ("failed" in layer) {
        say(`    text layer not read: ${layer.failed}. Read it on demand:
      ${TEXT_COMMAND(file)}`);
        if (extract) await render();
        continue;
      }
      text2 = layer.out;
      const tokens = text2.split(/\s+/).filter(Boolean).length;
      share = tokens ? text2.match(WHOLE)?.length ?? 0 : 0;
      if (tokens) share /= tokens;
    }
    const readable = share >= READABLE_ABOVE;
    say(`    ${readable ? "tier 2  text layer readable" : !text2.trim() ? "tier 3  no text layer -- render it" : share <= SCRAMBLED_BELOW ? "tier 3  text layer shattered -- render it" : `tier ?  ambiguous (${share.toFixed(2)}) -- read both`}`);
    if (!extract) continue;
    if (readable)
      say(
        text2.split(/[\n\f]/).filter((l) => l.trim()).map((l) => `      ${l.trimEnd()}`).join("\n")
      );
    else await render();
    async function render() {
      fs.mkdirSync(paper.render, { recursive: true });
      const out = path2.join(paper.render, `${rel.replaceAll("/", "_")}.png`);
      if (suffix !== ".pdf") fs.copyFileSync(file, out);
      else {
        const drawn = await pdfTool("pdftoppm", ["-png", "-singlefile", "-f", "1", "-r", String(dpi), file, out.slice(0, -".png".length)]);
        if ("failed" in drawn) return say(`      not rendered: ${drawn.failed}. Render it on demand:
      ${RENDER_COMMAND(file, out, dpi)}`);
      }
      say(`      rendered -> ${relPosix(out, root)}   (open it with Read)`);
    }
  }
}
var main = (argv) => exitCode(async () => {
  const parsed = parseCommand(argv, COMMANDS);
  if (!parsed) {
    process.stdout.write(HELP);
    return 0;
  }
  const {
    args: [name],
    values: v
  } = parsed, command = parsed.command;
  const dpi = Number(v.dpi ?? 150);
  if (!Number.isInteger(dpi) || dpi <= 0) throw new UsageError(`--dpi ${v.dpi}: a whole number above 0`);
  const root = requireRoot();
  if (command === "fetch") {
    await fetchPaper(root, name, v.slug, Boolean(v.force));
    return 0;
  }
  const paper = await findPaper(root, name);
  if (command === "status") status(paper);
  else if (command === "outline") outline(paper);
  else if (command === "tables") tables(paper, Boolean(v.captions));
  else await figures(root, paper, Boolean(v.extract), dpi, v.match);
  return 0;
});

// plugins/agent-pm-kit/skills/project-docs/tools/paper.mjs
process.exitCode = await main(process.argv.slice(2));
//# sourceMappingURL=paper.mjs.map
