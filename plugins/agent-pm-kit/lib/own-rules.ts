// SPDX-License-Identifier: MIT
// own-rules scan: the person's sections in every platform's global instruction files, with facts about each (twins, rivals, names of other platforms, models, kit text). Read-only; no verdicts.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { candidates } from "./account-core.ts";
import { defaults, readJson } from "./config.ts";
import { NAME, codexHomes, stateRoot } from "./paths.ts";
import * as antigravity from "./platform/antigravity.ts";
import * as claude from "./platform/claude.ts";
import * as codex from "./platform/codex.ts";
import { Refusal, byText, canon, isFile, mdFiles, norm, normLines, readText, record, spans, type Json } from "./setup-files.ts";
import { kitSections } from "./setup-rules.ts";

const PLATFORMS = ["claude", "antigravity", "codex"] as const;
type Name = (typeof PLATFORMS)[number];

/** Every Claude config dir: the discovered ones, then the config-links group's. */
function configDirs(): string[] {
  const links = readJson(path.join(stateRoot(), "config-links.json"));
  const dirs = [...candidates().map((c) => c.dir), links.primary, ...(Array.isArray(links.mirrors) ? links.mirrors : [])].filter((d) => typeof d === "string");
  return [...new Map(dirs.toReversed().map((d) => [canon(d), d])).values()].toReversed();
}
/** Files each platform loads globally that are the person's, present or not. Out: whatever resolves into the state root (Claude's two links), the kit's import files, the generated override. */
function ownFiles(): [Name, string][] {
  const state = canon(stateRoot()) + path.sep,
    rules = path.join(antigravity.configDir(), "rules");
  return [
    ...configDirs()
      .flatMap((d) => [path.join(d, "CLAUDE.md"), ...mdFiles(path.join(d, "rules"), { deep: true }).filter((f) => !canon(f).startsWith(state))])
      .map((f): [Name, string] => ["claude", f]),
    ...codexHomes().map((h): [Name, string] => ["codex", path.join(h, "AGENTS.md")]),
    ...[...antigravity.userFiles(), ...mdFiles(rules).filter((f) => !path.basename(f).startsWith(`${NAME}-`))].map((f): [Name, string] => ["antigravity", f]),
  ];
}
/** One target per file and platform: a hard-linked file once, with all its names. */
function targets(): { platform: Name; paths: string[] }[] {
  const out = new Map<string, { platform: Name; paths: string[] }>();
  for (const [platform, p] of ownFiles().filter(([, p]) => isFile(p))) {
    const { dev, ino } = fs.statSync(p, { bigint: true }),
      id = `${platform}:${dev}:${ino}`,
      t = out.get(id) ?? { platform, paths: [] };
    if (!t.paths.some((x) => canon(x) === canon(p))) t.paths.push(p);
    out.set(id, t);
  }
  return [...out.values()];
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

/** One row per non-empty section: {key "<platform>:<path>#<title>", platform, paths, title, sha, text, recorded, state new | changed | answered (setup.json own_rules), signals, twins, rivals}. */
export function scan(): Json[] {
  const models = modelPattern(),
    answers: Json = record().own_rules ?? {};
  const rows = targets().flatMap(({ platform, paths }) => {
    const file = paths[0]!,
      seen = new Map<string, number>();
    let lines: string[];
    try {
      lines = readText(file).split("\n");
    } catch (e) {
      if (e instanceof TypeError) throw new Refusal(`${file} is not UTF-8 text`);
      throw e;
    }
    const kit = new Map(kitSections(file).map((x) => [x.start, x.rule]));
    return spans(lines).flatMap(({ title, head, start, end }) => {
      const body = normLines(lines.slice(start, end)),
        name = norm(title),
        nth = (seen.get(name) ?? 0) + 1;
      if (!body.length) return [];
      seen.set(name, nth);
      const key = `${platform}:${canon(file)}#${name}${nth > 1 ? `~${nth}` : ""}`,
        text = lines
          .slice(head ?? start, end)
          .join("\n")
          .replace(/^\n+|\n+$/g, "");
      const sha = crypto.createHash("sha256").update(body.join(" ")).digest("hex"),
        answer = answers[key],
        rule = head === null ? undefined : kit.get(head); // joined: a re-wrap is no change
      return [{ key, platform, paths, title, sha, text, recorded: answer?.answer ?? null, state: !answer ? "new" : answer.sha === sha ? "answered" : "changed", signals: [...signalsOf(text, platform, models), ...(rule ? [{ kind: "kit", rule }] : [])] }];
    });
  });
  return rows.map((r) => ({
    ...r,
    twins: rows.filter((o) => o !== r && o.sha === r.sha).map((o) => o.key),
    rivals: rows.filter((o) => r.title && norm(o.title) === norm(r.title) && o.sha !== r.sha).map((o) => o.key),
  }));
}
