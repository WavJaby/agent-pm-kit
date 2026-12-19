// SPDX-License-Identifier: MIT
// Per-skill config as hooks see it: shipped skills/<skill>/config.defaults.json ({key: {value, doc}}) + user <state>/<skill>/config.json ({key: value}).
// Same files, same rule as scripts/_config.py (tests/test_parity.py holds the effective values equal): a user key the defaults lack, or a value of another type, is ignored.
// Temporary overrides: user key "_temp" {ADDR: {value, until}} applied while live(until), as _config.effective.
// Account policy: policyOf is the node reader of an accounts.json entry's policy in force; its twin is quota_lib.policy_of (same rule, tests/test_config.py and tests/test_config.mjs).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { candidates } from "./account-core.ts";
import { accountsFile, pluginTools, stateRoot, uvRun } from "./paths.ts";

const SKILLS = fileURLToPath(new URL("../skills/", import.meta.url));
const CONFIG_PY = pluginTools(path.resolve(SKILLS, "..")).configPy;
const DEFAULTS = "config.defaults.json";
const nowS = () => Date.now() / 1000;

const readJson = (f: string): any => {
  try {
    const v = JSON.parse(fs.readFileSync(f, "utf8").replace(/^﻿/, ""));
    return v && typeof v === "object" && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
};

/** Skills that ship a config, sorted. */
export const skills = (): string[] => fs.readdirSync(SKILLS).filter((n) => fs.existsSync(path.join(SKILLS, n, DEFAULTS))).sort();
export const defaults = (skill: string): any => readJson(path.join(SKILLS, skill, DEFAULTS));
export const userFile = (skill: string): string => path.join(stateRoot(), skill, "config.json");

/** Type class = _config.kind: number | bool | str | ["list", kinds...] | ["dict", kind] (values share one kind, keys free); null otherwise. */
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
const isDict = (v: any): v is Record<string, any> => v !== null && typeof v === "object" && !Array.isArray(v);
// = _config.valid_for: v keeps the default's kind; an entry shipped with allow_off also takes "off" as any dict entry;
const same = (a: any, b: any): boolean => JSON.stringify(a) === JSON.stringify(b);
// choices: each element of a list (any length), each dict value or the scalar must be one of them.
export const valid = (e: any, v: any): boolean => {
  if (Array.isArray(e.value) && Array.isArray(e.choices)) return Array.isArray(v) && v.every((x) => e.choices.includes(x));
  const typed = e.allow_off && isDict(v) && isDict(e.value)
    ? Object.values(v).every((x) => x === "off" || (kind(x) !== null && same(["dict", kind(x)], kind(e.value))))
    : kind(v) !== null && same(kind(v), kind(e.value));
  return typed && (!Array.isArray(e.choices) || (isDict(v) ? Object.values(v) : [v]).every((x) => e.choices.includes(x)));
};
// A dict override replaces only the entries it names (one family's bands, not all); any other value replaces whole. Same as _config.merge.
const merge = (d: any, v: any): any => (isDict(d) ? { ...d, ...v } : v);

const TEMP = "_temp";

/** = _config.live: an end still ahead (a number after now); anything else reads expired. Also the account policy_until rule. */
export const live = (until: any, now = nowS()): boolean => typeof until === "number" && until > now;

/** ADDR -> [key, sub] (sub null for KEY itself; KEY.SUB = one entry of a dict-valued key); null when unknown. = _config.address. */
function address(d: Record<string, any>, addr: string): [string, string | null] | null {
  if (addr in d) return [addr, null];
  const i = addr.lastIndexOf(".");
  const key = addr.slice(0, i);
  return i > 0 && key in d && isDict(d[key].value) ? [key, addr.slice(i + 1)] : null;
}

/** [{addr, value, until}] as stored under _temp (malformed rows skipped). = _config.temps. */
export function temps(skill: string): { addr: string; value: any; until: any }[] {
  const t = readJson(userFile(skill))[TEMP];
  return isDict(t) ? Object.entries(t).filter(([, r]) => isDict(r) && "value" in r).map(([addr, r]) => ({ addr, value: r.value, until: r.until })) : [];
}

/** {key: value} with the user's valid overrides applied, then the live temporary ones in file order. */
export function effective(skill: string, now = nowS()): Record<string, any> {
  const d: Record<string, any> = defaults(skill), u: Record<string, any> = readJson(userFile(skill));
  const eff: Record<string, any> = Object.fromEntries(Object.entries(d).map(([k, e]) => [k, k in u && valid(e, u[k]) ? merge(e.value, u[k]) : e.value]));
  for (const { addr, value, until } of temps(skill)) {
    const ks = live(until, now) ? address(d, addr) : null;
    if (!ks) continue;
    const [key, sub] = ks;
    const cand = sub === null ? merge(eff[key], value) : { ...eff[key], [sub]: value };
    if (valid(d[key], cand)) eff[key] = cand;
  }
  return eff;
}

/** Live temporary overrides of every skill at now: {"skill:addr": {value, until}}. One that has passed is absent, so two of these maps differ by its expiry. */
export function activeTemps(now = nowS()): Record<string, { value: any; until: any }> {
  return Object.fromEntries(skills().flatMap((s) => temps(s).filter((t) => live(t.until, now)).map((t) => [`${s}:${t.addr}`, { value: t.value, until: t.until }])));
}

/** Model families = quota_parse.PRICE keys (tests/test_parity.py holds them equal); family(model) = the first one the id contains, as quota_parse.family. */
export const FAMILIES = ["fable", "opus", "sonnet", "haiku"];
export const family = (model: unknown): string | null => FAMILIES.find((f) => String(model ?? "").toLowerCase().includes(f)) ?? null;

/** Per-family value of a `default` + family-entries key = _config.for_family: family entry else `default`, a dict entry's missing sub-keys from `default`; null = "off".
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
export function changed(skill: string, now = nowS()): [string, any, any][] {
  const d = defaults(skill), eff = effective(skill, now);
  return Object.keys(d).filter((k) => JSON.stringify(eff[k]) !== JSON.stringify(d[k].value)).map((k): [string, any, any] => [k, eff[k], d[k].value]);
}

/** Every logged-in account: name (= tools/accounts.py NAME), acct (12 hex) + its accounts.json entry as stored; unlisted -> name + acct only. */
export function accountPolicies(): any[] {
  const listed = readJson(accountsFile()).accounts ?? {};
  return candidates().filter((c) => c.acct).map((c) => ({ name: c.name, acct: c.acct, ...(listed[c.acct as string] ?? {}) }));
}

/** Stored entry -> policy in force at now (epoch s): {policy}, or {policy, until} while an override is live (+ end: "7d_reset" or "even" when tools/config.py set it to the account's 7 d reset; the sampler removes it at an earlier window reset, or for "even" at stop's even rate). policy_until at or before now, or not a number, reads pace: a burn must not persist on a bad end. */
export function policyOf(entry: any = {}, now = nowS()): any {
  const policy = entry.policy || "pace"; // an unknown name is returned as stored (= quota_lib.policy_of)
  if (entry.policy_until === undefined || entry.policy_until === null) return { policy };
  const until = entry.policy_until;
  return live(until, now) ? { policy, until, ...(entry.policy_end ? { end: entry.policy_end } : {}) } : { policy: "pace" };
}

/** Epoch s -> local HH:MM, the date added when it is not today (as tools/config.py local_when). Not a number: shown as-is. */
export function localWhen(ts: any, now = nowS()): string {
  if (typeof ts !== "number") return String(ts);
  const t = new Date(ts * 1000), n = new Date(now * 1000);
  const p2 = (x: number): string => String(x).padStart(2, "0");
  const hm = `${p2(t.getHours())}:${p2(t.getMinutes())}`;
  return t.toDateString() === n.toDateString() ? hm : `${t.getFullYear()}-${p2(t.getMonth() + 1)}-${p2(t.getDate())} ${hm}`;
}

/** Live overrides at now: {name: {policy, until, end?}} + live early resets {"reset-at:name": {until}} (config.py --reset-at). One that has passed or was removed is absent, so two of these maps differ by its end.
 * Time rule only: the ends at a 7 d window reset or stop's even rate are written into accounts.json by the sampler (quota_lib.end_at_window_reset, end_at_even_rate). */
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
    return [`${a.name} (${a.acct})`, p.policy, p.until !== undefined && `until ${localWhen(p.until, now)}${({ "7d_reset": " (7d reset)", even: " (even rate or 7d reset)" } as Record<string, string>)[p.end] ?? ""}`, live(a.reset_at, now) && `reset-at ${localWhen(a.reset_at, now)}`, a.plan && `plan ${a.plan}`, a.t3_provider && `provider ${a.t3_provider}`].filter(Boolean).join(" ");
  });
  const out: string[] = [];
  if (parts.length) out.push(`config (non-default): ${parts.join("; ")}`);
  if (tmp.length) out.push(`temporary: ${tmp.join(", ")}`);
  if (accts.length) out.push(`account policies: ${accts.join("; ")}`);
  return out.length ? `${out.join(". ")}. Change with \`${uvRun(CONFIG_PY, "set|accounts")}\`.` : "";
}
