// SPDX-License-Identifier: MIT
// Layout "timeline": one row per account, "now" at the same place in every row; what is left falls towards the reset.
import { Card } from "solid-beer";
import { createSignal, For, onCleanup, Show } from "solid-js";
import { DARK, fullSvg, LIGHT, PAGE, quotaChart, type Ctx } from "../../chart.ts";
import { Details } from "./details.tsx";
import { model } from "./feed.ts";
import type { AccountView, QuotaView } from "./model.ts";
import { Axis, Bank, EVERYONE, Name, SmallButton, State, Unpriced, Value } from "./parts.tsx";
import { day, here, longName, pct, readAt, share, sumBest, t, usd, verdict } from "./text.ts";
import { Views } from "./views.tsx";

const ctx = (): Ctx => ({ loc: { ...here(), now: model().now }, pal: PAGE });

/** The whole timeline as a standalone SVG in the scheme in force, named by the day. */
function download(): void {
  const now = new Date(model().now * 1000),
    pad = (n: number): string => String(n).padStart(2, "0"),
    name = `quota-${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}.svg`,
    svg = fullSvg({ ...ctx(), pal: document.body.classList.contains("dark") ? DARK : LIGHT }, model()),
    url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" })),
    a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** One quota from one window length ago to one ahead: the shared chart at the cell's width; redrawn when the width or the model changes. */
const Chart = (props: { of: AccountView; q: QuotaView; label: string; w: number }) => <div innerHTML={props.w ? quotaChart(ctx(), props.of, props.q, props.label, props.w) : ""} />;

const Hours = (props: { of: AccountView }) => (
  <svg class="chart hours" role="img" aria-label={`${props.of.name}, ${t("lv_hours")}`}>
    <For each={props.of.hours}>
      {(v, i) => {
        const h = () => (v > 0 ? Math.max(1, (v / model().top_hour) * 60) : 0);
        return (
          <rect x={`${(i() / 24) * 100}%`} width="3.2%" y={60 - h()} height={h()} rx="1">
            <title>{`${String(i()).padStart(2, "0")}:00 ${usd(v)}`}</title>
          </rect>
        );
      }}
    </For>
    <line x1="0" x2="100%" y1="60" y2="60" />
  </svg>
);

const Left = (props: { of: AccountView; q: QuotaView; f: string; label: string }) => (
  <div>
    <div class="quiet">{props.label}</div>
    <span classList={{ quiet: props.of.stale }}>
      <Value f={`${props.f}.left`} text={pct(props.q.left)} class="large-text bold figure" />
    </span>
  </div>
);
export function Timeline() {
  const [opened, setOpened] = createSignal<string>();
  // one observer for the page: each chart cell reports its width, every chart is drawn at it
  const [width, setWidth] = createSignal(0);
  const cells = new ResizeObserver((entries) => setWidth(Math.floor(entries.at(-1)!.contentRect.width)));
  onCleanup(() => cells.disconnect());
  // a removed cell reports width 0: unobserved with its row, else every chart is blank for a frame
  const cell = (el: Element): void => {
    cells.observe(el);
    onCleanup(() => cells.unobserve(el));
  };
  const best = () => model().accounts.find((a) => a.id === model().best),
    lengths = () => [...new Set(model().accounts.map((a) => a.week.length))],
    week = () => (lengths().length === 1 ? lengths()[0]! : 7 * 86_400),
    weekDays = () => Math.round(week() / 86_400);
  return (
    <>
      <p class="large-text">
        <span data-f="best">{best() ? sumBest(best()!) : `${t("lv_a_nobody")}.`}</span> <Value f="total" text={t("lv_sum_today", { usd: usd(model().usd) })} />
      </p>
      <Card border class="rows">
        <div class="grid">
          <div class="l2 l bold">{t("lv_account")}</div>
          <div class="s6 m6 l4">
            <Axis title={t("lv_h5")} marks={[t("lv_h_ago", { h: 5 }), t("lv_now"), t("lv_h_in", { h: 5 })]} />
          </div>
          <div class="s6 m6 l4">
            <Axis title={weekDays() === 7 ? t("lv_h7") : t("lv_h_d", { d: weekDays() })} marks={[day(model().now - week()), t("lv_now"), day(model().now + week())]} />
          </div>
          <div class="l2 l">
            <Axis title={t("lv_hours")} marks={["0", "12", "24"]} />
          </div>
        </div>
        <For each={model().accounts}>
          {(a) => {
            const isOpen = () => opened() === a.id,
              charts = () => a.week.state === "open" || (a.state === "old" && a.week.runs.length > 0);
            return (
              <section data-account={a.id}>
                <div class="grid">
                  <div class="s12 m12 l2">
                    <div class="account-head">
                      <div>
                        <Name of={a} />
                        <State of={a} />
                      </div>
                      <div class="row no-margin">
                        <Show when={a.five}>{(five) => <Left of={a} q={five()} f="five" label={t("nm5")} />}</Show>
                        <Left of={a} q={a.week} f="week" label={longName(a.week)} />
                      </div>
                    </div>
                    <div class="quiet">{readAt(a)}</div>
                  </div>
                  <Show
                    when={charts()}
                    fallback={
                      <div class="s12 m12 l8 middle-align quiet">
                        {verdict(a, a.week)}
                        <Bank of={a} />
                      </div>
                    }
                  >
                    <div class="s6 m6 l4" ref={cell}>
                      <Show when={a.five}>{(five) => <Chart of={a} q={five()} label={t("nm5")} w={width()} />}</Show>
                    </div>
                    <div class="s6 m6 l4" ref={cell}>
                      <Chart of={a} q={a.week} label={longName(a.week)} w={width()} />
                      <Bank of={a} />
                    </div>
                  </Show>
                  <div class="s12 m12 l2">
                    <Value f="usd" text={usd(a.usd)} class="bold" /> <span class="quiet">{share(a)}</span>
                    <Unpriced of={a} />
                    <Show when={a.usd > 0}>
                      <Hours of={a} />
                    </Show>
                    <div class="right-align tiny-margin">
                      <SmallButton data-open={a.id} aria-expanded={isOpen()} aria-label={t("lv_details_of", { n: a.name })} onClick={() => setOpened(isOpen() ? undefined : a.id)}>
                        {t(isOpen() ? "lv_close" : "lv_details")}
                      </SmallButton>
                    </div>
                  </div>
                </div>
                <Show when={isOpen()}>
                  <Details of={a} />
                </Show>
              </section>
            );
          }}
        </For>
        <section>
          <div class="row">
            <div class="max">
              <h6 class="small">{t("lv_everyone")}</h6>
              <div class="quiet">{t("lv_everyone_sub")}</div>
            </div>
            <SmallButton data-open={EVERYONE} aria-expanded={opened() === EVERYONE} aria-label={t("lv_details_of", { n: t("lv_everyone") })} onClick={() => setOpened(opened() === EVERYONE ? undefined : EVERYONE)}>
              {t(opened() === EVERYONE ? "lv_close" : "lv_details")}
            </SmallButton>
          </div>
          <Show when={opened() === EVERYONE}>
            <Views />
          </Show>
        </section>
      </Card>
      <Legend />
      <div class="row">
        <p class="quiet max">{t("lv_k_note", { usd: usd(model().top_hour) })}</p>
        <SmallButton data-download onClick={download}>
          {t("svg_download")}
        </SmallButton>
      </div>
    </>
  );
}

const KEYS = [
  ["measured", "M0 6H28", "lv_k_left"],
  ["measured rate", "M0 6H28", "lv_k_rate"],
  ["even", "M0 1 28 11", "lv_k_even"],
  ["reset", "M14 0V12", "lv_k_reset"],
] as const;
const Legend = () => (
  <div class="row wrap quiet">
    <For each={KEYS}>
      {([look, d, text]) => (
        <span class="state">
          <svg class="chart key" viewBox="0 0 28 12" aria-hidden="true">
            <path class={look} d={d} />
          </svg>
          {t(text)}
        </span>
      )}
    </For>
    <span class="state">
      <svg class="chart key" viewBox="0 0 28 12" aria-hidden="true">
        <circle class="out" cx="14" cy="6" r="4.5" />
      </svg>
      {t("lv_k_out")}
    </span>
  </div>
);
