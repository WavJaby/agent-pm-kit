// SPDX-License-Identifier: MIT
// One setup for several Claude config dirs: files as hard links, directories as junctions (symlinks off Windows) to a primary dir. Plans and records; config-links.ts makes the links and keeps them.
// Never replaces what differs, and never links login state (.credentials.json, .claude.json).
import fs from "node:fs";
import path from "node:path";
import { relink, sameFile } from "./config-links.ts";
import { stateRoot } from "./paths.ts";
import { Refusal, backupDir, canon, copy, each, isDir, isFile, isLink, message, present, putBack, readBytes, removeLink, saveManifest, writeSet, type Json } from "./setup-files.ts";

const FILES = ["CLAUDE.md", "settings.json"],
  DIRS = ["plugins", "skills", "agents", "commands"];
export const DEFAULT_SHARE: readonly string[] = [...FILES, ...DIRS];
/** projects: session history and --resume across accounts, only when named. */
export const SHAREABLE: readonly string[] = [...DEFAULT_SHARE, "projects"];
const STATE_FILES = ["config-links.json", "config-links.state"];

const fake = new Set<string>();
/** Tests only (--fake-volume): p counts as a dir on another volume. */
export const fakeVolume = (p: string): void => {
  fake.add(canon(p));
};
const volume = (p: string): unknown => (fake.has(canon(p)) ? canon(p) : fs.statSync(p, { bigint: true }).dev);
const same = (a: string, b: string): boolean => fs.existsSync(a) && fs.existsSync(b) && sameFile(a, b);

type Row = { item: string; kind: "file" | "dir"; primary: string; mirror: string; status: string; detail: string; primary_text?: string; mirror_text?: string };
export type Mirror = { dir: string; excluded: string | null; items: Row[] };

function linkRow(primary: string, mirror: string, item: string): Row {
  const kind = FILES.includes(item) ? ("file" as const) : ("dir" as const),
    src = path.join(primary, item),
    dst = path.join(mirror, item);
  const row = (status: string, detail: string): Row => ({ item, kind, primary: src, mirror: dst, status, detail });
  if (!(kind === "file" ? isFile : isDir)(src)) return present(dst) ? row("primary-lacks", "mirror has it, primary does not: move it into the primary, or pick this dir as primary") : row("absent", "neither has it: not shared");
  if (!present(dst)) return row("new", "link will be created");
  if (same(src, dst)) return row("linked", "already shared");
  if (isLink(dst)) return row("foreign-link", "points elsewhere: not touched; this dir is excluded");
  if (isDir(dst) !== (kind === "dir")) return row("type-mismatch", "file/dir kind differs: not touched; this dir is excluded");
  if (kind === "dir") return fs.readdirSync(dst).length ? row("real-dir", "has contents: not touched; move them into the primary, then rerun") : row("empty-dir", "empty: removed, then linked");
  const a = readBytes(src)!,
    b = readBytes(dst)!;
  if (a.equals(b)) return row("identical", "same bytes: backed up, then linked");
  return { ...row("differs", "different bytes: not touched; keep one, copy it over the other, then rerun"), primary_text: a.toString("utf8"), mirror_text: b.toString("utf8") };
}
/** One entry per config dir but the primary. The manifest's lists hold for every mirror, so a dir that cannot take one item is excluded whole. */
export function linkPlan(primary: string, dirs: readonly string[], share: readonly string[]): Mirror[] {
  return dirs
    .filter((d) => canon(d) !== canon(primary))
    .map((dir) => {
      const items = share.map((n) => linkRow(primary, dir, n)),
        blocked = items.filter((r) => r.status === "foreign-link" || r.status === "type-mismatch").map((r) => `${r.item}: ${r.status}`);
      const excluded = volume(primary) !== volume(dir) ? "other volume: hard links need one volume; excluded" : blocked.length ? `blocked (${blocked.join(", ")}); excluded until fixed` : null;
      return { dir, excluded, items };
    });
}
export function findDir(dirs: readonly string[], arg: string): string {
  const hit = dirs.find((d) => canon(d) === canon(arg));
  if (hit === undefined) throw new Refusal(`${arg} is not a config dir of this account set: ${dirs.join(", ")}`);
  return hit;
}

/** Backs up what the links replace, records the group in <state>/config-links.json, then links; a failure puts everything back. What the link step will not touch is reported. A second run changes nothing. */
export function applyLinks(primary: string, dirs: readonly string[], share: readonly string[]): Json {
  const plan = linkPlan(primary, dirs, share),
    file = path.join(stateRoot(), STATE_FILES[0]!);
  const text = `${JSON.stringify(
    {
      primary,
      mirrors: plan.filter((m) => !m.excluded).map((m) => m.dir),
      hardlinks: share.filter((n) => FILES.includes(n) && isFile(path.join(primary, n))),
      junctions: share.filter((n) => !FILES.includes(n) && isDir(path.join(primary, n))),
    },
    null,
    1,
  )}\n`;
  const due = plan.flatMap((m, k) => (m.excluded ? [] : m.items.filter((r) => ["new", "identical", "empty-dir"].includes(r.status)).map((r) => ({ k, mirror: m.dir, r }))));
  const manifest_changed = readBytes(file)?.toString("utf8") !== text,
    backup = due.length || manifest_changed ? backupLinks(primary, due) : null;
  try {
    for (const { r } of due) if (r.status === "empty-dir") fs.rmdirSync(r.mirror); // a junction is made only where nothing is
    writeSet([[file, text]]);
    const done = relink();
    return { primary, backup, manifest_changed, mirrors: plan.map((m) => ({ ...m, items: m.items.map(({ item, status, detail }) => ({ item, status, detail })) })), relink: { rc: done.not_fixed.length ? 1 : 0, ...done } };
  } catch (e) {
    if (backup)
      try {
        restoreLinks(backup, JSON.parse(fs.readFileSync(path.join(backup, "manifest.json"), "utf8")));
      } catch (r) {
        throw new Error(`${message(e)}; rollback incomplete, backup ${backup}: ${message(r)}`);
      }
    throw e;
  }
}
function backupLinks(primary: string, due: readonly { k: number; mirror: string; r: Row }[]): string {
  const dir = backupDir(),
    files: Record<string, boolean> = {};
  for (const n of STATE_FILES) if ((files[n] = isFile(path.join(stateRoot(), n)))) copy(path.join(stateRoot(), n), path.join(dir, n));
  return saveManifest(dir, {
    kind: "links",
    primary,
    files,
    items: due.map(({ k, mirror, r }) => {
      const row = { mirror, item: r.item, before: r.status === "identical" ? "file" : r.status === "empty-dir" ? "empty-dir" : "absent" };
      if (row.before !== "file") return row;
      const saved = `mirror${k}-${r.item}`;
      copy(r.mirror, path.join(dir, saved));
      return { ...row, saved };
    }),
  });
}

/** Undoes applyLinks from its backup: only links go, never through one, then what they replaced comes back; every item is tried. */
export function restoreLinks(dir: string, m: Json): Record<string, string[]> {
  return each<string[]>([
    ...m.items.map(
      (r: Json) =>
        [
          path.join(r.mirror, r.item),
          () => {
            const src = path.join(m.primary, r.item),
              dst = path.join(r.mirror, r.item),
              acts: string[] = [];
            if (same(src, dst)) {
              removeLink(dst);
              acts.push("link removed");
            }
            if (!present(dst) && r.before === "file") {
              putBack(path.join(dir, r.saved), dst);
              acts.push("restored");
            }
            if (!present(dst) && r.before === "empty-dir") {
              fs.mkdirSync(dst);
              acts.push("empty dir restored");
            }
            return acts.length ? acts : ["unchanged"];
          },
        ] as const,
    ),
    ...Object.entries<boolean>(m.files).map(
      ([n, existed]) =>
        [
          path.join(stateRoot(), n),
          () => {
            const p = path.join(stateRoot(), n);
            if (existed) {
              putBack(path.join(dir, n), p);
              return ["restored"];
            }
            if (!present(p)) return ["unchanged"];
            fs.unlinkSync(p);
            return ["removed"];
          },
        ] as const,
    ),
  ]);
}
