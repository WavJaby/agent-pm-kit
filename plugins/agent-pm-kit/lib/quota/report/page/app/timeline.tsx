// SPDX-License-Identifier: MIT
// Layout "timeline": one row per account, "now" at the same place in every row; what is left falls towards the reset.
import { Card } from "solid-beer";
import { createSignal, For, Show } from "solid-js";
import { Details } from "./details.tsx";
import { model } from "./feed.ts";
import type { AccountView, QuotaView } from "./model.ts";
import { Axis, Bank, EVERYONE, Name, SmallButton, State, Unpriced, Value } from "./parts.tsx";
import { day, firstEstimate, longName, pct, readAt, share, shortWhen, sumBest, t, usd, verdict } from "./text.ts";
import { Views } from "./views.tsx";

const TOP = 8; // px above the 100 % line: room for half a dot
const HEIGHT = 96; // px from 100 % to 0 %
const LABEL_Y = TOP + HEIGHT + 18;

/** One quota from one window length ago to one ahead. Lines sit in a stretched inner drawing, dots and the label outside it, so they keep their shape at any width. */
function Chart(props: { of: AccountView; q: QuotaView; label: string }) {
  const now = () => model().now,
    at = (s: number): number => (s - now() + props.q.length) / (2 * props.q.length), // 0..1 across the chart
    x = (s: number): string => (at(s) * 1000).toFixed(1);
  // a reading holds until the next one: steps, no slopes between them
  const measured = () => {
    const from = now() - props.q.length,
      last = props.q.runs.at(-1);
    return props.q.runs.flatMap((run) => {
      const pts = run.readings.filter(([s], i) => s >= from || (run.readings[i + 1]?.[0] ?? 0) > from);
      if (run === last && props.q.state === "open" && !props.of.stale) pts.push([now(), 100 - props.q.left!]);
      if (!pts.length) return [];
      const steps = pts.map(([s, used], i) => (i ? `H${x(s)}V${used.toFixed(1)}` : `M${x(Math.max(s, from))} ${used.toFixed(1)}`)).join("");
      return [{ steps, area: `${steps}V100H${x(Math.max(pts[0]![0], from))}Z` }];
    });
  };
  const open = () => props.q.state === "open",
    dotAt = () => (props.of.stale ? props.of.read! : now()),
    used = () => 100 - (props.q.left ?? 0);
  const end = () => {
    const f = props.q.forecast;
    return f && { s: f.out ?? props.q.reset!, used: 100 - f.left, out: f.out !== null };
  };
  const label = () => {
    const e = end();
    if (props.of.stale) return { s: dotAt(), text: t("lv_c_old", { when: shortWhen(props.of.read!) }) };
    if (!e) return { s: props.q.reset!, text: t("fc_reset", { when: shortWhen(props.q.reset!) }) };
    return { s: e.s, text: e.out ? t("lv_c_out", { when: shortWhen(e.s) }) : t("lv_c_end", { when: shortWhen(e.s), p: pct(props.q.forecast!.left) }) };
  };
  const px = (s: number): string => `${(at(s) * 100).toFixed(2)}%`,
    y = (v: number): number => TOP + (v / 100) * HEIGHT,
    anchor = (s: number): "start" | "middle" | "end" => (at(s) < 0.36 ? "start" : at(s) > 0.6 ? "end" : "middle");
  const summary = () => [`${props.of.name}, ${props.label}: ${t("lv_left", { p: pct(props.q.left) })}`, verdict(props.of, props.q), firstEstimate(props.q)].filter(Boolean).join("; ");
  return (
    <svg class="chart" classList={{ stale: props.of.stale }} role="img" aria-label={summary()}>
      <title>{summary()}</title>
      <svg aria-hidden="true" y={TOP} width="100%" height={HEIGHT} viewBox="0 0 1000 100" preserveAspectRatio="none">
        <path class="rule" d="M0 0H1000M0 50H1000M0 100H1000" />
        <For each={measured()}>
          {(run) => (
            <>
              <path class="area" d={run.area} />
              <path class="measured" d={run.steps} />
            </>
          )}
        </For>
        <Show when={open()}>
          <path class="even" d={`M${x(props.q.reset! - props.q.length)} 0L${x(props.q.reset!)} 100`} />
          <path class="reset" d={`M${x(props.q.reset!)} 0V100`} />
          <Show when={end()}>{(e) => <path class="measured rate" d={`M${x(dotAt())} ${used()}L${x(e().s)} ${e().used}`} />}</Show>
        </Show>
        <path class="now" d="M500 0V100" />
      </svg>
      <Show when={open()}>
        <Show when={end()}>{(e) => <circle class={e().out ? "out" : "end"} cx={px(e().s)} cy={y(e().used)} r="4.5" />}</Show>
        <circle class="dot" cx={px(dotAt())} cy={y(used())} r="5" />
        <text x={px(label().s)} y={LABEL_Y} text-anchor={anchor(label().s)}>
          {label().text}
        </text>
      </Show>
      <Show when={props.q.state === "over"}>
        <text x="50%" y={LABEL_Y} text-anchor="middle">
          {t("fc_reset", { when: shortWhen(props.q.reset!) })}
        </text>
      </Show>
    </svg>
  );
}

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
                    <div class="s6 m6 l4">
                      <Show when={a.five}>{(five) => <Chart of={a} q={five()} label={t("nm5")} />}</Show>
                    </div>
                    <div class="s6 m6 l4">
                      <Chart of={a} q={a.week} label={longName(a.week)} />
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
      <p class="quiet">{t("lv_k_note", { usd: usd(model().top_hour) })}</p>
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
