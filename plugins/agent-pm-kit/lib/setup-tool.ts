// SPDX-License-Identifier: MIT
// Command line of tools/setup.mjs: arguments, texts, exit codes. Holds the rule set on every platform, the hooks and the settings merge; every other verb is still tools/setup.py's, which the setup skill runs.
import { parseArgs, type ParseArgsConfig } from "node:util";
import { owed, refuseOld } from "./legacy-state.ts";
import { NAME } from "./paths.ts";
import { setup as antigravity } from "./platform/antigravity-setup.ts";
import { configDir } from "./platform/claude.ts";
import { setup as codex } from "./platform/codex-setup.ts";
import { scan } from "./own-rules.ts";
import { Refusal, backupConfig, failWrite, message, record, restore, updateRecord, type Json } from "./setup-files.ts";
import { applyPlatform, backupPlatform, dropOld, platformHooks, removePlatform, syncPlatform, type PlatformSetup } from "./setup-platform.ts";
import { applyClaude, compare, syncRules, unlink, useModules } from "./setup-rules.ts";
import { mergeSettings, revertSettings } from "./setup-settings.ts";

class UsageError extends Error {}
const MODES = ["backup", "restore", "compare", "apply", "remove", "settings", "drop-old", "hooks", "sync", "own-rules", "t3"];
const PLATFORMS: Readonly<Record<string, PlatformSetup | null>> = { claude: null, antigravity, codex }; // null: the verbs' own Claude side
const HELP = `usage: setup.mjs {${MODES.join(",")}} [path] [options]

Setup steps of the rule set, settings and hooks; tools/setup.py --help documents every verb.

  --platform P       backup, compare, apply, remove, settings, drop-old, hooks: claude (default) | antigravity | codex
  --config-dir DIR   Claude config dir (default: CLAUDE_CONFIG_DIR, else ~/.claude)
  --choice C         apply: import | skip
  --modules a,b      apply: module names ("" = none; omitted = the recorded set)
  --keep a,b         apply: installed rule names whose file is the person's ("" = none; omitted = the recorded set)
  --writable-root N=yes|no  apply --platform codex, repeatable: let Codex write a kit dir (personal), or take that back
  --sections a,b     drop-old: titles compare lists as "differs", dropped too
  --remove           hooks: take out the hooks setup recorded
  --keys a,b         settings: top-level snippet keys (default: all)
  --take a.b,c       settings: dotted paths whose snippet value replaces a different one
Default: mutating
`;
const text = { type: "string" } as const, texts = { type: "string", multiple: true } as const;
// --fake-modules, --fake-volume, --fail-write: tests only
const OPTIONS = { platform: text, "writable-root": texts, sections: text, remove: { type: "boolean" }, "config-dir": text, choice: text, modules: text, keep: text, keys: text, take: text, "fake-modules": text, "fake-volume": texts, "fail-write": texts, help: { type: "boolean", short: "h" } } satisfies ParseArgsConfig["options"];

const say = (s: string): void => { process.stdout.write(`${s}\n`); };
const emit = (v: unknown): void => say(JSON.stringify(v, null, 1));
const names = (s: string | undefined): string[] | null => (s === undefined ? null : split(s));
const split = (s: string): string[] => s.split(",").map((x) => x.trim()).filter(Boolean);
/** Before a write: an old 0.1.x layout on this host stops it. */
function refuseOldLayout(): void {
  const why = refuseOld(owed(null, { scope: "global" }), null);
  if (why) throw new Refusal(why);
}
const picked = (choice: string | undefined): "import" | "skip" => {
  if (choice !== "import" && choice !== "skip") throw new UsageError("apply needs --choice import or skip");
  return choice;
};
/** Prints a step's result. -> exit code: 1 when the person's files stopped part of it. */
function report(out: Json): number {
  emit(out);
  return out.conflicts?.length || out.writable_roots?.conflicts.length ? 1 : 0;
}
/** An apply that fails has put its files back: says so. */
function applying(what: string, step: () => Json): number {
  try { return report(step()); } catch (e) {
    if (e instanceof Refusal || !isFailure(e)) throw e;
    throw new Refusal(`apply failed, every ${what} put back as it was: ${message(e)}`);
  }
}
/** A failure of the disk, a child process or a check, not a bug: those keep their stack. */
const isFailure = (e: unknown): boolean => e instanceof Error && (e.constructor === Error || "code" in e);

/** --writable-root NAME=yes|no, each a name p knows. */
function answers(p: PlatformSetup, items: readonly string[]): Record<string, boolean> {
  if (items.length && !p.rootNames) throw new Refusal("--writable-root: Codex only (a Codex sandbox grant)");
  return Object.fromEntries(items.map((item) => {
    const m = /^(.*?)=(yes|no)$/.exec(item);
    if (!m || !p.rootNames!.includes(m[1]!)) throw new Refusal(`--writable-root ${item}: want NAME=yes|no, NAME one of ${p.rootNames!.join(", ")}`);
    return [m[1]!, m[2] === "yes"];
  }));
}

function run(argv: string[]): number {
  let parsed;
  try { parsed = parseArgs({ args: argv, options: OPTIONS, allowPositionals: true }); } catch (e) { throw new UsageError(message(e)); }
  const { values: v, positionals: [mode, arg, ...more] } = parsed;
  if (v.help) { process.stdout.write(HELP); return 0; }
  if (mode === undefined || !MODES.includes(mode) || more.length) throw new UsageError(mode === undefined ? "mode required" : `invalid arguments: ${[mode, ...more].join(" ")}`);
  for (const k of ["modules", "keep"] as const) if (v[k] !== undefined && mode !== "apply") throw new UsageError(`--${k} goes with apply`);
  if (v["fake-modules"]) useModules(v["fake-modules"]);
  v["fail-write"]?.forEach(failWrite);
  if (v.remove && mode !== "hooks") throw new UsageError("--remove goes with hooks");
  if (!Object.hasOwn(PLATFORMS, v.platform ?? "claude")) throw new UsageError(`--platform takes ${Object.keys(PLATFORMS).join(", ")}`);
  const cfg = v["config-dir"] || configDir(), p = PLATFORMS[v.platform ?? "claude"];
  if (p) switch (mode) {
    case "backup": say(backupPlatform(p)); return 0;
    case "compare": emit(p.present() ? p.compare() : { present: false }); return 0;
    case "apply": {
      const choice = picked(v.choice);
      if (v.modules !== undefined) throw new Refusal("apply --platform takes no --modules: the set is one per person, chosen by `apply` (Claude) and recorded in setup.json");
      const roots = answers(p, v["writable-root"] ?? []);
      if (!p.present()) { emit({ present: false }); return 0; }
      refuseOldLayout();
      return applying("file", () => applyPlatform(p, choice, names(v.keep), roots));
    }
    case "remove": refuseOldLayout(); emit(removePlatform(p)); return 0;
    case "settings":
      if (!p.settings) throw new Refusal(`settings --platform: ${p.name} has no counterpart`);
      return report(p.settings());
    case "drop-old": emit(dropOld(p, split(v.sections ?? ""))); return 0;
    case "hooks": return report(platformHooks(p, v.remove ?? false));
  }
  switch (mode) {
    case "drop-old": case "hooks": throw new UsageError(`${mode} needs --platform antigravity or codex`);
    case "backup": say(backupConfig(cfg, ["CLAUDE.md", "settings.json"])); break;
    case "restore":
      if (!arg) throw new UsageError("restore needs the backup dir");
      emit(restore(arg));
      break;
    case "compare": emit(compare(cfg)); break;
    case "apply": {
      const choice = picked(v.choice);
      refuseOldLayout();
      return applying("rules link", () => applyClaude(cfg, choice, names(v.modules), names(v.keep)));
    }
    case "remove":
      refuseOldLayout();
      emit({ rules_link: unlink(cfg, "rules"), personal_link: unlink(cfg, "personal"), settings: revertSettings(cfg) });
      break;
    case "settings": emit(mergeSettings(cfg, split(v.keys ?? ""), split(v.take ?? ""))); break;
    case "sync":
      if (record().installed) refuseOldLayout(); // no rule set yet: sync does nothing, silently
      emit(syncRules((delivered) => { const overrides = syncPlatform(codex, delivered); syncPlatform(antigravity, delivered); return overrides; }));
      break;
    case "own-rules":
      if (arg !== "scan") throw new UsageError("own-rules needs scan");
      emit(scan());
      break;
    case "t3":
      if (arg !== "yes" && arg !== "no") throw new UsageError("t3 needs yes or no");
      updateRecord((rec) => ({ ...rec, t3: arg === "yes" }));
      emit({ t3: arg === "yes" });
  }
  return 0;
}

/** CLI: argv after the script name -> exit code (1 = refused or a conflict, 2 = usage). */
export function main(argv: string[]): number {
  try { return run(argv); } catch (e) {
    if (e instanceof UsageError) { process.stderr.write(`usage: setup.mjs {${MODES.join(",")}} [path] [options]\nsetup.mjs: error: ${e.message}\n`); return 2; }
    if (!(e instanceof Refusal)) throw e;
    process.stderr.write(`${NAME}: ${e.message}\n`);
    return 1;
  }
}
