// SPDX-License-Identifier: MIT
// Layout "board": four answers, then one card per account; its history opens in a side panel.
import { Card, Dialog } from "solid-beer";
import { createSignal, For, Show } from "solid-js";
import { Details } from "./details.tsx";
import { model } from "./feed.ts";
import type { AccountView, QuotaView } from "./model.ts";
import { Bank, EVERYONE, Meter, Name, SmallButton, State, Unpriced, Value } from "./parts.tsx";
import { firstEstimate, longName, nowSub, pct, readAt, resets, share, t, until, usd, verdict, when } from "./text.ts";
import { Views } from "./views.tsx";

const names = (list: readonly AccountView[]): string => list.map((a) => a.name).join(", ");
const Answer = (props: { q: string; a: string; f: string; sub: string }) => (
  <Card class="s12 m6 l3" elevation="none">
    <div class="quiet">{props.q}</div>
    <h5 class="small">
      <Value f={props.f} text={props.a} />
    </h5>
    <div class="quiet">{props.sub}</div>
  </Card>
);

function Answers() {
  const all = () => model().accounts,
    of = (state: AccountView["state"]) => all().filter((a) => a.state === state),
    best = () => all().find((a) => a.id === model().best),
    outAt = (a: AccountView): number => Math.min(...[a.five, a.week].flatMap((q) => q?.forecast?.out ?? [])),
    top = () => all().reduce<AccountView | undefined>((x, a) => (a.usd > (x?.usd ?? 0) ? a : x), undefined);
  const lines = (...parts: (string | false | undefined)[]): string => parts.filter(Boolean).join("; ");
  return (
    <div class="grid">
      <Answer q={t("lv_a_now")} f="best" a={best()?.name ?? t("lv_a_nobody")} sub={best() ? nowSub(best()!) : ""} />
      <Answer
        q={t("lv_a_out")}
        f="outs"
        a={names(of("out")) || t("lv_a_none")}
        sub={lines(
          of("out")
            .map((a) => when(outAt(a)))
            .join(", "),
          of("maybe").length > 0 && t("lv_a_maybe", { n: names(of("maybe")) }),
        )}
      />
      <Answer
        q={t("lv_a_left")}
        f="lefts"
        a={
          of("left")
            .map((a) => `${a.name} ${pct(a.week.forecast!.left)}`)
            .join(", ") || t("lv_a_none")
        }
        sub={of("left")
          .map((a) => t("lv_resets", { when: when(a.week.reset!), d: until(a.week.reset!) }))
          .join("; ")}
      />
      <Answer q={t("lv_a_today")} f="total" a={usd(model().usd)} sub={lines(top() && t("lv_a_top", { n: top()!.name, p: pct((top()!.usd / model().usd) * 100) }), of("old").length > 0 && t("lv_a_old", { n: names(of("old")) }))} />
    </div>
  );
}

const Quota = (props: { of: AccountView; q: QuotaView; f: string; label: string; big?: boolean }) => (
  <div>
    <div class="row">
      <span class="max quiet">{props.label}</span>
      <span classList={{ quiet: props.of.stale }}>
        <Value f={`${props.f}.left`} text={pct(props.q.left)} class={props.big ? "large-text bold figure" : "large-text bold"} />
      </span>
    </div>
    <Meter of={props.of} q={props.q} label={props.label} />
    <div data-f={`${props.f}.verdict`}>{verdict(props.of, props.q)}</div>
    <div class="quiet">{firstEstimate(props.q)}</div>
    <div class="quiet">{resets(props.q)}</div>
    <Show when={props.f === "week"}>
      <Bank of={props.of} />
    </Show>
  </div>
);

export function Board() {
  // two signals: the panel keeps its content while it slides out
  const [shown, setShown] = createSignal(false),
    [picked, setPicked] = createSignal<string>();
  const account = () => model().accounts.find((a) => a.id === picked()),
    label = () => (picked() ? t("lv_history_of", { n: account()?.name ?? t("lv_everyone") }) : "");
  const open = (id: string): void => {
    setPicked(id);
    setShown(true);
  };
  return (
    <>
      <Answers />
      <div class="grid">
        <For each={model().accounts}>
          {(a) => (
            <Card border class="s12 m6 l4 account" data-account={a.id}>
              <div class="row top-align">
                <div class="max">
                  <Name of={a} />
                </div>
                <State of={a} />
              </div>
              <Quota of={a} q={a.week} f="week" label={longName(a.week)} big />
              <Show when={a.five}>{(five) => <Quota of={a} q={five()} f="five" label={t("nm5")} />}</Show>
              <div class="row">
                <span class="max quiet">{t("lv_day")}</span>
                <div class="right-align">
                  <Value f="usd" text={usd(a.usd)} class="large-text bold" />
                  <div class="quiet">{share(a)}</div>
                  <Unpriced of={a} />
                </div>
              </div>
              <div class="row">
                <span class="max quiet">{readAt(a)}</span>
                <SmallButton data-open={a.id} aria-label={t("lv_history_of", { n: a.name })} aria-haspopup="dialog" onClick={() => open(a.id)}>
                  {t("lv_history")}
                </SmallButton>
              </div>
            </Card>
          )}
        </For>
      </div>
      <Card border class="row">
        <div class="max">
          <h6 class="small">{t("lv_everyone")}</h6>
          <div class="quiet">{t("lv_everyone_sub")}</div>
        </div>
        <SmallButton data-open={EVERYONE} aria-label={t("lv_history_of", { n: t("lv_everyone") })} aria-haspopup="dialog" onClick={() => open(EVERYONE)}>
          {t("lv_history")}
        </SmallButton>
      </Card>
      <p class="quiet">{t("lv_bar_note")}</p>
      <Dialog show={shown()} class="right panel" aria-label={label()} closeLabel={t("lv_close")} closeOnClickOutside onClose={() => setShown(false)}>
        <Show when={account()}>
          {(a) => (
            <>
              <Name of={a()} />
              <State of={a()} />
              <Details of={a()} />
            </>
          )}
        </Show>
        <Show when={picked() === EVERYONE}>
          <h6 class="small">{t("lv_everyone")}</h6>
          <Views />
        </Show>
      </Dialog>
    </>
  );
}
