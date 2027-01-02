// SPDX-License-Identifier: MIT
// Command line of tools/setup.mjs: arguments, texts, exit codes. The setup skill asks the person; a verb does only what the answer settles.
import path from "node:path";
import { parseArgs, type ParseArgsConfig } from "node:util";
import { candidates } from "./account-core.ts";
import { NAME } from "./paths.ts";
import { setup as antigravity } from "./platform/antigravity-setup.ts";
import { configDir } from "./platform/claude.ts";
import { setup as codex } from "./platform/codex-setup.ts";
import { setup as grok } from "./platform/grok-setup.ts";
import { applyAnswers } from "./own-rules-apply.ts";
import { scan } from "./own-rules.ts";
import type { PlatformName } from "./platform/types.ts";
import { answersReport, antigravity as recordAntigravity, isTag, language, recordAnswers, recordT3 } from "./setup-answers.ts";
import { Refusal, backupConfig, failWrite, message, readManifest, restore, type Json } from "./setup-files.ts";
import { DEFAULT_SHARE, SHAREABLE, applyLinks, fakeVolume, findDir, linkPlan, restoreLinks } from "./setup-links.ts";
import { memoryDelete, memoryList, memoryOff, memoryRemove, memoryStatus } from "./setup-memory.ts";
import { applyPlatform, backupPlatform, dropOld, platformHooks, removePlatform, syncPlatform, type PlatformSetup } from "./setup-platform.ts";
import { applyClaude, compare, syncRules, unlink, useModules } from "./setup-rules.ts";
import { autoCompact, mergeSettings, revertSettings } from "./setup-settings.ts";

class UsageError extends Error {}
const MODES = ["backup", "restore", "compare", "apply", "remove", "settings", "drop-old", "hooks", "sync", "own-rules", "auto-compact", "links", "memory", "language", "t3", "antigravity", "answers"];
const PLATFORMS: Readonly<Record<PlatformName, PlatformSetup | null>> = { claude: null, antigravity, codex, grok }; // null: the verbs' own Claude side
const HELP = `usage: setup.mjs {${MODES.join(",")}} [path] [options]

Deterministic steps of the setup skill. State = ~/.agent-pm-kit. Output: JSON (backup: a dir). Exit code 1: refused, or conflicts that are the person's files; 2: usage. A failed write puts every file of that step back.

  backup             copies CLAUDE.md + settings.json (--platform: every file setup may write there) to <state>/backup/<time>/, prints the dir
  restore DIR        puts a backup back byte-identical, removes what did not exist; DIR of links apply undoes the links
  compare            one row per rule section: new | same | differs (both texts) | imported; the person's files in <state>/rules: foreign | shadowed. --platform: that platform's files and older_pm_kit sections
  apply              installs core rules + the chosen modules into <state>/rules/{shared,pm,worker}, records them; import links them (--platform: writes that platform's files) and creates the personal store, skip records "declined"
  sync               installed copies, Codex overrides and skill links, and Antigravity files follow this plugin's texts (run by the session-start hook)
  remove             takes out setup's own links and settings changes (--platform: its files); never <state>/personal
  drop-old           cuts older pm-kit sections from the platform's instruction files; backup first
  settings           merges settings/snippets.json into settings.json; a different scalar is a conflict. --platform codex: the deny list as rules/agent-pm-kit.rules
  hooks              adds the kit's hooks to the hook files of --platform codex | antigravity | grok
  own-rules scan     sections of the person's own instruction files on every platform; read-only
  own-rules apply    moves the sections of --answers into <state>/rules/{shared,pm,worker} and records every answer; a dry run without --write, backup first with it
  auto-compact       each Claude config dir's auto-compact windows beside the PM's context bands; read-only
  links plan|apply   one setup for several Claude config dirs: files as hard links, dirs as junctions to --primary. Without --primary plan lists the dirs
  memory status|list|off|delete|remove  platform memory of a project: show; its Claude store files; off for --platform (claude and codex: every project); delete --files; undo off where the file is unchanged
  language [TAG]     reply language, a BCP-47 tag or "" for none; no TAG shows it
  t3 yes|no          records whether the person uses T3 Code
  antigravity [yes|no]  records the quota sample through agy; no answer looks for agy
  answers [ID=yes|no | ID ...]  records answers to the setup skill's questions with revision, date and version (bare ID: the answer another verb stored), then prints the recorded ones and those open: never answered, or answered to an earlier revision

  --platform P       backup, compare, apply, remove, settings, drop-old, hooks, memory off: claude (default) | antigravity | codex | grok
  --config-dir DIR   Claude config dir (default: CLAUDE_CONFIG_DIR, else ~/.claude)
  --choice C         apply: import | skip
  --modules a,b      apply: module names ("" = none; omitted = the recorded set)
  --keep a,b         apply: installed rule names whose file is the person's ("" = none; omitted = the recorded set)
  --writable-root N=yes|no  apply --platform codex, repeatable: let Codex write a kit dir (personal), or take that back
  --sections a,b     drop-old: titles compare lists as "differs", dropped too
  --remove           hooks: take out the hooks setup recorded
  --keys a,b         settings: top-level snippet keys (default: all)
  --take a.b,c       settings: dotted paths whose snippet value replaces a different one
  --primary DIR      links: the config dir that keeps the files
  --share a,b        links: items (default: ${DEFAULT_SHARE.join(",")}; projects shares session history)
  --answers FILE     own-rules apply: JSON {"<scan key>": {"sha": <scan sha>, "answer": shared|pm|worker|platform|model|contradicts|stays, "slug": rule file name of a move, "from": instead of slug, the key whose text replaces this one}}
  --write            own-rules apply: write it
  --project ROOT     memory: the main checkout (default: cwd)
  --files a,b        memory delete: files memory list shows

Reads: rules/, skills/setup/SKILL.md, settings/snippets.json, .claude-plugin/plugin.json, every Claude config dir, Codex home and ~/.gemini, <state>/{setup.json,config-links.json,options.json,tools.json,routing/benchmarks.local.json,delegation-orchestrator/config.json}, PATH
Writes: <state>/{rules,personal,backup,setup.json,config-links.json,config-links.state,options.json,tools.json}, <config>/{settings.json,rules/agent-pm-kit*} and the linked items, <codex home>/{AGENTS.override.md,rules/agent-pm-kit.rules,config.toml,hooks.json}, ~/.agents/skills/<kit skill> (links), ~/.gemini/config/{rules/agent-pm-kit-*.md,hooks.json}, <T3 instance>/config/hooks.json, <project>/.agents/rules/agent-pm-kit-memory.md; drop-old: AGENTS.md, GEMINI.md; own-rules apply: the person's instruction files of every platform
Default: mutating
`;
const text = { type: "string" } as const,
  texts = { type: "string", multiple: true } as const;
// --fake-modules, --fake-volume, --fail-write: tests only
const OPTIONS = {
  platform: text,
  "writable-root": texts,
  sections: text,
  remove: { type: "boolean" },
  "config-dir": text,
  choice: text,
  modules: text,
  keep: text,
  keys: text,
  take: text,
  primary: text,
  share: text,
  project: text,
  files: text,
  answers: text,
  write: { type: "boolean" },
  "fake-modules": text,
  "fake-volume": texts,
  "fail-write": texts,
  help: { type: "boolean", short: "h" },
} satisfies ParseArgsConfig["options"];

const isPlatform = (s: string): s is PlatformName => Object.hasOwn(PLATFORMS, s);

const say = (s: string): void => {
  process.stdout.write(`${s}\n`);
};
const emit = (v: unknown): void => say(JSON.stringify(v, null, 1));
const names = (s: string | undefined): string[] | null => (s === undefined ? null : split(s));
const split = (s: string): string[] =>
  s
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);
const picked = (choice: string | undefined): "import" | "skip" => {
  if (choice !== "import" && choice !== "skip") throw new UsageError("apply needs --choice import or skip");
  return choice;
};
/** yes | no; optional: undefined when not given. */
function yesNo(verb: string, arg: string | undefined, optional = false): boolean | undefined {
  if (arg !== "yes" && arg !== "no" && !(optional && arg === undefined)) throw new UsageError(`${verb} ${optional ? "takes yes, no or nothing" : "needs yes or no"}`);
  return arg === undefined ? undefined : arg === "yes";
}
/** Prints a step's result. -> exit code: 1 when the person's files stopped part of it. */
function report(out: Json): number {
  emit(out);
  return out.conflicts?.length || out.writable_roots?.conflicts.length || out.relink?.rc ? 1 : 0;
}
/** An apply that fails has put its files back: says so. */
function applying(what: string, step: () => Json): number {
  try {
    return report(step());
  } catch (e) {
    if (e instanceof Refusal || !isFailure(e)) throw e;
    throw new Refusal(`failed, every ${what} put back as it was: ${message(e)}`);
  }
}
/** A failure of the disk, a child process or a check, not a bug: those keep their stack. */
const isFailure = (e: unknown): boolean => e instanceof Error && (e.constructor === Error || "code" in e);

/** --writable-root NAME=yes|no, each a name p knows. */
function answers(p: PlatformSetup, items: readonly string[]): Record<string, boolean> {
  if (items.length && !p.rootNames) throw new Refusal("--writable-root: Codex only (a Codex sandbox grant)");
  return Object.fromEntries(
    items.map((item) => {
      const m = /^(.*?)=(yes|no)$/.exec(item);
      if (!m || !p.rootNames!.includes(m[1]!)) throw new Refusal(`--writable-root ${item}: want NAME=yes|no, NAME one of ${p.rootNames!.join(", ")}`);
      return [m[1]!, m[2] === "yes"];
    }),
  );
}

function links(step: string | undefined, { primary: given, share: items }: { primary?: string | undefined; share?: string | undefined }): number {
  if (step !== "plan" && step !== "apply") throw new UsageError("links needs plan or apply");
  const share = split(items ?? "").length ? split(items!) : DEFAULT_SHARE,
    bad = share.filter((n) => !SHAREABLE.includes(n)),
    dirs = candidates().map((c) => c.dir);
  if (bad.length) throw new UsageError(`--share: not shareable: ${bad.join(", ")}; allowed: ${SHAREABLE.join(", ")} (login state is never linked)`);
  if (dirs.length < 2) {
    emit({ needed: false, dirs });
    return 0;
  }
  if (!given) {
    if (step === "apply") throw new UsageError("links apply needs --primary DIR (see links plan)");
    emit({ needed: true, dirs, primary: null });
    return 0;
  }
  const primary = findDir(dirs, given);
  if (step === "plan") {
    emit({ needed: true, dirs, primary, share, mirrors: linkPlan(primary, dirs, share) });
    return 0;
  }
  return applying("link", () => applyLinks(primary, dirs, share));
}

function memory(step: string | undefined, platform: PlatformName, root: string, cfg: string, files: readonly string[]): number {
  switch (step) {
    case "status":
      emit(memoryStatus(root));
      return 0;
    case "list":
      emit(memoryList(root));
      return 0;
    case "off":
      return applying("file", () => memoryOff(platform, root, cfg));
    case "delete":
      return applying("file", () => memoryDelete(root, files));
    case "remove":
      return applying("file", () => memoryRemove());
    default:
      throw new UsageError("memory needs status, off, list, delete or remove");
  }
}

function run(argv: string[]): number {
  let parsed;
  try {
    parsed = parseArgs({ args: argv, options: OPTIONS, allowPositionals: true });
  } catch (e) {
    throw new UsageError(message(e));
  }
  const {
    values: v,
    positionals: [mode, arg, ...more],
  } = parsed;
  if (v.help) {
    process.stdout.write(HELP);
    return 0;
  }
  if (mode === undefined || !MODES.includes(mode) || (more.length && mode !== "answers")) throw new UsageError(mode === undefined ? "mode required" : `invalid arguments: ${[mode, ...more].join(" ")}`);
  for (const k of ["modules", "keep"] as const) if (v[k] !== undefined && mode !== "apply") throw new UsageError(`--${k} goes with apply`);
  if (v["fake-modules"]) useModules(v["fake-modules"]);
  v["fail-write"]?.forEach(failWrite);
  if ((v.write || v.answers !== undefined) && !(mode === "own-rules" && arg === "apply")) throw new UsageError("--answers and --write go with own-rules apply");
  if (v.remove && mode !== "hooks") throw new UsageError("--remove goes with hooks");
  v["fake-volume"]?.forEach(fakeVolume);
  if (!isPlatform(v.platform ?? "claude")) throw new UsageError(`--platform takes ${Object.keys(PLATFORMS).join(", ")}`);
  const cfg = v["config-dir"] || configDir(),
    platform = (v.platform ?? "claude") as PlatformName,
    p = PLATFORMS[platform];
  if (p)
    switch (mode) {
      case "backup":
        say(backupPlatform(p));
        return 0;
      case "compare":
        emit(p.present() ? p.compare() : { present: false });
        return 0;
      case "apply": {
        const choice = picked(v.choice);
        if (v.modules !== undefined) throw new Refusal("apply --platform takes no --modules: the set is one per person, chosen by `apply` (Claude) and recorded in setup.json");
        const roots = answers(p, v["writable-root"] ?? []);
        if (!p.present()) {
          emit({ present: false });
          return 0;
        }
        return applying("file", () => applyPlatform(p, choice, names(v.keep), roots));
      }
      case "remove":
        emit(removePlatform(p));
        return 0;
      case "settings":
        if (!p.settings) throw new Refusal(`settings --platform: ${p.name} has no counterpart`);
        return report(p.settings());
      case "drop-old":
        emit(dropOld(p, split(v.sections ?? "")));
        return 0;
      case "hooks":
        return report(platformHooks(p, v.remove ?? false));
    }
  switch (mode) {
    case "drop-old":
    case "hooks":
      throw new UsageError(`${mode} needs --platform antigravity, codex or grok`);
    case "backup":
      say(backupConfig(cfg, ["CLAUDE.md", "settings.json"]));
      break;
    case "restore": {
      if (!arg) throw new UsageError("restore needs the backup dir");
      const m = readManifest(arg);
      emit(m.kind === "links" ? restoreLinks(arg, m) : restore(arg, m));
      break;
    }
    case "compare":
      emit(compare(cfg));
      break;
    case "apply": {
      const choice = picked(v.choice);
      return applying("rules link", () => applyClaude(cfg, choice, names(v.modules), names(v.keep)));
    }
    case "remove":
      emit({ rules_link: unlink(cfg, "rules"), personal_link: unlink(cfg, "personal"), settings: revertSettings(cfg) });
      break;
    case "settings":
      emit(mergeSettings(cfg, split(v.keys ?? ""), split(v.take ?? "")));
      break;
    case "sync":
      emit(
        syncRules((delivered) => {
          const overrides = syncPlatform(codex, delivered);
          syncPlatform(antigravity, delivered);
          syncPlatform(grok, delivered);
          return overrides;
        }),
      );
      break;
    case "own-rules":
      if (arg === "apply") {
        const { answers: file, write = false } = v;
        if (!file) throw new UsageError("own-rules apply needs --answers FILE");
        return applying("file", () => applyAnswers(file, write));
      }
      if (arg !== "scan") throw new UsageError("own-rules needs scan or apply");
      emit(scan());
      break;
    case "auto-compact":
      emit(autoCompact());
      break;
    case "links":
      return links(arg, v);
    case "memory":
      return memory(arg, platform, path.resolve(v.project ?? "."), cfg, split(v.files ?? ""));
    case "language":
      if (arg !== undefined && !isTag(arg.trim())) throw new UsageError('language takes a BCP-47 tag (en, zh-TW) or "" for none');
      return applying("file", () => language(arg?.trim()));
    case "t3":
      emit(recordT3(yesNo("t3", arg)!));
      break;
    case "antigravity":
      return applying("file", () => recordAntigravity(yesNo("antigravity", arg, true)));
    case "answers":
      if (arg !== undefined) recordAnswers([arg, ...more]);
      emit(answersReport());
  }
  return 0;
}

/** CLI: argv after the script name -> exit code (1 = refused or a conflict, 2 = usage). */
export function main(argv: string[]): number {
  try {
    return run(argv);
  } catch (e) {
    if (e instanceof UsageError) {
      process.stderr.write(`usage: setup.mjs {${MODES.join(",")}} [path] [options]\nsetup.mjs: error: ${e.message}\n`);
      return 2;
    }
    if (!(e instanceof Refusal)) throw e;
    process.stderr.write(`${NAME}: ${e.message}\n`);
    return 1;
  }
}
