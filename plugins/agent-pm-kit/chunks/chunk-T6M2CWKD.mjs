import {
  Refusal,
  backupFiles,
  copyRules,
  cutLines,
  initStore,
  installedNames,
  isFile,
  kitSections,
  message,
  norm,
  pickKeep,
  present,
  readText,
  record,
  recordedModules,
  saveKeep,
  sections,
  sharedDelivered,
  sourceFile,
  updateRecord,
  versionAndSha,
  writeIfChanged,
  writeRecord,
  writeSet
} from "./chunk-7GVNUOU6.mjs";
import {
  isDict
} from "./chunk-I3RYAIOW.mjs";
import {
  stateRoot
} from "./chunk-2PWBDHSI.mjs";

// plugins/agent-pm-kit/lib/setup-platform.ts
import fs from "node:fs";
import path from "node:path";
import { isDeepStrictEqual as equal } from "node:util";
var platformRecord = (key) => record().platforms?.[key];
function withPlatform({ platforms, ...rec }, key, value) {
  const { [key]: _, ...rest } = platforms ?? {}, next = value && Object.keys(value).length ? { ...rest, [key]: value } : rest;
  return Object.keys(next).length ? { ...rec, platforms: next } : rec;
}
var updatePlatform = (key, change) => updateRecord((rec) => withPlatform(rec, key, change(rec.platforms?.[key] ?? {})));
function olderText(files) {
  return files.filter(isFile).flatMap((file) => {
    const lines = readText(file).split("\n");
    return kitSections(file, { every: true }).map(({ start, end, ...x }) => ({
      path: file,
      ...x,
      user_text: lines.slice(start, end).join("\n").trim(),
      ...x.match === "differs" ? {
        rule_text: sections(readText(sourceFile(x.rule))).find((s) => norm(s.title) === norm(x.section))?.body.join("\n").trim() ?? ""
      } : {}
    }));
  });
}
function refuseOlder(p) {
  const hits = p.userFiles().filter((f) => isFile(f) && kitSections(f).length);
  if (hits.length) throw new Refusal(`${hits.join(", ")} still holds pm-kit rule text (older pm-kit): the rules would load twice; show \`compare --platform ${p.name}\`, then on the user's yes run \`drop-old --platform ${p.name}\` (backup first), or answer skip`);
}
function dropSections(file, named) {
  const hits = kitSections(file, { every: true }).filter((x) => x.match === "same" || named.map(norm).includes(norm(x.section)));
  if (!hits.length) return [];
  writeSet([[file, cutLines(file, hits)]]);
  return hits.map((x) => x.section);
}
var dropOld = (p, named) => Object.fromEntries(
  p.userFiles().filter(isFile).map((f) => [f, dropSections(f, named)]).filter(([, titles]) => titles.length)
);
function applyPlatform(p, choice, keepNames, roots) {
  const mods = recordedModules(), keep = pickKeep(keepNames, mods), importing = choice === "import";
  const head = { ...versionAndSha(mods), choice, rules: importing ? installedNames(mods) : "declined" };
  const keepAnswer = () => {
    if (keepNames !== null) saveKeep(keep);
  };
  if (!importing) {
    keepAnswer();
    let links = {};
    updatePlatform(p.name, (now) => {
      const { rec = now, ...out } = p.unlink?.(now) ?? {};
      links = out;
      return { ...rec, ...head };
    });
    return { written: [], ...links, ...head };
  }
  refuseOlder(p);
  const { conflicts, report } = p.check(mods, keep);
  if (conflicts.length) return { conflicts };
  copyRules(mods, keep);
  keepAnswer();
  const store_created = initStore();
  const delivered = sharedDelivered(mods);
  let done = {};
  updatePlatform(p.name, (now) => {
    const { written, entry, report: more } = p.deliver(delivered, null);
    done = { written, ...more };
    return { ...now, ...head, ...entry };
  });
  return { ...done, store_created, ...report, ...head, ...p.grant?.(roots) };
}
function syncPlatform(p, delivered) {
  const rec = platformRecord(p.name);
  if (rec?.choice !== "import") return [];
  const { written, entry } = p.deliver(delivered, rec), next = { ...rec, ...entry };
  if (!equal(next, rec)) writeRecord(withPlatform(record(), p.name, next));
  return written;
}
function removePlatform(p) {
  const files = p.owned(), out = { removed: writeSet(files.filter((f) => f.status === "ours").map((f) => [f.path, null])), kept: files.filter((f) => f.status === "conflict") };
  updatePlatform(p.name, (now) => {
    const links = p.unlink?.(now);
    out.removed.push(...links?.removed ?? []);
    out.kept.push(...links?.kept ?? []);
    return null;
  });
  return { ...out, ...p.undo?.() };
}
var backupPlatform = (p) => backupFiles([...p.userFiles(), ...p.targets(), ...p.hookHomes().map(p.hookFile)]);
var HOOK_TIMEOUT = 130 + 10;
var hookHandler = (platform, event) => ({ type: "command", command: `node "${stateRoot().replaceAll("\\", "/")}/launch.mjs" hook ${event} --platform ${platform}`, timeout: HOOK_TIMEOUT });
function readHooks(file) {
  const text = readText(file), doc = text.trim() ? JSON.parse(text) : {};
  if (!isDict(doc)) throw new Error("hooks.json is not a JSON object");
  return doc;
}
function platformHooks(p, remove) {
  const all = p.hookHomes(), homes = [], conflicts = [];
  if (!all.length) return { present: false };
  const backup = backupFiles(all.map(p.hookFile));
  updatePlatform(`${p.name}-hooks`, (now) => {
    const rec = { ...now };
    for (const home of all) {
      const file = p.hookFile(home), key = path.resolve(home), conflict = (error) => {
        conflicts.push({ path: file, status: "conflict", error: error.slice(0, 200) });
      };
      let doc;
      try {
        doc = readHooks(file);
      } catch (e) {
        conflict(message(e));
        continue;
      }
      const edit = p.editHooks(doc, rec[key], remove);
      if ("conflict" in edit) {
        conflict(edit.conflict);
        continue;
      }
      if (edit.mine) rec[key] = edit.mine;
      else delete rec[key];
      if (edit.changed && Object.keys(doc).length) writeIfChanged(file, `${JSON.stringify(doc, null, 2)}
`);
      else if (edit.changed && present(file)) fs.unlinkSync(file);
      homes.push({ home, file, ...edit.row });
    }
    return remove ? Object.fromEntries(Object.entries(rec).filter(([home]) => present(p.hookFile(home)))) : rec;
  });
  return { backup, homes, conflicts, ...p.hooksNext && !remove ? { next: p.hooksNext } : {} };
}

export {
  platformRecord,
  updatePlatform,
  olderText,
  dropOld,
  applyPlatform,
  syncPlatform,
  removePlatform,
  backupPlatform,
  hookHandler,
  platformHooks
};
//# sourceMappingURL=chunk-T6M2CWKD.mjs.map
