// SPDX-License-Identifier: MIT
// Texts of the page in the language live.js names, and how a time, a duration, a % and a $ read.
import { fill, plain, type Fields } from "../../fill.ts";
import type { TextKey } from "../../text.ts";
import en from "../../strings/en.json";
import zh from "../../strings/zh-TW.json";
import { lang, model } from "./feed.ts";
import type { SessionKind } from "../../data-files.ts";
import type { AccountState, AccountView, QuotaView } from "./model.ts";
import { startOf } from "./past.ts";

export const t = (key: TextKey, fields: Fields = {}): string => plain(fill((lang() === "zh-TW" ? zh : en)[key], fields));

const DAY_S = 86_400;
const date = (s: number, options: Intl.DateTimeFormatOptions): string => new Intl.DateTimeFormat(lang(), options).format(s * 1000);
export const hm = (s: number): string => date(s, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
export const day = (s: number): string => date(s, { month: "2-digit", day: "2-digit" });
export const longDay = (s: number): string => date(s, { month: "2-digit", day: "2-digit", weekday: "short" });
const midnight = (s: number, days = 0): number => {
  const d = new Date(s * 1000);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + days).getTime();
};
const daysFrom = (s: number): number => Math.round((midnight(s) - midnight(model().now)) / (DAY_S * 1000));
/** Time with its day: today, tomorrow, else the date and weekday. */
export function when(s: number): string {
  const days = daysFrom(s);
  return days === 0 ? t("lv_today", { hm: hm(s) }) : days === 1 ? t("lv_tomorrow", { hm: hm(s) }) : `${longDay(s)} ${hm(s)}`;
}
/** A recorded day; with its year when that is not the present one. */
export const dayName = (d: string): string => (d.slice(0, 4) === String(new Date(model().now * 1000).getFullYear()) ? day(startOf(d)) : d);
/** The same for a chart label: the date only when it is not today. */
export const shortWhen = (s: number): string => (daysFrom(s) === 0 ? hm(s) : `${day(s)} ${hm(s)}`);

export function dur(s: number): string {
  const min = Math.max(0, Math.round(s / 60)),
    d = Math.floor(min / 1440),
    h = Math.floor((min % 1440) / 60);
  return d ? t(h ? "dur_dh" : "lv_dur_d", { d, h }) : h ? t(min % 60 ? "dur_hm" : "lv_dur_h", { h, m: min % 60 }) : t("dur_m", { m: min });
}
export const until = (s: number): string => t("lv_in", { d: dur(s - model().now) });
export const NONE = "–";
export const pct = (v: number | null): string => (v === null ? NONE : `${Math.round(v)}%`);
/** Small shares keep a decimal. */
export const fine = (v: number | null): string => (v === null ? NONE : v > 0 && v < 0.1 ? "<0.1%" : `${v.toFixed(1)}%`);
export const count = (v: number): string => new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 }).format(v);
export const kindText = (kind: SessionKind | null): string => (kind === null ? t("lv_nokind") : (lang() === "zh-TW" ? zh : en).kind[kind]);
export const usd = (v: number): string => (v >= 1000 ? `$${Math.round(v).toLocaleString("en-US")}` : `$${v.toFixed(2)}`);

/** A multiple: 2.00×. */
export const times = (v: number): string => `${v.toFixed(v < 10 ? 2 : 0)}×`;
/** A value of any size, to three figures. */
export const figures = (v: number): string => new Intl.NumberFormat("en-US", { maximumSignificantDigits: 3 }).format(v);
export const hourName = (h: number): string => `${String(h).padStart(2, "0")}:00`;

export const ago = (a: AccountView): string => (a.age === null ? t("lv_noread") : a.age < 60 ? t("lv_justnow") : t("lv_ago", { d: dur(a.age) }));
export const readAt = (a: AccountView): string => (a.read === null ? t("lv_noread") : t("lv_read", { when: shortWhen(a.read), ago: ago(a) }));

const STATE: Readonly<Record<AccountState, TextKey>> = { stopped: "lv_s_stopped", unread: "lv_s_unread", old: "lv_s_old", idle: "fc_unstarted", full: "fc_full", out: "lv_s_out", maybe: "lv_s_maybe", new: "lv_s_new", left: "lv_s_left", ok: "lv_s_ok" };
export const stateText = (state: AccountState): string => t(STATE[state]);

/** What one quota does up to its reset, in a sentence: the same words in every layout. */
export function verdict(a: AccountView, q: QuotaView): string {
  if (q.state === "unread") return t("mt_none");
  if (q.state === "over") return t("lv_v_over", { when: when(q.reset!) });
  if (q.state === "idle") return t("fc_unstarted");
  if (a.stale) return t("lv_v_old", { when: shortWhen(a.read!) });
  if (q.left! <= 0) return t("fc_full");
  if (!q.forecast) return t("lv_v_new");
  const { out, left } = q.forecast;
  return out === null ? t("lv_v_lasts", { p: pct(left) }) : t("lv_v_out", { when: when(out), d: dur(q.reset! - out) });
}
/** Added where the forecast rests on few readings. */
export const firstEstimate = (q: QuotaView): string => (q.forecast?.first ? t("lv_first", { h: q.forecast.rate.hours.toFixed(1) }) : "");
export const resets = (q: QuotaView): string => (q.state === "open" ? t("lv_resets", { when: when(q.reset!), d: until(q.reset!) }) : "");
export const longDays = (q: Pick<QuotaView, "length">): number => Math.round(q.length / DAY_S);
export const longName = (q: Pick<QuotaView, "length">): string => {
  const d = longDays(q);
  return d === 7 ? t("nm7") : t("nm_d", { d });
};
export const nowSub = (a: AccountView): string => {
  const days = longDays(a.week);
  return t(days === 7 ? "lv_a_now_sub" : "lv_a_now_sub_d", { p: pct(a.week.left), d: until(a.week.reset!), days });
};
export const sumBest = (a: AccountView): string => {
  const days = longDays(a.week);
  return t(days === 7 ? "lv_sum" : "lv_sum_d", { n: a.name, p: pct(a.week.left), d: until(a.week.reset!), days });
};
export const share = (a: AccountView): string => {
  if (a.usd === 0 && a.unpriced === 0) return plainEnd(t("no_spend"));
  if (a.share === null) return t("lv_noshare");
  const days = longDays(a.week);
  return t(days === 7 ? "lv_share" : "lv_share_d", { p: pct(a.share), days });
};
const plainEnd = (s: string): string => s.replace(/[.。]$/, "");
