import {
  isoSeconds
} from "./chunk-ZR7IVQEX.mjs";
import {
  DEFAULT_PLATFORM,
  POLICIES,
  WINDOW_S,
  bankRows,
  budgetTargets,
  latest7d,
  resetPlan,
  windowLabel,
  windowS
} from "./chunk-SJGHPX3U.mjs";
import {
  TEMP,
  address,
  applyTemp,
  defaults,
  effective,
  endText,
  endsText,
  entryKey,
  isDict,
  live,
  localDate,
  localWhen,
  permanent,
  policyOf,
  readJson,
  skills,
  temps,
  userFile,
  valid
} from "./chunk-NNQ42KBT.mjs";
import {
  locked,
  writeFileAtomic
} from "./chunk-ENPIDIIG.mjs";
import {
  accountsFile
} from "./chunk-2PWBDHSI.mjs";

// plugins/agent-pm-kit/lib/config-tool.ts
import fs from "node:fs";
import path from "node:path";
import { isDeepStrictEqual, parseArgs } from "node:util";
var HELP = `usage: config.mjs {show,get,set,unset,accounts} ...

Shows and changes per-skill config and per-budget quota overrides.

Skill config: shipped skills/<skill>/config.defaults.json ({key: {value, doc}}) + user <state>/<skill>/config.json (changed keys only). Tools read the effective value; skill and rule text name keys only.
  show [--skill S] [--doc]  every key: effective value, \`default\` or \`user (default X)\`; temporary overrides with their end (\`until 17:30\`, or \`expired at\`); user keys that are ignored (unknown key, wrong type) are listed with the reason.
  get KEY [--skill S]       effective value as JSON.
  set KEY VALUE [--skill S] VALUE as JSON, else as a plain string (\`set route.fallback.design opus high\`); must keep the default's type. Lists keep the default's length and element types unless the key specifies choices for each element.
                            KEY.SUB addresses one entry of a dict-valued key (\`set context.bands_k.opus [250, 300, 330]\`); \`unset KEY.SUB\` drops it (a shipped entry returns to its default).
                            A value equal to the default removes the key from the user file. Unknown key or wrong type: exit 2, file unchanged.
  set KEY VALUE --until WHEN | --for DURATION
                            temporary override (KEY or KEY.SUB; WHEN / DURATION as for accounts below): stored under "_temp" in the user file, applied over the permanent value until its end, then the permanent value returns by itself.
                            A plain set or unset of KEY drops the temporary overrides on KEY and its entries; the next write drops expired ones.
  unset KEY [--skill S]     back to the default.
  --skill is needed only when two skills ship the same key.
Budget policy: <state>/accounts.json "accounts" {budget_key: {plan, policy, policy_until, policy_end, reset_at, reset_ref, t3_provider, ends}}; keys are Claude account ids, "codex", or Antigravity group names.
  accounts                  logged-in Claude accounts plus Codex and both Antigravity groups: NAME, budget key, policy in force (unlisted = pace), override end (\`until\` or \`expired\`), plan, t3_provider, subscription end.
  accounts NAME [--policy pace|burn|unlimited|stop] [--until WHEN | --for DURATION] [--reset-at WHEN] [--plan LABEL] [--provider ID]
                            NAME is a Claude account name, "codex", or an Antigravity group; empty values remove fields. A Claude account without a login on record: exit 2.
                            --plan and --provider apply only to Claude accounts.
                            --policy alone is permanent, except burn, unlimited and stop: burn and unlimited end at the budget's next 7 d reset (latest usage-log reading while still ahead; none -> now + 7 d), stored as policy_until + policy_end "7d_reset".
                            stop alone ends at its even rate (7 d used at or under its linear share, ahead <= 0) or at that reset, stored as policy_until + policy_end "even". Set while already at or under its even rate, it ends at the next sampling; use --until / --for to hold it while behind.
                            Keep burn across a reset: set it again after the reset, or --until "" for a permanent one. With --until or --for it is an override: the account reads pace once its end has passed.
                            WHEN: HH:MM (local; today, or tomorrow once that time has passed) or an ISO-8601 datetime still in the future (else exit 2). DURATION: 30m, 3h or 2d from now.
                            --until "" or --for "" removes the end (permanent). --until or --for without --policy: exit 2.
                            --reset-at WHEN: override of the early 7 d reset the kit derives from the budget's banked resets (read-time, never stored; listed as "reset-at <when> (bank)"): the manager will reset the 7 d window early at WHEN; quota_status paces the week toward it (need, ratio, linear, ahead). Stored as reset_at + reset_ref (resets_at of the latest reading while still ahead;
                            none -> the sampler fills it from the next reading); it ends when WHEN passes or the window resets, then the derived one applies again. WHEN after the provider's own 7 d reset of the latest reading: exit 2. "" removes it. Independent of --policy.
  accounts NAME ends DATE   records the subscription's last day (YYYY-MM-DD, today or later; any budget) as "ends"; "" removes it. The listing and the session start show it (\`ends\`, then \`ended\`). The day after, the sampler sets the budget to policy stop, once per date: a policy set after that stays.
                            Readers apply the time rule only and never rewrite the file. The sampler (quota_sample.mjs --write) writes the end at a 7 d window reset (and stop's even-rate end) within a minute of the reading; the next config.mjs write drops every expired override, its policy included, and every passed reset_at. Both write under <state>/accounts.json.lock.
Hooks deliver the result: the PM's session start names every non-default value and each budget's policy; the pace hook adds a CHANGE line when either file changes, and one line when an override ends.

Reads: skills/*/config.defaults.json, <state>/<skill>/config.json, <state>/accounts.json, <state>/usage-log.jsonl (7 d reset of a burn), lib/account.mjs candidates
Writes: <state>/<skill>/config.json (set, unset), <state>/accounts.json (accounts with a field flag)
Default: mutating
`;
var PLAN_FIELDS = { plan: "plan", provider: "t3_provider" };
var END_AT_RESET = { burn: "7d_reset", unlimited: "7d_reset", stop: "even" };
var UNIT_S = { m: 60, h: 3600, d: 86400 };
var UsageError = class extends Error {
};
var nowS = () => Date.now() / 1e3;
var say = (line) => {
  process.stdout.write(`${line}
`);
};
var repr = (s) => s.includes("'") && !s.includes('"') ? `"${s}"` : `'${s.replaceAll("'", "\\'")}'`;
function number(n) {
  if (Number.isInteger(n)) return String(BigInt(n));
  return n !== 0 && Math.abs(n) < 1e-4 ? n.toExponential().replace(/e-(\d)$/, "e-0$1") : String(n);
}
function dumps(v) {
  if (typeof v === "number") return number(v);
  if (Array.isArray(v)) return `[${v.map(dumps).join(", ")}]`;
  if (isDict(v))
    return `{${Object.entries(v).map(([k, x]) => `${dumps(k)}: ${dumps(x)}`).join(", ")}}`;
  return (JSON.stringify(v) ?? "null").replace(/[\u0080-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
}
function update(file, body, waitMs) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  return locked(
    `${file}.lock`,
    () => {
      const o = readJson(file), out = body(o);
      writeFileAtomic(file, `${JSON.stringify(o, null, 2)}
`);
      return out;
    },
    waitMs
  );
}
function skillOf(key, skill) {
  const have = (skill ? [skill] : skills()).filter((s) => Object.hasOwn(defaults(s), key));
  if (have.length === 1) return have[0];
  if (!have.length) throw new UsageError(`unknown key ${repr(key)}${skill ? ` in ${skill}` : ""}; \`config.mjs show\` lists the keys`);
  throw new UsageError(`${repr(key)} is shipped by ${have.join(", ")}: pass --skill`);
}
function resolve(key, skill) {
  for (const s of skill ? [skill] : skills()) {
    const [parent, sub] = address(defaults(s), key) ?? [];
    if (parent !== void 0 && sub) return { s: skillOf(parent, skill), key: parent, sub: entryKey(defaults(s)[parent], sub) };
  }
  return { s: skillOf(key, skill), key, sub: null };
}
var finite = (v) => typeof v === "number" ? Number.isFinite(v) : v === null || typeof v !== "object" || Object.values(v).every(finite);
function parseValue(text2) {
  try {
    const v = JSON.parse(text2);
    return finite(v) ? v : text2;
  } catch {
    return text2;
  }
}
var typeError = (addr, value, e) => e.integer ? `${addr}: ${dumps(value)} is not a whole number${e.min === void 0 ? "" : ` >= ${e.min}`}` : `${addr}: ${dumps(value)} does not match the default's type (${dumps(e.value)})`;
function whyIgnored(d, key, v) {
  if (key === TEMP) return null;
  if (!Object.hasOwn(d, key)) return "unknown key";
  const e = d[key];
  return valid(e, v) ? null : `wrong type: ${dumps(v)}, default ${dumps(e.value)}${e.choices?.length ? `, values one of ${e.choices.join(", ")}` : ""}`;
}
function show(skill, doc, now) {
  for (const s of skill ? [skill] : skills()) {
    const d = defaults(s), eff = effective(s, now), perm = permanent(s);
    say(`[${s}] user file ${userFile(s)}`);
    for (const [k, e] of Object.entries(d)) {
      say(`  ${k} = ${dumps(eff[k])}  ${isDeepStrictEqual(eff[k], e.value) ? "default" : `user (default ${dumps(e.value)})`}`);
      if (doc) say(`      ${e.doc}`);
    }
    for (const { addr, value, until } of temps(s)) {
      const when = localWhen(until, now);
      if (!live(until, now)) say(`  temporary ${addr} = ${dumps(value)}  expired at ${when}`);
      else if (applyTemp(d, perm, addr, value) === null) say(`  ignored temporary ${addr} = ${dumps(value)}: unknown key or wrong type`);
      else say(`  temporary ${addr} = ${dumps(value)}  until ${when}`);
    }
    for (const [k, v] of Object.entries(readJson(userFile(s)))) {
      const why = whyIgnored(d, k, v);
      if (why) say(`  ignored ${k}: ${why}`);
    }
  }
}
function dropTemps(u, key, now) {
  const t = u[TEMP];
  if (isDict(t)) {
    for (const [addr, r] of Object.entries(t)) if (!isDict(r) || !live(r.until, now) || key !== null && (addr === key || addr.startsWith(`${key}.`))) delete t[addr];
  }
  if (!isDict(t) || !Object.keys(t).length) delete u[TEMP];
}
function setTemp(given, value, until, skill, now) {
  const { s, key, sub } = resolve(given, skill), addr = sub === null ? key : `${key}.${sub}`, d = defaults(s);
  if (applyTemp(d, effective(s, now), addr, value) === null) throw new UsageError(typeError(addr, value, d[key]));
  update(userFile(s), (u) => {
    dropTemps(u, null, now);
    (u[TEMP] ??= {})[addr] = { value, until };
  });
  const after = effective(s, until)[key];
  say(`${addr} = ${dumps(value)} until ${localWhen(until, now)}; then ${dumps(sub === null ? after : after[sub])}`);
}
var UNSET = /* @__PURE__ */ Symbol("unset");
function store(u, key, value, e) {
  if (value === UNSET || isDeepStrictEqual(value, e.value)) delete u[key];
  else u[key] = value;
}
function finishTempSub(addr, keep, skill, now) {
  const { s, key, sub } = resolve(addr, skill), d = defaults(s);
  if (sub === null) throw new UsageError(`${addr}: expected KEY.SUB`);
  if (keep !== null && applyTemp(d, effective(s, now), addr, keep) === null) throw new UsageError(typeError(addr, keep, d[key]));
  update(userFile(s), (u) => {
    dropTemps(u, null, now);
    if (keep !== null) store(u, key, { ...permanent(s)[key], [sub]: keep }, d[key]);
    const t = u[TEMP];
    if (!isDict(t)) return;
    delete t[addr];
    if (isDict(t[key]?.value)) {
      delete t[key].value[sub];
      if (!Object.keys(t[key].value).length) delete t[key];
    }
    if (!Object.keys(t).length) delete u[TEMP];
  });
  const current = effective(s, now)[key][sub];
  say(`${addr}: ${keep !== null ? `kept as ${dumps(current)}` : `temporary entry removed; now ${dumps(current)}`}`);
}
function set(addr, given, skill, now) {
  const { s, key, sub } = resolve(addr, skill), e = defaults(s)[key];
  const user = update(userFile(s), (u) => {
    let value = given;
    if (sub !== null) {
      const cur = permanent(s)[key];
      const whole = { ...isDict(cur) ? cur : e.value };
      for (const k of Object.keys(whole)) if (entryKey(e, k) === sub) delete whole[k];
      if (given !== UNSET) whole[sub] = given;
      else if (Object.hasOwn(e.value, sub)) whole[sub] = e.value[sub];
      value = whole;
    }
    if (value !== UNSET && !valid(e, value)) throw new UsageError(typeError(key, value, e) + (e.choices?.length ? ` or is not one of ${e.choices.join(", ")}` : ""));
    dropTemps(u, key, now);
    store(u, key, value, e);
    return key in u;
  });
  say(`${key} = ${dumps(effective(s)[key])}  (${user ? "user" : "default"})`);
}
function parseWhen(text2, now) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(text2);
  if (m) {
    const [h, mi] = [Number(m[1]), Number(m[2])];
    if (h > 23 || mi > 59) throw new UsageError(`--until ${repr(text2)}: hour 0-23, minute 0-59`);
    const at2 = new Date(now * 1e3);
    at2.setHours(h, mi, 0, 0);
    if (at2.getTime() / 1e3 <= now) at2.setDate(at2.getDate() + 1);
    return Math.trunc(at2.getTime() / 1e3);
  }
  const at = isoSeconds(text2);
  if (Number.isNaN(at)) throw new UsageError(`--until ${repr(text2)}: HH:MM or an ISO-8601 datetime`);
  if (at <= now) throw new UsageError(`--until ${repr(text2)} is not in the future`);
  return Math.trunc(at);
}
function parseFor(text2, now) {
  const m = /^([1-9]\d*)([mhd])$/.exec(text2);
  if (!m) throw new UsageError(`--for ${repr(text2)}: a count and m, h or d (30m, 3h, 2d)`);
  return Math.trunc(now + Number(m[1]) * UNIT_S[m[2]]);
}
function parseEnds(text2, now) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text2) || Number.isNaN(isoSeconds(text2))) throw new UsageError(`ends ${repr(text2)}: a date as YYYY-MM-DD`);
  const today = localDate(now);
  if (text2 < today) throw new UsageError(`ends ${repr(text2)} is before today (${today})`);
  return text2;
}
function expireStale(entries, now) {
  for (const [budget, e] of Object.entries(entries)) {
    if ("reset_at" in e && !live(e.reset_at, now)) {
      delete e.reset_at;
      delete e.reset_ref;
    }
    if (e.policy_until != null && !live(e.policy_until, now)) {
      delete e.policy;
      delete e.policy_until;
      delete e.policy_end;
    }
    if (!Object.keys(e).length) delete entries[budget];
  }
}
function policyText(entries, budget, now, win = "7d") {
  const e = entries[budget] ?? {}, text2 = `policy ${policyOf(e, now).policy}`;
  if (e.policy_until == null) return text2;
  const when = localWhen(e.policy_until, now);
  return live(e.policy_until, now) ? `${text2} until ${when}${endText(e.policy_end, win)}` : `${text2} (${e.policy || "pace"} expired at ${when})`;
}
function listAccounts(now) {
  const entries = readJson(accountsFile()).accounts ?? {};
  const targets = budgetTargets().filter((t) => t.acct);
  const latest = latest7d(
    targets.map((t) => t.acct),
    null
  );
  for (const { name, acct } of targets) {
    const e = entries[acct] ?? {}, row = latest[acct]?.row ?? null, win = windowLabel(windowS(row, "7d"));
    const { resetAt, bank } = resetPlan(entries, acct, now, bankRows(row));
    const reset = resetAt === null ? "" : ` reset-at ${localWhen(resetAt, now)}${bank ? " (bank)" : ""}`;
    const plan = Object.entries(PLAN_FIELDS).map(([flag, k]) => e[k] ? ` ${flag} ${e[k]}` : "").join("");
    say(`${name.padEnd(12)} ${acct} ${policyText(entries, acct, now, win)}${reset}${plan}${e.ends ? ` ${endsText(e.ends, now)}` : ""}`);
  }
}
function updateEntry(entries, budget, fields, expiry, resetAt, ref, now, win7S = WINDOW_S["7d"]) {
  expireStale(entries, now);
  const e = entries[budget] ??= {};
  const put = (key, v) => {
    if (v === "") delete e[key];
    else if (v !== null) e[key] = v;
  };
  put("policy", fields.policy);
  if (fields.policy !== null) {
    delete e.policy_until;
    delete e.policy_end;
    const end = END_AT_RESET[fields.policy];
    if (end && expiry === null) {
      e.policy_until = Math.trunc(ref ?? now + win7S);
      if (ref !== null || fields.policy === "stop") e.policy_end = end;
    }
  }
  for (const [flag, key] of Object.entries(PLAN_FIELDS)) put(key, fields[flag]);
  put("ends", fields.ends);
  if (expiry === "") delete e.policy_until;
  else if (expiry !== null) e.policy_until = expiry;
  if (expiry !== null) delete e.policy_end;
  if (resetAt !== null) {
    delete e.reset_at;
    delete e.reset_ref;
    if (resetAt !== "") {
      e.reset_at = resetAt;
      if (ref !== null) e.reset_ref = ref;
    }
  }
  if (!Object.keys(e).length) delete entries[budget];
}
function stopBudget(budget, waitMs, now = nowS()) {
  return update(
    accountsFile(),
    (pol) => {
      const entries = pol.accounts ??= {};
      if (policyOf(entries[budget], now).policy === "stop") return false;
      updateEntry(entries, budget, { policy: "stop", plan: null, provider: null, ends: null }, "", null, null, now);
      return true;
    },
    waitMs
  );
}
function setAccount(name, fields, expiry, resetAt, now) {
  const targets = budgetTargets(), found = targets.filter((t) => t.name === name), target = found[0];
  if (found.length > 1) throw new UsageError(`${repr(name)} names ${found.length} budgets`);
  if (!target)
    throw new UsageError(
      `no budget named ${repr(name)}; known: ${targets.map((t) => t.name).filter(Boolean).join(", ") || "none"}`
    );
  const budget = target.acct;
  if (!budget) throw new UsageError(`${repr(name)} has no login on record (${target.dir}): log in once, then set its policy`);
  if (target.platform !== DEFAULT_PLATFORM && (fields.plan !== null || fields.provider !== null)) throw new UsageError("--plan and --provider apply only to Claude accounts");
  let entries = readJson(accountsFile()).accounts ?? {};
  if ([...Object.values(fields), expiry, resetAt].some((v) => v !== null)) {
    if (fields.policy && !POLICIES.includes(fields.policy)) throw new UsageError(`policy ${repr(fields.policy)}: one of ${POLICIES.join(", ")}`);
    if (expiry && !fields.policy) throw new UsageError("--until/--for needs --policy: the override names the policy it holds");
    const rd = resetAt || fields.policy && END_AT_RESET[fields.policy] ? latest7d([budget], target.platform)[budget] ?? null : null;
    const reset = rd?.reset ?? null, win7S = windowS(rd?.row, "7d"), ref = reset !== null && reset > now ? reset : null;
    if (resetAt && ref !== null && resetAt > ref) throw new UsageError(`--reset-at ${localWhen(resetAt, now)} is after the provider's own ${windowLabel(win7S).replace(/(\d+)([dh])$/, "$1 $2")} reset at ${localWhen(ref, now)}: the window resets there first; give an earlier time`);
    entries = update(accountsFile(), (pol) => {
      updateEntry(pol.accounts ??= {}, budget, fields, expiry, resetAt, ref, now, win7S);
      return pol.accounts;
    });
  }
  say(`${name} ${budget} ${dumps(entries[budget] ?? {})}`);
}
var text = { type: "string" };
var END = { until: text, for: text };
var COMMANDS = {
  show: { usage: "show [--skill S] [--doc]", options: { skill: text, doc: { type: "boolean" } }, words: [0, 0] },
  get: { usage: "get KEY [--skill S]", options: { skill: text }, words: [1, 1] },
  set: { usage: "set KEY VALUE [--skill S] [--until WHEN | --for DURATION]", options: { skill: text, ...END }, words: [2, Infinity] },
  unset: { usage: "unset KEY [--skill S]", options: { skill: text }, words: [1, 1] },
  accounts: {
    usage: "accounts [NAME [ends DATE] [--policy P] [--until WHEN | --for DURATION] [--reset-at WHEN] [--plan LABEL] [--provider ID]]",
    options: { policy: text, ...END, "reset-at": text, plan: text, provider: text },
    words: [0, 3]
  }
};
var NEGATIVE = /^-(\d+|\d*\.\d+)$/;
var MARK = "\0";
function run(cmd, words, v, doc) {
  const now = nowS(), { skill } = v, key = words[0];
  const expiry = v.until ? parseWhen(v.until, now) : v.for ? parseFor(v.for, now) : v.until === "" || v.for === "" ? "" : null;
  if (skill && !skills().includes(skill)) throw new UsageError(`no config in skill ${repr(skill)}; skills with config: ${skills().join(", ")}`);
  if (cmd === "show") return show(skill, doc, now);
  if (cmd === "unset") return set(key, UNSET, skill, now);
  if (cmd === "get") {
    const { s, key: k, sub } = resolve(key, skill), value = effective(s)[k];
    if (sub !== null && (!isDict(value) || !Object.hasOwn(value, sub))) throw new UsageError(`${k} has no entry ${repr(sub)}`);
    return say(dumps(sub === null ? value : value[sub]));
  }
  if (cmd === "set") {
    const value = parseValue(words.slice(1).join(" "));
    if (expiry === "") throw new UsageError("--until/--for needs a value on set");
    return expiry === null ? set(key, value, skill, now) : setTemp(key, value, expiry, skill, now);
  }
  const [name, field, date] = words;
  if (field !== void 0 && date === void 0) throw new UsageError('ends needs a date (YYYY-MM-DD), or "" to remove it');
  if (name === void 0) {
    if (Object.keys(v).length) throw new UsageError("a field flag needs NAME");
    return listAccounts(now);
  }
  const fields = { policy: v.policy ?? null, plan: v.plan ?? null, provider: v.provider ?? null, ends: date ? parseEnds(date, now) : date ?? null };
  const at = v["reset-at"];
  setAccount(name, fields, expiry, at ? parseWhen(at, now) : at === "" ? "" : null, now);
}
function badUsage(msg, cmd) {
  process.stderr.write(`usage: config.mjs ${cmd ? COMMANDS[cmd].usage : "{show,get,set,unset,accounts} ..."}
config.mjs: error: ${msg}
`);
  return 2;
}
function main(argv) {
  const [cmd, ...rest] = argv;
  if (cmd === "-h" || cmd === "--help") {
    process.stdout.write(HELP);
    return 0;
  }
  if (cmd === void 0 || !Object.hasOwn(COMMANDS, cmd)) return badUsage(cmd === void 0 ? "a command is required" : `invalid command ${repr(cmd)}`);
  const {
    options,
    usage,
    words: [min, max]
  } = COMMANDS[cmd];
  let parsed;
  try {
    parsed = parseArgs({ args: rest.map((a) => NEGATIVE.test(a) ? MARK + a : a), options: { ...options, help: { type: "boolean", short: "h" } }, allowPositionals: true, strict: true });
  } catch (e) {
    return badUsage(e.message, cmd);
  }
  const { help, doc, ...flags } = parsed.values;
  if (help) {
    process.stdout.write(`usage: config.mjs ${usage}
`);
    return 0;
  }
  const words = parsed.positionals.map((w) => w.replace(MARK, ""));
  if (words.length < min || words.length > max) return badUsage(words.length < min ? "missing argument" : `unrecognized arguments: ${words.slice(max).join(" ")}`, cmd);
  if (cmd === "accounts" && words[1] !== void 0 && words[1] !== "ends") return badUsage(`invalid choice ${repr(words[1])} (choose from 'ends')`, cmd);
  if (flags.until !== void 0 && flags.for !== void 0) return badUsage("--until and --for exclude each other", cmd);
  try {
    run(cmd, words, flags, doc === true);
    return 0;
  } catch (e) {
    if (!(e instanceof UsageError)) throw e;
    process.stderr.write(`config: ${e.message}
`);
    return 2;
  }
}

export {
  UsageError,
  dumps,
  setTemp,
  finishTempSub,
  stopBudget,
  main
};
//# sourceMappingURL=chunk-GBQVNVUJ.mjs.map
