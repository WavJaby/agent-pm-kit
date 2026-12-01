// SPDX-License-Identifier: MIT
// Per-skill config as hooks see it: shipped skills/<skill>/config.defaults.json ({key: {value, doc}}) + user <state>/<skill>/config.json ({key: value}).
// Same files, same rule as scripts/_config.py (tests/test_parity.py holds the effective values equal): a user key the defaults lack, or a value of another type, is ignored.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { candidates } from "./account.mjs";
import { accountsFile, stateRoot } from "./paths.mjs";

const SKILLS = fileURLToPath(new URL("../skills/", import.meta.url));
const DEFAULTS = "config.defaults.json";

const readJson = (f) => {
  try {
    const v = JSON.parse(fs.readFileSync(f, "utf8").replace(/^﻿/, ""));
    return v && typeof v === "object" && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
};

/** Skills that ship a config, sorted. */
export const skills = () => fs.readdirSync(SKILLS).filter((n) => fs.existsSync(path.join(SKILLS, n, DEFAULTS))).sort();
export const defaults = (skill) => readJson(path.join(SKILLS, skill, DEFAULTS));
export const userFile = (skill) => path.join(stateRoot(), skill, "config.json");

/** Type class = _config.kind: number | bool | str | ["list", kinds...] | ["dict", kind] (values share one kind, keys free); null otherwise. */
export function kind(v) {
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
const isDict = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const valid = (d, v) => kind(v) !== null && JSON.stringify(kind(v)) === JSON.stringify(kind(d));
// A dict override replaces only the entries it names (one family's bands, not all); any other value replaces whole. Same as _config.merge.
const merge = (d, v) => (isDict(d) ? { ...d, ...v } : v);

/** {key: value} with the user's valid overrides applied. */
export function effective(skill) {
  const d = defaults(skill), u = readJson(userFile(skill));
  return Object.fromEntries(Object.entries(d).map(([k, e]) => [k, k in u && valid(e.value, u[k]) ? merge(e.value, u[k]) : e.value]));
}

/** [[key, value, default]] of the effective values that differ from the shipped ones. */
export function changed(skill) {
  const d = defaults(skill), eff = effective(skill);
  return Object.keys(d).filter((k) => JSON.stringify(eff[k]) !== JSON.stringify(d[k].value)).map((k) => [k, eff[k], d[k].value]);
}

/** Every logged-in account: name (= tools/accounts.py NAME) + its accounts.json entry; unlisted -> policy pace. */
export function accountPolicies() {
  const listed = readJson(accountsFile()).accounts ?? {};
  return candidates().filter((c) => c.acct).map((c) => ({ name: c.name, ...(listed[c.acct] ?? {}) }));
}

/** One line for the PM: non-default config values + each account's policy; "" when every value is default and no account is logged in. */
export function configLine() {
  const parts = [];
  for (const s of skills()) {
    const c = changed(s);
    if (c.length) parts.push(`${s} ${c.map(([k, v, d]) => `${k}=${JSON.stringify(v)} (default ${JSON.stringify(d)})`).join(", ")}`);
  }
  const accts = accountPolicies().map((a) => [a.name, a.policy ?? "pace", a.plan && `plan ${a.plan}`, a.t3_provider && `provider ${a.t3_provider}`].filter(Boolean).join(" "));
  const out = [];
  if (parts.length) out.push(`config (non-default): ${parts.join("; ")}`);
  if (accts.length) out.push(`account policies: ${accts.join("; ")}`);
  return out.length ? `${out.join(". ")}. Change with tools/config.py set|accounts.` : "";
}
