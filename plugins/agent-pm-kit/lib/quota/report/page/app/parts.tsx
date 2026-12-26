// SPDX-License-Identifier: MIT
// Pieces the three layouts share.
import { Button, Icon, Progress, Tab, Tabs } from "solid-beer";
import { createEffect, For, type JSX, on, onMount, Show } from "solid-js";
import { file, type LazyFile, want } from "./feed.ts";
import type { AccountState, AccountView, QuotaView } from "./model.ts";
import { firstEstimate, NONE, pct, readAt, resets, share, stateText, t, usd, verdict, when } from "./text.ts";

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

/** Place of a view whose data file is loaded on demand. */
export function Lazy(props: { name: LazyFile; title: string }) {
  onMount(() => want(props.name));
  const text = (): string => {
    const got = file(props.name);
    return got === undefined || got === "loading" ? t("lv_wait") : got === "missing" ? t("lv_missing") : t("lv_ready", { when: when(got.gen) });
  };
  return (
    <section data-lazy={props.name}>
      <h6 class="small">{props.title}</h6>
      <p class="quiet">{text()}</p>
    </section>
  );
}

export const ModelsToday = (props: { of: AccountView }) => (
  <section>
    <h6 class="small">{t("lv_models_today")}</h6>
    <Show when={props.of.models.length} fallback={<p class="quiet">{t("no_spend")}</p>}>
      <table class="border">
        <tbody>
          <For each={props.of.models}>
            {(m) => (
              <tr>
                <td>{m.model}</td>
                <td class="right-align">{m.mtok.toFixed(1)} MTok</td>
                <td class="right-align">{m.usd === null ? t("ps_unpriced") : usd(m.usd)}</td>
              </tr>
            )}
          </For>
        </tbody>
      </table>
    </Show>
  </section>
);

const Facts = (props: { of: AccountView; q: QuotaView; title: string; f: string }) => {
  const lines = (): string[] => {
    const { forecast, even } = props.q;
    return [firstEstimate(props.q), resets(props.q), forecast ? t("lv_rate", { r: forecast.rate.per_h, h: forecast.rate.hours }) : "", even === null ? "" : t("lv_even", { p: pct(even) })].filter(Boolean);
  };
  return (
    <section>
      <h6 class="small">
        {props.title}
        {t("colon")}
        {props.q.left === null ? NONE : t("lv_left", { p: pct(props.q.left) })}
      </h6>
      <p class="no-margin" data-f={`${props.f}.verdict`}>
        {verdict(props.of, props.q)}
      </p>
      <For each={lines()}>{(line) => <div class="quiet">{line}</div>}</For>
    </section>
  );
};

/** What an account opens in the board and the timeline. */
export const Details = (props: { of: AccountView }) => (
  <div class="grid" data-details={props.of.id}>
    <div class="s12 m6 l3">
      <Facts of={props.of} q={props.of.week} title={t("nm7")} f="week" />
    </div>
    <div class="s12 m6 l3">
      <Facts of={props.of} q={props.of.five} title={t("nm5")} f="five" />
    </div>
    <div class="s12 m12 l6">
      <ModelsToday of={props.of} />
      <Unpriced of={props.of} />
      <div class="quiet">
        {readAt(props.of)}
        {t("lsep")}
        {share(props.of)}
      </div>
    </div>
    <div class="s12 m6 l6">
      <Lazy name="history" title={t("lv_30d")} />
    </div>
    <div class="s12 m6 l6">
      <Lazy name="conv-recent" title={t("h_conv")} />
    </div>
  </div>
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
