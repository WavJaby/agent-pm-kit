// SPDX-License-Identifier: MIT
// Setup steps Codex and Antigravity share: apply, sync, remove, compare, drop-old and hooks over what lib/platform/{codex,antigravity}-setup.ts say of their files. Claude's side is in setup-rules.ts.
import fs from "node:fs";
import path from "node:path";
import { isDeepStrictEqual as equal } from "node:util";
import { isDict } from "./config.ts";
import { stateRoot } from "./paths.ts";
import type { PlatformName } from "./platform/types.ts";
import { Refusal, backupFiles, isFile, message, norm, present, readBytes, readText, record, sections, updateRecord, writeIfChanged, writeRecord, writeSet, type Json } from "./setup-files.ts";
import { copyRules, initStore, installedNames, kitSections, pickKeep, recordedModules, saveKeep, sharedDelivered, sourceFile, versionAndSha } from "./setup-rules.ts";

/** A file at a path setup writes: ours = setup wrote it; conflict = the person's, never replaced. */
export type Status = "absent" | "ours" | "conflict";
export type Owned = { path: string; status: Status };
export type HookEdit = { conflict: string } | { row: Json; mine: Json | undefined; changed: boolean };

export interface PlatformSetup {
  readonly name: Exclude<PlatformName, "claude">;
  present(): boolean;
  /** Instruction files of the person's that the platform loads, present or not. */
  userFiles(): string[];
  /** Every other file setup may write there. */
  targets(): string[];
  compare(): Json;
  /** Before an import, nothing written yet: a Refusal, or the conflicts; report joins apply's output. */
  check(mods: readonly string[], keep: readonly string[]): { conflicts: Json[]; report?: Json };
  /** Writes the rule files from the installed copies. rec = the platform's record when sync asks: then only what setup already keeps there. entry joins the record, report apply's output. Caller holds the record's lock. */
  deliver(delivered: readonly string[], rec: Json | null): { written: string[]; entry: Json; report?: Json };
  /** Takes out the links rec (the platform's record) holds: skip and remove. -> rec without them. */
  unlink?(rec: Json): { rec: Json; removed: string[]; kept: Owned[] };
  owned(): Owned[];
  hookHomes(): string[];
  hookFile(home: string): string;
  /** Changes doc, the content of one hook file; was = what setup recorded for that home. */
  editHooks(doc: Json, was: Json | undefined, remove: boolean): HookEdit;
  /** What the person must still do once hooks are in. */
  readonly hooksNext?: string;
  /** The platform's counterpart of the settings snippets. */
  settings?(): Json;
  /** Names --writable-root takes, and the person's answers applied; its result joins apply's output. */
  readonly rootNames?: readonly string[];
  grant?(want: Readonly<Record<string, boolean>>): Json;
  /** Takes back what else setup did there; its result joins remove's output. */
  undo?(): Json;
}

// ---- setup.json "platforms"

export const platformRecord = (key: string): Json | undefined => record().platforms?.[key];
/** rec with platforms.<key> = value; an empty value drops the key, no key left drops "platforms". */
function withPlatform({ platforms, ...rec }: Json, key: string, value: Json | null): Json {
  const { [key]: _, ...rest } = platforms ?? {},
    next = value && Object.keys(value).length ? { ...rest, [key]: value } : rest;
  return Object.keys(next).length ? { ...rec, platforms: next } : rec;
}
export const updatePlatform = (key: string, change: (now: Json) => Json | null): void => updateRecord((rec) => withPlatform(rec, key, change(rec.platforms?.[key] ?? {})));

// ---- kit text in the person's files

/** Sections under a kit rule's heading with both texts, for the preview. */
export function olderText(files: readonly string[]): Json[] {
  return files.filter(isFile).flatMap((file) => {
    const lines = readText(file).split("\n");
    return kitSections(file, { every: true }).map(({ start, end, ...x }) => ({
      path: file,
      ...x,
      user_text: lines.slice(start, end).join("\n").trim(),
      ...(x.match === "differs"
        ? {
            rule_text:
              sections(readText(sourceFile(x.rule)))
                .find((s) => norm(s.title) === norm(x.section))
                ?.body.join("\n")
                .trim() ?? "",
          }
        : {}),
    }));
  });
}
function refuseOlder(p: PlatformSetup): void {
  const hits = p.userFiles().filter((f) => isFile(f) && kitSections(f).length);
  if (hits.length) throw new Refusal(`${hits.join(", ")} still holds pm-kit rule text (older pm-kit): the rules would load twice; show \`compare --platform ${p.name}\`, then on the user's yes run \`drop-old --platform ${p.name}\` (backup first), or answer skip`);
}
/** Cuts the sections that are kit text, and those named (the person's yes to a "differs"); every other byte stays. -> their titles. */
function dropSections(file: string, named: readonly string[]): string[] {
  const hits = kitSections(file, { every: true }).filter((x) => x.match === "same" || named.map(norm).includes(norm(x.section)));
  if (!hits.length) return [];
  const raw = readBytes(file)!.toString("utf8"),
    lines = readText(file).split("\n"),
    keep = lines.filter((_, i) => !hits.some((x) => i >= x.start && i < x.end));
  if (lines.at(-1) === "" && keep.length && keep.at(-1) !== "") keep.push(""); // the cut took the final newline with the last section
  writeSet([[file, (raw.startsWith("\uFEFF") ? "\uFEFF" : "") + keep.join(raw.includes("\r\n") ? "\r\n" : "\n")]]);
  return hits.map((x) => x.section);
}
export const dropOld = (p: PlatformSetup, named: readonly string[]): Record<string, string[]> =>
  Object.fromEntries(
    p
      .userFiles()
      .filter(isFile)
      .map((f): [string, string[]] => [f, dropSections(f, named)])
      .filter(([, titles]) => titles.length),
  );

// ---- the rule files

/** Installs the recorded set and writes the platform's files from it (import), or records "declined", takes setup's links out and leaves every file (skip). keepNames null = as recorded. */
export function applyPlatform(p: PlatformSetup, choice: "import" | "skip", keepNames: readonly string[] | null, roots: Readonly<Record<string, boolean>>): Json {
  const mods = recordedModules(),
    keep = pickKeep(keepNames, mods),
    importing = choice === "import";
  const head = { ...versionAndSha(mods), choice, rules: importing ? installedNames(mods) : "declined" };
  const keepAnswer = (): void => {
    if (keepNames !== null) saveKeep(keep);
  };
  if (!importing) {
    keepAnswer();
    let links: Json = {};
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
  const store_created = initStore(); // before the files: they carry or import its index
  const delivered = sharedDelivered(mods);
  let done: Json = {};
  updatePlatform(p.name, (now) => {
    const { written, entry, report: more } = p.deliver(delivered, null);
    done = { written, ...more };
    return { ...now, ...head, ...entry };
  });
  return { ...done, store_created, ...report, ...head, ...p.grant?.(roots) };
}

/** Brings an imported platform's files up to date; a conflict is left for apply to name. Caller holds the record's lock. -> files written. */
export function syncPlatform(p: PlatformSetup, delivered: readonly string[]): string[] {
  const rec = platformRecord(p.name);
  if (rec?.choice !== "import") return [];
  const { written, entry } = p.deliver(delivered, rec),
    next = { ...rec, ...entry };
  if (!equal(next, rec)) writeRecord(withPlatform(record(), p.name, next));
  return written;
}

/** Deletes setup's own files and links; the person's under one of their names is listed as kept. */
export function removePlatform(p: PlatformSetup): Json {
  const files = p.owned(),
    out = { removed: writeSet(files.filter((f) => f.status === "ours").map((f) => [f.path, null] as const)), kept: files.filter((f) => f.status === "conflict") };
  updatePlatform(p.name, (now) => {
    const links = p.unlink?.(now);
    out.removed.push(...(links?.removed ?? []));
    out.kept.push(...(links?.kept ?? []));
    return null;
  });
  return { ...out, ...p.undo?.() };
}

export const backupPlatform = (p: PlatformSetup): string => backupFiles([...p.userFiles(), ...p.targets(), ...p.hookHomes().map(p.hookFile)]);

// ---- dispatcher hooks: hooks/run.mjs through <state>/launch.mjs, one handler per event

// Seconds: the largest handler limit in lib/hook-handlers.ts HOOKS + its smallest as margin for node and the dispatcher to start. Codex trusts a hook by its definition: a change asks the person again for every event.
const HOOK_TIMEOUT = 130 + 10;
export const hookHandler = (platform: PlatformName, event: string): Json => ({ type: "command", command: `node "${stateRoot().replaceAll("\\", "/")}/launch.mjs" hook ${event} --platform ${platform}`, timeout: HOOK_TIMEOUT });

/** A hook file's object, {} when absent or empty; no JSON object -> throws. */
function readHooks(file: string): Json {
  const text = readText(file),
    doc: unknown = text.trim() ? JSON.parse(text) : {};
  if (!isDict(doc)) throw new Error("hooks.json is not a JSON object");
  return doc;
}
/** Adds setup's hooks to every home's hook file, or takes the recorded ones out; the person's stay. A file it cannot read as hooks is a conflict, untouched. Backup first. */
export function platformHooks(p: PlatformSetup, remove: boolean): Json {
  const all = p.hookHomes(),
    homes: Json[] = [],
    conflicts: Json[] = [];
  if (!all.length) return { present: false };
  const backup = backupFiles(all.map(p.hookFile));
  updatePlatform(`${p.name}-hooks`, (now) => {
    const rec = { ...now };
    for (const home of all) {
      const file = p.hookFile(home),
        key = path.resolve(home),
        conflict = (error: string): void => {
          conflicts.push({ path: file, status: "conflict", error: error.slice(0, 200) });
        };
      let doc: Json;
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
      if (edit.changed && Object.keys(doc).length) writeIfChanged(file, `${JSON.stringify(doc, null, 2)}\n`);
      else if (edit.changed && present(file)) fs.unlinkSync(file); // held our hooks only
      homes.push({ home, file, ...edit.row });
    }
    return remove ? Object.fromEntries(Object.entries(rec).filter(([home]) => present(p.hookFile(home)))) : rec; // a home that is gone leaves the record
  });
  return { backup, homes, conflicts, ...(p.hooksNext && !remove ? { next: p.hooksNext } : {}) };
}
