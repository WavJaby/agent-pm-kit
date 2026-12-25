// SPDX-License-Identifier: MIT
// Cuts one document into a file per section with an id and rewrites every reference (entry: skills/project-docs/tools/docs_split.mjs).
import fs from "node:fs";
import path from "node:path";
import { DOCS_TABLE } from "../paths.ts";
import { DRY_RUN, runCli, say, UsageError } from "./cli.ts";
import { citingFiles, Moves, readText, relTo, rewritable, rewrite, spelled } from "./move.ts";
import { docKind, FRONTMATTER, frontmatter, INDEX_BEGIN, INDEX_END, locationKind, ONE_LINE_MAX_WORDS, readDoc, Refusal, relPosix, requireRoot, rewriteLedgerNodes, SECTION_HEAD, writeDoc, type Newline } from "./project.ts";
import { refresh } from "./readme.ts";

const HELP = `usage: docs_split.mjs [--write] [--level N] SOURCE INTO

Split one document into a file per identified section, rewriting every reference. Dry-run by default.

Only sections whose heading carries an id are split out: an id is an identity, not a position, so the file is named by it. A duplicated id is refused.
What stands before the first one goes to the set's README.md, with the source's frontmatter and index markers (the listing is generated). INTO = the source's own directory and the source is its README.md: the README stays in place as the set README. Otherwise INTO must be new or empty and the source is removed.

Each section file gets stub frontmatter: \`one_line\` = the heading text after the id (first ${ONE_LINE_MAX_WORDS} words), \`kind\` = the source's, written only where the new location states none. Relative links inside a moved section follow its new depth.
References: \`SOURCE\` + a section id, and a docs-relative link to the section's anchor, go to the section's file, any other naming of the source to the set README. Rewritten and listed files as in docs_move. Ledger \`node\` / \`at\` / \`nodes\` fields follow too; from a linked worktree a split that would rewrite them is refused. Line endings: each file keeps its own, new files take the source's.

Default: dry-run

  SOURCE     docs-relative file, e.g. .agent/plan/x/big.md
  INTO       docs-relative directory, e.g. .agent/plan/x/design; the source's own directory when the source is its README.md
  --level N  heading level that starts a section (default: 2)
  --write    apply; default prints the plan
`;

/** Heading text after the id without markdown decoration, cut to the one_line budget; the id when nothing is left. */
function oneLine(heading: string, id: string): string {
  const rest = heading
    .slice(SECTION_HEAD.exec(heading)![0].length)
    .replace(/[*_`~]/g, "")
    .trim()
    .replace(/^[.:\-–— ]+/, "")
    .trim();
  return rest.split(/\s+/).filter(Boolean).slice(0, ONE_LINE_MAX_WORDS).join(" ") || id;
}
const literal = (s: string): string => s.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");

export const main = (argv: readonly string[]): Promise<number> =>
  runCli(HELP, { level: { type: "string", default: "2" }, write: { type: "boolean" } }, argv, async ({ values, positionals }) => {
    if (positionals.length !== 2) throw new UsageError("SOURCE and INTO are required");
    if (!/^\d+$/.test(String(values.level))) throw new UsageError(`--level ${values.level}: a number`);
    const root = requireRoot(),
      docs = path.join(root, "docs"),
      level = Number(values.level);
    const [source, into] = positionals.map(spelled) as [string, string];
    const src = path.join(docs, source),
      out = path.join(docs, into);
    if (!fs.statSync(src, { throwIfNoEntry: false })?.isFile()) throw new Refusal(`docs/${source} does not exist`);
    const inPlace = into === path.posix.dirname(source);
    if (inPlace && path.posix.basename(source) !== "README.md") throw new Refusal(`into is docs/${source}'s own directory: allowed only when the source is that directory's README.md (it stays as the set README)`);
    if (!inPlace && fs.existsSync(out) && fs.readdirSync(out).length) throw new Refusal(`docs/${into} already exists and is not empty`);

    const { text, newline } = readDoc(src),
      front = FRONTMATTER.exec(text)?.[0] ?? "",
      lines = text.slice(front.length).split("\n");
    const starts = lines.flatMap((l, i) => {
      const g = SECTION_HEAD.exec(l)?.groups;
      return g?.hashes!.length === level ? [{ at: i, id: g.id! }] : [];
    });
    if (!starts.length) throw new Refusal(`no level-${level} headings carrying an id; nothing to split`);
    const ids = new Set<string>();
    for (const { id } of starts) {
      if (ids.has(id)) throw new Refusal(`id \`${id}\` appears twice; resolve the duplicate before splitting -- two files cannot share a name, and a reference to it is already ambiguous`);
      ids.add(id);
    }
    const taken = starts.map(({ id }) => `${into}/${id}.md`).filter((f) => fs.existsSync(path.join(docs, f)));
    if (taken.length) throw new Refusal(`target(s) already exist: ${taken.join(", ")}`);

    const written = frontmatter(text).kind,
      kind = docKind(source, text, typeof written === "string" ? written : null);
    const moves = new Moves(root, [[source, `${into}/README.md`]]); // a general reference to the source belongs to the set
    const oldDir = path.posix.dirname(`docs/${source}`),
      newDir = `docs/${into}`;
    let relinked = 0;
    const relink = (chunk: string): string => {
      const r = rewrite(chunk, oldDir, newDir, moves);
      relinked += r.count;
      return r.text;
    };
    const unkinded: string[] = [];
    const pieces = starts.map(({ at, id }, k) => {
      const rel = `${into}/${id}.md`,
        chunk = relink(
          `${lines
            .slice(at, starts[k + 1]?.at)
            .join("\n")
            .trimEnd()}\n`,
        );
      const stated = locationKind(rel, chunk) !== null;
      if (!stated && !kind) unkinded.push(rel);
      return { id, rel, text: `---\n${!stated && kind ? `kind: ${kind}\n` : ""}one_line: ${oneLine(lines[at]!, id)}\n---\n\n${chunk}` };
    });
    let preamble = relink(lines.slice(0, starts[0]!.at).join("\n").trimEnd());
    if (!preamble.includes(INDEX_BEGIN)) preamble = `${preamble.trim() && `${preamble}\n`}\n${INDEX_BEGIN}\n${INDEX_END}`;

    const edits: { file: string; text: string; newline: Newline }[] = [],
      manual: string[] = [];
    let total = 0;
    for (const file of citingFiles(root)) {
      const found = file === src ? null : readText(file);
      if (!found) continue;
      const rel = relPosix(file, root),
        dir = path.posix.dirname(rel) === "." ? "" : path.posix.dirname(rel);
      let content = found.text,
        count = 0;
      // Section references first: the general rule after them would send them to the README.
      for (const piece of pieces) {
        const to = rel.startsWith("docs/") ? relTo(`docs/${piece.rel}`, dir) : `docs/${piece.rel}`,
          id = literal(piece.id);
        const prose = new RegExp(`\`${literal(source)}\`([^\`\\n]{0,40}?)(?<![\\p{L}\\p{N}_])${id}(?![\\p{L}\\p{N}_])`, "gu");
        const link = new RegExp(`\\]\\(${literal(source)}(#${id}(?![A-Za-z0-9])[^)]*)\\)`, "gi");
        content = content.replace(prose, (_, between: string) => {
          count++;
          return `\`${to}\`${between.trimEnd()}`;
        }); // the id goes, and the space before it
        content = content.replace(link, (_, anchor: string) => {
          count++;
          return `](${to}${anchor})`;
        });
      }
      const general = rewrite(content, dir, dir, moves);
      count += general.count;
      if (!count) continue;
      if (rewritable(rel)) {
        edits.push({ file, text: general.text, newline: found.newline });
        total += count;
        say(`  ${rel}: ${count} reference(s)`);
      } else manual.push(`${rel}: ${count} match(es), not rewritten`);
    }
    // A section's anchor lands on its own file, anchor kept: the heading, and so the graph node docs_state joins on, is `into/<id>.md#<id>`.
    const ledger = (write: boolean): number => rewriteLedgerNodes(root, (file, anchor) => (file === `docs/${source}` && ids.has(anchor) ? `docs/${into}/${anchor}.md` : moves.after(file)), { write });
    const nodes = ledger(false);
    if (nodes) say(`  docs/${DOCS_TABLE.LEDGER}: ${nodes} node field(s)`);
    say(
      [
        `\n${pieces.length} section(s) out of docs/${source} into docs/${into}/:`,
        ...pieces.map((p) => `  ${p.rel}   ${String(p.text.split("\n").length - 1).padStart(4)} lines`),
        `  ${into}/README.md  ${String(preamble.split("\n").length).padStart(4)} lines (preamble + index${inPlace ? ", the source in place" : ""})`,
        `${relinked} link(s) inside moved sections follow the new depth; ${total} reference(s) to rewrite in ${edits.length} file(s)`,
      ].join("\n"),
    );
    if (unkinded.length) say([`\nno kind for ${unkinded.length} file(s): the source has none and the location states none -- write one (docs_frontmatter):`, ...unkinded.map((l) => `  ${l}`)].join("\n"));
    if (manual.length) say([`\n${manual.length} match(es) outside the rewritten set, left alone -- check by hand:`, ...manual.map((l) => `  ${l}`)].join("\n"));
    if (!values.write) {
      say(`\n${DRY_RUN}`);
      return 0;
    }
    for (const p of pieces) writeDoc(path.join(docs, p.rel), p.text, newline);
    writeDoc(path.join(out, "README.md"), `${front}${preamble}\n`, newline);
    for (const e of edits) writeDoc(e.file, e.text, e.newline);
    if (!inPlace) fs.unlinkSync(src);
    if (nodes) ledger(true);
    await refresh(root, [source, `${into}/README.md`], { write: true }); // listings come from the new files' frontmatter, so after they exist
    say(`\nwrote ${pieces.length + 1} file(s), rewrote ${total} reference(s)${inPlace ? "." : `, removed docs/${source}.`}`);
    return 0;
  });
