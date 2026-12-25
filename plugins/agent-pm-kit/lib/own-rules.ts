// SPDX-License-Identifier: MIT
// The person's sections in every platform's global instruction files, each with its hash and the answer setup.json own_rules holds for it (the session-start nudge stops there); scan() adds facts (twins, rivals, names of other platforms, models, kit text). Read-only; no verdicts. The writer: own-rules-apply.ts.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { defaults } from "./config.ts";
import { NAME, codexHomes, stateRoot } from "./paths.ts";
import * as antigravity from "./platform/antigravity.ts";
import * as claude from "./platform/claude.ts";
import * as codex from "./platform/codex.ts";
import { Refusal, byText, canon, isFile, mdFiles, norm, normLines, readText, record, spans, type Json } from "./setup-files.ts";
import { configDirs, kitSections } from "./setup-rules.ts";

const PLATFORMS = ["claude", "antigravity", "codex"] as const;
type Name = (typeof PLATFORMS)[number];

/** [platform, its home that loads the file, file]: what each platform loads globally that is the person's, present or not. Out: whatever resolves into the state root (Claude's two links), the kit's import files, the generated override. */
function ownFiles(): [Name, string, string][] {
  const state = canon(stateRoot()) + path.sep,
    rules = path.join(antigravity.configDir(), "rules");
  return [
    ...configDirs().flatMap((d) => [path.join(d, "CLAUDE.md"), ...mdFiles(path.join(d, "rules"), { deep: true }).filter((f) => !canon(f).startsWith(state))].map((f): [Name, string, string] => ["claude", d, f])),
    ...codexHomes().map((h): [Name, string, string] => ["codex", h, path.join(h, "AGENTS.md")]),
    ...[...antigravity.userFiles(), ...mdFiles(rules).filter((f) => !path.basename(f).startsWith(`${NAME}-`))].map((f): [Name, string, string] => ["antigravity", antigravity.configDir(), f]),
  ];
}
export type Target = { platform: Name; homes: string[]; paths: string[] };
/** One target per file and platform: a hard-linked file once, with all its names. */
export function targets(): Target[] {
  const out = new Map<string, Target>();
  for (const [platform, home, p] of ownFiles().filter(([, , p]) => isFile(p))) {
    const { dev, ino } = fs.statSync(p, { bigint: true }),
      id = `${platform}:${dev}:${ino}`,
      t = out.get(id) ?? { platform, homes: [], paths: [] };
    if (!t.homes.includes(home)) t.homes.push(home);
    if (!t.paths.some((x) => canon(x) === canon(p))) t.paths.push(p);
    out.set(id, t);
  }
  return [...out.values()];
}

/** Keys of one file's sections in file order: "<platform>:<path>#<title>", ~n from the second of a title on. */
export function keysOf({ platform, paths }: Target): (title: string) => string {
  const seen = new Map<string, number>();
  return (title) => {
    const name = norm(title),
      nth = (seen.get(name) ?? 0) + 1;
    seen.set(name, nth);
    return `${filePrefix({ platform, paths })}${name}${nth > 1 ? `~${nth}` : ""}`;
  };
}
export const filePrefix = ({ platform, paths }: Pick<Target, "platform" | "paths">): string => `${platform}:${canon(paths[0]!)}#`;

/** start..end: its lines in the file, heading included. state against setup.json own_rules. */
export type Section = { key: string; target: Target; title: string; sha: string; text: string; start: number; end: number; recorded: string | null; state: "new" | "changed" | "answered" };
/** Every non-empty section of the files, in file order. */
export function ownSections(files: readonly Target[] = targets(), answers: Json = record().own_rules ?? {}): Section[] {
  return files.flatMap((target) => {
    const file = target.paths[0]!,
      keyOf = keysOf(target);
    let lines: string[];
    try {
      lines = readText(file).split("\n");
    } catch (e) {
      if (e instanceof TypeError) throw new Refusal(`${file} is not UTF-8 text`);
      throw e;
    }
    return spans(lines).flatMap(({ title, head, start: from, end }): Section[] => {
      const body = normLines(lines.slice(from, end)),
        start = head ?? from;
      if (!body.length) return [];
      const key = keyOf(title),
        text = lines
          .slice(start, end)
          .join("\n")
          .replace(/^\n+|\n+$/g, "");
      const sha = crypto.createHash("sha256").update(body.join(" ")).digest("hex"), // joined: a re-wrap is no change
        answer = answers[key];
      return [{ key, target, title, sha, text, start, end, recorded: answer?.answer ?? null, state: !answer ? "new" : answer.sha === sha ? "answered" : "changed" }];
    });
  });
}

// Tool names that are plain words (Read, Bash) read as prose: no signal.
const toolNames = (tools: Readonly<Record<string, readonly string[]>>): string[] =>
  Object.values(tools)
    .flat()
    .filter((n) => /_|[a-z][A-Z]/.test(n));
/** Names that belong to a platform. One that two platforms share signals only in a third one's file. */
const SIGNALS: Readonly<Record<Name, readonly string[]>> = {
  claude: [...toolNames(claude.tools), ".claude", "CLAUDE.md"],
  codex: [...toolNames(codex.tools), ".codex", "AGENTS.md", "AGENTS.override.md"],
  antigravity: [...toolNames(antigravity.tools), ".gemini", "AGENTS.md", "GEMINI.md"],
};
const esc = (s: string): string => s.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
const W = "\\p{L}\\p{N}_";
function signalsOf(text: string, platform: Name, models: RegExp): Json[] {
  const named = PLATFORMS.filter((p) => p !== platform).flatMap((other) =>
    [...new Set(SIGNALS[other])]
      .filter((n) => !SIGNALS[platform].includes(n) && new RegExp(`(?<![${W}])${esc(n)}(?![${W}-])`, "u").test(text))
      .sort(byText)
      .map((name) => ({ kind: "platform", platform: other, name })),
  );
  return [...named, ...[...new Set([...text.matchAll(models)].map((m) => m[1]!.toLowerCase()))].sort(byText).map((name) => ({ kind: "model", name }))];
}
/** Family names of the models routing trusts, not inside a path or file name. */
function modelPattern(): RegExp {
  const families = [...new Set(Object.keys(defaults("delegation-orchestrator")["route.trust"].value).map((m) => m.split("-")[0]!))].sort(byText);
  return new RegExp(`(?<![${W}./\\\\-])(${families.map(esc).join("|")})(?![${W}/\\\\]|\\.[${W}])`, "giu");
}

/** One row per section: {key, platform, paths, title, sha, text, recorded, state, signals, twins, rivals}. */
export function scan(): Json[] {
  const models = modelPattern(),
    files = targets(),
    kit = new Map(files.map((t) => [t, new Map(kitSections(t.paths[0]!).map((x) => [x.start, x.rule]))]));
  const rows = ownSections(files);
  return rows.map(({ target, start, end: _, ...r }) => {
    const rule = r.title ? kit.get(target)!.get(start) : undefined;
    return {
      ...r,
      platform: target.platform,
      paths: target.paths,
      signals: [...signalsOf(r.text, target.platform, models), ...(rule ? [{ kind: "kit", rule }] : [])],
      twins: rows.filter((o) => o.key !== r.key && o.sha === r.sha).map((o) => o.key),
      rivals: rows.filter((o) => r.title && norm(o.title) === norm(r.title) && o.sha !== r.sha).map((o) => o.key),
    };
  });
}
