// SPDX-License-Identifier: MIT
// `docs_state init`: starts project state in a project, or switches it between full and dispatch-only. Every refusal comes before the first write; a step that fails later restores what this run changed.
import fs from "node:fs";
import path from "node:path";
import { DOCS_TABLE, docsPaths, LAYOUT_LINE, layoutOn, stateOn } from "../paths.ts";
import { corpusIgnored, excludeFile, hooksOf, ignoreCorpus, install, planned } from "./git-hooks.ts";
import { git, initPrivateRepo, isArchived, misplacedPrivate, Refusal, relPosix, walkTree, withLedgerLock } from "./project.ts";
import { appendRows, refusal, refuseOldLayout } from "./record.ts";
import { OPT_IN, TOOL } from "./state.ts";

const PRIVATE_DIR = `docs/${DOCS_TABLE.PRIVATE}`;
const ROOTS = `docs/${DOCS_TABLE.EXTERNAL_ROOTS}`;
const OFF = "layout: off";
const LISTED = 5; // live docs a refusal names

const isFile = (p: string): boolean => fs.statSync(p, { throwIfNoEntry: false })?.isFile() ?? false;
/** Recursive rmSync that clears read-only bits on Windows when rmSync hits EPERM (Bun leaves git's read-only objects intact). */
function rmForce(target: string): void {
  try {
    fs.rmSync(target, { recursive: true, force: true });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EPERM") throw e;
    const chmodAll = (p: string): void => {
      const st = fs.lstatSync(p, { throwIfNoEntry: false });
      if (!st) return;
      if (st.isDirectory()) for (const n of fs.readdirSync(p)) chmodAll(path.join(p, n));
      if (!st.isSymbolicLink()) fs.chmodSync(p, 0o777);
    };
    chmodAll(target);
    fs.rmSync(target, { recursive: true, force: true });
  }
}
/** text, ended by a newline unless empty, then line. */
const withLine = (text: string, line: string): string => `${text}${text && !text.endsWith("\n") ? "\n" : ""}${line}\n`;

/** Documents of docs/.agent outside its archive: what dispatch-only would leave without a reader. */
const liveCorpus = (root: string): string[] => {
  const { docs, privateDir } = docsPaths(root);
  return walkTree(privateDir, [".md"])
    .files.filter((f) => !isArchived(relPosix(f, docs)))
    .map((f) => relPosix(f, privateDir))
    .filter((rel) => !rel.split("/").some((part) => part.startsWith(".")));
};

/** gate: install the pre-commit gate too. off: dispatch-only (requests, item state, Stop gate; no corpus). -> a line per step; a second run changes nothing it finds done. */
export async function init(root: string, { gate, off }: { gate: boolean; off: boolean }): Promise<string[]> {
  const { docs, privateDir, optIn, ledger } = docsPaths(root),
    roots = path.join(root, ROOTS),
    adopted = stateOn(root),
    full = layoutOn(root);
  if (off && gate) throw refusal("--layout off refuses --gate: the gate guards the docs corpus and hidden notes, which dispatch-only does not run");
  if (adopted || !off) refuseOldLayout(root);
  const [misplaced] = off ? [] : misplacedPrivate(root);
  if (misplaced !== undefined) throw refusal(`docs/${misplaced}: a private-only name in public docs/: move it under ${PRIVATE_DIR}/, or declare it the project's own documentation in ${ROOTS}`);
  if (fs.existsSync(privateDir) && !fs.statSync(privateDir).isDirectory()) throw refusal(`${PRIVATE_DIR} exists and is not a directory`);
  const live = off && full ? liveCorpus(root) : [];
  if (live.length) throw refusal(`--layout off: ${PRIVATE_DIR} holds a live corpus (${live.slice(0, LISTED).join(", ")}${live.length > LISTED ? " ..." : ""}) the switch would orphan; archive it (docs_move.mjs --archive) or keep full mode`);
  const repo = (await git(root, ["rev-parse", "--is-inside-work-tree"]))?.trim() === "true";
  if (gate) {
    if (!repo) throw refusal(`--gate: ${root} is not a git work tree, no pre-commit to install into; run without --gate`);
    try {
      planned(await hooksOf(root));
    } catch (e) {
      throw e instanceof Refusal ? refusal(`--gate refused: ${e.message}; run without --gate, or fix the hook first`) : e;
    }
  }

  const created = [docs, privateDir, path.join(privateDir, ".git")].filter((p) => !fs.existsSync(p));
  const touched = [path.join(privateDir, ".gitignore"), optIn, roots, ledger, ...(repo ? [await excludeFile(root)] : [])],
    had = new Map(touched.filter(isFile).map((f) => [f, fs.readFileSync(f)]));
  const out: string[] = [];
  try {
    fs.mkdirSync(privateDir, { recursive: true });
    if (!adopted) {
      const ts = new Date().toISOString();
      fs.writeFileSync(optIn, off ? `${OFF}\n` : "");
      withLedgerLock(root, () => appendRows(ledger, [{ t: "optin", ts, session: null }]));
      out.push(`${OPT_IN}: created (${off ? "dispatch-only" : "opted in"})`, `docs/${DOCS_TABLE.LEDGER}: \`optin\` row ${ts} (the opt-in instant)`);
    } else if (off && full) {
      fs.writeFileSync(optIn, withLine(fs.readFileSync(optIn, "utf8"), OFF));
      out.push(`${OPT_IN}: \`${OFF}\` added (full -> dispatch-only)`);
    } else if (!off && !full) {
      const isOff = (line: string): boolean => LAYOUT_LINE.exec(line.replace(/#.*/, "").trim())?.[1]!.toLowerCase() === "off";
      fs.writeFileSync(
        optIn,
        fs
          .readFileSync(optIn, "utf8")
          .split(/(?<=\n)/)
          .filter((l) => !isOff(l))
          .join(""),
      );
      out.push(`${OPT_IN}: \`${OFF}\` removed (dispatch-only -> full)`);
      const own = isFile(roots) ? fs.readFileSync(roots, "utf8") : "";
      if (!own.split("\n").some((l) => l.trim() === "docs")) {
        fs.writeFileSync(roots, withLine(own, "docs"));
        out.push(`${ROOTS}: \`docs\` added: your docs stay own docs (read-only to every tool); drop the line to let layout migrations act on them`);
      }
    } else out.push(`${OPT_IN}: present, kept`);
    if (repo) {
      out.push((await ignoreCorpus(root)) ?? `${PRIVATE_DIR}/ already git-ignored`);
      if (!(await corpusIgnored(root))) throw new Refusal(`verify failed: git does not ignore ${PRIVATE_DIR}/ after the info/exclude step`);
    } else out.push(`${root} is not a git work tree: no ignore step`);
    out.push(await initPrivateRepo(root, `docs: start the private store (${TOOL} init)`));
    if (gate) out.push(...install(await hooksOf(root)));
    else if (!off) out.push("pre-commit gate: not installed (`git_hooks.mjs --init` installs it)");
    return out;
  } catch (e) {
    for (const p of created.reverse()) rmForce(p); // only what was absent before this run
    for (const [f, bytes] of had) if (fs.existsSync(path.dirname(f))) fs.writeFileSync(f, bytes);
    for (const f of touched) if (!had.has(f)) fs.rmSync(f, { force: true });
    throw refusal(`${(e as Error).message}; restored, nothing changed`);
  }
}
