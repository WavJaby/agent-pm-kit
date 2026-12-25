#!/usr/bin/env node
import "../../../chunks/chunk-JLRO7XXL.mjs";
import {
  citingFiles,
  readText
} from "../../../chunks/chunk-FSPGUCOT.mjs";
import "../../../chunks/chunk-UUADZ2GI.mjs";
import "../../../chunks/chunk-UMWYDBIQ.mjs";
import "../../../chunks/chunk-BMQWPE2A.mjs";
import "../../../chunks/chunk-CJN7CFZO.mjs";
import "../../../chunks/chunk-M7XYHOIT.mjs";
import {
  DRY_RUN,
  UsageError,
  runCli,
  say
} from "../../../chunks/chunk-5RCVHQXE.mjs";
import "../../../chunks/chunk-YYJ3UCJG.mjs";
import "../../../chunks/chunk-VLGYXELY.mjs";
import {
  Refusal,
  SECTION_HEAD,
  readDoc,
  relPosix,
  requireRoot,
  writeDoc
} from "../../../chunks/chunk-2RD2VYHF.mjs";
import "../../../chunks/chunk-ENPIDIIG.mjs";
import "../../../chunks/chunk-6RCMHGIC.mjs";
import "../../../chunks/chunk-5IZVCS4I.mjs";
import "../../../chunks/chunk-2PWBDHSI.mjs";
import "../../../chunks/chunk-FLGC65SR.mjs";

// plugins/agent-pm-kit/lib/project-docs/renumber.ts
import fs from "node:fs";
import path from "node:path";
var HELP = `usage: docs_renumber.mjs [--write] [--prefix] [--ref FILE:LINE ...] [--keep FILE:LINE ...] FILE:LINE:NEW ...

Renumber a section id and rewrite its references in one operation. Dry-run by default.

A section id is not a path: its namespace is the file, and the same token names another thing in half the files that hold it. So nothing is rewritten by pattern: every mention is listed by how strong its attribution is, and the write is refused while a mention in the owning file is unclassified.

Default: dry-run

  FILE:LINE:NEW     docs-relative file, the heading's line, the id it takes; the old id is read from the heading
  --prefix          keep the heading text and prepend \`NEW -- \`: \`### G1 landed\` as \`### G1b landed\` would say that a step G1b landed
  --ref FILE:LINE   a mention that follows the renamed heading; rewritten in the same write (repeatable)
  --keep FILE:LINE  a mention that stays with the id that keeps its name; \`FILE:*\` for all remaining (repeatable)
  --write           apply; default prints the plan and changes nothing
`;
var OWN = "own file";
var NAMED = "names the owning document";
var OTHER = "another namespace, untouched";
var mention = (id) => new RegExp(`(?<![A-Za-z0-9_])${id}(?![A-Za-z0-9-])`, "g");
var names = (text, owner, citing) => text.includes(owner) || path.posix.dirname(citing) === path.posix.dirname(`docs/${owner}`) && text.includes(path.posix.basename(owner));
function site(raw) {
  if (!/^.+:(?:\d+|\*)$/s.test(raw)) throw new Refusal(`'${raw}' is not FILE:LINE (or FILE:* for every remaining mention)`);
  return raw;
}
var main = (argv) => runCli(
  HELP,
  {
    prefix: { type: "boolean" },
    ref: { type: "string", multiple: true },
    keep: { type: "string", multiple: true },
    write: { type: "boolean" }
  },
  argv,
  ({ values, positionals }) => {
    if (!positionals.length) throw new UsageError("FILE:LINE:NEW is required");
    const root = requireRoot(), docs = path.join(root, "docs");
    const refs = new Set((values.ref ?? []).map(site)), keeps = new Set((values.keep ?? []).map(site));
    const edits = /* @__PURE__ */ new Map(), unresolved = [];
    const edit = (file) => {
      let e = edits.get(file);
      if (!e) {
        const { text, newline } = readDoc(file);
        edits.set(file, e = { lines: text.split("\n"), newline });
      }
      return e.lines;
    };
    for (const raw of positionals) {
      const [, rel, at, id] = /^([^:]+):(\d+):([^:]+)$/.exec(raw) ?? [];
      if (!rel || !id) throw new Refusal(`'${raw}' is not FILE:LINE:NEW`);
      const own = path.join(docs, rel), line = Number(at);
      if (!fs.statSync(own, { throwIfNoEntry: false })?.isFile()) throw new Refusal(`docs/${rel} does not exist`);
      const lines = edit(own), before = lines[line - 1];
      if (before === void 0) throw new Refusal(`docs/${rel} has no line ${line}`);
      const head = SECTION_HEAD.exec(before)?.groups;
      if (!head) throw new Refusal(`docs/${rel}:${line} is not a heading carrying a section id:
  ${before}`);
      const clash = lines.findIndex((l, i) => i !== line - 1 && SECTION_HEAD.exec(l)?.groups.id === id);
      if (clash >= 0) throw new Refusal(`docs/${rel} already uses \`${id}\` at line ${clash + 1}; pick an unused id`);
      const old = head.id, lead = head.lead;
      const now = lines[line - 1] = values.prefix ? `${lead}${id} -- ${before.slice(lead.length)}` : before.replace(old, () => id);
      say(`docs/${rel}:${line}  \`${old}\` -> \`${id}\`
  - ${before}
  + ${now}`);
      const census = /* @__PURE__ */ new Map([
        [OWN, []],
        [NAMED, []],
        [OTHER, []]
      ]);
      for (const file of citingFiles(root, ["docs", "scripts"])) {
        const text = readText(file)?.text;
        if (text === void 0) continue;
        const cite = relPosix(file, root), where = file === own ? OWN : names(text, rel, cite) ? NAMED : OTHER;
        text.split("\n").forEach((l, i) => {
          if (l.search(mention(old)) >= 0 && !(file === own && i === line - 1)) census.get(where).push({ file, cite, no: i + 1, text: l });
        });
      }
      for (const [where, sites] of census) {
        if (sites.length) say(`  ${sites.length} mention(s) of \`${old}\` -- ${where}`);
        for (const { file, cite, no, text } of sites) {
          const name = cite.replace(/^docs\//, "");
          let mark = " ";
          if (refs.has(`${name}:${no}`)) {
            const target = edit(file);
            target[no - 1] = target[no - 1].replace(mention(old), () => id);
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
        [`${unresolved.length} mention(s) in an owning file are unclassified. A bare id cannot be attributed by pattern -- read each and pass --ref (follows the renamed heading) or --keep (stays with the id that keeps its name). \`FILE:*\` keeps every remaining one.`, ...unresolved.map((s) => `  ${s}`)].join("\n")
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
  }
);

// plugins/agent-pm-kit/skills/project-docs/tools/docs_renumber.mjs
process.exitCode = await main(process.argv.slice(2));
//# sourceMappingURL=docs_renumber.mjs.map
