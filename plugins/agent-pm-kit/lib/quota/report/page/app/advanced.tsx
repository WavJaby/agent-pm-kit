// SPDX-License-Identifier: MIT
// Page "Advanced": how quota relates to models and time, one plan at a time. One block per question: the answer in a sentence, a chart, the figures folded.
import { Card, Progress } from "solid-beer";
import { createEffect, createMemo, createSignal, For, type JSX, Show } from "solid-js";
import type { Banded, Exclusion, ModelWeight, PlanAnalysis, QuotaAnalysis, TokenTypes, Unusable } from "../../data-files.ts";
import type { TextKey } from "../../text.ts";
import { Bands, HourChart, LevelChart } from "./charts.tsx";
import { file, want } from "./feed.ts";
import { addDays, dayOf, daysOf } from "./past.ts";
import { baseOf, comparedTo, hoursOf, isEstimated, leftOut, type Side, sideOf } from "./plans.ts";
import { Pick, SmallButton } from "./parts.tsx";
import { dayName, figures, hm, hourName, longName, NONE, t, times, usd, when } from "./text.ts";
import { FileNote } from "./views.tsx";

const QUOTAS = ["week", "five"] as const;
type Quota = (typeof QUOTAS)[number];
// kept while another layout is open
const [planId, setPlanId] = createSignal<string>(),
  [quota, setQuota] = createSignal<Quota>("week"),
  [baseModel, setBaseModel] = createSignal<string>();
const WEEK_S = 7 * 86_400; // a file of an earlier build has no length: 7 d, as the usage log's win7 omitted
/** "7-day quota" / "30-day quota" by the plan's long window; the 5 h quota is always "5-hour". */
const quotaName = (q: Quota, a: QuotaAnalysis): string => t("adv_q", { nm: q === "week" ? longName({ length: a.length ?? WEEK_S }) : t("nm5") });

const stamp = (s: number): string => `${dayName(dayOf(s))} ${hm(s)}`;
const list = (items: readonly string[]): string => items.join(t("lsep"));
const range = (b: Banded | null, show: (v: number) => string = figures): string => (b ? t("adv_range", { lo: show(b.lo), hi: show(b.hi) }) : NONE);
const valueRange = (b: Banded, show: (v: number) => string = figures): string => `${show(b.value)} (${range(b, show)})`;

type Head = { text: TextKey; right?: boolean };
const PAGE = 100; // rows drawn at once
/** The figures behind a block, folded; drawn when opened, as some lists hold thousands of rows. */
function Raw(props: { f: string; title: string; head: readonly Head[]; rows: () => readonly (readonly string[])[] }) {
  const [open, setOpen] = createSignal(false),
    [limit, setLimit] = createSignal(PAGE);
  const Table = () => {
    const rows = createMemo(props.rows);
    return (
      <>
        <div class="scroll">
          <table class="border" data-raw={props.f}>
            <thead>
              <tr>
                <For each={props.head}>{(h) => <th classList={{ "right-align": h.right }}>{t(h.text)}</th>}</For>
              </tr>
            </thead>
            <tbody>
              <For each={rows().slice(0, limit())}>
                {(row) => (
                  <tr>
                    <For each={row}>{(cell, i) => <td classList={{ "right-align": props.head[i()]!.right }}>{cell}</td>}</For>
                  </tr>
                )}
              </For>
            </tbody>
          </table>
        </div>
        <Show when={rows().length > limit()}>
          <SmallButton onClick={() => setLimit(limit() + PAGE)}>{t("lv_more", { n: Math.min(PAGE, rows().length - limit()) })}</SmallButton>
        </Show>
      </>
    );
  };
  return (
    <details onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary class="link">{props.title}</summary>
      <Show when={open()}>
        <Table />
      </Show>
    </details>
  );
}

const Block = (props: { id: string; title: TextKey; answer: string; children?: JSX.Element }) => (
  <Card border data-block={props.id}>
    <h6 class="small">{t(props.title)}</h6>
    <p class="large-text" data-answer>
      {props.answer}
    </p>
    {props.children}
  </Card>
);

/** What an estimate lacks, with how much more it needs where that is a number. */
function lack(of: { unusable: Unusable | null; samples: number; needed: number }): string {
  const n = of.samples,
    k = of.needed;
  if (of.unusable === "few") return t("adv_u_few", { n, k, d: Math.max(0, k - n) });
  return t(of.unusable === "zero" ? "adv_u_zero" : of.unusable === "unpriced" ? "adv_u_unpriced" : "adv_u_wide", { n, k });
}

// ---- 1. models

const SIDES = ["more", "less", "same"] as const satisfies readonly Side[];
/** "more quota for A (2.00×); no difference shown for B"; null = every range holds 1. */
function sidesText(rows: readonly { model: string; band: Banded }[]): string | null {
  const parts = SIDES.flatMap((side) => {
    const of = rows.filter((r) => sideOf(r.band, 1) === side);
    return of.length ? [t(`adv_m_${side}`, { ms: list(of.map((r) => (side === "same" ? r.model : `${r.model} (${times(r.band.value)})`))) })] : [];
  });
  return rows.every((r) => sideOf(r.band, 1) === "same") ? null : parts.join(t("sep"));
}

function ModelBlock(props: { of: QuotaAnalysis }) {
  const weights = () => props.of.weights,
    base = createMemo(() => baseOf(weights(), baseModel())),
    rows = createMemo(() => (base() ? comparedTo(weights(), base()!) : [])),
    tasks = () => rows().flatMap(({ model, task }) => (task ? [{ model, band: task }] : [])),
    lacking = () => weights().filter((w) => !isEstimated(w)),
    known = () => weights().filter(isEstimated);
  const answer = (): string => {
    const name = base()?.model;
    if (!weights().length) return t("adv_m_empty");
    if (!name) return t("adv_m_none");
    if (!rows().length) return t("adv_m_one", { base: name });
    const parts = sidesText(rows().map((r) => ({ model: r.model, band: r.usd })));
    return parts ? t("adv_m_diff", { base: name, parts }) : t("adv_m_even", { base: name });
  };
  const taskAnswer = (): string => {
    const name = base()!.model;
    if (!base()!.task_usd) return t("adv_t_nobase", { base: name });
    if (!tasks().length) return t("adv_t_none", { base: name });
    const parts = sidesText(tasks());
    return parts ? t("adv_t_diff", { base: name, parts }) : t("adv_t_even", { base: name });
  };
  const chart = (of: readonly { model: string; band: Banded }[]) => of.map((r) => ({ name: r.model, band: r.band, text: valueRange(r.band, times), mark: 1 }));
  const perTask = (w: ModelWeight): string => (isEstimated(w) && w.task_usd !== null ? figures(w.pct_per_usd.value * w.task_usd) : NONE);
  const table = (): string[][] =>
    weights().map((w) => {
      const r = rows().find((x) => x.model === w.model);
      return [w.model, w.pct_per_usd ? figures(w.pct_per_usd.value) : NONE, range(w.pct_per_usd), w.task_usd === null ? NONE : usd(w.task_usd), perTask(w), r ? valueRange(r.usd, times) : w.model === base()?.model ? times(1) : NONE, r?.task ? valueRange(r.task, times) : NONE, `${w.samples} / ${w.needed}`];
    });
  return (
    <Block id="models" title="adv_h_models" answer={answer()}>
      <Show when={known().length > 1}>
        <div class="grid">
          <div class="s12 m6 l4">
            <Pick id="adv-base" label={t("adv_base")} values={known().map((w) => w.model)} value={base()?.model} text={(v) => v ?? ""} onPick={(v) => setBaseModel(v ?? undefined)} />
          </div>
        </div>
      </Show>
      <Show when={rows().length}>
        <Bands f="usd" title={t("adv_c_usd", { base: base()!.model })} rows={chart(rows().map((r) => ({ model: r.model, band: r.usd })))} />
        <p data-f="tasks">{taskAnswer()}</p>
        <Show when={tasks().length}>
          <Bands f="task" title={t("adv_c_task", { base: base()!.model })} rows={chart(tasks())} />
        </Show>
        <p class="quiet">{t("adv_c_note", { base: base()!.model })}</p>
      </Show>
      <Show when={lacking().length}>
        <div class="bold">{t("adv_lack_h")}</div>
        <ul class="inside" data-f="lacking">
          <For each={lacking()}>
            {(w) => (
              <li>
                {w.model}
                {t("colon")}
                {lack(w)}
              </li>
            )}
          </For>
        </ul>
      </Show>
      <Show when={weights().length}>
        <Raw
          f="models"
          title={t("adv_raw_models")}
          head={[{ text: "lv_model" }, { text: "adv_th_pct", right: true }, { text: "adv_th_range", right: true }, { text: "adv_th_task", right: true }, { text: "adv_th_pct_task", right: true }, { text: "adv_th_x", right: true }, { text: "adv_th_x_task", right: true }, { text: "adv_th_n", right: true }]}
          rows={table}
        />
      </Show>
    </Block>
  );
}

// ---- 2. hours

function HourBlock(props: { of: QuotaAnalysis; names: ReadonlyMap<string, string> }) {
  const hours = () => props.of.by_hour,
    judged = createMemo(() => hoursOf(props.of)),
    mean = () => props.of.usd_per_pct;
  const answer = (): string => {
    if (!hours().length) return t("adv_o_empty");
    const got = judged();
    if (!got) {
      if (hours().some((h) => h.usd_per_pct)) return t("adv_o_nomean");
      const short = hours()
        .filter((h) => h.days < h.needed)
        .sort((a, b) => a.needed - a.days - (b.needed - b.days))[0];
      return short ? t("adv_o_none", { h: hourName(short.hour), n: short.days, k: short.needed, d: short.needed - short.days }) : t("adv_o_wide");
    }
    const parts = (["more", "less"] as const).flatMap((side) => {
        const at = got.judged.filter((h) => h.side === side).map((h) => hourName(h.hour));
        return at.length ? [t(side === "more" ? "adv_o_longer" : "adv_o_shorter", { hs: list(at) })] : [];
      }),
      n = got.judged.length;
    return parts.length ? t(got.hint ? "adv_o_hint" : "adv_o_diff", { parts: parts.join(t("sep")), n }) : t("adv_o_even", { n, m: usd(mean()!) });
  };
  const days = () => hours().flatMap((h) => (h.usd_per_pct ? [h.days] : []));
  const table = (): string[][] => hours().map((h) => [hourName(h.hour), h.usd_per_pct ? usd(h.usd_per_pct.value) : NONE, range(h.usd_per_pct, usd), `${h.days} / ${h.needed}`, h.usd_per_pct && mean() !== null ? t(`adv_o_${sideOf(h.usd_per_pct, mean()!)}`) : NONE]);
  const clock = (): string[][] => [...props.of.hours].reverse().map((h) => [stamp(h.t), props.names.get(h.account) ?? h.account, usd(h.usd), `${figures(h.pct)}%`, h.excluded ? t(`adv_x_${h.excluded}`) : t("adv_x_used")]);
  return (
    <Block id="hours" title="adv_h_hours" answer={answer()}>
      <Show when={judged()}>
        <HourChart hours={hours()} mean={mean()!} />
        <p class="quiet">{t("adv_o_note", { lo: Math.min(...days()), hi: Math.max(...days()) })}</p>
      </Show>
      <Show when={hours().length}>
        <Raw f="hours" title={t("adv_raw_hours")} head={[{ text: "adv_th_hour" }, { text: "adv_th_usd", right: true }, { text: "adv_th_range", right: true }, { text: "adv_th_days", right: true }, { text: "adv_th_mean" }]} rows={table} />
      </Show>
      <Show when={props.of.hours.length}>
        <Raw f="clock" title={t("adv_raw_clock", { n: props.of.hours.length })} head={[{ text: "adv_th_from" }, { text: "lv_account" }, { text: "adv_th_std", right: true }, { text: "adv_th_rise", right: true }, { text: "adv_th_why" }]} rows={clock} />
      </Show>
    </Block>
  );
}

// ---- 3. limits

function LimitBlock(props: { of: PlanAnalysis; since: string | null; gen: number }) {
  const levels = () => props.of.levels,
    count = () => levels().reduce((n, l) => n + l.samples, 0),
    changes = () => levels().slice(1);
  const answer = (): string => {
    if (!count()) return t("adv_l_none");
    if (!changes().length) return t("adv_l_same", { n: count() });
    const { from, factor } = levels().at(-1)!;
    return t("adv_l_diff", { n: changes().length, days: list(changes().map((l) => dayName(dayOf(l.from!)))), day: dayName(dayOf(from!)), now: factor === 1 ? t("adv_l_usual") : t(factor > 1 ? "adv_l_tight" : "adv_l_loose", { x: times(factor) }) });
  };
  const days = () => {
    const first = props.since ?? (changes().length ? addDays(dayOf(changes()[0]!.from!), -1) : null);
    return first ? daysOf({ from: first, to: dayOf(props.gen) }) : [];
  };
  const table = (): string[][] => levels().map((l) => [l.from === null ? t("adv_l_start") : stamp(l.from), times(l.factor), String(l.samples)]);
  return (
    <Block id="limits" title="adv_h_limits" answer={answer()}>
      <Show when={count()}>
        <Show when={days().length}>
          <LevelChart levels={levels()} days={days()} />
        </Show>
        <p class="quiet">{t("adv_l_note")}</p>
        <Raw f="levels" title={t("adv_raw_levels")} head={[{ text: "adv_th_from" }, { text: "adv_th_factor", right: true }, { text: "adv_th_count", right: true }]} rows={table} />
      </Show>
    </Block>
  );
}

// ---- 4. token types and free models

function TokenBlock(props: { of: TokenTypes | null; free: QuotaAnalysis["free"]; quota: string }) {
  const types = () => (props.of?.identified && props.of.samples >= props.of.needed ? props.of.types : []),
    name = (x: TokenTypes["types"][number]): string => t(`adv_k_${x.type}`);
  const answer = (): string => {
    const k = props.of;
    if (!k) return t("adv_k_none");
    if (k.samples < k.needed) return t("adv_k_few", { m: k.model, n: k.samples, k: k.needed, d: k.needed - k.samples });
    if (!types().length) return t("adv_k_mixed", { m: k.model, n: k.samples });
    const costs = types().filter((x) => x.pct_per_mtok.lo > 0),
      not = types().filter((x) => x.pct_per_mtok.lo <= 0);
    return t("adv_k_ok", { m: k.model, parts: [costs.length ? t("adv_k_costs", { ks: list(costs.map(name)) }) : "", not.length ? t("adv_k_unseen", { ks: list(not.map(name)) }) : ""].filter(Boolean).join(t("sep")) });
  };
  const odd = () => types().filter((x) => sideOf(x.pct_per_mtok, x.expected) !== "same");
  const perMtok = (b: Banded): string => t("adv_per_mtok", { v: valueRange(b) });
  const freeText = (f: QuotaAnalysis["free"][number]): string => {
    if (f.unusable === "zero" || (f.per_mtok && f.per_mtok.lo <= 0)) return t("adv_f_unseen", { n: f.samples });
    return f.per_mtok ? t("adv_f_costs", { v: perMtok(f.per_mtok) }) : lack(f);
  };
  return (
    <Block id="types" title="adv_h_types" answer={answer()}>
      <Show when={types().length}>
        <Bands f="types" title={t("adv_c_types")} rows={types().map((x) => ({ name: name(x), band: x.pct_per_mtok, text: perMtok(x.pct_per_mtok), mark: x.expected }))} />
        <p class="quiet">{odd().length ? t("adv_k_odd", { ks: list(odd().map(name)) }) : t("adv_k_listed")}</p>
        <Raw f="types" title={t("adv_raw_types")} head={[{ text: "adv_th_type" }, { text: "adv_th_mtok", right: true }, { text: "adv_th_range", right: true }, { text: "adv_th_list", right: true }]} rows={() => types().map((x) => [name(x), figures(x.pct_per_mtok.value), range(x.pct_per_mtok), figures(x.expected)])} />
      </Show>
      <div class="bold">{t("adv_f_h", { q: props.quota })}</div>
      <Show when={props.free.length} fallback={<p data-f="free">{t("adv_f_none")}</p>}>
        <ul class="inside" data-f="free">
          <For each={props.free}>
            {(f) => (
              <li>
                {f.model}
                {t("colon")}
                {freeText(f)}
              </li>
            )}
          </For>
        </ul>
      </Show>
    </Block>
  );
}

// ---- 5. how sure

function SureBlock(props: { of: QuotaAnalysis["fit"]; names: ReadonlyMap<string, string> }) {
  const sums = createMemo(() => leftOut(props.of.excluded)),
    all = () => props.of.intervals + sums().out;
  const answer = (): string => {
    const { intervals: n, rms_pct: rms } = props.of;
    if (!n) return t("adv_s_none", { x: sums().out });
    return `${rms === null ? t("adv_s_norms", { n }) : t("adv_s_ok", { n, e: figures(rms) })} ${t("adv_s_out", { x: sums().out })}`;
  };
  const bars = (): { key: string; text: string; n: number }[] => [
    { key: "used", text: t("adv_x_used"), n: props.of.intervals - sums().less },
    ...(sums().less ? [{ key: "outlier", text: t("adv_x_outlier"), n: sums().less }] : []),
    ...sums().reasons.map(([why, n]: [Exclusion, number]) => ({ key: why, text: `${t("adv_s_left")}${t("colon")}${t(`adv_x_${why}`)}`, n })),
  ];
  const table = (): string[][] => [...props.of.excluded].sort((a, b) => b.from - a.from).map((x) => [stamp(x.from), stamp(x.to), props.names.get(x.account) ?? x.account, x.usd === null ? NONE : usd(x.usd), x.pct === null ? NONE : `${figures(x.pct)}%`, t(`adv_x_${x.why}`)]);
  return (
    <Block id="sure" title="adv_h_sure" answer={answer()}>
      <Show when={all()}>
        <div class="bold">{t("adv_c_sure")}</div>
        <For each={bars()}>
          {(b) => (
            <div class="band-row" data-row={b.key}>
              <span>{b.text}</span>
              <span data-value>{b.n}</span>
              <Progress class="band" value={b.n} max={all()} aria-label={b.text} />
            </div>
          )}
        </For>
        <p class="quiet">{t("adv_s_note")}</p>
      </Show>
      <Show when={props.of.excluded.length}>
        <Raw f="excluded" title={t("adv_raw_out", { n: props.of.excluded.length })} head={[{ text: "adv_th_from" }, { text: "adv_th_to" }, { text: "lv_account" }, { text: "adv_th_std", right: true }, { text: "adv_th_rise", right: true }, { text: "adv_th_why" }]} rows={table} />
      </Show>
    </Block>
  );
}

export function Advanced() {
  createEffect(() => want("history"));
  const history = () => file("history"),
    plans = () => history()?.plans ?? [],
    plan = () => plans().find((p) => p.id === planId()) ?? plans()[0],
    label = (p: PlanAnalysis | undefined): string => p?.name ?? p?.id ?? "",
    names = createMemo((): ReadonlyMap<string, string> => new Map((history()?.accounts ?? []).map((a) => [a.id, a.name])));
  return (
    <div data-advanced>
      <FileNote of="history" />
      <Show when={history()}>
        <Show when={plan()} fallback={<p data-state="empty">{t("adv_noplan")}</p>}>
          {(p) => (
            <>
              <p>{t("adv_intro")}</p>
              <Show when={plans().length > 1}>
                <div class="grid">
                  <div class="s12 m6 l4">
                    <Pick id="adv-plan" label={t("adv_plan")} values={plans().map((x) => x.id)} value={p().id} text={(id) => label(plans().find((x) => x.id === id))} onPick={(id) => setPlanId(id ?? undefined)} />
                  </div>
                </div>
              </Show>
              <div class="row wrap small-space">
                <For each={QUOTAS}>
                  {(q) => (
                    <SmallButton data-quota={q} aria-pressed={quota() === q} classList={{ "primary-container": quota() === q }} onClick={() => setQuota(q)}>
                      {quotaName(q, p()[q])}
                    </SmallButton>
                  )}
                </For>
                <span class="quiet" data-f="plan">
                  {t("adv_accounts", { p: label(p()), ns: list(p().accounts.map((id) => names().get(id) ?? id)) })}
                </span>
              </div>
              <ModelBlock of={p()[quota()]} />
              <HourBlock of={p()[quota()]} names={names()} />
              <LimitBlock of={p()} since={history()!.since} gen={history()!.gen} />
              <TokenBlock of={p().token_types} free={p()[quota()].free} quota={quotaName(quota(), p()[quota()])} />
              <SureBlock of={p()[quota()].fit} names={names()} />
              <p class="quiet" data-f="written">
                {t("lv_written_conv", { when: when(history()!.gen) })}
              </p>
            </>
          )}
        </Show>
      </Show>
    </div>
  );
}
