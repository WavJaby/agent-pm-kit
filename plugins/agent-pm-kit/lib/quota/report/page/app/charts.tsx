// SPDX-License-Identifier: MIT
// Charts over days or hours of the day, and ranges beside each other, as inline SVG: 90 days are at most some thousand steps in one path, and the page's colours, sizes and schemes apply to them directly.
import { createSignal, For, type JSX, Show } from "solid-js";
import type { Banded, Level, QuotaAnalysis, Run } from "../../data-files.ts";
import { addDays, type Day, isUnpriced, spendOf, type Past, type PastAccount, type Spend, startOf, total, usedIn } from "./past.ts";
import { levelAt, sideOf } from "./plans.ts";
import { Axis, Cost } from "./parts.tsx";
import { dayName, hourName, NONE, pct, t, times, usd } from "./text.ts";

const COLOURS = 6; // the models after these share one colour
const WIDE_DAYS = 120; // from here a gap between two bars is thinner than a pixel

/** Marks below a title for days: the first and the last. */
const ends = (days: readonly Day[]): string[] => (days.length > 1 ? [dayName(days[0]!), "", dayName(days.at(-1)!)] : [dayName(days[0]!)]);
/** Drawing with one unit per slot (a day, an hour) and 0..100 down, and a cursor by pointer or arrow keys; text = what the chart says of a slot. */
function Plot(props: { f: string; title: string; slots: readonly string[]; marks: string[]; text: (slot: string) => string; children: JSX.Element }) {
  const [picked, setPicked] = createSignal<string>();
  const last = () => props.slots.length - 1,
    at = () => {
      const i = props.slots.indexOf(picked() ?? "");
      return i < 0 ? last() : i;
    },
    text = () => props.text(props.slots[at()]!);
  const go = (i: number): void => void setPicked(props.slots[Math.max(0, Math.min(last(), i))]);
  const point = (e: PointerEvent & { currentTarget: HTMLElement }): void => {
    const box = e.currentTarget.getBoundingClientRect();
    go(Math.floor(((e.clientX - box.left) / box.width) * props.slots.length));
  };
  const key = (e: KeyboardEvent): void => {
    const to = { ArrowLeft: at() - 1, ArrowDown: at() - 1, ArrowRight: at() + 1, ArrowUp: at() + 1, PageDown: at() - 7, PageUp: at() + 7, Home: 0, End: last() }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    go(to);
  };
  return (
    <div>
      <Axis title={props.title} marks={props.marks} />
      <div class="scrub" role="slider" tabindex="0" data-plot={props.f} aria-label={props.title} aria-valuemin={0} aria-valuemax={last()} aria-valuenow={at()} aria-valuetext={text()} onPointerMove={point} onPointerDown={point} onKeyDown={key}>
        <svg class="chart plot" aria-hidden="true" viewBox={`0 0 ${props.slots.length} 100`} preserveAspectRatio="none">
          <path class="rule" d={`M0 0H${props.slots.length}M0 50H${props.slots.length}M0 100H${props.slots.length}`} />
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
    <Plot f="used" title={t("lv_used7")} slots={props.days} marks={ends(props.days)} text={text}>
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
      <Plot f="spend" title={t("lv_usd_day", { usd: usd(top()) })} slots={props.days} marks={ends(props.days)} text={text}>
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

export type BandRow = { name: string; band: Banded; text: string; mark: number };
/** Shared axis for Bands: cuts an extreme outlier range (> 2x the second-highest bound and all marks) so one wide band does not squeeze the others. */
export function bandScale(rows: readonly BandRow[]): { low: number; high: number; cut: boolean } {
  const rawLow = Math.min(0, ...rows.map((r) => r.band.lo)),
    rawHigh = Math.max(...rows.flatMap((r) => [r.band.hi, r.mark]));
  if (rows.length < 2 || rawHigh <= rawLow) return { low: rawLow, high: rawHigh || 1, cut: false };
  const his = rows.map((r) => Math.max(r.band.hi, r.mark)).sort((a, b) => a - b),
    refHi = Math.max(his[his.length - 2]!, ...rows.map((r) => r.mark)),
    high = refHi > 0 && rawHigh > refHi * 2 ? refHi * 1.15 : rawHigh;
  const lows = rows.map((r) => Math.min(0, r.band.lo)).sort((a, b) => a - b),
    low = rawLow < -high * 0.5 && lows[1]! >= -high * 0.5 ? Math.min(lows[1]!, -high * 0.15) : rawLow;
  return { low, high, cut: high < rawHigh || low > rawLow };
}

/** One line per row on a shared scale from 0: the range, the estimate as a dot, and the value it is held against as an upright mark. A cut range extends to the edge with a continuation arrow while its text stays exact. */
export function Bands(props: { f: string; title: string; rows: readonly BandRow[] }) {
  const scale = () => bandScale(props.rows),
    x = (v: number): string => {
      const { low, high } = scale();
      return (((v - low) / (high - low)) * 100).toFixed(2);
    };
  return (
    <div data-bands={props.f}>
      <div class="bold">{props.title}</div>
      <For each={props.rows}>
        {(r) => {
          const cutLo = () => r.band.lo < scale().low,
            cutHi = () => r.band.hi > scale().high,
            cut = () => (cutLo() && cutHi() ? "both" : cutHi() ? "hi" : cutLo() ? "lo" : undefined),
            inRange = () => r.band.value >= scale().low && r.band.value <= scale().high;
          return (
            <div class="band-row" data-row={r.name} data-cut={cut()}>
              <span class="title">{r.name}</span>
              <svg class="chart band" aria-hidden="true" viewBox="0 0 100 10" preserveAspectRatio="none">
                <path class="rule" d="M0 5H100" />
                <path class="reset" d={`M${x(r.mark)} 0V10`} />
                <path class="measured" d={`M${cutLo() ? "1.5" : x(r.band.lo)} 5H${cutHi() ? "98.5" : x(r.band.hi)}`} />
                <Show when={cutHi()}>
                  <path class="measured cut" d="M95.5 2L99.5 5L95.5 8" />
                </Show>
                <Show when={cutLo()}>
                  <path class="measured cut" d="M4.5 2L0.5 5L4.5 8" />
                </Show>
                <Show when={inRange()}>
                  <path class="measured point" d={`M${x(r.band.value)} 5h0`} />
                </Show>
              </svg>
              <span class="small-text" data-value>
                {r.text}
              </span>
            </div>
          );
        }}
      </For>
    </div>
  );
}

const HOURS = Array.from({ length: 24 }, (_, h) => String(h));
const TONE = { more: "good", less: "warn", same: "" } as const;
/** $ per 1 % by hour of day: the range and the estimate of each hour, the mean as a dashed line. */
export function HourChart(props: { hours: QuotaAnalysis["by_hour"]; mean: number }) {
  const top = () => Math.max(props.mean, ...props.hours.map((h) => h.usd_per_pct?.hi ?? 0)),
    y = (v: number): string => (100 - (v / top()) * 100).toFixed(2);
  const text = (slot: string): string => {
    const h = props.hours.find((o) => String(o.hour) === slot),
      name = hourName(Number(slot));
    if (!h) return t("adv_o_absent", { h: name });
    if (!h.usd_per_pct) return t("adv_o_few", { h: name, n: h.days, k: h.needed });
    const { value, lo, hi } = h.usd_per_pct;
    return t("adv_o_at", { h: name, v: usd(value), lo: usd(lo), hi: usd(hi), n: h.days, side: t(`adv_o_${sideOf(h.usd_per_pct, props.mean)}`) });
  };
  return (
    <Plot f="hours" title={t("adv_c_hours", { top: usd(top()), m: usd(props.mean) })} slots={HOURS} marks={[hourName(0), hourName(12), hourName(24)]} text={text}>
      <path class="rate reset" d={`M0 ${y(props.mean)}H24`} />
      <For each={props.hours}>
        {(h) => (
          <Show when={h.usd_per_pct}>
            {(b) => (
              <g class={TONE[sideOf(b(), props.mean)]}>
                <path class="hour" d={`M${h.hour + 0.5} ${y(b().lo)}V${y(b().hi)}`} />
                <path class="hour point" d={`M${h.hour + 0.5} ${y(b().value)}h0`} />
              </g>
            )}
          </Show>
        )}
      </For>
    </Plot>
  );
}

/** What a $ takes of the quota over the days, against the plan's usual limits (dashed). */
export function LevelChart(props: { levels: readonly Level[]; days: readonly Day[] }) {
  const from = () => startOf(props.days[0]!),
    to = () => startOf(addDays(props.days.at(-1)!, 1)),
    top = () => Math.max(1, ...props.levels.map((l) => l.factor)) * 1.1, // room above the highest line
    y = (factor: number): string => (100 - (factor / top()) * 100).toFixed(2);
  const steps = (): string => props.levels.map(({ from: at, factor }, i) => (i ? `H${(((Math.max(at!, from()) - from()) / (to() - from())) * props.days.length).toFixed(3)}V${y(factor)}` : `M0 ${y(factor)}`)).join("") + `H${props.days.length}`;
  // the limits a day ended with
  const text = (day: Day): string => t("adv_l_at", { day: dayName(day), x: times(levelAt(props.levels, startOf(addDays(day, 1)) - 1).factor) });
  return (
    <Plot f="levels" title={t("adv_c_levels")} slots={props.days} marks={ends(props.days)} text={text}>
      <path class="rate reset" d={`M0 ${y(1)}H${props.days.length}`} />
      <path class="measured" d={steps()} />
    </Plot>
  );
}
