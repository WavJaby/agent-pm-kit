// SPDX-License-Identifier: MIT
// settings/snippets.json merged into <config>/settings.json, each change recorded in setup.json "settings" so that remove undoes exactly those the person left alone.
import fs from "node:fs";
import path from "node:path";
import { isDeepStrictEqual as equal } from "node:util";
import { dumps } from "./config-tool.ts";
import { effective, forFamily, isDict } from "./config.ts";
import { moduleOn } from "./modules.ts";
import { stateRoot } from "./paths.ts";
import { PLUGIN_ROOT } from "./plugin-root.ts";
import { Refusal, canon, readBytes, readText, record, updateRecord, writeIfChanged, type Json } from "./setup-files.ts";
import { family } from "./quota/parse.ts";
import { configDirs, manifest } from "./setup-rules.ts";

type Op = { path: string[] } & ({ op: "set"; value: unknown } | { op: "append"; item: unknown } | { op: "take"; was: unknown; now: unknown });
type Report = { added: string[]; taken: Json[]; conflicts: Json[]; ops: Op[] };

const fileOf = (cfg: string): string => path.join(cfg, "settings.json");
const read = (cfg: string): Json => {
  const text = readText(fileOf(cfg));
  return text.trim() ? JSON.parse(text) : {};
};
const save = (cfg: string, s: Json): boolean => writeIfChanged(fileOf(cfg), `${JSON.stringify(s, null, 2)}\n`);

/** Objects recurse, arrays gain missing items, absent keys are set; a different scalar is a conflict unless its dotted path is in take. */
function merge(cur: Json, snip: Json, keys: string[], take: readonly string[], out: Report): void {
  for (const [k, v] of Object.entries(snip)) {
    const at = [...keys, k],
      dotted = at.join(".");
    if (!Object.hasOwn(cur, k)) {
      cur[k] = v;
      out.added.push(dotted);
      out.ops.push({ op: "set", path: at, value: v });
    } else if (isDict(v) && isDict(cur[k])) merge(cur[k], v, at, take, out);
    else if (Array.isArray(v) && Array.isArray(cur[k])) {
      for (const item of v.filter((x) => !cur[k].some((y: unknown) => equal(x, y)))) {
        cur[k].push(item);
        out.added.push(`${dotted}[]=${dumps(item)}`);
        out.ops.push({ op: "append", path: at, item });
      }
    } else if (!equal(cur[k], v)) {
      if (take.includes(dotted)) {
        out.taken.push({ path: dotted, was: cur[k], now: v });
        out.ops.push({ op: "take", path: at, was: cur[k], now: v });
        cur[k] = v;
      } else out.conflicts.push({ path: dotted, current: cur[k], snippet: v });
    }
  }
}

/** Merges the snippets (keys: a subset, [] = all). A key owned by a module that is off is skipped, and what setup wrote there before is undone. */
export function mergeSettings(cfg: string, keys: readonly string[], take: readonly string[]): Json {
  const snippets: Json = JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, "settings", "snippets.json"), "utf8")),
    missing = keys.filter((k) => !Object.hasOwn(snippets, k));
  if (missing.length) throw new Refusal(`no snippet for: ${missing.join(", ")}; have: ${Object.keys(snippets).join(", ")}`);
  const m = manifest(),
    owner = new Map(Object.entries(m).flatMap(([n, e]) => (e.settings_keys as string[]).map((k): [string, string] => [k, n])));
  const wanted = keys.length ? keys : Object.keys(snippets),
    off = wanted.filter((k) => owner.has(k) && !moduleOn(owner.get(k)!, stateRoot(), PLUGIN_ROOT, m));
  const undone = off.length ? revertSettings(cfg, off) : null;
  const existed = readBytes(fileOf(cfg)) !== null,
    cur = read(cfg),
    orig = structuredClone(cur),
    out: Report = { added: [], taken: [], conflicts: [], ops: [] };
  merge(cur, Object.fromEntries(wanted.filter((k) => !off.includes(k)).map((k) => [k, snippets[k]])), [], take, out);
  const changed = !equal(cur, orig) && save(cfg, cur),
    { ops, ...report } = out;
  if (ops.length)
    updateRecord((rec) => {
      const mine = rec.settings?.[canon(cfg)] ?? { created: !existed, ops: [] };
      return { ...rec, settings: { ...rec.settings, [canon(cfg)]: { ...mine, ops: [...mine.ops, ...ops] } } };
    });
  return { ...report, changed, ...(off.length ? { skipped: off.map((key) => ({ key, module: owner.get(key) })), off_reverted: undone } : {}) };
}

/** Undoes one recorded change where the value is still the one setup wrote. -> undone. */
function undo(cur: Json, op: Op): boolean {
  const k = op.path.at(-1)!,
    parent = op.path.slice(0, -1).reduce<any>((o, x) => (isDict(o) ? o[x] : undefined), cur);
  if (!isDict(parent) || !Object.hasOwn(parent, k)) return false;
  if (op.op === "append") {
    const i = Array.isArray(parent[k]) ? parent[k].findIndex((x: unknown) => equal(x, op.item)) : -1;
    if (i >= 0) parent[k].splice(i, 1);
    return i >= 0;
  }
  if (!equal(parent[k], op.op === "set" ? op.value : op.now)) return false;
  if (op.op === "set") delete parent[k];
  else parent[k] = op.was;
  return true;
}

/** Undoes setup's changes of cfg, newest first; only = the top-level keys to undo, the rest stays recorded. A settings.json setup made and that ends empty goes. */
export function revertSettings(cfg: string, only?: readonly string[]): { reverted: string[]; kept: string[] } {
  const out = { reverted: [] as string[], kept: [] as string[] },
    id = canon(cfg);
  if (!record().settings?.[id]) return out; // before the lock: it would create <state>
  updateRecord((rec) => {
    const mine: { created: boolean; ops: Op[] } | undefined = rec.settings?.[id];
    if (!mine) return rec;
    const due = (op: Op): boolean => !only || only.includes(op.path[0]!),
      rest = mine.ops.filter((op) => !due(op));
    if (only && rest.length === mine.ops.length) return rec;
    const cur = read(cfg),
      orig = structuredClone(cur);
    for (const op of mine.ops.filter(due).reverse()) out[undo(cur, op) ? "reverted" : "kept"].push(op.path.join(".") + (op.op === "append" ? `[]=${dumps(op.item)}` : ""));
    if (mine.created && equal(cur, {})) fs.rmSync(fileOf(cfg), { force: true });
    else if (!equal(cur, orig)) save(cfg, cur);
    const { [id]: _, ...others } = rec.settings,
      settings = rest.length ? { ...others, [id]: { ...mine, ops: rest } } : others,
      { settings: __, ...bare } = rec;
    return Object.keys(settings).length ? { ...bare, settings } : bare;
  });
  return out;
}

// ---- auto-compact window against the PM's context bands

// Claude Code compacts this many tokens before the window: 400K -> about 367K, 1M -> about 967K (code.claude.com/docs/en/model-config, "Compaction near 400K on a 1M model", read 2026-12-25).
const COMPACTS_BEFORE_K = 33;
/** Per config dir the windows its settings.json sets, thousand tokens: model null = the top-level autoCompactWindow, which counts for each model without its own. below = the families that compact before their stop band {family: {stop_k, window_k: the smallest window that reaches it}}; empty = nothing to change. No window or "auto" = Claude Code's own choice, never below here. Read-only. */
export function autoCompact(): Json {
  const bands: Json = effective("delegation-orchestrator")["context.bands_k"];
  const below = (window: unknown, families: readonly string[]): Json =>
    Object.fromEntries(
      families.flatMap((f) => {
        const stop: unknown = forFamily(bands, f)?.[2];
        return typeof window === "number" && typeof stop === "number" && window / 1000 - COMPACTS_BEFORE_K < stop ? [[f, { stop_k: stop, window_k: stop + COMPACTS_BEFORE_K }]] : [];
      }),
    );
  const row = (model: string | null, window: unknown, families: readonly string[]): Json => ({ model, window_k: typeof window === "number" ? window / 1000 : "auto", below: below(window, families) });
  return {
    bands_k: bands,
    dirs: configDirs().map((dir) => {
      const s = read(dir),
        own = Object.entries<any>(isDict(s.modelSettings) ? s.modelSettings : {}).filter(([, m]) => m?.autoCompactWindow !== undefined);
      return { dir, windows: [row(null, s.autoCompactWindow, Object.keys(bands)), ...own.map(([model, m]) => row(model, m.autoCompactWindow, [family(model) ?? "default"]))] };
    }),
  };
}
