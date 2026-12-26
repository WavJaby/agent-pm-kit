// SPDX-License-Identifier: MIT
// Views read from history.js and today's part of live.js: history, models, dispatches.
import { createMemo, For, Show } from "solid-js";
import { file, live } from "./feed.ts";
import { type Day, daysOf, isUnpriced, noSpend, type Past, type PastAccount, pastOf, type Span, spendOf, spanOf, startOf, addDays, total, type Spend, windowsOf } from "./past.ts";
import { SpendChart, UsedChart } from "./charts.tsx";
import { Cost, mtok } from "./parts.tsx";
import { range } from "./range.tsx";
import { count, dayName, NONE, pct, t, usd, when } from "./text.ts";

/** Everything known of earlier days and today; without history.js only today. */
const usePast = () => createMemo((): Past => pastOf(file("history"), live()!));
const picked = (past: Past, only: string | undefined): PastAccount[] => past.accounts.filter((a) => !only || a.id === only);

const Gap = (props: { past: Past }) => (
  <Show when={props.past.gap}>
    <p class="quiet" data-f="gap">
      {t("lv_gap", { day: dayName(props.past.gap!) })}
    </p>
  </Show>
);

function Windows(props: { of: PastAccount; span: Span; open: boolean }) {
  const rows = () => {
    const from = startOf(props.span.from),
      to = startOf(addDays(props.span.to, 1));
    return windowsOf(props.of.week, live()!.gen)
      .filter((w) => w.end >= from && w.end < to)
      .reverse();
  };
  return (
    <Show when={rows().length} fallback={<p class="quiet">{t("lv_w_none")}</p>}>
      <details open={props.open}>
        <summary class="link">{t("lv_windows", { n: rows().length })}</summary>
        <table class="border" data-windows={props.of.id}>
          <thead>
            <tr>
              <th>{t("lv_w_end")}</th>
              <th class="right-align">{t("lv_w_peak")}</th>
            </tr>
          </thead>
          <tbody>
            <For each={rows()}>
              {(w) => (
                <tr>
                  <td>
                    {when(w.end)} <Show when={w.early}>{<span class="quiet">{t("lv_w_early")}</span>}</Show>
                  </td>
                  <td class="right-align">{pct(w.peak)}</td>
                </tr>
              )}
            </For>
          </tbody>
        </table>
      </details>
    </Show>
  );
}

export function History(props: { only?: string }) {
  const past = usePast(),
    span = createMemo((): Span => spanOf(range(), past().first, past().today), undefined, { equals: (a, b) => a.from === b.from && a.to === b.to }),
    days = createMemo((): Day[] => daysOf(span())),
    accounts = () => picked(past(), props.only),
    spent = () => total(spendOf(accounts(), days()));
  // ids, not objects: an update keeps the rows, their focus and their opened tables
  const read = createMemo(
    (): string[] => {
      if (!days().length) return [];
      const from = startOf(span().from),
        to = startOf(addDays(span().to, 1));
      return accounts()
        .filter((a) => a.week.some((r) => r.readings.some(([s], i) => s < to && (r.readings[i + 1]?.[0] ?? s) >= from)))
        .map((a) => a.id);
    },
    undefined,
    { equals: (a, b) => a.join() === b.join() },
  );
  return (
    <Show when={days().length && (read().length || spent().mtok > 0)} fallback={<p data-state="empty">{t("lv_none_range")}</p>}>
      <p class="no-margin">
        {t("lv_span", { from: dayName(span().from), to: dayName(span().to) })}
        {t("colon")}
        <b data-f="range.usd">
          <Cost of={spent()} />
        </b>
      </p>
      <Gap past={past()} />
      <div class="flow">
        <SpendChart past={past()} accounts={accounts()} days={days()} />
        <For each={read()}>
          {(id) => {
            const a = () => past().accounts.find((x) => x.id === id)!;
            return (
              <section data-history={id}>
                <Show when={!props.only}>
                  <h6 class="small">{a().name}</h6>
                </Show>
                <UsedChart runs={a().week} days={days()} />
                <Windows of={a()} span={span()} open={!!props.only} />
              </section>
            );
          }}
        </For>
      </div>
    </Show>
  );
}

const PERIODS = [1, 7, 30] as const; // days up to today

export function Models(props: { only?: string }) {
  const past = usePast();
  const tables = () =>
    picked(past(), props.only).flatMap((a) => {
      const sums = PERIODS.map((n) => spendOf([a], daysOf({ from: addDays(past().today, 1 - n), to: past().today }))),
        longest = sums.at(-1)!,
        rows = [...longest].sort(([, x], [, y]) => y.usd - x.usd || y.mtok - x.mtok).map(([model, all]) => ({ model, unpriced: isUnpriced(all), cells: sums.map((s) => s.get(model) ?? noSpend()) }));
      return rows.length ? [{ id: a.id, name: a.name, rows, totals: sums.map(total) }] : [];
    });
  // without history.js the longer periods are not known
  const known = (i: number): boolean => i === 0 || !!file("history");
  const Cell = (cell: { of: Spend; unpriced: boolean; i: number }) => (
    <td class="right-align">
      <Show when={known(cell.i)} fallback={NONE}>
        <Show when={!cell.unpriced && !isUnpriced(cell.of)} fallback={<span class="quiet">{t("ps_unpriced")}</span>}>
          {usd(cell.of.usd)}
        </Show>
        <div class="quiet keep">{mtok(cell.of)}</div>
      </Show>
    </td>
  );
  return (
    <Show when={tables().length} fallback={<p data-state="empty">{t("lv_none_range")}</p>}>
      <Gap past={past()} />
      <div class="flow broad">
        <For each={tables()}>
          {(a) => (
            <section data-models={a.id}>
              <Show when={!props.only}>
                <h6 class="small">{a.name}</h6>
              </Show>
              <div class="scroll">
                <table class="border">
                  <thead>
                    <tr>
                      <th>{t("lv_model")}</th>
                      <For each={PERIODS}>{(n) => <th class="right-align">{n === 1 ? t("lv_day") : t("lv_days", { n })}</th>}</For>
                    </tr>
                  </thead>
                  <tbody>
                    <For each={a.rows}>
                      {(row) => (
                        <tr class="top" data-model={row.model}>
                          <td class="title">{row.model}</td>
                          <For each={row.cells}>{(cell, i) => <Cell of={cell} unpriced={row.unpriced} i={i()} />}</For>
                        </tr>
                      )}
                    </For>
                    <tr class="top bold" data-model="">
                      <td>{t("lv_total")}</td>
                      <For each={a.totals}>{(cell, i) => <Cell of={cell} unpriced={false} i={i()} />}</For>
                    </tr>
                  </tbody>
                </table>
              </div>
            </section>
          )}
        </For>
      </div>
      <p class="quiet">{t("lv_noprice")}</p>
    </Show>
  );
}

const STAGE = { lookup: "dph_lookup", brief: "dph_brief", I: "dph_I", E: "dph_E", T: "dph_T", G: "dph_G", W: "dph_W", total: "dph_total" } as const;

export const Dispatches = () => (
  <Show when={file("history")?.dispatches} fallback={<p data-state="empty">{t("lv_d_none")}</p>}>
    {(d) => (
      <>
        <p class="quiet">{t("lv_d_note", { n: d().count })}</p>
        <div class="scroll">
          <table class="border" data-stages>
            <thead>
              <tr>
                <th>{t("lv_stage")}</th>
                <For each={["lv_d_count", "lv_d_tok", "lv_d_usd", "lv_d_share"] as const}>{(key) => <th class="right-align">{t(key)}</th>}</For>
              </tr>
            </thead>
            <tbody>
              <For each={d().stages}>
                {(s) => (
                  <tr classList={{ bold: s.stage === "total" }}>
                    <td>{t(STAGE[s.stage])}</td>
                    <td class="right-align">{s.count}</td>
                    <td class="right-align">{s.median_tokens === null ? NONE : count(s.median_tokens)}</td>
                    <td class="right-align">{s.median_usd === null ? NONE : usd(s.median_usd)}</td>
                    <td class="right-align">{pct(s.token_share)}</td>
                  </tr>
                )}
              </For>
            </tbody>
          </table>
        </div>
      </>
    )}
  </Show>
);
