// SPDX-License-Identifier: MIT
// The page's texts: the pure formats of ../../format.ts bound to the language and the present time the page's feed holds.
import type { Fields } from "../../fill.ts";
import * as f from "../../format.ts";
import type { TextKey } from "../../text.ts";
import en from "../../strings/en.json";
import zh from "../../strings/zh-TW.json";
import { lang, model } from "./feed.ts";
import type { SessionKind } from "../../data-files.ts";
import type { AccountState, AccountView, QuotaView } from "./model.ts";
import { startOf } from "./past.ts";

export const here = (): f.Loc => ({ lang: lang(), now: model().now, list: lang() === "zh-TW" ? zh : en });

export const t = (key: TextKey, fields: Fields = {}): string => f.t(here(), key, fields);
export const hm = (s: number): string => f.hm(here(), s);
export const day = (s: number): string => f.day(here(), s);
export const longDay = (s: number): string => f.longDay(here(), s);
/** Time with its day: today, tomorrow, else the date and weekday. */
export const when = (s: number): string => f.when(here(), s);
/** A recorded day; with its year when that is not the present one. */
export const dayName = (d: string): string => (d.slice(0, 4) === String(new Date(model().now * 1000).getFullYear()) ? day(startOf(d)) : d);
/** The same for a chart label: the date only when it is not today. */
export const shortWhen = (s: number): string => f.shortWhen(here(), s);
export const dur = (s: number): string => f.dur(here(), s);
export const until = (s: number): string => f.until(here(), s);
export const NONE = f.NONE;
export const pct = f.pct;
export const fine = f.fine;
export const count = f.count;
export const kindText = (kind: SessionKind | null): string => f.kindText(here(), kind);
export const usd = f.usd;
export const times = f.times;
export const figures = f.figures;
export const hourName = f.hourName;
export const ago = (a: AccountView): string => f.ago(here(), a);
export const readAt = (a: AccountView): string => f.readAt(here(), a);
export const stateText = (state: AccountState): string => f.stateText(here(), state);
export const verdict = (a: AccountView, q: QuotaView): string => f.verdict(here(), a, q);
export const firstEstimate = (q: QuotaView): string => f.firstEstimate(here(), q);
export const resets = (q: QuotaView): string => f.resets(here(), q);
export const longDays = f.longDays;
export const longName = (q: Pick<QuotaView, "length">): string => f.longName(here(), q);
export const nowSub = (a: AccountView): string => f.nowSub(here(), a);
export const sumBest = (a: AccountView): string => f.sumBest(here(), a);
export const share = (a: AccountView): string => f.share(here(), a);
