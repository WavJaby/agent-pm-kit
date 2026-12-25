// SPDX-License-Identifier: MIT
// Gives a section a new id and rewrites the mentions the operator attributes to it (entry: skills/project-docs/tools/docs_renumber.mjs).
import fs from "node:fs";
import path from "node:path";
import { DRY_RUN, runCli, say, UsageError } from "./cli.ts";
import { citingFiles, readText } from "./move.ts";
import { readDoc, Refusal, relPosix, requireRoot, SECTION_HEAD, writeDoc, type Newline } from "./project.ts";

const HELP = `usage: docs_renumber.mjs [--write] [--prefix] [--ref FILE:LINE ...] [--keep FILE:LINE ...] FILE:LINE:NEW ...

Renumber a section id and rewrite its references in one operation. Dry-run by default.

A section id is not a path: its namespace is the file, and the same token names another thing in half the files that hold it. So nothing is rewritten by pattern: every mention is listed by how strong its attribution is, and the write is refused while a mention in the owning file is unclassified.

Default: dry-run

  FILE:LINE:NEW     docs-relative file, the heading's line, the id it takes; the old id is read from the heading
  --prefix          keep the heading text and prepend \`NEW -- \`: \`### G1 landed\` as \`### G1b landed\` would say that a step G1b landed
  --ref FILE:LINE   a mention that follows the renamed heading; rewritten in the same write (repeatable)
  --keep FILE:LINE  a mention that stays with the id that keeps its name; \`FILE:*\` for all remaining (repeatable)
  --write           apply; default prints the plan and changes nothing
`;

const OWN = "own file",
  NAMED = "names the owning document",
  OTHER = "another namespace, untouched";

/** `O4` in `O1-O4` is a mention, `A2e` in `A2e-2` another id: a hyphen before the token joins nothing, one after it belongs to a compound id. */
const mention = (id: string): RegExp => new RegExp(`(?<![A-Za-z0-9_])${id}(?![A-Za-z0-9-])`, "g");

/** Does the text of docs file or repo file citing name the owner? Only then can a bare id mean it. A bare basename counts only from the owner's directory: `PLAN.md` names many files. */
const names = (text: string, owner: string, citing: string): boolean => text.includes(owner) || (path.posix.dirname(citing) === path.posix.dirname(`docs/${owner}`) && text.includes(path.posix.basename(owner)));

function site(raw: string): string {
  if (!/^.+:(?:\d+|\*)$/s.test(raw)) throw new Refusal(`'${raw}' is not FILE:LINE (or FILE:* for every remaining mention)`);
  return raw;
}

export const main = (argv: readonly string[]): Promise<number> =>
  runCli(
    HELP,
    {
      prefix: { type: "boolean" },
      ref: { type: "string", multiple: true },
      keep: { type: "string", multiple: true },
      write: { type: "boolean" },
    },
    argv,
    ({ values, positionals }) => {
      if (!positionals.length) throw new UsageError("FILE:LINE:NEW is required");
      const root = requireRoot(),
        docs = path.join(root, "docs");
      const refs = new Set(((values.ref ?? []) as string[]).map(site)),
        keeps = new Set(((values.keep ?? []) as string[]).map(site));
      const edits = new Map<string, { lines: string[]; newline: Newline }>(),
        unresolved: string[] = [];
      const edit = (file: string): string[] => {
        let e = edits.get(file);
        if (!e) {
          const { text, newline } = readDoc(file);
          edits.set(file, (e = { lines: text.split("\n"), newline }));
        }
        return e.lines;
      };
      for (const raw of positionals) {
        const [, rel, at, id] = /^([^:]+):(\d+):([^:]+)$/.exec(raw) ?? [];
        if (!rel || !id) throw new Refusal(`'${raw}' is not FILE:LINE:NEW`);
        const own = path.join(docs, rel),
          line = Number(at);
        if (!fs.statSync(own, { throwIfNoEntry: false })?.isFile()) throw new Refusal(`docs/${rel} does not exist`);
        const lines = edit(own),
          before = lines[line - 1];
        if (before === undefined) throw new Refusal(`docs/${rel} has no line ${line}`);
        const head = SECTION_HEAD.exec(before)?.groups;
        if (!head) throw new Refusal(`docs/${rel}:${line} is not a heading carrying a section id:\n  ${before}`);
        const clash = lines.findIndex((l, i) => i !== line - 1 && SECTION_HEAD.exec(l)?.groups!.id === id); // a second duplicate, no renumbering
        if (clash >= 0) throw new Refusal(`docs/${rel} already uses \`${id}\` at line ${clash + 1}; pick an unused id`);
        const old = head.id!,
          lead = head.lead!;
        const now = (lines[line - 1] = values.prefix ? `${lead}${id} -- ${before.slice(lead.length)}` : before.replace(old, () => id));
        say(`docs/${rel}:${line}  \`${old}\` -> \`${id}\`\n  - ${before}\n  + ${now}`);

        const census = new Map<string, { file: string; cite: string; no: number; text: string }[]>([
          [OWN, []],
          [NAMED, []],
          [OTHER, []],
        ]);
        for (const file of citingFiles(root, ["docs", "scripts"])) {
          const text = readText(file)?.text;
          if (text === undefined) continue;
          const cite = relPosix(file, root),
            where = file === own ? OWN : names(text, rel, cite) ? NAMED : OTHER;
          text.split("\n").forEach((l, i) => {
            if (l.search(mention(old)) >= 0 && !(file === own && i === line - 1)) census.get(where)!.push({ file, cite, no: i + 1, text: l });
          });
        }
        for (const [where, sites] of census) {
          if (sites.length) say(`  ${sites.length} mention(s) of \`${old}\` -- ${where}`);
          for (const { file, cite, no, text } of sites) {
            const name = cite.replace(/^docs\//, "");
            let mark = " ";
            if (refs.has(`${name}:${no}`)) {
              const target = edit(file);
              target[no - 1] = target[no - 1]!.replace(mention(old), () => id);
              mark = "R";
            } else if (keeps.has(`${name}:${no}`) || keeps.has(`${name}:*`)) mark = "K";
            else if (where === OWN) unresolved.push(`${cite}:${no}`);
            say(`    [${mark}] ${cite}:${no}  ${text.trim().slice(0, 110)}`);
          }
        }
        say("");
      }
      if (unresolved.length) {
        say(
          [`${unresolved.length} mention(s) in an owning file are unclassified. A bare id cannot be attributed by pattern -- read each and pass --ref (follows the renamed heading) or --keep (stays with the id that keeps its name). \`FILE:*\` keeps every remaining one.`, ...unresolved.map((s) => `  ${s}`)].join("\n"),
        );
        return 1;
      }
      if (!values.write) {
        say(DRY_RUN);
        return 0;
      }
      for (const [file, { lines, newline }] of edits) writeDoc(file, lines.join("\n"), newline);
      say(`Wrote ${edits.size} file(s). Run the drift gate to confirm the duplicate is gone and nothing new dangles.`);
      return 0;
    },
  );
