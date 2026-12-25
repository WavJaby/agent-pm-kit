// SPDX-License-Identifier: MIT
// own-rules apply: the person's answers per section. shared | pm | worker moves it into <state>/rules/<audience>/<slug>.md, from where setup delivers it to every platform; any other answer leaves it where it is. Every answer is recorded in setup.json own_rules, so an unchanged section is asked about once.
import fs from "node:fs";
import path from "node:path";
import { isDict } from "./config.ts";
import { type Section, type Target, filePrefix, keysOf, ownSections, targets } from "./own-rules.ts";
import { setup as antigravity } from "./platform/antigravity-setup.ts";
import { setup as codex } from "./platform/codex-setup.ts";
import { Refusal, allOrNothing, backupFiles, canon, cutLines, message, norm, present, readText, record, recordFile, withRecordLock, writeRecord, writeSet, type Json, type Plan } from "./setup-files.ts";
import { platformRecord, syncPlatform } from "./setup-platform.ts";
import { installedPath, kitStems, pickKeep, recordedModules, rulesLinked, sharedDelivered } from "./setup-rules.ts";

const MOVES = ["shared", "pm", "worker"],
  STAYS = ["platform", "model", "contradicts", "stays"];
/** sha: the text the person saw. slug: name of the rule file a move writes. from: key of the section whose text replaces this one (a contradiction the person settled); it goes to that one's file. */
type Answer = { sha: string; answer: string; slug?: string; from?: string };
type Move = { rule: string; rows: Section[]; text: string };

function readAnswers(file: string): Record<string, Answer> {
  let doc: unknown;
  try {
    doc = JSON.parse(readText(file));
  } catch (e) {
    throw new Refusal(`--answers ${file}: ${message(e)}`);
  }
  if (!isDict(doc) || !Object.values(doc).every(isDict)) throw new Refusal(`--answers ${file}: want {"<key>": {"sha", "answer", "slug"?, "from"?}}`);
  return doc as Record<string, Answer>;
}

/** Why a rule file of that audience would not load where this section loads now; null = it would. */
function unreached({ platform, homes }: Target, audience: string): string | null {
  if (platform === "claude") {
    const bare = homes.filter((h) => !rulesLinked(h));
    return bare.length ? `the kit's rules are not linked into ${bare.join(", ")}` : null;
  }
  if (platformRecord(platform)?.choice !== "import") return `the kit's rules are not imported on ${platform}`;
  if (platform === "codex") {
    const ours = codex.owned().flatMap((f) => (f.status === "ours" ? [canon(f.path)] : [])),
      bare = homes.filter((h) => !ours.includes(canon(path.join(h, "AGENTS.override.md"))));
    if (bare.length) return `no override of setup's in ${bare.join(", ")}`;
  }
  return audience === "shared" || platformRecord(`${platform}-hooks`) ? null : `${audience}/ rules reach ${platform} through the kit's hooks, which are not installed there`;
}

/** What is wrong with the answers as they stand against the files; [] = none. */
function problems(answers: Readonly<Record<string, Answer>>, rows: ReadonlyMap<string, Section>): string[] {
  return Object.entries(answers).flatMap(([key, a]) => {
    const row = rows.get(key),
      bad = (why: string): string[] => [`${key}: ${why}`],
      moves = MOVES.includes(a.answer);
    if (!row) return bad("no such section now; scan again");
    if (a.sha !== row.sha) return bad("not the text the answer was given for (sha); scan and ask again");
    if (!moves && !STAYS.includes(a.answer)) return bad(`answer ${JSON.stringify(a.answer)}: want one of ${[...MOVES, ...STAYS].join(", ")}`);
    if (!moves) return a.slug !== undefined || a.from !== undefined ? bad(`slug and from go with ${MOVES.join(", ")}`) : [];
    if (a.from !== undefined) {
      const winner = answers[a.from];
      if (a.slug !== undefined || !winner || winner.from !== undefined || winner.answer !== a.answer) return bad("from: want the key of a section answered with the same move, and no slug");
    } else if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(a.slug ?? "")) return bad("a move needs a slug: a-z, 0-9 and single hyphens");
    const why = unreached(row.target, a.answer);
    return why ? bad(`would load no more: ${why}`) : [];
  });
}
/** One rule file per audience and slug: its sections in file order, equal ones once. */
function movesOf(answers: Readonly<Record<string, Answer>>, rows: readonly Section[]): Move[] {
  const groups = new Map<string, Section[]>();
  for (const r of rows) {
    const a = answers[r.key];
    if (!a || !MOVES.includes(a.answer)) continue;
    const rule = `${a.answer}/${a.slug ?? answers[a.from!]!.slug}`;
    groups.set(rule, [...(groups.get(rule) ?? []), r]);
  }
  const taken = [...kitStems(), "personal"]; // Antigravity's import file of that name carries the personal index
  return [...groups].map(([rule, group]) => {
    const texts = group.filter((r) => answers[r.key]!.from === undefined).filter((r, i, all) => all.findIndex((o) => o.sha === r.sha) === i),
      twice = texts.find((r) => texts.some((o) => o !== r && norm(o.title) === norm(r.title)));
    if (taken.includes(rule.split("/")[1]!)) throw new Refusal(`${rule}: the kit uses this name; take another slug`);
    if (present(installedPath(rule))) throw new Refusal(`${installedPath(rule)} exists; take another slug`);
    if (twice) throw new Refusal(`${rule}: two texts under the heading ${JSON.stringify(twice.title)}; the person picks one, the other gets "from"`);
    return { rule, rows: group, text: `${texts.map((r) => r.text).join("\n\n")}\n` };
  });
}
/** Each file without its moved sections, under every name it has. A symlink is followed: the write would replace the link. */
function cutsOf(moved: readonly Section[]): Plan {
  return [...new Set(moved.map((r) => r.target))].flatMap((t) => {
    const data = cutLines(
      t.paths[0]!,
      moved.filter((r) => r.target === t),
    );
    return t.paths.map((p) => [fs.realpathSync.native(p), data] as const);
  });
}
/** own_rules after the cuts. Rows of a section that is gone go; those of a file this session does not see (another CODEX_HOME) stay. */
function recordOf(answers: Readonly<Record<string, Answer>>, files: readonly Target[], left: readonly Section[]): Json {
  const old: Json = record().own_rules ?? {},
    at = new Date().toISOString(),
    unseen = Object.entries(old).filter(([k]) => !files.some((t) => k.startsWith(filePrefix(t))));
  const rows = files.flatMap((t) => {
    const keyOf = keysOf(t); // again: a cut renumbers the sections that share its title
    return left
      .filter((r) => r.target === t)
      .map((r): [string, Json | undefined] => {
        const a = answers[r.key];
        return [keyOf(r.title), a ? { sha: a.sha, answer: a.answer, at } : old[r.key]];
      })
      .filter(([, row]) => row !== undefined);
  });
  return Object.fromEntries([...unseen, ...rows]);
}

/** Codex's override and Antigravity's import files follow the moved rules, then the record is written; all of it or nothing. -> Antigravity's total. Caller holds the record's lock. */
function deliver(own_rules: Json, moved: boolean): Json {
  const mods = recordedModules(),
    imported = moved ? [codex, antigravity].filter((p) => platformRecord(p.name)?.choice === "import") : [],
    checks = imported.map((p) => p.check(mods, pickKeep(null, mods))),
    conflicts = checks.flatMap((c) => c.conflicts);
  if (conflicts.length) throw new Refusal(`${conflicts.map((c) => `${c.path}: ${c.detail}`).join("; ")}; nothing written`);
  return allOrNothing(
    imported.flatMap((p) => p.owned().map((f) => f.path)),
    () => {
      for (const p of imported) syncPlatform(p, sharedDelivered(mods));
      writeRecord({ ...record(), own_rules });
      return Object.assign({}, ...checks.map((c) => c.report));
    },
  );
}

/** Moves and records what the answers file says; without write only says what it would do. A section no answer names is never touched: also_in lists those that repeat or contradict a moved one. */
export function applyAnswers(file: string, write: boolean): Json {
  const answers = readAnswers(file);
  const step = (): Json => {
    const files = targets(),
      rows = ownSections(files),
      bad = problems(answers, new Map(rows.map((r) => [r.key, r])));
    if (bad.length) throw new Refusal(`${bad.join("\n  ")}\nnothing written`);
    const moves = movesOf(answers, rows),
      moved = moves.flatMap((m) => m.rows),
      left = rows.filter((r) => !moved.includes(r));
    const out = {
      moves: moves.map((m) => ({
        to: installedPath(m.rule),
        cut: m.rows.map((r) => ({ title: r.title, paths: r.target.paths })),
        also_in: left.filter((r) => m.rows.some((o) => o.sha === r.sha || (r.title && norm(o.title) === norm(r.title)))).map((r) => r.key),
      })),
      stay: Object.entries(answers)
        .filter(([, a]) => STAYS.includes(a.answer))
        .map(([key, a]) => ({ key, answer: a.answer })),
    };
    if (!write) return { written: false, ...out };
    const plan: Plan = [...moves.map((m) => [installedPath(m.rule), m.text] as const), ...cutsOf(moved)],
      names = plan.map(([p]) => p),
      backup = moves.length ? { backup: backupFiles(names) } : {};
    const totals = allOrNothing([...names, recordFile()], () => {
      writeSet(plan);
      return deliver(recordOf(answers, files, left), moves.length > 0);
    });
    return { written: true, ...backup, ...out, ...totals };
  };
  return write ? withRecordLock(step) : step();
}
