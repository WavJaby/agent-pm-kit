import {
  candidates
} from "./chunk-E43IWXP2.mjs";
import {
  PLUGIN_ROOT
} from "./chunk-5IZVCS4I.mjs";
import {
  accountsFile,
  canonPath,
  nodeRun,
  pluginTools,
  stateRoot
} from "./chunk-2PWBDHSI.mjs";

// plugins/agent-pm-kit/lib/config.ts
import fs from "node:fs";
import path from "node:path";
var SKILLS = path.join(PLUGIN_ROOT, "skills");
var CONFIG_TOOL = pluginTools(PLUGIN_ROOT).configMjs;
var DEFAULTS = "config.defaults.json";
var nowS = () => Date.now() / 1e3;
var readJson = (f) => {
  try {
    const v = JSON.parse(fs.readFileSync(f, "utf8").replace(/^﻿/, ""));
    return v && typeof v === "object" && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
};
var skills = () => fs.readdirSync(SKILLS).filter((n) => fs.existsSync(path.join(SKILLS, n, DEFAULTS))).sort();
var defaults = (skill) => readJson(path.join(SKILLS, skill, DEFAULTS));
var userFile = (skill, state = stateRoot()) => path.join(state, skill, "config.json");
function kind(v) {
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
var isDict = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
var same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
var valid = (e, v) => {
  if (e.allow_null && v === null) return true;
  if (Array.isArray(e.value) && Array.isArray(e.choices)) return Array.isArray(v) && v.every((x) => e.choices.includes(x));
  if (e.integer) return isDict(v) === isDict(e.value) && (isDict(v) ? Object.values(v) : [v]).every((x) => Number.isInteger(x) && x >= (e.min ?? -Infinity));
  const typed = e.allow_off && isDict(v) && isDict(e.value) ? Object.values(v).every((x) => x === "off" || kind(x) !== null && same(["dict", kind(x)], kind(e.value))) : kind(v) !== null && same(kind(v), kind(e.value));
  return typed && (!Array.isArray(e.choices) || (isDict(v) ? Object.values(v) : [v]).every((x) => e.choices.includes(x)));
};
var merge = (d, v) => isDict(d) && isDict(v) ? { ...d, ...v } : v;
var TEMP = "_temp";
var live = (until, now = nowS()) => typeof until === "number" && until > now;
function address(d, addr) {
  if (Object.hasOwn(d, addr)) return [addr, null];
  const key = Object.keys(d).filter((k) => addr.startsWith(`${k}.`) && isDict(d[k].value)).sort((a, b) => b.length - a.length)[0];
  const sub = key === void 0 ? "" : addr.slice(key.length + 1);
  return sub ? [key, sub] : null;
}
var entryKey = (e, sub) => e.keys === "path" ? canonPath(sub) : sub;
function applyTemp(d, eff, addr, value) {
  const ks = address(d, addr);
  if (!ks) return null;
  const [key, sub] = ks;
  const cand = sub === null ? merge(eff[key], value) : { ...isDict(eff[key]) ? eff[key] : d[key].value, [sub]: value };
  return valid(d[key], cand) ? [key, cand] : null;
}
function temps(skill, state = stateRoot()) {
  const t = readJson(userFile(skill, state))[TEMP];
  return isDict(t) ? Object.entries(t).filter(([, r]) => isDict(r) && "value" in r).map(([addr, r]) => ({ addr, value: r.value, until: r.until })) : [];
}
function permanent(skill, state = stateRoot()) {
  const d = defaults(skill), u = readJson(userFile(skill, state));
  return Object.fromEntries(Object.entries(d).map(([k, e]) => [k, k in u && valid(e, u[k]) ? merge(e.value, u[k]) : e.value]));
}
function effective(skill, now = nowS(), state = stateRoot()) {
  const d = defaults(skill), eff = permanent(skill, state);
  for (const { addr, value, until } of temps(skill, state)) {
    const r = live(until, now) ? applyTemp(d, eff, addr, value) : null;
    if (r) eff[r[0]] = r[1];
  }
  return eff;
}
function activeTemps(now = nowS()) {
  return Object.fromEntries(
    skills().flatMap(
      (s) => temps(s).filter((t) => live(t.until, now)).map((t) => [`${s}:${t.addr}`, { value: t.value, until: t.until }])
    )
  );
}
function forFamily(v, fam, runtime) {
  const d = v.default;
  const e = fam && fam in v ? v[fam] : d;
  const r = fam && runtime ? v[`${fam}:${runtime}`] : void 0;
  if (r === "off" || r === void 0 && e === "off") return null;
  const base = isDict(e) && isDict(d) ? { ...d, ...e } : e;
  if (r === void 0) return base;
  return isDict(r) && isDict(d) ? { ...isDict(base) ? base : d, ...r } : r;
}
function changed(skill, now = nowS(), state = stateRoot()) {
  const d = defaults(skill), eff = effective(skill, now, state);
  return Object.keys(d).filter((k) => JSON.stringify(eff[k]) !== JSON.stringify(d[k].value)).map((k) => [k, eff[k], d[k].value]);
}
function accountPolicies() {
  const listed = readJson(accountsFile()).accounts ?? {};
  return candidates().filter((c) => c.acct).map((c) => ({ name: c.name, acct: c.acct, ...listed[c.acct] ?? {} }));
}
function policyOf(entry = {}, now = nowS()) {
  const policy = entry.policy || "pace";
  if (entry.policy_until === void 0 || entry.policy_until === null) return { policy };
  const until = entry.policy_until;
  return live(until, now) ? { policy, until, ...entry.policy_end ? { end: entry.policy_end } : {} } : { policy: "pace" };
}
function localWhen(ts, now = nowS()) {
  if (typeof ts !== "number") return String(ts);
  const t = new Date(ts * 1e3), n = new Date(now * 1e3);
  const p2 = (x) => String(x).padStart(2, "0");
  const hm = `${p2(t.getHours())}:${p2(t.getMinutes())}`;
  return t.toDateString() === n.toDateString() ? hm : `${t.getFullYear()}-${p2(t.getMonth() + 1)}-${p2(t.getDate())} ${hm}`;
}
function activeOverrides(now = nowS()) {
  const listed = readJson(accountsFile()).accounts ?? {};
  const out = {};
  for (const c of candidates().filter((x) => x.acct)) {
    const e = listed[c.acct] ?? {};
    const p = policyOf(e, now);
    if (p.until !== void 0) out[c.name] = p;
    if (live(e.reset_at, now)) out[`reset-at:${c.name}`] = { until: e.reset_at };
  }
  return out;
}
function storedKey() {
  return JSON.stringify({ config: skills().map((s) => [s, readJson(userFile(s))]), accounts: accountPolicies().map(({ reset_ref, acct, ...a }) => a) });
}
var END_TEXT = { "7d_reset": " (7d reset)", even: " (even rate or 7d reset)" };
var endText = (end, win = "7d") => end === "7d_reset" ? ` (${win} reset)` : end === "even" ? ` (even rate or ${win} reset)` : "";
function localDate(now = nowS()) {
  const d = new Date(now * 1e3);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
var endsText = (ends, now = nowS()) => `${typeof ends === "string" && ends < localDate(now) ? "ended" : "ends"} ${ends}`;
function configLine(now = nowS()) {
  const parts = [];
  for (const s of skills()) {
    const c = changed(s, now);
    if (c.length) parts.push(`${s} ${c.map(([k, v, d]) => `${k}=${JSON.stringify(v)} (default ${JSON.stringify(d)})`).join(", ")}`);
  }
  const tmp = Object.entries(activeTemps(now)).map(([a, t]) => `${a.split(":")[1]}=${JSON.stringify(t.value)} until ${localWhen(t.until, now)}`);
  const accts = accountPolicies().map((a) => {
    const p = policyOf(a, now);
    return [`${a.name} (${a.acct})`, p.policy, p.until !== void 0 && `until ${localWhen(p.until, now)}${END_TEXT[p.end] ?? ""}`, live(a.reset_at, now) && `reset-at ${localWhen(a.reset_at, now)}`, a.plan && `plan ${a.plan}`, a.t3_provider && `provider ${a.t3_provider}`, a.ends && endsText(a.ends, now)].filter(Boolean).join(" ");
  });
  const out = [];
  if (parts.length) out.push(`config (non-default): ${parts.join("; ")}`);
  if (tmp.length) out.push(`temporary: ${tmp.join(", ")}`);
  if (accts.length) out.push(`account policies: ${accts.join("; ")}`);
  return out.length ? `${out.join(". ")}. Change with \`${nodeRun(CONFIG_TOOL, "set|accounts")}\`.` : "";
}

export {
  readJson,
  skills,
  defaults,
  userFile,
  isDict,
  valid,
  TEMP,
  live,
  address,
  entryKey,
  applyTemp,
  temps,
  permanent,
  effective,
  activeTemps,
  forFamily,
  changed,
  policyOf,
  localWhen,
  activeOverrides,
  storedKey,
  endText,
  localDate,
  endsText,
  configLine
};
//# sourceMappingURL=chunk-NNQ42KBT.mjs.map
