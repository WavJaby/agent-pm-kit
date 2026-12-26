import {
  linkDirs,
  linkTarget,
  present,
  reaches,
  removeLink
} from "./chunk-7GVNUOU6.mjs";
import {
  SKILLS_DIR,
  home
} from "./chunk-2PWBDHSI.mjs";

// plugins/agent-pm-kit/lib/skill-links.ts
import path from "node:path";
var CODEX_SKILLS = ["delegation-orchestrator", "design-principles", "project-docs"];
var linkOf = (skill) => path.join(home(), ...SKILLS_DIR.split("/"), skill);
var sourceOf = (root, skill) => path.join(root, "skills", skill);
var recordOf = (codex) => codex?.skills ?? {};
function row(root, skill, rec) {
  const p = linkOf(skill), target = linkTarget(p), was = Object.hasOwn(rec, skill) ? rec[skill] : void 0;
  const status = target === null ? present(p) ? "foreign" : "absent" : reaches(p, sourceOf(root, skill)) ? target === was ? "linked" : "adopt" : target === was ? "moved" : "foreign";
  return { skill, path: p, status, recorded: was !== void 0 };
}
var skillRows = (root, codex) => CODEX_SKILLS.map((s) => row(root, s, recordOf(codex)));
var due = (r) => r.status === "adopt" || r.status === "moved" || r.status === "absent" && r.recorded;
var skillsDue = (root, codex) => codex?.choice === "import" && skillRows(root, codex).some(due);
function linkSkills(root, codex, all) {
  const rows = skillRows(root, codex).filter((r) => due(r) || all && r.status === "absent"), paths = (status) => rows.filter((r) => r.status === status).map((r) => r.path);
  const undo = linkDirs(rows.filter((r) => r.status !== "adopt").map((r) => [r.path, sourceOf(root, r.skill)]));
  return { links: { made: paths("absent"), repointed: paths("moved"), adopted: paths("adopt") }, skills: { ...recordOf(codex), ...Object.fromEntries(rows.map((r) => [r.skill, linkTarget(r.path)])) }, undo };
}
function unlinkSkills(root, codex) {
  const rec = recordOf(codex), out = { removed: [], kept: [] };
  for (const r of Object.keys(rec).map((s) => row(root, s, rec))) {
    if (r.status === "foreign") out.kept.push(r.path);
    else if (r.status !== "absent") {
      removeLink(r.path);
      out.removed.push(r.path);
    }
  }
  return out;
}

export {
  skillRows,
  skillsDue,
  linkSkills,
  unlinkSkills
};
//# sourceMappingURL=chunk-QNY2752L.mjs.map
