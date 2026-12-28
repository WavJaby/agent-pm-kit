// SPDX-License-Identifier: MIT
// Per-skill config as hooks see it: shipped skills/<skill>/config.defaults.json ({key: {value, doc}}) + user <state>/<skill>/config.json ({key: value}).
// A user key the defaults lack, or a value of another type, is ignored.
// Temporary overrides: user key "_temp" {ADDR: {value, until}} applied while live(until).
// Account policy: policyOf is the one reader of an accounts.json entry's policy in force.
import fs from "node:fs";
import path from "node:path";
import { candidates } from "./account-core.ts";
import { accountsFile, canonPath, nodeRun, pluginTools, stateRoot } from "./paths.ts";
import { PLUGIN_ROOT } from "./plugin-root.ts";

const SKILLS = path.join(PLUGIN_ROOT, "skills");
const CONFIG_TOOL = pluginTools(PLUGIN_ROOT).configMjs;
const DEFAULTS = "config.defaults.json";
const nowS = () => Date.now() / 1000;

export const readJson = (f: string): any => {
  try {
    const v = JSON.parse(fs.readFileSync(f, "utf8").replace(/^﻿/, ""));
    return v && typeof v === "object" && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
};

/** Skills that ship a config, sorted. */
export const skills = (): string[] =>
  fs
    .readdirSync(SKILLS)
    .filter((n) => fs.existsSync(path.join(SKILLS, n, DEFAULTS)))
    .sort();
export const defaults = (skill: string): any => readJson(path.join(SKILLS, skill, DEFAULTS));
export const userFile = (skill: string, state = stateRoot()): string => path.join(state, skill, "config.json");

/** Type class: number | bool | str | ["list", kinds...] | ["dict", kind] (values share one kind, keys free); null otherwise. */
export function kind(v: any): any {
  if (typeof v === "boolean") return "bool";
  if (typeof v === "number") return "number";
  if (typeof v === "string") return "str";
  if (Array.isArray(v)) return ["list", ...v.map(kind)];
  if (v && typeof v === "object") {
    const ks = [...new Set(Object.values(v).map((x) => JSON.stringify(kind(x))))];
    return ks.length <= 1 ? ["dict", ...ks.map((k) => JSON.parse(k))] : null;
  }
  return null;
}
export const isDict = (v: any): v is Record<string, any> => v !== null && typeof v === "object" && !Array.isArray(v);
// v keeps the default's kind; an entry shipped with allow_off also takes "off" as any dict entry; allow_null also takes null (whole key off).
const same = (a: any, b: any): boolean => JSON.stringify(a) === JSON.stringify(b);
// choices: each element of a list (any length), each dict value or the scalar must be one of them.
// integer (+ min): a number, or a dict of numbers where the default is a dict, each a whole number >= min. An empty dict is valid: kind() reads no kind from it.
export const valid = (e: any, v: any): boolean => {
  if (e.allow_null && v === null) return true;
  if (Array.isArray(e.value) && Array.isArray(e.choices)) return Array.isArray(v) && v.every((x) => e.choices.includes(x));
  if (e.integer) return isDict(v) === isDict(e.value) && (isDict(v) ? Object.values(v) : [v]).every((x) => Number.isInteger(x) && x >= (e.min ?? -Infinity));
  const typed = e.allow_off && isDict(v) && isDict(e.value) ? Object.values(v).every((x) => x === "off" || (kind(x) !== null && same(["dict", kind(x)], kind(e.value)))) : kind(v) !== null && same(kind(v), kind(e.value));
  return typed && (!Array.isArray(e.choices) || (isDict(v) ? Object.values(v) : [v]).every((x) => e.choices.includes(x)));
};
// A dict override replaces only the entries it names (one family's bands, not all); any other value (including null) replaces whole.
const merge = (d: any, v: any): any => (isDict(d) && isDict(v) ? { ...d, ...v } : v);

export const TEMP = "_temp"; // user-file key holding temporary overrides

/** An end still ahead (a number after now); anything else reads expired. Also the account policy_until rule. */
export const live = (until: any, now = nowS()): boolean => typeof until === "number" && until > now;

/** ADDR -> [key, sub] (sub null for KEY itself; KEY.SUB = one entry of a dict-valued key); null when unknown. */
export function address(d: Record<string, any>, addr: string): [string, string | null] | null {
  if (Object.hasOwn(d, addr)) return [addr, null];
  // longest key first: an entry name may hold dots (route.trust.gpt-6.2-sol)
  const key = Object.keys(d)
    .filter((k) => addr.startsWith(`${k}.`) && isDict(d[k].value))
    .sort((a, b) => b.length - a.length)[0];
  const sub = key === undefined ? "" : addr.slice(key.length + 1);
  return sub ? [key!, sub] : null;
}

/** A dict entry name as stored: a `keys: "path"` entry names a project path, kept in its canonical form (paths.ts canonPath), so one project has one entry. */
export const entryKey = (e: any, sub: string): string => (e.keys === "path" ? canonPath(sub) : sub);

/** eff with one temporary override applied -> [key, new value]; null when addr is unknown or the result loses the key's type. */
export function applyTemp(d: Record<string, any>, eff: Record<string, any>, addr: string, value: any): [string, any] | null {
  const ks = address(d, addr);
  if (!ks) return null;
  const [key, sub] = ks;
  const cand = sub === null ? merge(eff[key], value) : { ...(isDict(eff[key]) ? eff[key] : d[key].value), [sub]: value };
  return valid(d[key], cand) ? [key, cand] : null;
}

/** [{addr, value, until}] as stored under _temp (malformed rows skipped). */
export function temps(skill: string, state = stateRoot()): { addr: string; value: any; until: any }[] {
  const t = readJson(userFile(skill, state))[TEMP];
  return isDict(t)
    ? Object.entries(t)
        .filter(([, r]) => isDict(r) && "value" in r)
        .map(([addr, r]) => ({ addr, value: r.value, until: r.until }))
    : [];
}

/** {key: value} with the user's valid permanent overrides applied (no temporary ones). */
export function permanent(skill: string, state = stateRoot()): Record<string, any> {
  const d: Record<string, any> = defaults(skill),
    u: Record<string, any> = readJson(userFile(skill, state));
  return Object.fromEntries(Object.entries(d).map(([k, e]) => [k, k in u && valid(e, u[k]) ? merge(e.value, u[k]) : e.value]));
}

/** permanent(), then the live temporary overrides in file order. */
export function effective(skill: string, now = nowS(), state = stateRoot()): Record<string, any> {
  const d = defaults(skill),
    eff = permanent(skill, state);
  for (const { addr, value, until } of temps(skill, state)) {
    const r = live(until, now) ? applyTemp(d, eff, addr, value) : null;
    if (r) eff[r[0]] = r[1];
  }
  return eff;
}

/** Live temporary overrides of every skill at now: {"skill:addr": {value, until}}. One that has passed is absent, so two of these maps differ by its expiry. */
export function activeTemps(now = nowS()): Record<string, { value: any; until: any }> {
  return Object.fromEntries(
    skills().flatMap((s) =>
      temps(s)
        .filter((t) => live(t.until, now))
        .map((t) => [`${s}:${t.addr}`, { value: t.value, until: t.until }]),
    ),
  );
}

/** Per-family value of a `default` + family-entries key: family entry else `default`, a dict entry's missing sub-keys from `default`; null = "off".
 *  runtime (e.g. "native"): an entry `<fam>:<runtime>` goes first, its missing sub-keys from the family's value. */
export function forFamily(v: Record<string, any>, fam: string | null, runtime?: string): any {
  const d = v.default;
  const e = fam && fam in v ? v[fam] : d;
  const r = fam && runtime ? v[`${fam}:${runtime}`] : undefined;
  if (r === "off" || (r === undefined && e === "off")) return null;
  const base = isDict(e) && isDict(d) ? { ...d, ...e } : e;
  if (r === undefined) return base;
  return isDict(r) && isDict(d) ? { ...(isDict(base) ? base : d), ...r } : r;
}

/** [[key, value, default]] of the effective values that differ from the shipped ones. */
export function changed(skill: string, now = nowS(), state = stateRoot()): [string, any, any][] {
  const d = defaults(skill),
    eff = effective(skill, now, state);
  return Object.keys(d)
    .filter((k) => JSON.stringify(eff[k]) !== JSON.stringify(d[k].value))
    .map((k): [string, any, any] => [k, eff[k], d[k].value]);
}

/** Every logged-in account: name (= tools/accounts.mjs NAME), acct (12 hex) + its accounts.json entry as stored; unlisted -> name + acct only. */
export function accountPolicies(): any[] {
  const listed = readJson(accountsFile()).accounts ?? {};
  return candidates()
    .filter((c) => c.acct)
    .map((c) => ({ name: c.name, acct: c.acct, ...(listed[c.acct as string] ?? {}) }));
}

/** Stored entry -> policy in force at now (epoch s): {policy}, or {policy, until} while an override is live (+ end: "7d_reset" or "even" when tools/config.mjs set it to the account's 7 d reset; the sampler removes it at an earlier window reset, or for "even" at stop's even rate). policy_until at or before now, or not a number, reads pace: a burn must not persist on a bad end. */
export function policyOf(entry: any = {}, now = nowS()): any {
  const policy = entry.policy || "pace"; // an unknown name is returned as stored
  if (entry.policy_until === undefined || entry.policy_until === null) return { policy };
  const until = entry.policy_until;
  return live(until, now) ? { policy, until, ...(entry.policy_end ? { end: entry.policy_end } : {}) } : { policy: "pace" };
}

/** Epoch s -> local HH:MM, the date added when it is not today (as tools/config.mjs local_when). Not a number: shown as-is. */
export function localWhen(ts: any, now = nowS()): string {
  if (typeof ts !== "number") return String(ts);
  const t = new Date(ts * 1000),
    n = new Date(now * 1000);
  const p2 = (x: number): string => String(x).padStart(2, "0");
  const hm = `${p2(t.getHours())}:${p2(t.getMinutes())}`;
  return t.toDateString() === n.toDateString() ? hm : `${t.getFullYear()}-${p2(t.getMonth() + 1)}-${p2(t.getDate())} ${hm}`;
}

/** Live overrides at now: {name: {policy, until, end?}} + live early resets {"reset-at:name": {until}} (config.mjs --reset-at). One that has passed or was removed is absent, so two of these maps differ by its end.
 * Time rule only: the ends at a 7 d window reset or stop's even rate are written into accounts.json by the sampler. */
export function activeOverrides(now = nowS()): Record<string, any> {
  const listed = readJson(accountsFile()).accounts ?? {};
  const out: Record<string, any> = {};
  for (const c of candidates().filter((x) => x.acct)) {
    const e = listed[c.acct as string] ?? {};
    const p = policyOf(e, now);
    if (p.until !== undefined) out[c.name] = p;
    if (live(e.reset_at, now)) out[`reset-at:${c.name}`] = { until: e.reset_at };
  }
  return out;
}

/** The stored user state the pace hook compares: the raw user config files + the raw account entries. An expiry is not stored, so it does not move this key; acct is shown, not stored; reset_ref is the sampler's bookkeeping (never shown), so its fill does not either. */
export function storedKey(): string {
  return JSON.stringify({ config: skills().map((s) => [s, readJson(userFile(s))]), accounts: accountPolicies().map(({ reset_ref, acct, ...a }) => a) });
}

/** Listing text of an override's end that is not a plain time (policy_end). */
export const END_TEXT: Readonly<Record<string, string>> = { "7d_reset": " (7d reset)", even: " (even rate or 7d reset)" };
export const endText = (end: string | undefined, win = "7d"): string => (end === "7d_reset" ? ` (${win} reset)` : end === "even" ? ` (even rate or ${win} reset)` : "");

/** Local date as YYYY-MM-DD: the form of an account's `ends`, so the two compare as text. */
export function localDate(now = nowS()): string {
  const d = new Date(now * 1000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** Listing text of the recorded last day of an account's subscription: `ends 2027-01-31`, `ended ...` from the day after. */
export const endsText = (ends: unknown, now = nowS()): string => `${typeof ends === "string" && ends < localDate(now) ? "ended" : "ends"} ${ends}`;

/** One line for the PM: non-default config values + each account's policy in force at now (`burn until 17:30`); "" when every value is default and no account is logged in. */
export function configLine(now = nowS()): string {
  const parts: string[] = [];
  for (const s of skills()) {
    const c = changed(s, now);
    if (c.length) parts.push(`${s} ${c.map(([k, v, d]) => `${k}=${JSON.stringify(v)} (default ${JSON.stringify(d)})`).join(", ")}`);
  }
  const tmp: string[] = Object.entries(activeTemps(now)).map(([a, t]) => `${a.split(":")[1]}=${JSON.stringify(t.value)} until ${localWhen(t.until, now)}`);
  const accts = accountPolicies().map((a) => {
    const p = policyOf(a, now);
    return [`${a.name} (${a.acct})`, p.policy, p.until !== undefined && `until ${localWhen(p.until, now)}${END_TEXT[p.end] ?? ""}`, live(a.reset_at, now) && `reset-at ${localWhen(a.reset_at, now)}`, a.plan && `plan ${a.plan}`, a.t3_provider && `provider ${a.t3_provider}`, a.ends && endsText(a.ends, now)]
      .filter(Boolean)
      .join(" ");
  });
  const out: string[] = [];
  if (parts.length) out.push(`config (non-default): ${parts.join("; ")}`);
  if (tmp.length) out.push(`temporary: ${tmp.join(", ")}`);
  if (accts.length) out.push(`account policies: ${accts.join("; ")}`);
  return out.length ? `${out.join(". ")}. Change with \`${nodeRun(CONFIG_TOOL, "set|accounts")}\`.` : "";
}
