// SPDX-License-Identifier: MIT
// Command line of tools/setup.mjs: arguments, texts, exit codes. Holds the Claude side of the rule set; every other verb and --platform antigravity|codex is still tools/setup.py's, which the setup skill runs.
import { parseArgs, type ParseArgsConfig } from "node:util";
import { owed, refuseOld } from "./legacy-state.ts";
import { NAME } from "./paths.ts";
import { configDir } from "./platform/claude.ts";
import { scan } from "./own-rules.ts";
import { Refusal, backupConfig, failWrite, message, record, restore, updateRecord } from "./setup-files.ts";
import { applyClaude, compare, syncRules, unlink, useModules } from "./setup-rules.ts";
import { mergeSettings, revertSettings } from "./setup-settings.ts";

class UsageError extends Error {}
const MODES = ["backup", "restore", "compare", "apply", "remove", "settings", "sync", "own-rules", "t3"];
const HELP = `usage: setup.mjs {${MODES.join(",")}} [path] [options]

Claude side of the setup steps; tools/setup.py --help documents every verb.

  --config-dir DIR   Claude config dir (default: CLAUDE_CONFIG_DIR, else ~/.claude)
  --choice C         apply: import | skip
  --modules a,b      apply: module names ("" = none; omitted = the recorded set)
  --keep a,b         apply: installed rule names whose file is the person's ("" = none; omitted = the recorded set)
  --keys a,b         settings: top-level snippet keys (default: all)
  --take a.b,c       settings: dotted paths whose snippet value replaces a different one
Default: mutating
`;
const text = { type: "string" } as const, texts = { type: "string", multiple: true } as const;
// --fake-modules, --fake-volume, --fail-write: tests only
const OPTIONS = { "config-dir": text, choice: text, modules: text, keep: text, keys: text, take: text, "fake-modules": text, "fake-volume": texts, "fail-write": texts, help: { type: "boolean", short: "h" } } satisfies ParseArgsConfig["options"];

const say = (s: string): void => { process.stdout.write(`${s}\n`); };
const emit = (v: unknown): void => say(JSON.stringify(v, null, 1));
const split = (s: string): string[] => s.split(",").map((x) => x.trim()).filter(Boolean);
/** Before a write: an old 0.1.x layout on this host stops it. */
function refuseOldLayout(): void {
  const why = refuseOld(owed(null, { scope: "global" }), null);
  if (why) throw new Refusal(why);
}
/** A failure of the disk, a child process or a check, not a bug: those keep their stack. */
const isFailure = (e: unknown): boolean => e instanceof Error && (e.constructor === Error || "code" in e);

function run(argv: string[]): number {
  let parsed;
  try { parsed = parseArgs({ args: argv, options: OPTIONS, allowPositionals: true }); } catch (e) { throw new UsageError(message(e)); }
  const { values: v, positionals: [mode, arg, ...more] } = parsed;
  if (v.help) { process.stdout.write(HELP); return 0; }
  if (mode === undefined || !MODES.includes(mode) || more.length) throw new UsageError(mode === undefined ? "mode required" : `invalid arguments: ${[mode, ...more].join(" ")}`);
  for (const k of ["modules", "keep"] as const) if (v[k] !== undefined && mode !== "apply") throw new UsageError(`--${k} goes with apply`);
  if (v["fake-modules"]) useModules(v["fake-modules"]);
  v["fail-write"]?.forEach(failWrite);
  const cfg = v["config-dir"] || configDir();
  switch (mode) {
    case "backup": say(backupConfig(cfg, ["CLAUDE.md", "settings.json"])); break;
    case "restore":
      if (!arg) throw new UsageError("restore needs the backup dir");
      emit(restore(arg));
      break;
    case "compare": emit(compare(cfg)); break;
    case "apply": {
      if (v.choice !== "import" && v.choice !== "skip") throw new UsageError("apply needs --choice import or skip");
      refuseOldLayout();
      try {
        const out = applyClaude(cfg, v.choice, v.modules === undefined ? null : split(v.modules), v.keep === undefined ? null : split(v.keep));
        emit(out);
        return out.conflicts ? 1 : 0;
      } catch (e) {
        if (e instanceof Refusal || !isFailure(e)) throw e;
        throw new Refusal(`apply failed, every rules link put back as it was: ${message(e)}`);
      }
    }
    case "remove":
      refuseOldLayout();
      emit({ rules_link: unlink(cfg, "rules"), personal_link: unlink(cfg, "personal"), settings: revertSettings(cfg) });
      break;
    case "settings": emit(mergeSettings(cfg, split(v.keys ?? ""), split(v.take ?? ""))); break;
    case "sync":
      if (record().installed) refuseOldLayout(); // no rule set yet: sync does nothing, silently
      emit(syncRules(() => []));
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
