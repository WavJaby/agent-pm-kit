// SPDX-License-Identifier: MIT
// Pieces the three layouts share.
import { Button, Field, Icon, Progress, Tab, Tabs } from "solid-beer";
import { createEffect, For, type JSX, on, Show } from "solid-js";
import type { TextKey } from "../../text.ts";
import { model } from "./feed.ts";
import type { AccountState, AccountView, QuotaView } from "./model.ts";
import { isUnpriced, type Spend } from "./past.ts";
import { pct, stateText, t, usd, when } from "./text.ts";

const reduced = matchMedia("(prefers-reduced-motion: reduce)");
const FLASH_MS = 2400;

/** A figure that marks its own change: its background fades, or an underline when motion is unwanted. f names it for the tests. */
export function Value(props: { f: string; text: string; class?: string }) {
  let el!: HTMLSpanElement;
  createEffect(
    on(
      () => props.text,
      () => {
        el.animate(reduced.matches ? [{ textDecoration: "underline" }, { textDecoration: "underline" }] : [{ backgroundColor: "var(--primary-container)" }, { backgroundColor: "transparent" }], FLASH_MS);
      },
      { defer: true },
    ),
  );
  return (
    <span ref={el} data-f={props.f} class={props.class}>
      {props.text}
    </span>
  );
}

const SHAPES = {
  warn: "M8 2 15 14H1ZM8 6.5v3.4M8 11.4v1",
  ok: "m2.5 8.5 3.6 3.6L13.5 4",
  stop: "M14 8A6 6 0 1 1 2 8a6 6 0 0 1 12 0ZM4 12 12 4",
  clock: "M14 8A6 6 0 1 1 2 8a6 6 0 0 1 12 0ZM8 4.5V8l2.6 1.8",
  none: "M3 8h10",
  left: "M8 2v8M4.5 7 8 10.5 11.5 7M3 13.5h10",
  bars: "M3 14V7m5 7V2m5 12V9",
};
export const Shape = (props: { name: keyof typeof SHAPES; class?: string }) => (
  <Icon class={props.class}>
    <svg viewBox="0 0 16 16" aria-hidden="true" class="line">
      <path d={SHAPES[props.name]} />
    </svg>
  </Icon>
);

const LOOK: Readonly<Record<AccountState, readonly [shape: keyof typeof SHAPES, tone: string]>> = {
  stopped: ["stop", "quiet"],
  unread: ["none", "quiet"],
  old: ["clock", "warn"],
  idle: ["none", "quiet"],
  full: ["warn", "bad"],
  out: ["warn", "warn"],
  maybe: ["warn", "quiet"],
  new: ["none", "quiet"],
  left: ["left", "quiet"],
  ok: ["ok", "good"],
};
export const State = (props: { of: AccountView }) => (
  <span class={`state ${LOOK[props.of.state][1]}`}>
    <Shape name={LOOK[props.of.state][0]} class="tiny" />
    <span data-f="state">{stateText(props.of.state)}</span>
  </span>
);

/** Bar of the % left with the even-use mark. */
export const Meter = (props: { of: AccountView; q: QuotaView; label: string }) => (
  <div class="meter" classList={{ stale: props.of.stale }}>
    <Progress value={props.q.left ?? 0} max={100} aria-label={`${props.label}: ${t("lv_left", { p: pct(props.q.left) })}`} title={props.q.even === null ? undefined : t("lv_even", { p: pct(props.q.even) })} />
    <Show when={props.q.even !== null}>
      <b style={{ left: `${props.q.even}%` }} />
    </Show>
  </div>
);

export const Name = (props: { of: AccountView }) => (
  <div>
    <h6 class="small">{props.of.name}</h6>
    <div class="quiet">{props.of.plan ?? props.of.platform}</div>
  </div>
);
export const Unpriced = (props: { of: AccountView }) => (
  <Show when={props.of.unpriced > 0}>
    <div class="quiet">{t("lv_unpriced", { mt: props.of.unpriced })}</div>
  </Show>
);

/** Banked resets beside the 7 d reset: how many, the earliest expiry, when to use one. */
export const Bank = (props: { of: AccountView }) => (
  <Show when={props.of.bank}>
    {(bank) => (
      <div class="small-text" data-f="bank">
        <div>{t("lv_bank", { n: bank().count })}</div>
        <div class="quiet">{t("lv_bank_expires", { when: when(bank().expires) })}</div>
        <div class="bold">{bank().redeem <= model().now ? t("lv_bank_now") : t("lv_bank_use", { when: when(bank().redeem) })}</div>
      </div>
    )}
  </Show>
);

/** Id of the row and the panel that show all accounts together. */
export const EVERYONE = "*";

/** $ of the priced part; what has no price is named, never $0. */
export const Cost = (props: { of: Spend }) => (
  <Show when={!isUnpriced(props.of)} fallback={<span class="quiet">{t("ps_unpriced")}</span>}>
    {usd(props.of.usd)}
    <Show when={props.of.unpriced > 0}>
      <div class="quiet">{t("lv_unpriced", { mt: props.of.unpriced })}</div>
    </Show>
  </Show>
);
export const mtok = (s: Spend): string => `${s.mtok >= 1000 ? Math.round(s.mtok).toLocaleString("en-US") : s.mtok.toFixed(1)} MTok`;

export const Axis = (props: { title: string; marks: string[] }) => (
  <>
    <div class="bold">{props.title}</div>
    <div class="row quiet no-space no-margin small-text">
      <For each={props.marks}>{(m, i) => <span class={["max", "max center-align", "max right-align"][i()]}>{m}</span>}</For>
    </div>
  </>
);

/** Column title that sorts. dir undefined = the table is sorted by another column. */
export const SortHead = (props: { text: TextKey; right?: boolean; dir?: 1 | -1; onSort: () => void }) => (
  <th classList={{ "right-align": props.right }} aria-sort={props.dir === undefined ? "none" : props.dir === 1 ? "ascending" : "descending"}>
    <button type="button" class="link" data-sort={props.text} onClick={props.onSort}>
      {t(props.text)}
      {props.dir === undefined ? "" : props.dir === 1 ? " ↑" : " ↓"}
    </button>
  </th>
);

type TabItem<K extends string> = readonly [key: K, label: () => string];
/** Tabs with the keyboard use a tab list has: Tab reaches the active one, arrows, Home and End move. solid-beer's Tab is a link without address: no focus of its own. */
export function TabBar<K extends string>(props: { items: readonly TabItem<K>[]; active: K; label: string; onPick: (key: K) => void }) {
  const bar: Partial<Record<K, HTMLElement>> = {};
  const move = (e: KeyboardEvent, at: number): void => {
    const n = props.items.length,
      to = { ArrowRight: (at + 1) % n, ArrowLeft: (at + n - 1) % n, Home: 0, End: n - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    const key = props.items[to]![0];
    props.onPick(key);
    bar[key]?.focus();
  };
  return (
    <Tabs class="left-align" role="tablist" aria-label={props.label}>
      <For each={props.items}>
        {([key, label], i) => (
          <Tab
            ref={(el) => {
              bar[key] = el;
            }}
            role="tab"
            data-tab={key}
            active={props.active === key}
            aria-selected={props.active === key}
            tabindex={props.active === key ? 0 : -1}
            onClick={() => props.onPick(key)}
            onKeyDown={(e) => move(e, i())}
          >
            {label()}
          </Tab>
        )}
      </For>
    </Tabs>
  );
}

export const SmallButton = (props: JSX.ButtonHTMLAttributes<HTMLButtonElement>) => <Button border size="small" type="button" {...props} />;

/** Values to choose from, with "all" first where any is set; JSON keeps "none" (null) apart from a project of that name. */
export const Pick = <T extends string>(props: { any?: boolean; id: string; label: string; values: readonly (T | null)[]; value: T | null | undefined; text: (v: T | null) => string; onPick: (v: T | null | undefined) => void }) => (
  <Field class="label" border size="small">
    <select id={props.id} onChange={(e) => props.onPick(e.currentTarget.value ? (JSON.parse(e.currentTarget.value) as T | null) : undefined)}>
      <Show when={props.any}>
        <option value="">{t("lv_any")}</option>
      </Show>
      <For each={props.values}>
        {(v) => (
          <option value={JSON.stringify(v)} selected={v === props.value}>
            {props.text(v)}
          </option>
        )}
      </For>
    </select>
    <label for={props.id} class="active">
      {props.label}
    </label>
  </Field>
);
