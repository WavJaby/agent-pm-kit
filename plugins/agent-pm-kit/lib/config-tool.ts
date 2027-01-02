// SPDX-License-Identifier: MIT
// Shows and changes per-skill config and per-budget quota overrides (entry: tools/config.mjs). The rules of a value (kind, choices, merge, temporary overrides) are lib/config.ts, those of a budget lib/quota/lib.ts; here: arguments, texts, the writes.
// Every write is one read-modify-write under <file>.lock: two sessions, or this tool and the sampler, keep each other's keys.
import fs from "node:fs";
import path from "node:path";
import { isDeepStrictEqual, parseArgs, type ParseArgsConfig } from "node:util";
import { TEMP, address, applyTemp, defaults, effective, endText, endsText, entryKey, isDict, live, localDate, localWhen, permanent, policyOf, readJson, skills, temps, userFile, valid } from "./config.ts";
import { isoSeconds } from "./iso-time.ts";
import { locked, writeFileAtomic } from "./lockfile.ts";
import { accountsFile } from "./paths.ts";
import { DEFAULT_PLATFORM, POLICIES, WINDOW_S, bankRows, budgetTargets, latest7d, resetPlan, windowLabel, windowS, type Policies, type Sample } from "./quota/lib.ts";

const HELP = `usage: config.mjs {show,get,set,unset,accounts} ...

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
Budget policy: <state>/accounts.json "accounts" {budget_key: {plan, policy, policy_until, policy_end, reset_at, reset_ref, t3_provider, ends}}; keys are Claude account ids, "codex", "grok", or Antigravity group names.
  accounts                  logged-in Claude accounts plus Codex, Grok and both Antigravity groups: NAME, budget key, policy in force (unlisted = pace), override end (\`until\` or \`expired\`), plan, t3_provider, subscription end.
  accounts NAME [--policy pace|burn|unlimited|stop] [--until WHEN | --for DURATION] [--reset-at WHEN] [--plan LABEL] [--provider ID]
                            NAME is a Claude account name, "codex", "grok", or an Antigravity group; empty values remove fields. A Claude account without a login on record: exit 2.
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

const PLAN_FIELDS = { plan: "plan", provider: "t3_provider" } as const; // flag -> accounts.json key
/** Set without an end -> policy_until = the budget's next 7 d reset; policy_end = how the sampler ends it early. A spend-everything week must not roll into the next one unasked. */
const END_AT_RESET: Readonly<Record<string, string>> = { burn: "7d_reset", unlimited: "7d_reset", stop: "even" };
const UNIT_S: Readonly<Record<string, number>> = { m: 60, h: 3600, d: 86400 }; // --for units

export class UsageError extends Error {}

type Expiry = number | "" | null; // null = flag absent, "" = remove the end
type Fields = { policy: string | null; plan: string | null; provider: string | null; ends: string | null }; // null = not given, "" = remove

const nowS = (): number => Date.now() / 1000;
const say = (line: string): void => {
  process.stdout.write(`${line}\n`);
};
const repr = (s: string): string => (s.includes("'") && !s.includes('"') ? `"${s}"` : `'${s.replaceAll("'", "\\'")}'`);

function number(n: number): string {
  if (Number.isInteger(n)) return String(BigInt(n));
  return n !== 0 && Math.abs(n) < 1e-4 ? n.toExponential().replace(/e-(\d)$/, "e-0$1") : String(n);
}
/** One-line JSON of the output: `, ` and `: ` between items, ASCII only, so a terminal of any code page shows it. */
export function dumps(v: unknown): string {
  if (typeof v === "number") return number(v);
  if (Array.isArray(v)) return `[${v.map(dumps).join(", ")}]`;
  if (isDict(v))
    return `{${Object.entries(v)
      .map(([k, x]) => `${dumps(k)}: ${dumps(x)}`)
      .join(", ")}}`;
  return (JSON.stringify(v) ?? "null").replace(/[\u0080-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

/** body's change of a JSON file under its lock: body gets the file's object and changes it in place; the result is written whole. */
function update<T>(file: string, body: (o: Record<string, any>) => T, waitMs?: number): T {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  return locked(
    `${file}.lock`,
    () => {
      const o = readJson(file),
        out = body(o);
      writeFileAtomic(file, `${JSON.stringify(o, null, 2)}\n`);
      return out;
    },
    waitMs,
  );
}

// ---- skill config

/** The skill that ships KEY (checked against --skill when given). */
function skillOf(key: string, skill?: string): string {
  const have = (skill ? [skill] : skills()).filter((s) => Object.hasOwn(defaults(s), key));
  if (have.length === 1) return have[0]!;
  if (!have.length) throw new UsageError(`unknown key ${repr(key)}${skill ? ` in ${skill}` : ""}; \`config.mjs show\` lists the keys`);
  throw new UsageError(`${repr(key)} is shipped by ${have.join(", ")}: pass --skill`);
}

/** sub = the entry name when KEY.SUB addresses one entry of a dict-valued key, else null (canonical: entryKey). */
function resolve(key: string, skill?: string): { s: string; key: string; sub: string | null } {
  for (const s of skill ? [skill] : skills()) {
    const [parent, sub] = address(defaults(s), key) ?? [];
    if (parent !== undefined && sub) return { s: skillOf(parent, skill), key: parent, sub: entryKey(defaults(s)[parent], sub) };
  }
  return { s: skillOf(key, skill), key, sub: null };
}

const finite = (v: unknown): boolean => (typeof v === "number" ? Number.isFinite(v) : v === null || typeof v !== "object" || Object.values(v).every(finite));
function parseValue(text: string): unknown {
  try {
    const v: unknown = JSON.parse(text);
    return finite(v) ? v : text;
  } catch {
    return text;
  }
}

const typeError = (addr: string, value: unknown, e: any): string => (e.integer ? `${addr}: ${dumps(value)} is not a whole number${e.min === undefined ? "" : ` >= ${e.min}`}` : `${addr}: ${dumps(value)} does not match the default's type (${dumps(e.value)})`);

function whyIgnored(d: Record<string, any>, key: string, v: unknown): string | null {
  if (key === TEMP) return null;
  if (!Object.hasOwn(d, key)) return "unknown key";
  const e = d[key];
  return valid(e, v) ? null : `wrong type: ${dumps(v)}, default ${dumps(e.value)}${e.choices?.length ? `, values one of ${e.choices.join(", ")}` : ""}`;
}

function show(skill: string | undefined, doc: boolean, now: number): void {
  for (const s of skill ? [skill] : skills()) {
    const d: Record<string, any> = defaults(s),
      eff = effective(s, now),
      perm = permanent(s);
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

/** Write-time cleanup of the user file's _temp: expired rows, and with key given every row on key or one of its entries. */
function dropTemps(u: Record<string, any>, key: string | null, now: number): void {
  const t = u[TEMP];
  if (isDict(t)) for (const [addr, r] of Object.entries(t)) if (!isDict(r) || !live(r.until, now) || (key !== null && (addr === key || addr.startsWith(`${key}.`)))) delete t[addr];
  if (!isDict(t) || !Object.keys(t).length) delete u[TEMP];
}

/** Temporary override of KEY or KEY.SUB until epoch s; validated over the value in force. */
export function setTemp(given: string, value: unknown, until: number, skill: string | undefined, now: number): void {
  const { s, key, sub } = resolve(given, skill),
    addr = sub === null ? key : `${key}.${sub}`,
    d = defaults(s);
  if (applyTemp(d, effective(s, now), addr, value) === null) throw new UsageError(typeError(addr, value, d[key]));
  update(userFile(s), (u) => {
    dropTemps(u, null, now);
    (u[TEMP] ??= {})[addr] = { value, until };
  });
  const after = effective(s, until)[key];
  say(`${addr} = ${dumps(value)} until ${localWhen(until, now)}; then ${dumps(sub === null ? after : after[sub])}`);
}

const UNSET = Symbol("unset");

/** A permanent value; UNSET or the default itself -> the key leaves the user file. */
function store(u: Record<string, any>, key: string, value: unknown, e: any): void {
  if (value === UNSET || isDeepStrictEqual(value, e.value)) delete u[key];
  else u[key] = value;
}

/** Ends one temporary KEY.SUB: keep promotes its value, null drops it; sibling overrides survive. */
export function finishTempSub(addr: string, keep: unknown, skill: string | undefined, now: number): void {
  const { s, key, sub } = resolve(addr, skill),
    d = defaults(s);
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

/** Permanent value of KEY or KEY.SUB; UNSET = back to the default. */
function set(addr: string, given: unknown, skill: string | undefined, now: number): void {
  const { s, key, sub } = resolve(addr, skill),
    e = defaults(s)[key];
  const user = update(userFile(s), (u) => {
    let value = given;
    if (sub !== null) {
      // one entry of a dict: the others keep their permanent values, read under the lock
      const cur = permanent(s)[key];
      const whole = { ...(isDict(cur) ? cur : e.value) };
      for (const k of Object.keys(whole)) if (entryKey(e, k) === sub) delete whole[k]; // one entry per path, whatever spelling the file holds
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

// ---- times

/** --until WHEN -> epoch s. HH:MM: local today, or tomorrow once that moment has passed (equal = passed). Else an ISO date or datetime (no zone = local) after now. */
export function parseWhen(text: string, now: number): number {
  const m = /^(\d{1,2}):(\d{2})$/.exec(text);
  if (m) {
    const [h, mi] = [Number(m[1]), Number(m[2])];
    if (h > 23 || mi > 59) throw new UsageError(`--until ${repr(text)}: hour 0-23, minute 0-59`);
    const at = new Date(now * 1000);
    at.setHours(h, mi, 0, 0);
    if (at.getTime() / 1000 <= now) at.setDate(at.getDate() + 1);
    return Math.trunc(at.getTime() / 1000);
  }
  const at = isoSeconds(text);
  if (Number.isNaN(at)) throw new UsageError(`--until ${repr(text)}: HH:MM or an ISO-8601 datetime`);
  if (at <= now) throw new UsageError(`--until ${repr(text)} is not in the future`);
  return Math.trunc(at);
}

/** --for DURATION -> epoch s: now + count x unit (m, h, d); count >= 1. */
export function parseFor(text: string, now: number): number {
  const m = /^([1-9]\d*)([mhd])$/.exec(text);
  if (!m) throw new UsageError(`--for ${repr(text)}: a count and m, h or d (30m, 3h, 2d)`);
  return Math.trunc(now + Number(m[1]) * UNIT_S[m[2]!]!);
}

/** `ends DATE` -> the date as given: a calendar day, today or later. */
export function parseEnds(text: string, now: number): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text) || Number.isNaN(isoSeconds(text))) throw new UsageError(`ends ${repr(text)}: a date as YYYY-MM-DD`);
  const today = localDate(now);
  if (text < today) throw new UsageError(`ends ${repr(text)} is before today (${today})`);
  return text;
}

// ---- budgets

/** Write-time cleanup by the time rule: an expired override goes whole, policy included -- keeping the policy would revive it once policy_until is gone; a passed reset_at goes too.
 *  The end at a 7 d window reset or stop's even rate is the sampler's (quota/lib.ts endAtWindowReset, endAtEvenRate). */
export function expireStale(entries: Policies, now: number): void {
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

/** Listing text: `policy burn`, `policy burn until 17:30`, `policy pace (burn expired at 17:30)`. */
export function policyText(entries: Policies, budget: string, now: number, win = "7d"): string {
  const e = entries[budget] ?? {},
    text = `policy ${policyOf(e, now).policy}`;
  if (e.policy_until == null) return text;
  const when = localWhen(e.policy_until, now);
  return live(e.policy_until, now) ? `${text} until ${when}${endText(e.policy_end, win)}` : `${text} (${e.policy || "pace"} expired at ${when})`;
}

function listAccounts(now: number): void {
  const entries: Policies = readJson(accountsFile()).accounts ?? {};
  const targets = budgetTargets().filter((t) => t.acct);
  const latest = latest7d(
    targets.map((t) => t.acct!),
    null,
  ); // one pass over the log for all budgets
  for (const { name, acct } of targets) {
    const e = entries[acct!] ?? {},
      row = (latest[acct!]?.row ?? null) as Sample | null,
      win = windowLabel(windowS(row, "7d"));
    const { resetAt, bank } = resetPlan(entries, acct!, now, bankRows(row)); // k unknown here: a Claude bank expiring after the 7 d reset is not counted
    const reset = resetAt === null ? "" : ` reset-at ${localWhen(resetAt, now)}${bank ? " (bank)" : ""}`;
    const plan = Object.entries(PLAN_FIELDS)
      .map(([flag, k]) => (e[k] ? ` ${flag} ${e[k]}` : ""))
      .join("");
    say(`${name.padEnd(12)} ${acct} ${policyText(entries, acct!, now, win)}${reset}${plan}${e.ends ? ` ${endsText(e.ends, now)}` : ""}`);
  }
}

/** The change of one budget's entry, in place: expired overrides dropped first, then the given fields. ref = the budget's long-window reset still ahead, or null. */
export function updateEntry(entries: Policies, budget: string, fields: Fields, expiry: Expiry, resetAt: Expiry, ref: number | null, now: number, win7S: number = WINDOW_S["7d"]): void {
  expireStale(entries, now);
  const e = (entries[budget] ??= {});
  const put = (key: string, v: string | null): void => {
    if (v === "") delete e[key];
    else if (v !== null) e[key] = v;
  };
  put("policy", fields.policy);
  if (fields.policy !== null) {
    // a plain set or a removal replaces any override
    delete e.policy_until;
    delete e.policy_end;
    const end = END_AT_RESET[fields.policy];
    if (end && expiry === null) {
      // ends at the provider's long-window reset; none known -> now + win7S, the latest a reset can be
      e.policy_until = Math.trunc(ref ?? now + win7S);
      if (ref !== null || fields.policy === "stop") e.policy_end = end; // stop's even end needs no reset reading; burn / unlimited mark the reset only when it is known
    }
  }
  for (const [flag, key] of Object.entries(PLAN_FIELDS)) put(key, fields[flag as keyof typeof PLAN_FIELDS]);
  put("ends", fields.ends);
  if (expiry === "") delete e.policy_until;
  else if (expiry !== null) e.policy_until = expiry;
  if (expiry !== null) delete e.policy_end; // an explicit end is the manager's, not the reset's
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

/** `accounts NAME --policy stop --until ""` for a budget key, unless a stop is in force: that one stays as it is, its end included. -> whether it changed; decided under the lock, so of two callers one gets true. */
export function stopBudget(budget: string, waitMs?: number, now = nowS()): boolean {
  return update(
    accountsFile(),
    (pol) => {
      const entries: Policies = (pol.accounts ??= {});
      if (policyOf(entries[budget], now).policy === "stop") return false;
      updateEntry(entries, budget, { policy: "stop", plan: null, provider: null, ends: null }, "", null, null, now);
      return true;
    },
    waitMs,
  );
}

function setAccount(name: string, fields: Fields, expiry: Expiry, resetAt: Expiry, now: number): void {
  const targets = budgetTargets(),
    found = targets.filter((t) => t.name === name),
    target = found[0];
  if (found.length > 1) throw new UsageError(`${repr(name)} names ${found.length} budgets`);
  if (!target)
    throw new UsageError(
      `no budget named ${repr(name)}; known: ${
        targets
          .map((t) => t.name)
          .filter(Boolean)
          .join(", ") || "none"
      }`,
    );
  const budget = target.acct;
  if (!budget) throw new UsageError(`${repr(name)} has no login on record (${target.dir}): log in once, then set its policy`);
  if (target.platform !== DEFAULT_PLATFORM && (fields.plan !== null || fields.provider !== null)) throw new UsageError("--plan and --provider apply only to Claude accounts");
  let entries: Policies = readJson(accountsFile()).accounts ?? {};
  if ([...Object.values(fields), expiry, resetAt].some((v) => v !== null)) {
    if (fields.policy && !(POLICIES as readonly string[]).includes(fields.policy)) throw new UsageError(`policy ${repr(fields.policy)}: one of ${POLICIES.join(", ")}`);
    if (expiry && !fields.policy) throw new UsageError("--until/--for needs --policy: the override names the policy it holds");
    // provider's 7 d reset of the newest reading, while still ahead; a passed one names an old window -> null (the sampler fills reset_ref from the next reading)
    const rd = resetAt || (fields.policy && END_AT_RESET[fields.policy]) ? (latest7d([budget], target.platform)[budget] ?? null) : null;
    const reset = rd?.reset ?? null,
      win7S = windowS(rd?.row as Sample | undefined, "7d"),
      ref = reset !== null && reset > now ? reset : null;
    if (resetAt && ref !== null && resetAt > ref) throw new UsageError(`--reset-at ${localWhen(resetAt, now)} is after the provider's own ${windowLabel(win7S).replace(/(\d+)([dh])$/, "$1 $2")} reset at ${localWhen(ref, now)}: the window resets there first; give an earlier time`);
    entries = update(accountsFile(), (pol) => {
      updateEntry((pol.accounts ??= {}), budget, fields, expiry, resetAt, ref, now, win7S);
      return pol.accounts as Policies;
    });
  }
  say(`${name} ${budget} ${dumps(entries[budget] ?? {})}`);
}

// ---- command line

const text = { type: "string" } as const;
const END = { until: text, for: text };
const COMMANDS: Record<string, { usage: string; options: NonNullable<ParseArgsConfig["options"]>; words: [number, number] }> = {
  show: { usage: "show [--skill S] [--doc]", options: { skill: text, doc: { type: "boolean" } }, words: [0, 0] },
  get: { usage: "get KEY [--skill S]", options: { skill: text }, words: [1, 1] },
  set: { usage: "set KEY VALUE [--skill S] [--until WHEN | --for DURATION]", options: { skill: text, ...END }, words: [2, Infinity] },
  unset: { usage: "unset KEY [--skill S]", options: { skill: text }, words: [1, 1] },
  accounts: {
    usage: "accounts [NAME [ends DATE] [--policy P] [--until WHEN | --for DURATION] [--reset-at WHEN] [--plan LABEL] [--provider ID]]",
    options: { policy: text, ...END, "reset-at": text, plan: text, provider: text },
    words: [0, 3],
  },
};
const NEGATIVE = /^-(\d+|\d*\.\d+)$/; // a value, not an option
const MARK = "\0";

function run(cmd: string, words: string[], v: Record<string, string | undefined>, doc: boolean): void {
  const now = nowS(),
    { skill } = v,
    key = words[0]!;
  const expiry: Expiry = v.until ? parseWhen(v.until, now) : v.for ? parseFor(v.for, now) : v.until === "" || v.for === "" ? "" : null;
  if (skill && !skills().includes(skill)) throw new UsageError(`no config in skill ${repr(skill)}; skills with config: ${skills().join(", ")}`);
  if (cmd === "show") return show(skill, doc, now);
  if (cmd === "unset") return set(key, UNSET, skill, now);
  if (cmd === "get") {
    const { s, key: k, sub } = resolve(key, skill),
      value = effective(s)[k];
    if (sub !== null && (!isDict(value) || !Object.hasOwn(value, sub))) throw new UsageError(`${k} has no entry ${repr(sub)}`);
    return say(dumps(sub === null ? value : value[sub]));
  }
  if (cmd === "set") {
    const value = parseValue(words.slice(1).join(" "));
    if (expiry === "") throw new UsageError("--until/--for needs a value on set");
    return expiry === null ? set(key, value, skill, now) : setTemp(key, value, expiry, skill, now);
  }
  const [name, field, date] = words;
  if (field !== undefined && date === undefined) throw new UsageError('ends needs a date (YYYY-MM-DD), or "" to remove it');
  if (name === undefined) {
    if (Object.keys(v).length) throw new UsageError("a field flag needs NAME");
    return listAccounts(now);
  }
  const fields: Fields = { policy: v.policy ?? null, plan: v.plan ?? null, provider: v.provider ?? null, ends: date ? parseEnds(date, now) : (date ?? null) };
  const at = v["reset-at"];
  setAccount(name, fields, expiry, at ? parseWhen(at, now) : at === "" ? "" : null, now);
}

function badUsage(msg: string, cmd?: string): number {
  process.stderr.write(`usage: config.mjs ${cmd ? COMMANDS[cmd]!.usage : "{show,get,set,unset,accounts} ..."}\nconfig.mjs: error: ${msg}\n`);
  return 2;
}

/** CLI: argv after the script name -> exit code (2 = usage error, nothing written). */
export function main(argv: string[]): number {
  const [cmd, ...rest] = argv;
  if (cmd === "-h" || cmd === "--help") {
    process.stdout.write(HELP);
    return 0;
  }
  if (cmd === undefined || !Object.hasOwn(COMMANDS, cmd)) return badUsage(cmd === undefined ? "a command is required" : `invalid command ${repr(cmd)}`);
  const {
    options,
    usage,
    words: [min, max],
  } = COMMANDS[cmd]!;
  let parsed;
  try {
    parsed = parseArgs({ args: rest.map((a) => (NEGATIVE.test(a) ? MARK + a : a)), options: { ...options, help: { type: "boolean", short: "h" } }, allowPositionals: true, strict: true });
  } catch (e) {
    return badUsage((e as Error).message, cmd);
  }
  const { help, doc, ...flags } = parsed.values as Record<string, any>;
  if (help) {
    process.stdout.write(`usage: config.mjs ${usage}\n`);
    return 0;
  }
  const words = parsed.positionals.map((w) => w.replace(MARK, ""));
  if (words.length < min || words.length > max) return badUsage(words.length < min ? "missing argument" : `unrecognized arguments: ${words.slice(max).join(" ")}`, cmd);
  if (cmd === "accounts" && words[1] !== undefined && words[1] !== "ends") return badUsage(`invalid choice ${repr(words[1])} (choose from 'ends')`, cmd);
  if (flags.until !== undefined && flags.for !== undefined) return badUsage("--until and --for exclude each other", cmd);
  try {
    run(cmd, words, flags, doc === true);
    return 0;
  } catch (e) {
    if (!(e instanceof UsageError)) throw e;
    process.stderr.write(`config: ${e.message}\n`);
    return 2;
  }
}
