// SPDX-License-Identifier: MIT
// Model ids this host can start, from the platforms' own lists; no config key overrides them.
// Source per platform: T3's provider cache first (~/.t3/caches/<providerInstanceId>.json, refreshed by T3 itself).
//   codex fallback: models_cache.json of every Codex home, which codex refreshes; ids with visibility `hide` left out.
//   antigravity fallback: the `agy models` cache, <state>/routing/agy-models.json {fetched, models}: a network call of a few seconds, re-read by rank and offer when older than CLI_CACHE_S.
//   claude: the T3 cache alone; without it Claude is unfiltered. Claude ids never come from the codex or agy lists.
//   grok: the T3 cache first (T3 provider `cursor`, grok and composer ids only, effort levels from capabilities), else the `grok models` cache (<state>/routing/grok-models.json, effort level `medium`). A missing list is no fault: most hosts have no Grok.
// Order in a family = parsed version, the newest first: no list documents its order.
// <state>/routing/notices.json {new_models, reminded, seen}: what the PM session note has still to say (route.ts sessionNotices).
import fs from "node:fs";
import path from "node:path";
import { readJson } from "../config.ts";
import { writeFileAtomic } from "../lockfile.ts";
import { codexHomes, home, stateRoot } from "../paths.ts";
import { AgyError, runAgy } from "../platform/antigravity-cli.ts";
import { agyPath } from "../platform/antigravity-setup.ts";
import { grokPath } from "../platform/grok-setup.ts";
import { isObj, offeredFamily } from "../quota/parse.ts";
import { runBounded } from "../run-tool-core.ts";
import { cmdArgv } from "../which.ts";
import { PROVIDERS, harnessOf, modelKey } from "./log.ts";
import type { Offer } from "./pick.ts";

const CLI_CACHE_S = 3600;
const GROK_TIMEOUT_S = 40;
const EFFORT_SUFFIX = /-(?:low|medium|high|xhigh|max)$/; // agy lists one id per effort

export type CliOfferHarness = "antigravity" | "grok";
export const CLI_OFFER_HARNESSES: readonly CliOfferHarness[] = ["antigravity", "grok"];

/** A CLI offer refresh failed (binary missing, timeout, non-zero exit, or no usable id). */
export class OfferError extends Error {}

const stateFile = (name: string): string => path.join(stateRoot(), "routing", name);
const noticesFile = (): string => stateFile("notices.json");
/** Atomic; makes the directory. */
export function writeJson(file: string, v: object): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  writeFileAtomic(file, `${JSON.stringify(v, null, 2)}\n`);
}
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x) => typeof x === "string") : []);
/** Slugs of a provider's `models` list. */
const slugs = (file: string, keep: (m: Record<string, any>) => boolean = () => true): string[] => {
  const { models } = readJson(file);
  return Array.isArray(models) ? models.filter((m) => isObj(m) && typeof m.slug === "string" && keep(m)).map((m) => m.slug) : [];
};

/** Effort levels per model of a provider cache: the options of its effort descriptor; a model without one has none. */
function effortLevels(file: string, optionIds: readonly string[]): [string, string[]][] {
  const { models } = readJson(file);
  return (Array.isArray(models) ? models : []).flatMap((m): [string, string[]][] => {
    if (!isObj(m) || typeof m.slug !== "string") return [];
    const list: unknown = (m.capabilities as Record<string, unknown> | undefined)?.optionDescriptors,
      effort = (Array.isArray(list) ? list : []).find((d) => isObj(d) && optionIds.includes(d.id as string));
    return [[modelKey(m.slug), strings((Array.isArray(effort?.options) ? effort.options : []).map((o: unknown) => (isObj(o) ? o.id : null)))]];
  });
}

/** Harness -> the ids of its T3 provider caches; a harness without any is absent. levels: filled with the Grok models' effort levels. */
function t3Lists(levels: Record<string, string[]> = {}): Map<string, string[]> {
  const dir = path.join(home(), ".t3", "caches"),
    out = new Map<string, string[]>();
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return out;
  }
  for (const name of names.filter((n) => n.endsWith(".json") && !n.startsWith(".")).sort()) {
    const provider = PROVIDERS.find(([prefix]) => name.startsWith(prefix)),
      harness = provider?.[1],
      ids = harness ? slugs(path.join(dir, name)) : [];
    if (provider && harness === "grok") for (const [model, list] of effortLevels(path.join(dir, name), provider[2])) levels[model] = [...new Set([...(levels[model] ?? []), ...list])];
    if (harness && ids.length) out.set(harness, [...(out.get(harness) ?? []), ...ids]);
  }
  return out;
}

/** Ids with a family; Claude's only from its own list. */
const others = (ids: readonly string[]): string[] => ids.filter((i) => !i.toLowerCase().startsWith("claude") && offeredFamily(i));
const grokOnly = (ids: readonly string[]): string[] => others(ids).filter((i) => harnessOf(modelKey(i), "") === "grok");

async function runGrokModels(boundS = GROK_TIMEOUT_S): Promise<string> {
  const grok = grokPath();
  if (!grok) throw new OfferError("grok not found (tools.json, PATH, ~/.grok/bin)");
  const argv = cmdArgv(grok, ["models"]);
  if (!argv) throw new OfferError("grok not runnable (a quote or % in a path)");
  const r = await runBounded(argv, { cwd: home(), timeoutMs: boundS * 1000, windowsVerbatimArguments: argv[0] !== grok });
  if (r.timedOut) throw new OfferError(`grok did not finish within ${boundS} s`);
  if (r.error !== null) throw new OfferError(`grok not runnable (${r.error})`);
  if (r.status !== 0) throw new OfferError(`grok exit ${r.status}`);
  return r.stdout;
}

type CliOfferSpec = {
  cliName: string;
  cacheName: string;
  triedName: string;
  installed: () => boolean;
  fetch: () => Promise<string[]>;
  usable: (ids: readonly string[]) => string[];
};

const CLI_OFFERS: Readonly<Record<CliOfferHarness, CliOfferSpec>> = {
  antigravity: {
    cliName: "agy",
    cacheName: "agy-models.json",
    triedName: "agy-models-tried.json",
    installed: () => agyPath() !== null,
    fetch: async () => {
      let out: string;
      try {
        out = await runAgy((log) => ["--log-file", log, "models"], "agy-models.log"); // --log-file is agy's own flag: `models` takes none
      } catch (e) {
        if (e instanceof AgyError) throw new OfferError(e.message);
        throw e;
      }
      return [
        ...new Set(
          out
            .split(/\r?\n/)
            .filter((l) => l.includes("\t"))
            .map((l) => l.split("\t")[0]!.trim().replace(EFFORT_SUFFIX, "")),
        ),
      ]; // a line without a tab is progress text
    },
    usable: others,
  },
  grok: {
    cliName: "grok",
    cacheName: "grok-models.json",
    triedName: "grok-models-tried.json",
    installed: () => grokPath() !== null,
    fetch: async () => {
      const out = await runGrokModels();
      return [
        ...new Set(
          out
            .split(/\r?\n/)
            .map((l) => /^\s*[*-]\s+([A-Za-z0-9][A-Za-z0-9._-]*)/.exec(l)?.[1] ?? null)
            .filter((id): id is string => id !== null),
        ),
      ];
    },
    usable: grokOnly,
  },
};

export const offerCache = (harness: CliOfferHarness): string => stateFile(CLI_OFFERS[harness].cacheName);
export const offerInstalled = (harness: CliOfferHarness): boolean => CLI_OFFERS[harness].installed();

/** The cached CLI model list for harness; fetched null = none readable. */
export function offerCached(harness: CliOfferHarness): { ids: string[]; fetched: number | null } {
  const { models, fetched } = readJson(offerCache(harness));
  return Array.isArray(models) && Number.isInteger(fetched) ? { ids: strings(models), fetched } : { ids: [], fetched: null };
}

/** Runs the harness's `models` CLI and caches its ids -> their count. OfferError, cache untouched, when absent, fails or lists no usable id. */
export async function refreshOffer(harness: CliOfferHarness): Promise<number> {
  const spec = CLI_OFFERS[harness];
  const ids = await spec.fetch();
  if (!spec.usable(ids).length) throw new OfferError(`${spec.cliName} models listed no usable id`);
  writeJson(offerCache(harness), { fetched: Math.trunc(Date.now() / 1000), models: ids });
  return ids.length;
}

/** refreshOffer when the CLI is installed, T3 has no list for harness, and both the cached list and the last attempt are older than CLI_CACHE_S. The attempt has its own time: a failing CLI runs once per CLI_CACHE_S, not on every rank. */
export async function refreshStaleOffer(harness: CliOfferHarness, now = Date.now() / 1000): Promise<void> {
  const spec = CLI_OFFERS[harness];
  if (!spec.installed() || t3Lists().has(harness)) return;
  const tried = stateFile(spec.triedName);
  const times = [offerCached(harness).fetched, readJson(tried).t].filter((t) => typeof t === "number");
  if (times.length && now - Math.max(...times) < CLI_CACHE_S) return;
  writeJson(tried, { t: Math.trunc(now) });
  await refreshOffer(harness);
}

const version = (id: string): number[] =>
  id
    .split(/[-.]/)
    .filter((t) => /^\d+$/.test(t))
    .map(Number);
/** By version, a longer one above its prefix, then by id. */
function compare(a: string, b: string): number {
  const [x, y] = [version(a), version(b)],
    i = x.findIndex((v, k) => v !== y[k]);
  if (i >= 0) return y[i] === undefined ? 1 : x[i]! - y[i]!;
  return x.length - y.length || (a < b ? -1 : a > b ? 1 : 0);
}

/** The offer (ids per family, the newest first; listed = harnesses with a usable list) and the lists it lacks, derived from listed. */
export function discover(): { offer: Offer; missing: string[] } {
  const levels: Record<string, string[]> = {},
    t3 = t3Lists(levels),
    usable = (harness: string, fallback: () => string[]): string[] => others(t3.get(harness) ?? fallback());
  const codex = usable("codex", () => codexHomes().flatMap((h) => slugs(path.join(h, "models_cache.json"), (m) => m.visibility !== "hide"))),
    agy = usable("antigravity", () => offerCached("antigravity").ids),
    claude = (t3.get("claude-code") ?? []).filter((i) => offeredFamily(i)),
    grok = usable("grok", () => offerCached("grok").ids).filter((i) => harnessOf(modelKey(i), "") === "grok"); // paid plans also list other vendors' models
  if (!t3.has("grok")) for (const id of grok) levels[modelKey(id)] = ["medium"]; // grok models CLI lists no effort levels
  const ids: Record<string, string[]> = {};
  for (const id of [...new Set([...codex, ...agy, ...claude, ...grok])].sort((a, b) => compare(b, a))) (ids[offeredFamily(id)!] ??= []).push(id);
  const listed = (
    [
      ["codex", codex],
      ["antigravity", agy],
      ["claude-code", claude],
      ["grok", grok],
    ] as const
  )
    .filter(([, v]) => v.length)
    .map(([harness]) => harness);
  return {
    offer: { ids, listed, levels },
    missing: [...(listed.includes("codex") ? [] : ["codex (no T3 cache and no readable models_cache.json in a Codex home)"]), ...(listed.includes("antigravity") ? [] : ["antigravity (no T3 cache and no cached list: route.mjs offer --refresh)"])],
  };
}

/** reminded = key of the stale period last shown; seen null = before the first list. */
export type Notices = { new_models: string[]; reminded: string | null; seen: string[] | null };
export function readNotices(): Notices {
  const { new_models, reminded, seen } = readJson(noticesFile());
  return { new_models: strings(new_models), reminded: typeof reminded === "string" ? reminded : null, seen: Array.isArray(seen) ? strings(seen) : null };
}
export const writeNotices = (n: Notices): void => writeJson(noticesFile(), n);

/** n with the offered ids it has not seen added to new_models. The first list only fills seen. */
export function withNew(n: Notices): Notices {
  const ids = Object.values(discover().offer.ids).flat(),
    fresh = n.seen === null ? [] : ids.filter((i) => !n.seen!.includes(i));
  return ids.length ? { ...n, new_models: [...new Set([...n.new_models, ...fresh])], seen: [...new Set([...(n.seen ?? []), ...ids])].sort() } : n;
}
