// SPDX-License-Identifier: MIT
// Charts over days, as inline SVG: 90 days are at most some thousand steps in one path, and the page's colours, sizes and schemes apply to them directly.
import { createSignal, For, type JSX, Show } from "solid-js";
import type { Run } from "../../data-files.ts";
import { addDays, type Day, isUnpriced, spendOf, type Past, type PastAccount, type Spend, startOf, total, usedIn } from "./past.ts";
import { Axis, Cost } from "./parts.tsx";
import { dayName, NONE, pct, t, usd } from "./text.ts";

const COLOURS = 6; // the models after these share one colour
const WIDE_DAYS = 120; // from here a gap between two bars is thinner than a pixel

/** Drawing with one unit per day and 0..100 down, and a day cursor by pointer or arrow keys; text = what the chart says of a day. */
function Plot(props: { f: string; title: string; days: readonly Day[]; text: (day: Day) => string; children: JSX.Element }) {
  const [picked, setPicked] = createSignal<Day>();
  const last = () => props.days.length - 1,
    at = () => {
      const i = props.days.indexOf(picked() ?? "");
      return i < 0 ? last() : i;
    },
    text = () => props.text(props.days[at()]!);
  const go = (i: number): void => void setPicked(props.days[Math.max(0, Math.min(last(), i))]);
  const point = (e: PointerEvent & { currentTarget: HTMLElement }): void => {
    const box = e.currentTarget.getBoundingClientRect();
    go(Math.floor(((e.clientX - box.left) / box.width) * props.days.length));
  };
  const key = (e: KeyboardEvent): void => {
    const to = { ArrowLeft: at() - 1, ArrowDown: at() - 1, ArrowRight: at() + 1, ArrowUp: at() + 1, PageDown: at() - 7, PageUp: at() + 7, Home: 0, End: last() }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    go(to);
  };
  return (
    <div>
      <Axis title={props.title} marks={props.days.length > 1 ? [dayName(props.days[0]!), "", dayName(props.days.at(-1)!)] : [dayName(props.days[0]!)]} />
      <div class="scrub" role="slider" tabindex="0" data-plot={props.f} aria-label={props.title} aria-valuemin={0} aria-valuemax={last()} aria-valuenow={at()} aria-valuetext={text()} onPointerMove={point} onPointerDown={point} onKeyDown={key}>
        <svg class="chart plot" aria-hidden="true" viewBox={`0 0 ${props.days.length} 100`} preserveAspectRatio="none">
          <path class="rule" d={`M0 0H${props.days.length}M0 50H${props.days.length}M0 100H${props.days.length}`} />
          {props.children}
          <path class="cursor" d={`M${at() + 0.5} 0V100`} />
        </svg>
      </div>
      <div class="quiet" data-f={props.f}>
        {text()}
      </div>
    </div>
  );
}

/** Used % of one account's 7 d quota; readings hold until the next one, so steps. */
export function UsedChart(props: { runs: readonly Run[]; days: readonly Day[] }) {
  const from = () => startOf(props.days[0]!),
    to = () => startOf(addDays(props.days.at(-1)!, 1));
  const lines = () => {
    const x = (s: number): string => (((s - from()) / (to() - from())) * props.days.length).toFixed(3);
    return props.runs.flatMap(({ readings }) => {
      const pts = readings.filter(([s], i) => s < to() && (s >= from() || (readings[i + 1]?.[0] ?? 0) > from()));
      if (!pts.length) return [];
      const steps = pts.map(([s, used], i) => (i ? `H${x(s)}V${(100 - used).toFixed(1)}` : `M${x(Math.max(s, from()))} ${(100 - used).toFixed(1)}`)).join("");
      return [{ steps, area: `${steps}V100H${x(Math.max(pts[0]![0], from()))}Z` }];
    });
  };
  const text = (day: Day): string => {
    const used = usedIn(props.runs, startOf(day), startOf(addDays(day, 1)));
    return used === null ? t("lv_unread_on", { day: dayName(day) }) : t("lv_used_on", { day: dayName(day), p: pct(used) });
  };
  return (
    <Plot f="used" title={t("lv_used7")} days={props.days} text={text}>
      <path
        class="area"
        d={lines()
          .map((l) => l.area)
          .join("")}
      />
      <path
        class="measured"
        d={lines()
          .map((l) => l.steps)
          .join("")}
      />
    </Plot>
  );
}

const money = (s: Spend): string => (isUnpriced(s) ? t("ps_unpriced") : usd(s.usd));

/** $ per day, stacked by model. A model keeps its colour in every range and account. */
export function SpendChart(props: { past: Past; accounts: readonly PastAccount[]; days: readonly Day[] }) {
  const byDay = () => props.days.map((day) => spendOf(props.accounts, [day])),
    top = () => Math.max(...byDay().map((d) => total(d).usd), 0),
    slot = (model: string): number => Math.min(props.past.models.indexOf(model), COLOURS);
  const bars = (): string[] => {
    const days = byDay(),
      high = top() || 1,
      pad = props.days.length > WIDE_DAYS ? 0 : 0.1,
      paths = Array.from({ length: COLOURS + 1 }, () => "");
    days.forEach((models, i) => {
      let y = 100;
      for (const model of props.past.models) {
        const h = ((models.get(model)?.usd ?? 0) / high) * 100;
        if (!h) continue;
        paths[slot(model)] += `M${i + pad} ${y.toFixed(2)}V${(y - h).toFixed(2)}H${i + 1 - pad}V${y.toFixed(2)}Z`;
        y -= h;
      }
    });
    return paths;
  };
  /** One entry per colour; unpriced models have no bar, so no colour. */
  const legend = () => {
    const rows: { slot: number | null; name: string; sum: Spend }[] = [],
      sums = spendOf(props.accounts, props.days);
    for (const model of props.past.models) {
      const sum = sums.get(model);
      if (!sum) continue;
      const other = !isUnpriced(sum) && slot(model) === COLOURS,
        shared = other && rows.find((r) => r.slot === COLOURS);
      if (shared) shared.sum = { usd: shared.sum.usd + sum.usd, mtok: shared.sum.mtok + sum.mtok, unpriced: shared.sum.unpriced + sum.unpriced };
      else rows.push({ slot: isUnpriced(sum) ? null : slot(model), name: other ? t("lv_other") : model, sum });
    }
    return rows;
  };
  const text = (day: Day): string => {
    const models = spendOf(props.accounts, [day]),
      parts = props.past.models.flatMap((m) => (models.has(m) ? [`${m} ${money(models.get(m)!)}`] : []));
    return `${dayName(day)}${t("colon")}${parts.length ? `${money(total(models))} (${parts.join(t("lsep"))})` : NONE}`;
  };
  const [open, setOpen] = createSignal(false);
  return (
    <div>
      <Plot f="spend" title={t("lv_usd_day", { usd: usd(top()) })} days={props.days} text={text}>
        <For each={bars()}>{(d, i) => <path class={`s${i()}`} d={d} />}</For>
      </Plot>
      <div class="row wrap">
        <For each={legend()}>
          {(row) => (
            <span class="state small-text">
              <Show when={row.slot !== null}>
                <svg class="chart key" viewBox="0 0 28 12" aria-hidden="true">
                  <rect class={`s${row.slot}`} x="14" width="12" height="12" rx="2" />
                </svg>
              </Show>
              {row.name} {money(row.sum)}
            </span>
          )}
        </For>
      </div>
      <details onToggle={(e) => setOpen(e.currentTarget.open)}>
        <summary class="link">{t("lv_day_table")}</summary>
        <Show when={open()}>
          <table class="border">
            <thead>
              <tr>
                <th>{t("lv_day_col")}</th>
                <th class="right-align">{t("lv_usd")}</th>
                <th class="right-align">{t("lv_mtok")}</th>
              </tr>
            </thead>
            <tbody>
              <For each={[...props.days].reverse()}>
                {(day) => {
                  const sum = () => total(spendOf(props.accounts, [day]));
                  return (
                    <tr>
                      <td>{dayName(day)}</td>
                      <td class="right-align">
                        <Cost of={sum()} />
                      </td>
                      <td class="right-align">{sum().mtok.toFixed(1)}</td>
                    </tr>
                  );
                }}
              </For>
            </tbody>
          </table>
        </Show>
      </details>
    </div>
  );
}
