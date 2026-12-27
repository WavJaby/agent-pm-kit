// SPDX-License-Identifier: MIT
// What one account opens in the board and the timeline: its quotas in words, then the shared views.
import { For, Show } from "solid-js";
import type { AccountView, QuotaView } from "./model.ts";
import { Unpriced } from "./parts.tsx";
import { firstEstimate, longName, NONE, pct, readAt, resets, share, t, usd, verdict } from "./text.ts";
import { Views } from "./views.tsx";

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

export const Details = (props: { of: AccountView }) => (
  <div data-details={props.of.id}>
    <div class="flow">
      <Facts of={props.of} q={props.of.week} title={longName(props.of.week)} f="week" />
      <Show when={props.of.five}>{(five) => <Facts of={props.of} q={five()} title={t("nm5")} f="five" />}</Show>
      <section>
        <h6 class="small">{t("lv_day")}</h6>
        <div>
          {usd(props.of.usd)} <span class="quiet">{share(props.of)}</span>
        </div>
        <Unpriced of={props.of} />
        <div class="quiet">{readAt(props.of)}</div>
      </section>
    </div>
    <Views only={props.of.id} />
  </div>
);
