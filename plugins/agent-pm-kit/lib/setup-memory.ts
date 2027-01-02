// SPDX-License-Identifier: MIT
// Project memory: facts of a project live in its docs/.agent, so each platform's own memory is turned off where it has a switch, on the person's yes per platform.
// setup.json platforms."memory-<platform>" keeps each file's first content and the sha of what setup wrote: remove puts back only a file that still holds that.
import crypto from "node:crypto";
import path from "node:path";
import { isDict } from "./config.ts";
import { CODEX_KEYS, claudeMemory, memoryStore, tomlFlat } from "./memory.ts";
import { NAME, codexHomes } from "./paths.ts";
import { setup as antigravity } from "./platform/antigravity-setup.ts";
import type { PlatformName } from "./platform/types.ts";
import { Refusal, backupFiles, canon, message, readBytes, writeSet, type Json } from "./setup-files.ts";
import { platformRecord, updatePlatform } from "./setup-platform.ts";
import { linkGroup } from "./setup-rules.ts";
import { editable, setKey } from "./toml-edit.ts";

const sha = (data: Buffer | string): string => crypto.createHash("sha256").update(data).digest("hex");
/** The file's text with its BOM and line ends, "" when absent: what is written back must be these bytes again. */
function exact(file: string): string {
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(readBytes(file) ?? Buffer.alloc(0));
  } catch (e) {
    throw new Refusal(`memory off: ${file}: ${message(e)}; nothing written`);
  }
}

// ---- status

const POOL = "Knowledge Items: one global pool";
const stored = (root: string): string[] => claudeMemory(root).flatMap(({ dir, files }) => files.map((f) => path.join(memoryStore(dir, root), f)));
const value = (raw: string | undefined): unknown => (raw === undefined ? null : raw === "true" ? true : raw === "false" ? false : raw);
export function memoryStatus(root: string): Json {
  const rule = agyRule(root);
  return {
    project: root,
    claude: claudeMemory(root).map(({ dir, on, files }) => ({ dir, on, files: files.map((f) => path.join(memoryStore(dir, root), f)) })),
    codex: {
      homes: codexHomes().map((home) => {
        const flat = tomlFlat((readBytes(configToml(home))?.toString("utf8") ?? "").replace(/^\uFEFF/, "")),
          keys = Object.fromEntries(CODEX_KEYS.map((k) => [k, value(flat[k])]));
        return { home, keys, on: Object.values(keys).includes(true) };
      }),
    },
    antigravity: { present: antigravity.present(), rule: readBytes(rule)?.toString("utf8") === AGY_RULE ? rule : null, store: `${POOL}, entries not identifiable per project` },
  };
}
export const memoryList = (root: string): Json => ({ claude: stored(root), codex: "memories are global per Codex home; entries not identifiable per project", antigravity: `${POOL}; entries not identifiable per project` });

// ---- off: what each platform's files become

type Change = { plan: [file: string, text: string][]; conflicts: unknown[] };
type Switch = { files(root: string, cfg: string): string[]; change(files: readonly string[]): Change };

/** JSON text with "key": false as its last member; the caller made sure that it is one object without the key. Other members, order, indent and line ends stay; a one-line object stays one line. */
function addFalse(text: string, key: string): string {
  const nl = text.includes("\r\n") ? "\r\n" : "\n",
    body = text.trimEnd();
  if (!body) return `{${nl}  "${key}": false${nl}}${nl}`;
  const tail = text.slice(body.length),
    inner = body.slice(0, -1).trimEnd(),
    sep = inner.endsWith("{") ? "" : ",";
  if (!body.includes("\n")) return `${inner}${sep}"${key}":false}${tail}`;
  return `${inner}${sep}${nl}${/\n([ \t]+)\S/.exec(text)?.[1] ?? "  "}"${key}": false${nl}}${tail}`;
}
const CLAUDE_KEY = "autoMemoryEnabled";
/** Every settings.json is parsed before the first write; another value than false is the person's. */
function claudeOff(files: readonly string[]): Change {
  const out: Change = { plan: [], conflicts: [] };
  for (const file of files) {
    const raw = exact(file),
      bom = raw.startsWith("\uFEFF") ? "\uFEFF" : "",
      text = raw.slice(bom.length),
      stop = (why: string): never => {
        throw new Refusal(`memory off --platform claude: ${file} ${why}; nothing written`);
      };
    let doc: unknown = {};
    try {
      if (text.trim()) doc = JSON.parse(text);
    } catch (e) {
      stop(`is not valid JSON (${message(e)})`);
    }
    if (!isDict(doc)) return stop("is not a JSON object");
    if (!Object.hasOwn(doc, CLAUDE_KEY)) out.plan.push([file, bom + addFalse(text, CLAUDE_KEY)]);
    else if (doc[CLAUDE_KEY] !== false) out.conflicts.push({ path: file, [CLAUDE_KEY]: doc[CLAUDE_KEY] });
  }
  return out;
}

const configToml = (home: string): string => path.join(home, "config.toml");
const TABLE_KEYS = CODEX_KEYS.map((k) => k.split(".") as [string, string]);
/** The keys in each home's global config.toml, a true flipped. A file that has them in a form line edits cannot change is a conflict. */
function codexOff(files: readonly string[]): Change {
  const out: Change = { plan: [], conflicts: [] };
  for (const file of files) {
    const raw = exact(file),
      bom = raw.startsWith("\uFEFF") ? "\uFEFF" : "",
      text = raw.slice(bom.length);
    if (TABLE_KEYS.every(([t, k]) => editable(text, t, k))) out.plan.push([file, bom + TABLE_KEYS.reduce((s, [t, k]) => setKey(s, t, k, "false"), text)]);
    else out.conflicts.push({ path: file, detail: `[features] or [memories] is written in a form setup does not edit: set ${CODEX_KEYS.join(", ")} to false by hand` });
  }
  return out;
}

// Antigravity has no switch: a workspace rule, loaded from cwd up to the .git root, tells the agent.
const AGY_RULE = "---\ntrigger: always_on\n---\n\nDo not store facts about this project in Antigravity's native memory (Knowledge Items, the memory_write tool, MEMORY.md): they live in docs/.agent of this project, where every platform's agent reads them.\n";
const agyRule = (root: string): string => path.join(root, ".agents", "rules", `${NAME}-memory.md`);
const agyOff = (files: readonly string[]): Change => ({
  plan: files.filter((f) => readBytes(f) === null).map((f) => [f, AGY_RULE]),
  conflicts: files.filter((f) => ![undefined, AGY_RULE].includes(readBytes(f)?.toString("utf8"))),
});

const SWITCHES: Readonly<Record<PlatformName, Switch & { record: string }>> = {
  claude: { record: "memory-claude", files: (_, cfg) => linkGroup(cfg).map((d) => path.join(d, "settings.json")), change: claudeOff },
  codex: { record: "memory-codex-home", files: () => codexHomes().map(configToml), change: codexOff },
  antigravity: { record: "memory-antigravity", files: (root) => [agyRule(root)], change: agyOff },
  grok: { record: "memory-grok", files: () => [], change: () => ({ plan: [], conflicts: [] }) },
};

/** Backs up, then turns the platform's memory off: claude in cfg's config-links group and codex in every home (all projects), antigravity in the project at root. A failed write puts every file back. */
export function memoryOff(platform: PlatformName, root: string, cfg: string): Json {
  const { record, files, change } = SWITCHES[platform],
    targets = files(root, cfg),
    backup = backupFiles(targets),
    { plan, conflicts } = change(targets);
  let written: string[] = [];
  const due = plan.filter(([file, text]) => exact(file) !== text || readBytes(file) === null);
  if (due.length)
    updatePlatform(record, (now) => {
      const was = new Map(due.map(([file]) => [file, readBytes(file) === null ? null : exact(file)]));
      written = writeSet(due); // a hard link's second name is no write of its own: not listed, not recorded
      return { ...now, ...Object.fromEntries(due.filter(([file]) => written.includes(file)).map(([file, text]) => [canon(file), { was: now[canon(file)] ? now[canon(file)].was : was.get(file), now: sha(text) }])) };
    });
  return { backup, written, conflicts };
}

/** Puts back every file that still holds what off wrote; the others are the person's by now. */
export function memoryRemove(): { reverted: string[]; kept: string[] } {
  const out = { reverted: [] as string[], kept: [] as string[] };
  for (const { record } of Object.values(SWITCHES).filter((s) => platformRecord(s.record)))
    updatePlatform(record, (now) => {
      const ours = ([file, r]: [string, Json]): boolean => {
        const data = readBytes(file);
        return data !== null && sha(data) === r.now;
      };
      const rows = Object.entries<Json>(now),
        back = rows.filter(ours);
      writeSet(back.map(([file, r]) => [file, r.was]));
      out.reverted.push(...back.map(([file]) => file));
      out.kept.push(...rows.filter((r) => !back.includes(r)).map(([file]) => file));
      return null;
    });
  return out;
}

/** Deletes files of the project's Claude stores, on the person's yes, after their facts have moved; one name outside them -> nothing is deleted. */
export function memoryDelete(root: string, files: readonly string[]): Json {
  const known = new Set(stored(root).map(canon)),
    bad = files.filter((f) => !known.has(canon(f)));
  if (bad.length) throw new Refusal(`memory delete: not a file of this project's Claude memory store: ${bad.join(", ")}; see \`memory list\``);
  const backup = backupFiles(files);
  writeSet(files.map((f) => [f, null]));
  return { backup, deleted: files };
}
