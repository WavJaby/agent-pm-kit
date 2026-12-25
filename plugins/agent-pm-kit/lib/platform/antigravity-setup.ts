// SPDX-License-Identifier: MIT
// Setup on Antigravity. It loads every ~/.gemini/config/rules/*.md that has `trigger:` frontmatter, beside the person's own files: one file of ours per shared rule, importing the installed copy, so an update rewrites nothing here.
// Apart from the adapter, which every hook loads.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { isDeepStrictEqual as equal } from "node:util";
import { NAME, antigravityHomes, home, stateRoot } from "../paths.ts";
import { Refusal, byText, isDir, isFile, mdFiles, readBytes, writeSet, type Json } from "../setup-files.ts";
import { hookHandler, olderText, platformRecord, type HookEdit, type Owned, type PlatformSetup } from "../setup-platform.ts";
import { installedPath, manifest, ownShared, personalIndex, recordedModules, sharedDelivered, sourceFile } from "../setup-rules.ts";
import { findExecutable } from "../which.ts";
import { configDir, userFiles } from "./antigravity.ts";

const MAX = 24_000; // bytes per file after imports; Antigravity cuts what is over
const PERSONAL = "personal"; // agent-pm-kit-personal.md imports the personal index; no rule has this name
const PREFIX = `${NAME}-`;
const root = (): string => path.dirname(configDir());
const rulesDir = (): string => path.join(configDir(), "rules");
const sha = (data: Buffer | string): string => crypto.createHash("sha256").update(data).digest("hex");

/** Absolute path: the only form a live run was seen to load. Forward slashes: a backslash is a markdown escape. */
const importText = (rule: string): string => `---\ntrigger: always_on\n---\n\n@[${rule}](${path.resolve(rule === PERSONAL ? personalIndex() : installedPath(`shared/${rule}`)).replaceAll(path.sep, "/")})\n`;

type RuleFile = Owned & { rule: string; want: string | null };
/** Every file under our prefix, there or wanted; want null = to be removed. Ours: the bytes setup writes now, or a sha it recorded. */
function ruleFiles(delivered: readonly string[] = sharedDelivered(recordedModules())): RuleFile[] {
  const recorded = Object.values(platformRecord("antigravity")?.files ?? {}),
    wanted = [...delivered, PERSONAL];
  const there = mdFiles(rulesDir())
    .map((f) => path.basename(f, ".md"))
    .filter((n) => n.startsWith(PREFIX))
    .map((n) => n.slice(PREFIX.length));
  return [...new Set([...wanted, ...Object.keys(manifest()), ...there])].sort(byText).map((rule) => {
    const file = path.join(rulesDir(), `${PREFIX}${rule}.md`),
      data = readBytes(file),
      text = importText(rule);
    const status = data === null ? "absent" : data.equals(Buffer.from(text)) || recorded.includes(sha(data)) ? "ours" : "conflict";
    return { rule, path: file, status, want: wanted.includes(rule) ? text : null };
  });
}

function check(mods: readonly string[], keep: readonly string[]): { conflicts: Json[]; report: Json } {
  const state = path.resolve(stateRoot()),
    own = ownShared();
  if (/[)\r\n]/.test(state)) throw new Refusal(`${state} holds ")" or a line break: Antigravity's include @[label](path) would end the path there and load nothing; answer skip for Antigravity (the import needs a home path without ")")`);
  const loads = sharedDelivered(mods).map((rule) => {
    const name = `shared/${rule}`,
      copy = installedPath(name); // the person's own or kept text, else the shipped one about to be installed
    return { rule, size: fs.statSync(own.includes(rule) || (keep.includes(name) && isFile(copy)) ? copy : sourceFile(name)).size };
  });
  const big = loads.filter((x) => x.size > MAX).map((x) => `${x.rule}.md (${x.size} B)`);
  if (big.length) throw new Refusal(`over Antigravity's ${MAX} B per-file cap (would be truncated): ${big.join(", ")}`);
  return {
    conflicts: ruleFiles()
      .filter((f) => f.status === "conflict" && f.want !== null)
      .map((f) => ({ path: f.path, status: f.status, detail: "not ours: never replaced; move it aside, then rerun" })),
    report: { agy_bytes: loads.reduce((n, x) => n + x.size, 0) },
  };
}
function deliver(delivered: readonly string[]): { written: string[]; entry: Json } {
  if (!isDir(root()) || delivered.some((r) => !isFile(installedPath(`shared/${r}`)))) return { written: [], entry: {} };
  const files = ruleFiles(delivered).filter((f) => f.status !== "conflict"),
    written = writeSet(files.map((f) => [f.path, f.want] as const));
  return { written, entry: { dir: root(), files: Object.fromEntries(files.flatMap((f) => (f.want === null ? [] : [[path.basename(f.path), sha(f.want)]]))) } };
}
function compare(): Json {
  const own = ownShared(),
    rec = platformRecord("antigravity");
  return {
    present: true,
    dir: root(),
    files: ruleFiles().map(({ want: _, ...f }) => ({ ...f, ...(own.includes(f.rule) ? { own: true } : {}) })),
    older_pm_kit: olderText(userFiles()),
    recorded: rec ? { choice: rec.choice ?? null, rules: rec.rules ?? null } : null,
  };
}

/** The Antigravity CLI: tools.json, PATH, else where its installer puts it (often off PATH; antigravity.google/docs/getting-started, CLI tab); null when absent. */
export function agyPath(): string | null {
  const { exe, shim } = findExecutable("agy", { toolsJson: true });
  const installed = process.platform === "win32" ? path.join(process.env.LOCALAPPDATA || path.join(home(), "AppData", "Local"), "agy", "bin", "agy.exe") : path.join(home(), ".local", "bin", "agy");
  return exe ?? shim ?? (isFile(installed) ? installed : null);
}

// Tool events hold matcher groups, the others bare handlers.
const EVENTS = ["SessionStart", "PreInvocation", "PreToolUse", "PostToolUse", "Stop"],
  TOOL_EVENTS = ["PreToolUse", "PostToolUse"];
const hooks = (): Json =>
  Object.fromEntries(
    EVENTS.map((e) => {
      const handler = hookHandler("antigravity", e);
      return [e, [TOOL_EVENTS.includes(e) ? { matcher: "", hooks: [handler] } : handler]];
    }),
  );
/** Hooks are named sets: ours is one key beside the person's. */
function editHooks(doc: Json, was: Json | undefined, remove: boolean): HookEdit {
  const now = doc[NAME],
    recorded = was !== undefined && equal(now, was),
    mine = hooks();
  if (remove) {
    if (recorded) delete doc[NAME];
    return { row: { status: recorded ? "removed" : "absent" }, mine: undefined, changed: recorded };
  }
  if (equal(now, mine)) return { row: { status: "same" }, mine, changed: false };
  if (Object.hasOwn(doc, NAME) && !recorded) return { conflict: `${NAME} key exists and was not written by setup` };
  doc[NAME] = mine;
  return { row: { status: recorded ? "replaced" : "added" }, mine, changed: true };
}

export const setup: PlatformSetup = {
  name: "antigravity",
  present: () => isDir(root()),
  userFiles,
  targets: () => ruleFiles().map((f) => f.path),
  compare,
  check,
  deliver,
  owned: () => ruleFiles().map(({ path: file, status }) => ({ path: file, status })),
  hookHomes: antigravityHomes, // T3 Code reads only its instance's file
  hookFile: (home) => path.join(home, "config", "hooks.json"),
  editHooks,
};
