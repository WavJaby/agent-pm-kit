// SPDX-License-Identifier: MIT
// Conversations of the range: searched, filtered and sorted over all rows, drawn a page at a time so some thousand stay fast.
import { Field } from "solid-beer";
import { createEffect, createMemo, createSignal, For, on, Show } from "solid-js";
import type { ConvMonth, Platform, SessionKind } from "../../data-files.ts";
import type { TextKey } from "../../text.ts";
import { type Conv, conversationsOf, type Filter, largest, matches, monthsOf, partsOf, type Share } from "./convs.ts";
import { file, fileState, type LazyFile, live, retry, want } from "./feed.ts";
import { compare } from "./model.ts";
import { type Span, spanOf, total } from "./past.ts";
import { Cost, Pick, SmallButton, SortHead } from "./parts.tsx";
import { range, today } from "./range.tsx";
import { dayName, fine, kindText, NONE, t, usd } from "./text.ts";

const PAGE = 100; // rows drawn at once
type Column = { key: TextKey; right?: boolean; by: (c: Conv) => string | number | null };
const COLUMNS: readonly Column[] = [
  { key: "lv_conv", by: (c) => c.title },
  { key: "lv_five_share", right: true, by: (c) => largest(c.shares, "five") },
  { key: "lv_t_share", right: true, by: (c) => largest(c.shares, "week") },
  { key: "lv_usd", right: true, by: (c) => c.spend.usd },
  { key: "lv_mtok", right: true, by: (c) => c.spend.mtok },
  { key: "lv_lastday", right: true, by: (c) => c.last },
];
type Measure = "five" | "week" | "usd";
const MEASURES: Partial<Record<TextKey, Measure>> = { lv_five_share: "five", lv_t_share: "week" };

const shareText = ({ value, partial }: Share): string => (value === null ? NONE : partial ? `≥${value.toFixed(1)}%` : fine(value));

export function Conversations(props: { only?: string }) {
  const [text, setText] = createSignal(""),
    [project, setProject] = createSignal<string | null>(),
    [kind, setKind] = createSignal<SessionKind | null>(),
    [account, setAccount] = createSignal<string | null>(),
    [sort, setSort] = createSignal<{ key: TextKey; dir: 1 | -1 }>({ key: "lv_usd", dir: -1 }),
    [limit, setLimit] = createSignal(PAGE),
    [opened, setOpened] = createSignal<string>();
  const recent = () => file("conv-recent")!,
    names = createMemo(() => new Map([...(file("history")?.accounts ?? []), ...live()!.accounts].map((a) => [a.id, a.name])));

  const span = createMemo(
    (): Span => {
      const listed = live()!.conv_months.map((m) => `${m}-01`);
      return spanOf(
        range(),
        [recent().from, ...listed].reduce((a, b) => (a < b ? a : b)),
        today(),
      );
    },
    undefined,
    { equals: (a, b) => a.from === b.from && a.to === b.to },
  );
  const months = createMemo((): string[] => monthsOf(recent(), live()!.conv_months, span()), undefined, { equals: (a, b) => a.join() === b.join() }),
    fileOf = (month: string): LazyFile => `conv/${month}`,
    failed = () => months().filter((m) => fileState(fileOf(m)) === "failed"),
    loading = () => months().filter((m) => fileState(fileOf(m)) === "loading").length;
  createEffect(() => {
    for (const m of months()) want(fileOf(m));
  });

  const all = createMemo(() =>
      conversationsOf(
        recent(),
        months().flatMap((m) => (file(fileOf(m)) as ConvMonth | undefined) ?? []),
        span(),
        props.only ?? account() ?? undefined,
      ),
    ),
    byId = createMemo(() => new Map(all().map((c) => [c.id, c])));
  // a stopped account live.js no longer lists has its name in history.js only
  createEffect(() => {
    if (all().some((c) => c.days.some((d) => !names().has(d.account)))) want("history");
  });
  const accounts = createMemo((): string[] => [...new Set([...names().keys(), ...all().flatMap((c) => c.days.map((d) => d.account))])]),
    name = (id: string | null): string => names().get(id ?? "") ?? id ?? "";
  /** What the range holds, and the chosen value also when it is not in it. */
  const values = <T extends string>(of: (c: Conv) => T | null, chosen: T | null | undefined): (T | null)[] => [...new Set([...all().map(of), ...(chosen === undefined ? [] : [chosen])])].sort((a, b) => compare(a, b, 1));

  const found = createMemo((): Conv[] => {
    const filter: Filter = { text: text(), project: project(), kind: kind() };
    return all().filter((c) => matches(c, filter));
  });
  const ids = createMemo((): string[] => {
    const { key, dir } = sort(),
      { by } = COLUMNS.find((c) => c.key === key)!;
    return [...found()].sort((a, b) => compare(by(a), by(b), dir) || b.spend.mtok - a.spend.mtok || compare(a.last, b.last, -1)).map((c) => c.id);
  });
  createEffect(on([text, project, kind, account, sort, range], () => setLimit(PAGE), { defer: true }));
  const sum = () => total(new Map(found().map((c) => [c.id, c.spend])));

  return (
    <>
      <div class="flow tight">
        <Field class="label search" border size="small">
          <input id="conv-search" type="search" placeholder=" " value={text()} onInput={(e) => setText(e.currentTarget.value)} />
          <label for="conv-search">{t("lv_search")}</label>
        </Field>
        <Show when={!props.only}>
          <Pick any id="conv-account" label={t("lv_account")} values={accounts()} value={account()} text={name} onPick={setAccount} />
        </Show>
        <Pick any id="conv-project" label={t("lv_project")} values={values((c) => c.project, project())} value={project()} text={(v) => v ?? t("lv_noproject")} onPick={setProject} />
        <Pick any id="conv-kind" label={t("lv_kind")} values={values((c) => c.kind, kind())} value={kind()} text={kindText} onPick={setKind} />
      </div>
      <Show when={loading()}>
        <p class="quiet" data-state="months">
          {t("lv_months", { n: loading() })}
        </p>
      </Show>
      <Show when={failed().length}>
        <p role="alert" data-state="months-failed">
          {t("lv_months_bad", { m: failed().join(", ") })}{" "}
          <SmallButton
            data-retry
            onClick={() => {
              for (const m of failed()) retry(fileOf(m));
            }}
          >
            {t("lv_retry")}
          </SmallButton>
        </p>
      </Show>
      <Show when={all().length} fallback={<Show when={!loading() && !failed().length}>{<p data-state="empty">{t("lv_none_range")}</p>}</Show>}>
        <div role="status">
          <span class="quiet">
            {t("lv_span", { from: dayName(span().from), to: dayName(span().to) })}
            {t("colon")}
          </span>
          <span data-f="conv.count">{t("lv_count", { n: found().length, usd: usd(sum().usd) })}</span>
        </div>
        <Show when={found().length} fallback={<p data-state="nomatch">{t("lv_nomatch")}</p>}>
          <p class="quiet small-text" data-f="conv.note">
            {t("lv_share_note")}
          </p>
          <Bars of={found()} by={MEASURES[sort().key] ?? "usd"} name={name} />
          <div class="convs">
            <table class="border" data-conversations>
              <thead>
                <tr>
                  <For each={COLUMNS}>{(c) => <SortHead text={c.key} right={c.right} dir={sort().key === c.key ? sort().dir : undefined} onSort={() => setSort({ key: c.key, dir: sort().key === c.key && sort().dir === -1 ? 1 : -1 })} />}</For>
                </tr>
              </thead>
              <tbody>
                {/* ids, not objects: a reload keeps the rows and the focus */}
                <For each={ids().slice(0, limit())}>
                  {(id) => {
                    let last = byId().get(id)!; // a row on its way out still draws once
                    const c = (): Conv => (last = byId().get(id) ?? last),
                      isOpen = () => opened() === id;
                    return (
                      <>
                        <tr class="top" data-conv={id}>
                          <td class="title">
                            <button type="button" class="link" aria-expanded={isOpen()} onClick={() => setOpened(isOpen() ? undefined : id)}>
                              {c().title}
                            </button>
                            <div class="quiet">{[c().project ?? t("lv_noproject"), kindText(c().kind), ...(props.only ? [] : [...new Set(c().days.map((d) => name(d.account)))])].join(" · ")}</div>
                          </td>
                          <td class="right-align" data-label={t("lv_five_share")}>
                            <Shares of={c()} quota="five" name={name} />
                          </td>
                          <td class="right-align" data-label={t("lv_t_share")}>
                            <Shares of={c()} quota="week" name={name} />
                          </td>
                          <td class="right-align" data-label={t("lv_usd")}>
                            <Cost of={c().spend} />
                          </td>
                          <td class="right-align" data-label={t("lv_mtok")}>
                            {c().spend.mtok.toFixed(1)}
                          </td>
                          <td class="right-align" data-label={t("lv_lastday")}>
                            {dayName(c().last)}
                          </td>
                        </tr>
                        <Show when={isOpen()}>
                          <tr>
                            <td class="nest" colspan={COLUMNS.length}>
                              <Parts of={c()} name={name} />
                            </td>
                          </tr>
                        </Show>
                      </>
                    );
                  }}
                </For>
              </tbody>
            </table>
          </div>
          <Show when={found().length > limit()}>
            <SmallButton data-more onClick={() => setLimit(limit() + PAGE)}>
              {t("lv_more", { n: Math.min(PAGE, found().length - limit()) })}
            </SmallButton>
          </Show>
        </Show>
      </Show>
    </>
  );
}

/** One line per account: shares of different accounts are never added. Several accounts name each. */
const Shares = (props: { of: Conv; quota: "five" | "week"; name: (id: string) => string }) => (
  <Show
    when={largest(props.of.shares, props.quota) !== null}
    fallback={
      <>
        <div>{NONE}</div>
        <div class="quiet small-text">{t("lv_no_share")}</div>
      </>
    }
  >
    <For each={props.of.shares}>
      {(s) => (
        <div data-share={s.account}>
          <Show when={props.of.shares.length > 1}>
            <span class="quiet small-text">{props.name(s.account)} </span>
          </Show>
          <span class="bold keep">{shareText(s[props.quota])}</span>
        </div>
      )}
    </For>
  </Show>
);

const TOP = 8; // bars drawn
const TONE: Readonly<Record<Platform, string>> = { claude: "s1", codex: "s2", antigravity: "s0", grok: "s3" };
const PLATFORM_NAME: Readonly<Record<Platform, string>> = { claude: "Claude", codex: "Codex", antigravity: "Antigravity", grok: "Grok" };

/** The largest conversations of the list by the sorted measure; the rest is one line of text for $ only: as a bar it would dwarf the others, and shares of several accounts do not add up. */
function Bars(props: { of: readonly Conv[]; by: Measure; name: (id: string) => string }) {
  const value = (c: Conv): number | null => (props.by === "usd" ? c.spend.usd : largest(c.shares, props.by)),
    ranked = createMemo((): Conv[] => props.of.filter((c) => value(c) !== null).sort((a, b) => value(b)! - value(a)! || b.spend.mtok - a.spend.mtok)),
    head = () => ranked().slice(0, TOP),
    rest = () => (props.by === "usd" ? ranked().slice(TOP) : []),
    restUsd = () => rest().reduce((s, c) => s + c.spend.usd, 0),
    high = () => Math.max(...head().map((c) => value(c)!)) || 1,
    shares = (c: Conv): string => c.shares.map((s) => `${c.shares.length > 1 ? `${props.name(s.account)}${t("colon")}` : ""}${t("lv_bar_shares", { five: shareText(s.five), week: shareText(s.week) })}`).join(" · "),
    label = (c: Conv): string => {
      const money = c.spend.usd === 0 && c.spend.unpriced > 0 ? t("ps_unpriced") : usd(c.spend.usd);
      return (props.by === "usd" ? [money, shares(c)] : [shares(c), money]).join(" · ");
    },
    platforms = () => [...new Set(head().map((c) => c.platform))];
  const Bar = (bar: { id: string; name: string; value: string; tone: string; size: number }) => (
    <div class="conv-bar" data-bar={bar.id}>
      <span class="name" title={bar.name}>
        {bar.name}
      </span>
      <span class="small-text" data-value>
        {bar.value}
      </span>
      <svg class="chart" aria-hidden="true" viewBox="0 0 100 10" preserveAspectRatio="none">
        <rect class={bar.tone} width={(bar.size / high()) * 100} height="10" />
      </svg>
    </div>
  );
  return (
    <Show when={head().length}>
      <div data-bars={props.by}>
        <div class="bold">{t("lv_bars", { by: t(`lv_bars_${props.by}`) })}</div>
        <For each={head()}>{(c) => <Bar id={c.id} name={c.title} value={label(c)} tone={TONE[c.platform]} size={value(c)!} />}</For>
        <Show when={rest().length}>
          <div class="conv-bar quiet" data-bar="rest">
            <span class="name">{t("lv_bars_rest", { n: rest().length })}</span>
            <span class="small-text" data-value>
              {usd(restUsd())}
            </span>
          </div>
        </Show>
        <div class="row wrap">
          <For each={platforms()}>
            {(p) => (
              <span class="state small-text">
                <svg class="chart key" viewBox="0 0 28 12" aria-hidden="true">
                  <rect class={TONE[p]} x="14" width="12" height="12" rx="2" />
                </svg>
                {PLATFORM_NAME[p]}
              </span>
            )}
          </For>
        </div>
      </div>
    </Show>
  );
}

const Parts = (props: { of: Conv; name: (id: string) => string }) => (
  <div class="scroll">
    <table class="border small-text" data-parts>
      <thead>
        <tr>
          <th>{t("lv_account")}</th>
          <th>{t("lv_model")}</th>
          <For each={["lv_usd", "lv_mtok", "lv_five_share", "lv_t_share"] as const}>{(key) => <th class="right-align">{t(key)}</th>}</For>
        </tr>
      </thead>
      <tbody>
        <For each={partsOf(props.of.days)}>
          {(p) => (
            <tr>
              <td>{props.name(p.account)}</td>
              <td>{p.model}</td>
              <td class="right-align">
                <Cost of={p.spend} />
              </td>
              <td class="right-align">{p.spend.mtok.toFixed(1)}</td>
              <td class="right-align">{shareText(p.five)}</td>
              <td class="right-align">{shareText(p.week)}</td>
            </tr>
          )}
        </For>
      </tbody>
    </table>
  </div>
);
