// SPDX-License-Identifier: MIT
// The kit skills a Codex session uses, as links ~/.agents/skills/<name> -> <plugin root>/skills/<name>. Codex reads that dir under the user's home whatever CODEX_HOME says, and follows links there.
// Record: setup.json platforms.codex.skills {name: where the link points, linkTarget form}. That text is what tells our link into an earlier plugin root (gone or not) from one the person pointed elsewhere.
// Apart from codex-setup.ts: every session start asks skillsDue.
import path from "node:path";
import { SKILLS_DIR, home } from "./paths.ts";
import { linkDirs, linkTarget, present, reaches, removeLink, type Json } from "./setup-files.ts";

/** Left out, as their text does not work there: setup and doctor (Codex ignores disable-model-invocation, so it could start them unasked; both steer Claude Code's own config), quota-report (one command, its failure is the reply: Codex's sandbox refuses the write to <state>). */
export const CODEX_SKILLS: readonly string[] = ["delegation-orchestrator", "design-principles", "project-docs"];

/** linked = ours; adopt = reaches the skill, not recorded so; moved = still where setup recorded it, the plugin root is not; foreign = anything else under the name, never touched. */
type SkillStatus = "linked" | "adopt" | "moved" | "absent" | "foreign";
export type SkillRow = { skill: string; path: string; status: SkillStatus; recorded: boolean };
type Recorded = Readonly<Record<string, string>>;

const linkOf = (skill: string): string => path.join(home(), ...SKILLS_DIR.split("/"), skill);
const sourceOf = (root: string, skill: string): string => path.join(root, "skills", skill);
const recordOf = (codex: Json | null | undefined): Recorded => codex?.skills ?? {};

function row(root: string, skill: string, rec: Recorded): SkillRow {
  const p = linkOf(skill),
    target = linkTarget(p),
    was = Object.hasOwn(rec, skill) ? rec[skill] : undefined;
  const status = target === null ? (present(p) ? "foreign" : "absent") : reaches(p, sourceOf(root, skill)) ? (target === was ? "linked" : "adopt") : target === was ? "moved" : "foreign";
  return { skill, path: p, status, recorded: was !== undefined };
}
/** codex = setup.json platforms.codex, here and below. */
export const skillRows = (root: string, codex: Json | null | undefined): SkillRow[] => CODEX_SKILLS.map((s) => row(root, s, recordOf(codex)));

/** What a sync changes: a recorded link that moved or is gone, and one to adopt. A name setup never recorded is made by apply only. */
const due = (r: SkillRow): boolean => r.status === "adopt" || r.status === "moved" || (r.status === "absent" && r.recorded);
export const skillsDue = (root: string, codex: Json | undefined): boolean => codex?.choice === "import" && skillRows(root, codex).some(due);

export type SkillLinks = { made: string[]; repointed: string[]; adopted: string[] };
/** Brings the links to root; all = also the names never recorded. undo puts them back as they were. */
export function linkSkills(root: string, codex: Json | null | undefined, all: boolean): { links: SkillLinks; skills: Recorded; undo: () => void } {
  const rows = skillRows(root, codex).filter((r) => due(r) || (all && r.status === "absent")),
    paths = (status: SkillStatus): string[] => rows.filter((r) => r.status === status).map((r) => r.path);
  const undo = linkDirs(rows.filter((r) => r.status !== "adopt").map((r) => [r.path, sourceOf(root, r.skill)] as const));
  return { links: { made: paths("absent"), repointed: paths("moved"), adopted: paths("adopt") }, skills: { ...recordOf(codex), ...Object.fromEntries(rows.map((r) => [r.skill, linkTarget(r.path)!])) }, undo };
}

/** Takes the recorded links out, never what they point to; what is no longer ours stays and is listed. */
export function unlinkSkills(root: string, codex: Json | null | undefined): { removed: string[]; kept: string[] } {
  const rec = recordOf(codex),
    out = { removed: [] as string[], kept: [] as string[] };
  for (const r of Object.keys(rec).map((s) => row(root, s, rec))) {
    if (r.status === "foreign") out.kept.push(r.path);
    else if (r.status !== "absent") {
      removeLink(r.path);
      out.removed.push(r.path);
    }
  }
  return out;
}
