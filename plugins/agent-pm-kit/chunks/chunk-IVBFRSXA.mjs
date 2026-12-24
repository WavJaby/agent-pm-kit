import {
  accountsFile,
  pluginTools,
  stateRoot,
  uvRun
} from "./chunk-7VRE7NCW.mjs";
import {
  candidates
} from "./chunk-XR26OA2H.mjs";

// plugins/agent-pm-kit/lib/config.ts
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
var SKILLS = fileURLToPath(new URL("../skills/", import.meta.url));
var CONFIG_PY = pluginTools(path.resolve(SKILLS, "..")).configPy;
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
var userFile = (skill) => path.join(stateRoot(), skill, "config.json");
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
  if (Array.isArray(e.value) && Array.isArray(e.choices)) return Array.isArray(v) && v.every((x) => e.choices.includes(x));
  const typed = e.allow_off && isDict(v) && isDict(e.value) ? Object.values(v).every((x) => x === "off" || kind(x) !== null && same(["dict", kind(x)], kind(e.value))) : kind(v) !== null && same(kind(v), kind(e.value));
  return typed && (!Array.isArray(e.choices) || (isDict(v) ? Object.values(v) : [v]).every((x) => e.choices.includes(x)));
};
var merge = (d, v) => isDict(d) ? { ...d, ...v } : v;
var TEMP = "_temp";
var live = (until, now = nowS()) => typeof until === "number" && until > now;
function address(d, addr) {
  if (addr in d) return [addr, null];
  const i = addr.lastIndexOf(".");
  const key = addr.slice(0, i);
  return i > 0 && key in d && isDict(d[key].value) ? [key, addr.slice(i + 1)] : null;
}
function temps(skill) {
  const t = readJson(userFile(skill))[TEMP];
  return isDict(t) ? Object.entries(t).filter(([, r]) => isDict(r) && "value" in r).map(([addr, r]) => ({ addr, value: r.value, until: r.until })) : [];
}
function effective(skill, now = nowS()) {
  const d = defaults(skill), u = readJson(userFile(skill));
  const eff = Object.fromEntries(Object.entries(d).map(([k, e]) => [k, k in u && valid(e, u[k]) ? merge(e.value, u[k]) : e.value]));
  for (const { addr, value, until } of temps(skill)) {
    const ks = live(until, now) ? address(d, addr) : null;
    if (!ks) continue;
    const [key, sub] = ks;
    const cand = sub === null ? merge(eff[key], value) : { ...eff[key], [sub]: value };
    if (valid(d[key], cand)) eff[key] = cand;
  }
  return eff;
}
function activeTemps(now = nowS()) {
  return Object.fromEntries(skills().flatMap((s) => temps(s).filter((t) => live(t.until, now)).map((t) => [`${s}:${t.addr}`, { value: t.value, until: t.until }])));
}
var FAMILIES = ["fable", "opus", "sonnet", "haiku"];
var family = (model) => FAMILIES.find((f) => String(model ?? "").toLowerCase().includes(f)) ?? null;
function forFamily(v, fam, runtime) {
  const d = v.default;
  const e = fam && fam in v ? v[fam] : d;
  const r = fam && runtime ? v[`${fam}:${runtime}`] : void 0;
  if (r === "off" || r === void 0 && e === "off") return null;
  const base = isDict(e) && isDict(d) ? { ...d, ...e } : e;
  if (r === void 0) return base;
  return isDict(r) && isDict(d) ? { ...isDict(base) ? base : d, ...r } : r;
}
function changed(skill, now = nowS()) {
  const d = defaults(skill), eff = effective(skill, now);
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
function configLine(now = nowS()) {
  const parts = [];
  for (const s of skills()) {
    const c = changed(s, now);
    if (c.length) parts.push(`${s} ${c.map(([k, v, d]) => `${k}=${JSON.stringify(v)} (default ${JSON.stringify(d)})`).join(", ")}`);
  }
  const tmp = Object.entries(activeTemps(now)).map(([a, t]) => `${a.split(":")[1]}=${JSON.stringify(t.value)} until ${localWhen(t.until, now)}`);
  const accts = accountPolicies().map((a) => {
    const p = policyOf(a, now);
    return [`${a.name} (${a.acct})`, p.policy, p.until !== void 0 && `until ${localWhen(p.until, now)}${{ "7d_reset": " (7d reset)", even: " (even rate or 7d reset)" }[p.end] ?? ""}`, live(a.reset_at, now) && `reset-at ${localWhen(a.reset_at, now)}`, a.plan && `plan ${a.plan}`, a.t3_provider && `provider ${a.t3_provider}`].filter(Boolean).join(" ");
  });
  const out = [];
  if (parts.length) out.push(`config (non-default): ${parts.join("; ")}`);
  if (tmp.length) out.push(`temporary: ${tmp.join(", ")}`);
  if (accts.length) out.push(`account policies: ${accts.join("; ")}`);
  return out.length ? `${out.join(". ")}. Change with \`${uvRun(CONFIG_PY, "set|accounts")}\`.` : "";
}

export {
  effective,
  activeTemps,
  FAMILIES,
  family,
  forFamily,
  localWhen,
  activeOverrides,
  storedKey,
  configLine
};
//# sourceMappingURL=chunk-IVBFRSXA.mjs.map
