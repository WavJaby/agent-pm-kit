// SPDX-License-Identifier: MIT
// Layout "table": every figure a sortable column, a list where the columns do not fit; below, one view at a time for all accounts or the selected one.
import { Card } from "solid-beer";
import { createSignal, For, type JSX, onCleanup, Show } from "solid-js";
import { model } from "./feed.ts";
import type { AccountView, QuotaView } from "./model.ts";
import { Lazy, Meter, ModelsToday, SmallButton, State, TabBar, Unpriced, Value } from "./parts.tsx";
import { ago, dur, firstEstimate, NONE, pct, readAt, resets, share, shortWhen, t, until, usd, verdict } from "./text.ts";
import type { TextKey } from "../../text.ts";

const Two = (props: { a: JSX.Element; b?: JSX.Element }) => (
  <>
    <div class="keep">{props.a}</div>
    <div class="quiet keep">{props.b}</div>
  </>
);
const Gauge = (props: { of: AccountView; q: QuotaView; f: string; label: string }) => (
  <div class="row small-space no-margin gauge" classList={{ quiet: props.of.stale }}>
    <Value f={`${props.f}.left`} text={pct(props.q.left)} class="bold" />
    <div class="max">
      <Meter of={props.of} q={props.q} label={props.label} />
    </div>
  </div>
);
function atReset(a: AccountView): JSX.Element {
  const f = a.week.forecast;
  if (!f) return NONE;
  const rate = f.first ? firstEstimate(a.week) : t("lv_rate_short", { r: f.rate.per_h });
  return f.out === null ? <Two a={t("lv_left", { p: pct(f.left) })} b={rate} /> : <Two a={t("lv_c_out", { when: shortWhen(f.out) })} b={f.first ? rate : t("lv_early", { d: dur(a.week.reset! - f.out) })} />;
}
const resetCell = (q: QuotaView): JSX.Element => (q.state === "open" ? <Two a={shortWhen(q.reset!)} b={until(q.reset!)} /> : NONE);

type Column = { key: TextKey; right?: boolean; by: (a: AccountView) => number | string | null; cell: (a: AccountView, pick: () => JSX.Element) => JSX.Element };
const COLUMNS: readonly Column[] = [
  { key: "lv_account", by: (a) => a.name, cell: (a, pick) => <Two a={pick()} b={a.plan ?? a.platform} /> },
  { key: "lv_t_state", by: (a) => a.state, cell: (a) => <State of={a} /> },
  { key: "lv_t_left7", by: (a) => a.week.left, cell: (a) => <Gauge of={a} q={a.week} f="week" label={t("nm7")} /> },
  { key: "lv_t_reset7", by: (a) => a.week.reset, cell: (a) => resetCell(a.week) },
  { key: "lv_t_end", by: (a) => a.week.forecast?.left ?? null, cell: atReset },
  { key: "lv_t_pace", right: true, by: (a) => (a.stale ? null : a.week.pace), cell: (a) => (a.stale || a.week.pace === null ? NONE : a.week.pace.toFixed(2)) },
  { key: "lv_t_left5", by: (a) => a.five.left, cell: (a) => <Gauge of={a} q={a.five} f="five" label={t("nm5")} /> },
  { key: "lv_t_reset5", by: (a) => a.five.reset, cell: (a) => (a.five.forecast?.out ? <Two a={shortWhen(a.five.reset!)} b={t("lv_c_out", { when: shortWhen(a.five.forecast.out) })} /> : resetCell(a.five)) },
  {
    key: "lv_t_usd",
    right: true,
    by: (a) => a.usd,
    cell: (a) => (
      <>
        <Value f="usd" text={usd(a.usd)} />
        <Unpriced of={a} />
      </>
    ),
  },
  { key: "lv_t_share", right: true, by: (a) => a.share, cell: (a) => pct(a.share) },
  { key: "lv_t_read", right: true, by: (a) => a.read, cell: (a) => <Two a={a.read === null ? NONE : shortWhen(a.read)} b={ago(a)} /> },
];
/** Not known sorts last in both directions. */
function compare(a: number | string | null, b: number | string | null, dir: 1 | -1): number {
  if (a === null || b === null) return Number(a === null) - Number(b === null);
  return dir * (typeof a === "string" ? a.localeCompare(String(b)) : a - Number(b));
}

const VIEWS = ["history", "models", "conversations", "dispatch"] as const;
type ViewName = (typeof VIEWS)[number];
const VIEW_TEXT: Readonly<Record<ViewName, TextKey>> = { history: "lv_history", models: "lv_models", conversations: "h_conv", dispatch: "lv_dispatch" };

export function Table() {
  const wide = matchMedia("(min-width: 993px)"),
    [isWide, setWide] = createSignal(wide.matches),
    onWide = (): void => void setWide(wide.matches);
  wide.addEventListener("change", onWide);
  onCleanup(() => wide.removeEventListener("change", onWide));
  // order holds the ids as sorted at the click: an update never moves a row
  const [sort, setSort] = createSignal<{ key: TextKey; dir: 1 | -1; order: string[] }>(),
    [only, setOnly] = createSignal<string>(),
    [tab, setTab] = createSignal<ViewName>("history");
  const place = (id: string): number => {
    const i = sort()!.order.indexOf(id);
    return i < 0 ? Number.POSITIVE_INFINITY : i;
  };
  const rows = () => (sort() ? [...model().accounts].sort((a, b) => place(a.id) - place(b.id)) : model().accounts),
    selected = () => model().accounts.find((a) => a.id === only()),
    best = () => model().accounts.find((a) => a.id === model().best);
  const sortBy = ({ key, by }: Column): void => {
    const now = sort(),
      dir = now?.key === key && now.dir === -1 ? 1 : -1;
    setSort({ key, dir, order: [...model().accounts].sort((a, b) => compare(by(a), by(b), dir)).map((a) => a.id) });
  };
  const pick = (a: AccountView) => (
    <button type="button" class="link" data-open={a.id} aria-pressed={only() === a.id} onClick={() => setOnly(only() === a.id ? undefined : a.id)}>
      {a.name}
    </button>
  );
  const direction = (key: TextKey) => (sort()?.key !== key ? "none" : sort()!.dir === 1 ? "ascending" : "descending");
  return (
    <>
      <Card border class="rows">
        <Show
          when={isWide()}
          fallback={
            <For each={rows()}>
              {(a) => (
                <section data-account={a.id}>
                  <div class="row top-align">
                    <div class="max">
                      {pick(a)}
                      <div class="quiet">{a.plan ?? a.platform}</div>
                    </div>
                    <State of={a} />
                  </div>
                  <div class="grid">
                    <div class="s6">
                      <div class="quiet">{t("nm7")}</div>
                      <Gauge of={a} q={a.week} f="week" label={t("nm7")} />
                    </div>
                    <div class="s6">
                      <div class="quiet">{t("nm5")}</div>
                      <Gauge of={a} q={a.five} f="five" label={t("nm5")} />
                    </div>
                  </div>
                  <div data-f="week.verdict">{verdict(a, a.week)}</div>
                  <div class="quiet">{resets(a.week)}</div>
                  <div>
                    {t("lv_day")} <Value f="usd" text={usd(a.usd)} class="bold" /> <span class="quiet">{share(a)}</span>
                  </div>
                  <Unpriced of={a} />
                  <div class="quiet">{readAt(a)}</div>
                </section>
              )}
            </For>
          }
        >
          <table class="border">
            <thead>
              <tr>
                <For each={COLUMNS}>
                  {(c) => (
                    <th classList={{ "right-align": c.right }} aria-sort={direction(c.key)}>
                      <button type="button" class="link" data-sort={c.key} onClick={() => sortBy(c)}>
                        {t(c.key)}
                        {{ none: "", ascending: " ↑", descending: " ↓" }[direction(c.key)]}
                      </button>
                    </th>
                  )}
                </For>
              </tr>
            </thead>
            <tbody>
              <For each={rows()}>
                {(a) => (
                  <tr data-account={a.id} classList={{ picked: only() === a.id }}>
                    <For each={COLUMNS}>{(c) => <td classList={{ "right-align": c.right }}>{c.cell(a, () => pick(a))}</td>}</For>
                  </tr>
                )}
              </For>
            </tbody>
          </table>
        </Show>
      </Card>
      <p>
        <Value f="total" text={t("lv_sum_today", { usd: usd(model().usd) })} /> <span data-f="best">{best() ? t("lv_sum", { n: best()!.name, p: pct(best()!.week.left), d: until(best()!.week.reset!) }) : `${t("lv_a_nobody")}.`}</span>
      </p>
      <p class="quiet">{t("lv_t_note")}</p>
      <Card border>
        <TabBar items={VIEWS.map((v) => [v, () => t(VIEW_TEXT[v])] as const)} active={tab()} label={t("lv_details")} onPick={setTab} />
        <div class="row">
          <span class="max quiet">{selected() ? t("lv_only", { n: selected()!.name }) : t("lv_pick")}</span>
          <Show when={selected()}>
            <SmallButton onClick={() => setOnly(undefined)}>{t("lv_all")}</SmallButton>
          </Show>
        </div>
        <div role="tabpanel" aria-label={t(VIEW_TEXT[tab()])}>
          <Show when={tab() === "models"}>
            <For each={selected() ? [selected()!] : model().accounts.filter((a) => a.models.length)}>
              {(a) => (
                <>
                  <h6 class="small">{a.name}</h6>
                  <ModelsToday of={a} />
                </>
              )}
            </For>
          </Show>
          <Show when={tab() === "conversations"} fallback={<Lazy name="history" title={t(tab() === "dispatch" ? "lv_dispatch" : "lv_30d")} />}>
            <Lazy name="conv-recent" title={t("lv_30d")} />
          </Show>
        </div>
      </Card>
    </>
  );
}
