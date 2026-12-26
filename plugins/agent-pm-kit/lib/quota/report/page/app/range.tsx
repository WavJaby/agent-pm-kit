// SPDX-License-Identifier: MIT
// The chosen range: one for every view, account and layout.
import { Field } from "solid-beer";
import { createSignal, For, Show } from "solid-js";
import { live } from "./feed.ts";
import { addDays, type Day, dayOf, type Range } from "./past.ts";
import { SmallButton } from "./parts.tsx";
import { t } from "./text.ts";

const [range, setRange] = createSignal<Range>(30);
export { range };
export const today = (): Day => dayOf(live()!.day_start);

export function RangePicker() {
  const dates = () => {
    const r = range();
    return typeof r === "object" ? r : undefined;
  };
  const Pick = (props: { name: string; text: string; on: boolean; to: () => Range }) => (
    <SmallButton data-range={props.name} aria-pressed={props.on} classList={{ "primary-container": props.on }} onClick={() => setRange(props.to())}>
      {props.text}
    </SmallButton>
  );
  const DateField = (props: { end: "from" | "to"; text: string }) => (
    <Field class="label" border size="small">
      <input id={`range-${props.end}`} type="date" max={today()} value={dates()![props.end]} onChange={(e) => e.currentTarget.value && setRange({ ...dates()!, [props.end]: e.currentTarget.value })} />
      <label for={`range-${props.end}`} class="active">
        {props.text}
      </label>
    </Field>
  );
  return (
    <>
      <div class="row wrap small-space">
        <span class="quiet">{t("lv_range")}</span>
        <For each={[7, 30, 90]}>{(n) => <Pick name={String(n)} text={t("lv_days", { n })} on={range() === n} to={() => n} />}</For>
        <Pick name="all" text={t("lv_whole")} on={range() === "all"} to={() => "all"} />
        <Pick name="dates" text={t("lv_dates")} on={!!dates()} to={() => dates() ?? { from: addDays(today(), -29), to: today() }} />
      </div>
      <Show when={dates()}>
        <div class="flow tight">
          <DateField end="from" text={t("lv_from")} />
          <DateField end="to" text={t("lv_to")} />
        </div>
      </Show>
    </>
  );
}
