// SPDX-License-Identifier: MIT
// A paper's own source under docs/.agent/papers/, read locally (entry: skills/project-docs/tools/paper.mjs).
// LaTeX is read here; a figure's PDF goes to the machine's poppler / xpdf tools. No PDF library is shipped or installed: without those tools `figures` prints a command that fetches one on demand.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { DOCS_TABLE } from "../paths.ts";
import { cmdArgv, findExecutable } from "../which.ts";
import { parseCommand, say, exitCode, UsageError, type Command } from "./cli.ts";
import { materialize, Refusal, relPosix, requireRoot, walkTree } from "./project.ts";
import { isTar, readTar, type Member } from "./untar.ts";

const { PAPERS } = DOCS_TABLE;

const HELP = `usage: paper.mjs COMMAND ...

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

const COMMANDS = {
  fetch: { usage: "fetch ID [--slug NAME] [--force]", options: { slug: { type: "string" }, force: { type: "boolean" } }, args: [1, 1] },
  status: { usage: "status PAPER", args: [1, 1] },
  outline: { usage: "outline PAPER", args: [1, 1] },
  tables: { usage: "tables PAPER [--captions]", options: { captions: { type: "boolean" } }, args: [1, 1] },
  figures: { usage: "figures PAPER [--match TEXT] [--extract] [--dpi N]", options: { extract: { type: "boolean" }, dpi: { type: "string" }, match: { type: "string" } }, args: [1, 1] },
} as const satisfies Record<string, Command>;

// 2606.22417, 2408.03910v2, or old-style hep-th/9901001
const ARXIV_ID = /\d{4}\.\d{4,5}(?:v\d+)?|[a-z-]+(?:\.[A-Z]{2})?\/\d{7}(?:v\d+)?/;
const USER_AGENT = "project-docs-paper/1.0 (agent tooling; one e-print per invocation)"; // arXiv refuses a library's default agent with 403
const DOWNLOAD_MS = 120_000;
const UNPACKED_MAX = 2 ** 30; // arXiv takes submissions of tens of MB; this only stops a gzip bomb before memory runs out
const PDF_TOOL_MS = 60_000; // one figure takes well under a second; ends a hang on a hostile file

const isDir = (p: string): boolean => fs.statSync(p, { throwIfNoEntry: false })?.isDirectory() ?? false;
/** Bytes that are no UTF-8 are dropped: older sources are Latin-1, and their markup is ASCII. */
const read = (file: string): string => fs.readFileSync(file, "utf8").replaceAll("\ufffd", "").replace(/\r\n?/g, "\n");
const oneLine = (s: string): string => s.replace(/\s+/g, " ").trim();

/** Balanced-brace argument at or after start; nested braces are normal in a title. */
function braceAfter(text: string, start: number): string {
  const open = text.indexOf("{", start);
  if (open < 0) return "";
  let level = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === "{") level++;
    else if (text[i] === "}" && --level === 0) return oneLine(text.slice(open + 1, i));
  }
  return oneLine(text.slice(open + 1));
}

// --- one paper's files ---

class Paper {
  readonly name: string;
  readonly source: string;
  readonly render: string;
  readonly tex: string[];

  constructor(dir: string) {
    this.name = path.basename(dir);
    this.source = path.join(dir, "source");
    this.render = path.join(dir, "render");
    this.tex = walkTree(this.source, [".tex"]).files;
  }

  rel(file: string): string {
    return relPosix(file, this.source);
  }

  figures(): string[] {
    return walkTree(this.source).files.filter((f) => /\.(?:pdf|png|jpe?g|eps)$/i.test(f));
  }

  /** Main file first, then each \input / \include where it is pulled in, then the rest: an appendix or a commented-out section shows where it sits. */
  ordered(): string[] {
    const known = new Set(this.tex),
      seen = new Set<string>();
    const walk = (file: string): void => {
      if (seen.has(file)) return;
      seen.add(file);
      for (const [, name] of read(file).matchAll(/^[^%\n]*\\(?:input|include)\{([^}]+)\}/gm)) {
        // known: a source names files of its own archive only
        const target = [path.dirname(file), this.source].flatMap((d) => [path.resolve(d, name!), path.resolve(d, `${name}.tex`)]).find((p) => known.has(p));
        if (target) walk(target);
      }
    };
    const root = this.tex.find((f) => read(f).includes("\\begin{document}"));
    if (root) walk(root);
    return [...seen, ...this.tex.filter((f) => !seen.has(f))];
  }

  floats(): { file: string; line: number; env: string; label: string; caption: string }[] {
    return this.ordered().flatMap((file) => {
      const text = read(file);
      return [...text.matchAll(/\\begin\{(table\*?|figure\*?|algorithm)\}/g)].map((m) => {
        const start = m.index + m[0].length,
          end = text.indexOf(`\\end{${m[1]}}`, start),
          body = text.slice(start, end < 0 ? undefined : end);
        const caption = body.indexOf("\\caption");
        return { file: this.rel(file), line: text.slice(0, m.index).split("\n").length, env: m[1]!, label: /\\label\{([^}]+)\}/.exec(body)?.[1] ?? "", caption: caption < 0 ? "" : braceAfter(body, caption) };
      });
    });
  }
}

// --- which paper ---

/** Checks out the paper's source first where a worktree set left it out; only for a direct child of papers/: a wider path would check out every paper. */
async function opened(root: string, dir: string): Promise<Paper> {
  const home = path.join(root, "docs", PAPERS);
  if (path.relative(home, path.resolve(dir)) === path.basename(dir)) await materialize(root, [`${PAPERS}/${path.basename(dir)}`]);
  return new Paper(dir);
}

/** A slug, a directory name or a path; refuses with what is there. A source a worktree set left out counts as there. */
async function findPaper(root: string, name: string): Promise<Paper> {
  const home = path.join(root, "docs", PAPERS);
  const papers = new Set(await materialize(root, [PAPERS], { write: false })); // git makes no dir for a left-out paper that holds only source/
  if (isDir(home)) for (const d of fs.readdirSync(home)) if (isDir(path.join(home, d, "source"))) papers.add(d);
  for (const dir of [path.resolve(home, name), path.resolve(name)]) {
    if ((path.dirname(dir) === home && papers.has(path.basename(dir))) || isDir(path.join(dir, "source"))) return opened(root, dir);
  }
  const all = [...papers].sort(),
    matches = all.filter((p) => p.toLowerCase().includes(name.toLowerCase()));
  if (matches.length === 1) return opened(root, path.join(home, matches[0]!));
  const listed = (names: string[]): string => names.map((n) => `\n  ${n}`).join("") || "\n  (none)";
  throw new Refusal(matches.length ? `'${name}' matches ${matches.length} papers:${listed(matches)}` : `no paper source for '${name}'. Fetched papers:${listed(all)}`);
}

// --- fetch ---

/** The files of an e-print: a tar, gzipped or not, or one gzipped .tex. */
function unpack(payload: Buffer): Member[] {
  let data = payload;
  if (payload[0] === 0x1f && payload[1] === 0x8b) {
    try {
      data = gunzipSync(payload, { maxOutputLength: UNPACKED_MAX });
    } catch (e) {
      throw new Refusal(`the e-print does not unpack: ${(e as Error).message}`);
    }
  }
  if (isTar(data)) return readTar(data);
  if (data.subarray(0, 5).toString("latin1") === "%PDF-") throw new Refusal("the e-print is a PDF: the authors published no LaTeX source. Read it with a remote PDF reader.");
  if (data === payload || data.includes(0)) throw new Refusal("the e-print is neither a tar archive nor one gzipped .tex file");
  return [{ name: "main.tex", directory: false, data }];
}

/** Writes beside the target and renames at the end: a failed run leaves an existing source/ as it was. */
function writeSource(source: string, members: readonly Member[]): void {
  const part = `${source}.part`;
  fs.rmSync(part, { recursive: true, force: true });
  fs.mkdirSync(part, { recursive: true });
  try {
    for (const { name, directory, data } of members) {
      const file = path.join(part, name);
      fs.mkdirSync(directory ? file : path.dirname(file), { recursive: true });
      if (!directory) fs.writeFileSync(file, data);
    }
    fs.rmSync(source, { recursive: true, force: true });
    fs.renameSync(part, source);
  } catch (e) {
    throw new Refusal(`the e-print cannot be stored: ${(e as Error).message}`);
  } finally {
    fs.rmSync(part, { recursive: true, force: true });
  }
}

async function fetchPaper(root: string, identifier: string, slug: string | undefined, force: boolean): Promise<void> {
  const id = ARXIV_ID.exec(identifier)?.[0];
  if (!id) throw new Refusal(`no arXiv id in '${identifier}'. Pass an id (2606.22417) or an arXiv URL.\nA paper with no e-print is the one case for a remote PDF reader.`);
  if (slug !== undefined && !/^[\p{L}\p{N}_][\p{L}\p{N}_.-]*$/u.test(slug)) throw new UsageError(`--slug '${slug}': letters, digits, '.', '_' and '-' only; it names a directory`);
  const dir = path.join(root, "docs", PAPERS, `${slug ? `${slug}_` : ""}${id.replace("/", "_")}`); // one directory: a paper is a direct child of papers/
  const source = path.join(dir, "source");
  const present = await opened(root, dir); // first: a left-out source would read as not fetched, and --force over one would leave the old files' index entries
  if (isDir(source) && !force) {
    say(`${relPosix(dir, root)} already fetched; --force to replace`);
    return status(present);
  }
  const url = `https://arxiv.org/e-print/${id}`;
  let payload: Buffer;
  try {
    const reply = await fetch(url, { headers: { "User-Agent": USER_AGENT }, signal: AbortSignal.timeout(DOWNLOAD_MS) });
    // 403 = withdrawn or without source
    if (!reply.ok) throw new Refusal(`${url} -> HTTP ${reply.status}. No e-print available; this is the case where a remote PDF reader is the right tool.`);
    payload = Buffer.from(await reply.arrayBuffer());
  } catch (e) {
    if (e instanceof Refusal) throw e;
    const { message, cause } = e as Error;
    throw new Refusal(`${url}: ${message}${cause instanceof Error ? ` (${cause.message})` : ""}`);
  }
  writeSource(source, unpack(payload));
  say(`${url} -> ${relPosix(source, root)} (${payload.length.toLocaleString("en-US")} bytes)`);
  status(new Paper(dir));
}

// --- reports ---

function status(paper: Paper): void {
  const body = paper.tex.map(read).join("\n"),
    count = (re: RegExp): number => body.match(re)?.length ?? 0;
  const includes = count(/\\includegraphics/g),
    plots = count(/\\begin\{(?:tikzpicture|axis|semilogxaxis|loglogaxis|ybar)/g);
  say(`${paper.name}: ${paper.tex.length} tex, ${paper.floats().length} floats, ${plots} inline plot envs, ${includes} includegraphics, ${paper.figures().length} figure files`);
  say(includes ? `  tier 1 for text and tables; ${includes} figures need \`figures\` (tier 2/3)` : "  tier 1 -- every figure is inline TikZ/pgfplots; coordinates are in the source");
}

const DEPTH: Record<string, number> = { section: 0, subsection: 1, subsubsection: 2, appendix: 0 };

function outline(paper: Paper): void {
  for (const file of paper.ordered()) {
    const lines = read(file).split("\n"),
      out: string[] = [];
    for (const [i, line] of lines.entries()) {
      // The command opens the line: `\titleformat{\section}` in a preamble names it as an argument.
      const m = /^\s*\\(section|subsection|subsubsection|appendix)\*?(?=[{\s]|$)/.exec(line);
      if (!m) continue;
      const kind = m[1]!,
        title = kind === "appendix" ? "(appendix)" : braceAfter(line, m[0].length);
      const label = /\\label\{([^}]+)\}/.exec(line + (lines[i + 1] ?? ""))?.[1]; // on the heading's line or the next
      out.push(`  ${"  ".repeat(DEPTH[kind]!)}${String(i + 1).padStart(5)}  ${title}${label ? `  [${label}]` : ""}`);
    }
    if (out.length) say([`\n${paper.rel(file)}`, ...out].join("\n"));
  }
}

function tables(paper: Paper, captions: boolean): void {
  for (const { file, line, env, label, caption } of paper.floats()) {
    say(`${env.padEnd(9)} ${(label || "(no label)").padEnd(28)} ${file}:${line}${captions ? `\n    ${caption.slice(0, 400)}` : ""}`);
  }
}

// --- figures ---

// Share of extracted tokens that are whole words or decimals, not loose glyphs: a text layer scores ~1, a figure without one 0. Between them: a chart whose glyphs are placed one by one, or a tool that ordered them badly.
const WHOLE = /[A-Za-z]{3,}|\d+\.\d+/g;
const SCRAMBLED_BELOW = 0.2;
const READABLE_ABOVE = 0.35;

const PYMUPDF = "uv run --no-project --with pymupdf python -c";
const TEXT_COMMAND = (file: string): string => `${PYMUPDF} "import pymupdf,sys; [say(p.get_text()) for p in pymupdf.open(sys.argv[1])]" "${file}"`;
const RENDER_COMMAND = (file: string, out: string, dpi: number): string => `${PYMUPDF} "import pymupdf,sys; pymupdf.open(sys.argv[1])[0].get_pixmap(dpi=${dpi}).save(sys.argv[2])" "${file}" "${out}"`;

/** stdout of a PDF tool, or why there is none. */
async function pdfTool(name: "pdftotext" | "pdftoppm", args: string[]): Promise<{ out: string } | { failed: string }> {
  const { exe, shim } = findExecutable(name),
    found = exe ?? shim;
  if (!found) return { failed: `no ${name} on PATH` };
  const argv = cmdArgv(found, args);
  if (!argv) return { failed: `${name} is a .cmd shim that cannot take this path` };
  return new Promise((resolve) => {
    const child = spawn(argv[0]!, argv.slice(1), { stdio: ["ignore", "pipe", "pipe"], windowsHide: true, windowsVerbatimArguments: argv[0] !== found, timeout: PDF_TOOL_MS });
    const text = ["", ""];
    [child.stdout, child.stderr].forEach((s, i) =>
      s.setEncoding("utf8").on("data", (d: string) => {
        text[i] += d;
      }),
    );
    child.on("error", (e) => resolve({ failed: `${name}: ${e.message}` }));
    child.on("close", (rc, signal) => resolve(rc === 0 ? { out: text[0]! } : { failed: `${name}: ${oneLine(text[1]!) || `exit ${rc ?? signal}`}` }));
  });
}

async function figures(root: string, paper: Paper, extract: boolean, dpi: number, match: string | undefined): Promise<void> {
  const cited = new Map<string, string>(); // file name, as cited: often without its suffix
  for (const tex of paper.tex) {
    for (const [, name] of read(tex).matchAll(/\\includegraphics(?:\[[^\]]*\])?\{([^}]+)\}/g)) {
      const base = path.posix.basename(name!.trim());
      if (!cited.has(base)) cited.set(base, paper.rel(tex));
    }
  }
  const selected = paper.figures().filter((f) => !match || paper.rel(f).includes(match));
  if (!selected.length) return say(`no figure files under ${relPosix(paper.source, root)}${match ? ` matching '${match}'` : ""}`);
  for (const file of selected) {
    const rel = paper.rel(file),
      suffix = path.extname(file).toLowerCase(),
      base = path.basename(file);
    say(`${rel}  [${cited.get(base) ?? cited.get(path.parse(base).name) ?? "(not cited)"}]`);
    if (suffix === ".eps") {
      say("    tier 3  EPS -- convert it first (epstopdf, ps2pdf), then read the PDF");
      continue;
    }
    let text = "",
      share = 0;
    if (suffix === ".pdf") {
      const layer = await pdfTool("pdftotext", ["-enc", "UTF-8", file, "-"]);
      if ("failed" in layer) {
        say(`    text layer not read: ${layer.failed}. Read it on demand:\n      ${TEXT_COMMAND(file)}`);
        if (extract) await render();
        continue;
      }
      text = layer.out;
      const tokens = text.split(/\s+/).filter(Boolean).length;
      share = tokens ? (text.match(WHOLE)?.length ?? 0) : 0;
      if (tokens) share /= tokens;
    }
    const readable = share >= READABLE_ABOVE;
    say(`    ${readable ? "tier 2  text layer readable" : !text.trim() ? "tier 3  no text layer -- render it" : share <= SCRAMBLED_BELOW ? "tier 3  text layer shattered -- render it" : `tier ?  ambiguous (${share.toFixed(2)}) -- read both`}`);
    if (!extract) continue;
    if (readable)
      say(
        text
          .split(/[\n\f]/)
          .filter((l) => l.trim())
          .map((l) => `      ${l.trimEnd()}`)
          .join("\n"),
      );
    else await render();

    async function render(): Promise<void> {
      fs.mkdirSync(paper.render, { recursive: true });
      const out = path.join(paper.render, `${rel.replaceAll("/", "_")}.png`);
      if (suffix !== ".pdf") fs.copyFileSync(file, out);
      else {
        const drawn = await pdfTool("pdftoppm", ["-png", "-singlefile", "-f", "1", "-r", String(dpi), file, out.slice(0, -".png".length)]);
        if ("failed" in drawn) return say(`      not rendered: ${drawn.failed}. Render it on demand:\n      ${RENDER_COMMAND(file, out, dpi)}`);
      }
      say(`      rendered -> ${relPosix(out, root)}   (open it with Read)`);
    }
  }
}

export const main = (argv: readonly string[]): Promise<number> =>
  exitCode(async () => {
    const parsed = parseCommand(argv, COMMANDS);
    if (!parsed) {
      process.stdout.write(HELP);
      return 0;
    }
    const {
        args: [name],
        values: v,
      } = parsed,
      command = parsed.command as keyof typeof COMMANDS;
    const dpi = Number(v.dpi ?? 150);
    if (!Number.isInteger(dpi) || dpi <= 0) throw new UsageError(`--dpi ${v.dpi}: a whole number above 0`);
    const root = requireRoot();
    if (command === "fetch") {
      await fetchPaper(root, name!, v.slug as string | undefined, Boolean(v.force));
      return 0;
    }
    const paper = await findPaper(root, name!);
    if (command === "status") status(paper);
    else if (command === "outline") outline(paper);
    else if (command === "tables") tables(paper, Boolean(v.captions));
    else await figures(root, paper, Boolean(v.extract), dpi, v.match as string | undefined);
    return 0;
  });
