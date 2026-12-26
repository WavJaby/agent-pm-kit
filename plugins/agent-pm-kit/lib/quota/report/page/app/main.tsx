// SPDX-License-Identifier: MIT
// Report page, built by tools/build_page.ts into one file that opens from file://: header, banners, layout switch.
import "solid-beer/styles.css";
import "solid-beer/runtime";
import "./app.css";
import { AppBar, Card } from "solid-beer";
import { createEffect, createSignal, Match, Show, Switch } from "solid-js";
import { render } from "solid-js/web";
import { Advanced } from "./advanced.tsx";
import { Board } from "./board.tsx";
import { lang, live, mismatch, missing, model, start } from "./feed.ts";
import { Shape, TabBar } from "./parts.tsx";
import { Table } from "./table.tsx";
import { dur, hm, longDay, t } from "./text.ts";
import { Timeline } from "./timeline.tsx";

const LAYOUT_KEY = "quota-report.layout";
const LAYOUTS = ["board", "timeline", "table", "advanced"] as const;
type Layout = (typeof LAYOUTS)[number];

// Storage throws when the browser blocks it for file:// pages; the choice is then lost, nothing else.
function storedLayout(): Layout {
  try {
    return LAYOUTS.find((l) => l === localStorage.getItem(LAYOUT_KEY)) ?? "timeline";
  } catch {
    return "timeline";
  }
}
function storeLayout(layout: Layout): void {
  try {
    localStorage.setItem(LAYOUT_KEY, layout);
  } catch {}
}

// BeerCSS themes by body class, not by media query.
const dark = matchMedia("(prefers-color-scheme: dark)");
const theme = (): void => {
  document.body.classList.toggle("dark", dark.matches);
  document.body.classList.toggle("light", !dark.matches);
};
dark.addEventListener("change", theme);
theme();

const Banner = (props: { id: string; text: string }) => (
  <Card class="error-container row" role="alert" data-banner={props.id}>
    <Shape name="warn" />
    <div class="max">{props.text}</div>
  </Card>
);

function App() {
  const [layout, setLayout] = createSignal(storedLayout());
  createEffect(() => {
    document.documentElement.lang = lang();
    document.title = t("lv_title");
  });
  const choose = (next: Layout): void => {
    setLayout(next);
    storeLayout(next);
  };
  return (
    <>
      <AppBar>
        <nav class="wide">
          <Shape name="bars" />
          <h6 class="small">
            {t("lv_title")} <span class="quiet">{longDay(model().now)}</span>
          </h6>
          <Show when={live() && model().read !== null}>
            <span class="max quiet right-align small-text" data-f="read">
              {t("lv_last", { when: hm(model().read!) })}
            </span>
          </Show>
        </nav>
      </AppBar>
      <main class="wide">
        <TabBar items={LAYOUTS.map((l) => [l, () => t(`lv_${l}`)] as const)} active={layout()} label={t("lv_layout")} onPick={choose} />
        <Show when={mismatch()}>
          <Banner id="schema" text={t("lv_schema")} />
        </Show>
        <Show when={live() && model().late !== null && !mismatch()}>
          <Banner id="late" text={t("lv_late", { d: dur(model().late!) })} />
        </Show>
        <Show
          when={live()}
          fallback={
            <Show when={missing()}>
              <Card border data-banner="nodata">
                <h6>{t("lv_nodata_h")}</h6>
                <p>{t("lv_nodata")}</p>
              </Card>
            </Show>
          }
        >
          <Show when={model().accounts.length} fallback={<p>{t("lv_noacct")}</p>}>
            <Switch>
              <Match when={layout() === "board"}>
                <Board />
              </Match>
              <Match when={layout() === "timeline"}>
                <Timeline />
              </Match>
              <Match when={layout() === "table"}>
                <Table />
              </Match>
              <Match when={layout() === "advanced"}>
                <Advanced />
              </Match>
            </Switch>
          </Show>
        </Show>
      </main>
    </>
  );
}

render(() => <App />, document.body);
start();
