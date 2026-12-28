// SPDX-License-Identifier: MIT
// Texts and formats of the quota report as pure functions of a locale: the page and the SVG command call the same ones. No I/O, no DOM.
import { fill, plain, type Fields } from "./fill.ts";
import type { Lang, SessionKind } from "./data-files.ts";
import type { AccountState, AccountView, QuotaView } from "./page/app/model.ts";
import type { Table, TextKey } from "./text.ts";

/** lang: the language of the texts; now: epoch s the times are read against; list: the table of lang. */
export type Loc = { lang: Lang; now: number; list: Table };

const DAY_S = 86_400;
const date = (loc: Loc, s: number, options: Intl.DateTimeFormatOptions): string => new Intl.DateTimeFormat(loc.lang, options).format(s * 1000);
export const t = (loc: Loc, key: TextKey, fields: Fields = {}): string => plain(fill(loc.list[key], fields));
export const hm = (loc: Loc, s: number): string => date(loc, s, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
export const day = (loc: Loc, s: number): string => date(loc, s, { month: "2-digit", day: "2-digit" });
export const longDay = (loc: Loc, s: number): string => date(loc, s, { month: "2-digit", day: "2-digit", weekday: "short" });
const midnight = (s: number, days = 0): number => {
  const d = new Date(s * 1000);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + days).getTime();
};
const daysFrom = (loc: Loc, s: number): number => Math.round((midnight(s) - midnight(loc.now)) / (DAY_S * 1000));
/** Time with its day: today, tomorrow, else the date and weekday. */
export function when(loc: Loc, s: number): string {
  const days = daysFrom(loc, s);
  return days === 0 ? t(loc, "lv_today", { hm: hm(loc, s) }) : days === 1 ? t(loc, "lv_tomorrow", { hm: hm(loc, s) }) : `${longDay(loc, s)} ${hm(loc, s)}`;
}
/** The same for a chart label: the date only when it is not today. */
export const shortWhen = (loc: Loc, s: number): string => (daysFrom(loc, s) === 0 ? hm(loc, s) : `${day(loc, s)} ${hm(loc, s)}`);

export function dur(loc: Loc, s: number): string {
  const min = Math.max(0, Math.round(s / 60)),
    d = Math.floor(min / 1440),
    h = Math.floor((min % 1440) / 60);
  return d ? t(loc, h ? "dur_dh" : "lv_dur_d", { d, h }) : h ? t(loc, min % 60 ? "dur_hm" : "lv_dur_h", { h, m: min % 60 }) : t(loc, "dur_m", { m: min });
}
export const until = (loc: Loc, s: number): string => t(loc, "lv_in", { d: dur(loc, s - loc.now) });
export const NONE = "–";
export const pct = (v: number | null): string => (v === null ? NONE : `${Math.round(v)}%`);
/** Small shares keep a decimal. */
export const fine = (v: number | null): string => (v === null ? NONE : v > 0 && v < 0.1 ? "<0.1%" : `${v.toFixed(1)}%`);
export const count = (v: number): string => new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 }).format(v);
export const kindText = (loc: Loc, kind: SessionKind | null): string => (kind === null ? t(loc, "lv_nokind") : loc.list.kind[kind]);
export const usd = (v: number): string => (v >= 1000 ? `$${Math.round(v).toLocaleString("en-US")}` : `$${v.toFixed(2)}`);

/** A multiple: 2.00×. */
export const times = (v: number): string => `${v.toFixed(v < 10 ? 2 : 0)}×`;
/** A value of any size, to three figures. */
export const figures = (v: number): string => new Intl.NumberFormat("en-US", { maximumSignificantDigits: 3 }).format(v);
export const hourName = (h: number): string => `${String(h).padStart(2, "0")}:00`;

export const ago = (loc: Loc, a: AccountView): string => (a.age === null ? t(loc, "lv_noread") : a.age < 60 ? t(loc, "lv_justnow") : t(loc, "lv_ago", { d: dur(loc, a.age) }));
export const readAt = (loc: Loc, a: AccountView): string => (a.read === null ? t(loc, "lv_noread") : t(loc, "lv_read", { when: shortWhen(loc, a.read), ago: ago(loc, a) }));

const STATE: Readonly<Record<AccountState, TextKey>> = { stopped: "lv_s_stopped", unread: "lv_s_unread", old: "lv_s_old", idle: "fc_unstarted", full: "fc_full", out: "lv_s_out", maybe: "lv_s_maybe", new: "lv_s_new", left: "lv_s_left", ok: "lv_s_ok" };
export const stateText = (loc: Loc, state: AccountState): string => t(loc, STATE[state]);

/** What one quota does up to its reset, in a sentence: the same words in every layout. */
export function verdict(loc: Loc, a: AccountView, q: QuotaView): string {
  if (q.state === "unread") return t(loc, "mt_none");
  if (q.state === "over") return t(loc, "lv_v_over", { when: when(loc, q.reset!) });
  if (q.state === "idle") return t(loc, "fc_unstarted");
  if (a.stale) return t(loc, "lv_v_old", { when: shortWhen(loc, a.read!) });
  if (q.left! <= 0) return t(loc, "fc_full");
  if (!q.forecast) return t(loc, "lv_v_new");
  const { out, left } = q.forecast;
  return out === null ? t(loc, "lv_v_lasts", { p: pct(left) }) : t(loc, "lv_v_out", { when: when(loc, out), d: dur(loc, q.reset! - out) });
}
/** Added where the forecast rests on few readings. */
export const firstEstimate = (loc: Loc, q: QuotaView): string => (q.forecast?.first ? t(loc, "lv_first", { h: q.forecast.rate.hours.toFixed(1) }) : "");
export const resets = (loc: Loc, q: QuotaView): string => (q.state === "open" ? t(loc, "lv_resets", { when: when(loc, q.reset!), d: until(loc, q.reset!) }) : "");
export const longDays = (q: Pick<QuotaView, "length">): number => Math.round(q.length / DAY_S);
export const longName = (loc: Loc, q: Pick<QuotaView, "length">): string => {
  const d = longDays(q);
  return d === 7 ? t(loc, "nm7") : t(loc, "nm_d", { d });
};
export const nowSub = (loc: Loc, a: AccountView): string => {
  const days = longDays(a.week);
  return t(loc, days === 7 ? "lv_a_now_sub" : "lv_a_now_sub_d", { p: pct(a.week.left), d: until(loc, a.week.reset!), days });
};
export const sumBest = (loc: Loc, a: AccountView): string => {
  const days = longDays(a.week);
  return t(loc, days === 7 ? "lv_sum" : "lv_sum_d", { n: a.name, p: pct(a.week.left), d: until(loc, a.week.reset!), days });
};
export const share = (loc: Loc, a: AccountView): string => {
  if (a.usd === 0 && a.unpriced === 0) return plainEnd(t(loc, "no_spend"));
  if (a.share === null) return t(loc, "lv_noshare");
  const days = longDays(a.week);
  return t(loc, days === 7 ? "lv_share" : "lv_share_d", { p: pct(a.share), days });
};
const plainEnd = (s: string): string => s.replace(/[.。]$/, "");
