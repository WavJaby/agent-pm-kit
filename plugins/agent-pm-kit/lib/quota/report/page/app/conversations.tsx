// SPDX-License-Identifier: MIT
// Conversations of the range: searched, filtered and sorted over all rows, drawn a page at a time so some thousand stay fast.
import { Field } from "solid-beer";
import { createEffect, createMemo, createSignal, For, on, Show } from "solid-js";
import type { ConvMonth, SessionKind } from "../../data-files.ts";
import type { TextKey } from "../../text.ts";
import { type Conv, conversationsOf, type Filter, matches, monthsOf, partsOf } from "./convs.ts";
import { file, fileState, type LazyFile, live, retry, want } from "./feed.ts";
import { compare } from "./model.ts";
import { type Span, spanOf, total } from "./past.ts";
import { Cost, SmallButton, SortHead } from "./parts.tsx";
import { range, today } from "./range.tsx";
import { dayName, fine, kindText, t, usd } from "./text.ts";

const PAGE = 100; // rows drawn at once
const COLUMNS: readonly { key: TextKey; right?: boolean; by: (c: Conv) => string | number }[] = [
  { key: "lv_conv", by: (c) => c.title },
  { key: "lv_lastday", by: (c) => c.last },
  { key: "lv_usd", right: true, by: (c) => c.spend.usd },
  { key: "lv_mtok", right: true, by: (c) => c.spend.mtok },
];

/** Values of a filter as options; JSON keeps "none" (null) apart from a project of that name. */
const Pick = <T extends string>(props: { id: string; label: string; values: readonly (T | null)[]; value: T | null | undefined; text: (v: T | null) => string; onPick: (v: T | null | undefined) => void }) => (
  <Field class="label" border size="small">
    <select id={props.id} onChange={(e) => props.onPick(e.currentTarget.value ? (JSON.parse(e.currentTarget.value) as T | null) : undefined)}>
      <option value="">{t("lv_any")}</option>
      <For each={props.values}>
        {(v) => (
          <option value={JSON.stringify(v)} selected={v === props.value}>
            {props.text(v)}
          </option>
        )}
      </For>
    </select>
    <label for={props.id} class="active">
      {props.label}
    </label>
  </Field>
);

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
          <Pick id="conv-account" label={t("lv_account")} values={accounts()} value={account()} text={name} onPick={setAccount} />
        </Show>
        <Pick id="conv-project" label={t("lv_project")} values={values((c) => c.project, project())} value={project()} text={(v) => v ?? t("lv_noproject")} onPick={setProject} />
        <Pick id="conv-kind" label={t("lv_kind")} values={values((c) => c.kind, kind())} value={kind()} text={kindText} onPick={setKind} />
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
                        <td>{dayName(c().last)}</td>
                        <td class="right-align">
                          <Cost of={c().spend} />
                        </td>
                        <td class="right-align">{c().spend.mtok.toFixed(1)}</td>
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
              <td class="right-align">{fine(p.five)}</td>
              <td class="right-align">{fine(p.week)}</td>
            </tr>
          )}
        </For>
      </tbody>
    </table>
  </div>
);
