// SPDX-License-Identifier: MIT
// Contract between the report's data writers and its page. Types only.
// A data file is one classic script: `window.__quotaData(kind, payload);`, payload = one JSON object with every `</` written `<\/`, replaced atomically.
//   data/live.js         Live         every minute
//   data/history.js      History      hourly
//   data/conv-recent.js  ConvRecent   hourly
//   data/conv/YYYY-MM.js ConvMonth    hourly, when its content changed
// Units: times epoch seconds (whole); % 0..100 of the named quota; $ at API list price; MTok = million tokens of every type, cache reads included; days local "YYYY-MM-DD" of the writing machine.
// null = not known, never 0; a 0 is measured. A list is empty only when there is nothing, never when it could not be read.
// Facts only. What the page derives has no field: % left, even pace, run-out time, % left at the reset, a reading's age, an account's state, totals across accounts, peaks and dates of past windows, last 7 / 30 days.
// Conversation titles and prompts: in ConvRow only. E-mail addresses: nowhere.
import type { Platform } from "../lib.ts";

/** Raised when a field changes its meaning or goes away; a new field alone does not raise it. The page stops on another value. */
export type Schema = 1;
/** Page language: a table of strings/. */
export type Lang = "en" | "zh-TW";
export type { Platform };

type Head<Kind extends string> = {
  schema: Schema;
  kind: Kind;
  /** Time the values hold for. Rises with every write. */
  gen: number;
};

/** One account, or one Antigravity model group. */
export type AccountHead = {
  /** Same in every file and stable: the account's 12-hex hash; for a model group, its name. */
  id: string;
  /** Local alias, else a neutral name; never an e-mail address. */
  name: string;
  /** Plan as shown, e.g. "Claude Max 5x"; null = unknown plan. */
  plan: string | null;
  platform: Platform;
};

/** Meter reading: [time, used %]. */
export type Reading = [t: number, used: number];
/** Readings of one quota window, oldest first, cut to its step line: the first one, each changed value, the last one. Never spans a reset or an early refill. */
export type Run = {
  /** End of that window as the provider gave it. */
  reset: number | null;
  readings: Reading[];
};

// ---- live.js

export type Live = Head<"live"> & {
  lang: Lang;
  /** `gen` of the history.js and conv files on disk; null = not written yet. An open page reloads them when it moves. */
  history_gen: number | null;
  /** Months with a data/conv/YYYY-MM.js, newest first. */
  conv_months: string[];
  /** Local midnight `today` counts from. */
  day_start: number;
  /** In display order, stopped ones last; the order does not depend on readings, so no row moves on an update. */
  accounts: LiveAccount[];
};

export type LiveAccount = AccountHead & {
  /** Policy "stop" is in force. */
  stopped: boolean;
  /** Time of the newest meter reading. */
  read: number | null;
  /** Seconds after which this account's reading is old: the routing limit of its platform. */
  stale_after: number;
  /** null = the plan has no 5 h window. */
  five: LiveQuota | null;
  week: LiveQuota;
  today: Today;
  /** Banked resets that count in the running 7 d window; null = none, or the platform offers none. */
  bank: LiveBank | null;
};

export type LiveBank = {
  count: number;
  /** Earliest expiry. */
  expires: number;
  /** When to redeem one; at or before `gen` = now. */
  redeem: number;
};

export type LiveQuota = {
  /** Used % at `gen`: the live estimate between two meter steps, else the bare reading. Belongs to the window that ends at `reset`, also when that is past: a passed reset is not turned into 0. */
  used: number | null;
  /** End of the window: the planned early reset, else the provider's. null = no window started. */
  reset: number | null;
  /** Window length, s. */
  length: number;
  /** Rate the forecast uses, measured over the last 1 h (five) or 24 h (week) inside the window. null = too few readings since the reset. Not the pace projection. */
  rate: Rate | null;
  /** Windows with a reading in the last 5 h (five) or 7 d (week), oldest first; the last one is the window in `reset`. */
  runs: Run[];
};

export type Rate = {
  /** % per hour, never negative. */
  per_h: number;
  /** Hours of readings behind it. */
  hours: number;
};

/** Spend since `day_start`. */
export type Today = {
  /** Share of the 7 d quota this spend is worth, %. null = a model without a usable weight. */
  share_week: number | null;
  models: ModelSpend[];
  /** [start of the local clock hour, $ of the priced models], hours with spend only, oldest first. */
  hours: [t: number, usd: number][];
};

export type ModelSpend = {
  model: string;
  /** null = the model has no price; its tokens then still count in `mtok`. */
  usd: number | null;
  mtok: number;
};

// ---- history.js

export type History = Head<"history"> & {
  /** Earliest day with a record. */
  since: string | null;
  /** Every account with a record, also one live.js no longer lists. */
  accounts: HistoryAccount[];
  /** One per plan: the quota estimates of all its accounts together. */
  plans: PlanAnalysis[];
  dispatches: Dispatches | null;
  /** List prices used, $ per MTok: each Claude family's current one, then each version whose price differs. */
  prices: Price[];
  /** Spend per machine whose records are read; one entry = this machine only. */
  machines: Machine[];
};

export type HistoryAccount = AccountHead & {
  /** Whole period. */
  five: Run[];
  week: Run[];
  /** Fable's share of the 7 d quota, as % of that quota; null = the plan has no such cap. */
  fable: Run[] | null;
  /** Days before today, oldest first; today comes from live.js. */
  days: DaySpend[];
};
export type DaySpend = { day: string; models: ModelSpend[] };

/** Estimate with its 10-90 % band. */
export type Banded = { value: number; lo: number; hi: number };
/** few: under `needed` samples. zero: the band reaches 0. wide: the band is too wide. unpriced: the model has no price. */
export type Unusable = "few" | "zero" | "wide" | "unpriced";

export type PlanAnalysis = {
  /** Plan key. */
  id: string;
  name: string | null;
  platform: Platform;
  /** AccountHead.id of its accounts. */
  accounts: string[];
  five: QuotaAnalysis;
  week: QuotaAnalysis;
  /** Times the plan's limits changed, oldest first; the first entry starts with the period. */
  levels: Level[];
  /** Which token types cost quota, on 5 h; `types` is empty while samples < needed; null = no priced model with records. */
  token_types: TokenTypes | null;
  /** Spend per kind of session. */
  kinds: { kind: SessionKind; usd: number; mtok: number; sessions: number }[];
};

export type QuotaAnalysis = {
  /** Window length, s. Omitted in a file of an earlier build: the page then reads 7 d (week) or 5 h (five), as the usage log's win7 does. */
  length?: number;
  weights: ModelWeight[];
  /** Models without a price that the provider calls free: % of the quota per MTok. */
  free: { model: string; per_mtok: Banded | null; unusable: Unusable | null; samples: number; needed: number }[];
  /** By local hour of day, 0..23; hours without a sample left out. */
  by_hour: { hour: number; usd_per_pct: Banded | null; days: number; needed: number }[];
  /** Quota $ per 1 % over all hours: the mean the hours are judged against. */
  usd_per_pct: number | null;
  /** Clock hours, oldest first: their quota $ and how far the meter rose. */
  hours: { t: number; account: string; usd: number; pct: number; excluded: Exclusion | null }[];
  fit: { intervals: number; rms_pct: number | null; excluded: { from: number; to: number; account: string; usd: number | null; pct: number | null; why: Exclusion }[] };
};
/** other_machine: rise without local spend. outlier: kept, weighted down. unpriced: spend without a price. gap: no reading near an end. reset: cut by a reset. no_step: the meter did not move. low_spend: under the least spend that counts. */
export type Exclusion = "other_machine" | "outlier" | "unpriced" | "gap" | "reset" | "no_step" | "low_spend";

export type ModelWeight = {
  model: string;
  /** % of the quota per quota $ (standard rate, no long-prompt tier); null = no usable estimate, `unusable` says why. */
  pct_per_usd: Banded | null;
  unusable: Unusable | null;
  /** Median quota $, not money, of one delegated task on this model. */
  task_usd: number | null;
  samples: number;
  needed: number;
};
/** factor against the plan's usual limits, 1 = usual; 2 = each $ costs twice the %. */
export type Level = { from: number | null; factor: number; samples: number };
export type TokenTypes = {
  model: string;
  samples: number;
  needed: number;
  /** false = the token mix varies too little to tell the types apart: show no result. */
  identified: boolean;
  types: { type: "input" | "output" | "cache_read" | "cache_write_5m" | "cache_write_1h"; pct_per_mtok: Banded; expected: number }[];
};
export type SessionKind = "main" | "subagent" | "delegated" | "guardian" | "probe";

export type Dispatches = {
  count: number;
  /** In the order of the work. Medians of different stages do not add up. */
  stages: { stage: "lookup" | "brief" | "I" | "E" | "T" | "G" | "W" | "total"; count: number; median_tokens: number | null; median_usd: number | null; token_share: number | null }[];
};
export type Price = { model: string; input: number; output: number; cache_read: number; cache_write_5m: number | null; cache_write_1h: number | null };
export type Machine = { name: string | null; usd: number; responses: number; last: number | null }; // name null = this machine

// ---- conv-recent.js, conv/YYYY-MM.js

export type ConvRecent = Head<"conv-recent"> & {
  /** First day the file covers: 6 days before the writing day. */
  from: string;
  rows: ConvRow[];
};
/** The running month too, else its days before ConvRecent.from are in no file. The page takes days from ConvRecent.from on from ConvRecent and earlier ones from here, so none counts twice. */
export type ConvMonth = Head<"conv"> & { month: string; rows: ConvRow[] };

/** The part of one conversation that falls in the file's days. The page joins parts by `id`. */
export type ConvRow = {
  id: string;
  platform: Platform;
  kind: SessionKind | null;
  project: string | null;
  /** Title, else the start of the first prompt; at most 80 characters. */
  title: string;
  days: ConvDay[];
};
/** One account's and model's part of a day. */
export type ConvDay = ModelSpend & {
  day: string;
  account: string;
  /** What it used of that account's quota at the limits of its time, %. Never summed across accounts. null = no usable weight. */
  share_five: number | null;
  share_week: number | null;
};

/** Payload by kind. */
export type DataFile = Live | History | ConvRecent | ConvMonth;
