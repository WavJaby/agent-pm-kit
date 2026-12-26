// SPDX-License-Identifier: MIT
// The views read on demand, one tab each: the same component in the board's panel, the timeline's opened row and below the table.
import { createEffect, createSignal, Match, Show, Switch } from "solid-js";
import type { TextKey } from "../../text.ts";
import { Conversations } from "./conversations.tsx";
import { file, fileState, type LazyFile, retry, want } from "./feed.ts";
import { Dispatches, History, Models } from "./history.tsx";
import { SmallButton, TabBar } from "./parts.tsx";
import { RangePicker } from "./range.tsx";
import { t, when } from "./text.ts";

const VIEWS = ["history", "models", "conversations", "dispatch"] as const;
type ViewName = (typeof VIEWS)[number];
const TEXT: Readonly<Record<ViewName, TextKey>> = { history: "lv_history", models: "lv_models", conversations: "h_conv", dispatch: "lv_dispatch" };
// kept when another account or layout opens the views
const [view, setView] = createSignal<ViewName>("history");

/** Why a file is not shown yet, with a retry where reading it failed; nothing once it is there. */
export const FileNote = (props: { of: LazyFile }) => (
  <Switch>
    <Match when={fileState(props.of) === "unwritten"}>
      <p data-state="unwritten">{t("lv_missing")}</p>
    </Match>
    <Match when={fileState(props.of) === "loading"}>
      <p data-state="loading">{t("lv_wait")}</p>
    </Match>
    <Match when={fileState(props.of) === "failed"}>
      <p role="alert" data-state="failed">
        {t("lv_failed")}{" "}
        <SmallButton data-retry onClick={() => retry(props.of)}>
          {t("lv_retry")}
        </SmallButton>
      </p>
    </Match>
  </Switch>
);

/** only = id of the one account shown; else all of them. */
export function Views(props: { only?: string }) {
  const source = () => (view() === "conversations" ? "conv-recent" : "history"),
    ready = () => fileState(source()) === "ready";
  createEffect(() => want(source()));
  return (
    <div data-views={view()}>
      <TabBar items={VIEWS.map((v) => [v, () => t(TEXT[v])] as const)} active={view()} label={t("lv_details")} onPick={setView} />
      <div role="tabpanel" aria-label={t(TEXT[view()])}>
        <Show when={view() === "history" || view() === "conversations"}>
          <RangePicker />
        </Show>
        <FileNote of={source()} />
        <Switch>
          {/* today's part comes from live.js, so it shows without history.js too */}
          <Match when={view() === "models"}>
            <Models only={props.only} />
          </Match>
          <Match when={view() === "history" && ready()}>
            <History only={props.only} />
          </Match>
          <Match when={view() === "conversations" && ready()}>
            <Conversations only={props.only} />
          </Match>
          <Match when={view() === "dispatch" && ready()}>
            <Dispatches />
          </Match>
        </Switch>
        <Show when={ready()}>
          <p class="quiet" data-f="written">
            {t(view() === "conversations" || view() === "dispatch" ? "lv_written_conv" : "lv_written", { when: when(file(source())!.gen) })}
          </p>
        </Show>
      </div>
    </div>
  );
}
