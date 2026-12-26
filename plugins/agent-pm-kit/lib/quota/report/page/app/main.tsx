// SPDX-License-Identifier: MIT
// Report page shell, built by tools/build_page.ts into one file that opens from file://. Data arrives as classic scripts: module scripts and fetch are blocked there.
import "solid-beer/styles.css";
import "solid-beer/runtime";
import { AppBar, Card, Icon, Progress, Tab, Tabs } from "solid-beer";
import { createSignal, For, onCleanup, Show } from "solid-js";
import { render } from "solid-js/web";

const SCHEMA = 1;
const POLL_MS = 60_000;
const LAYOUT_KEY = "quota-report.layout";
const LAYOUTS = ["Board", "Timeline", "Table"] as const;
type Layout = (typeof LAYOUTS)[number];
type Live = { schema: number; gen: number; account: string; used5: number; used7: number };

declare global {
  interface Window {
    __quotaData: (kind: string, payload: Live) => void;
  }
}

// Storage throws when the browser blocks it for file:// pages; the choice is then lost, nothing else.
function storedLayout(): Layout {
  try {
    return LAYOUTS.find((l) => l === localStorage.getItem(LAYOUT_KEY)) ?? "Timeline";
  } catch {
    return "Timeline";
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

function App() {
  const [layout, setLayout] = createSignal(storedLayout());
  const [live, setLive] = createSignal<Live>();
  window.__quotaData = (kind, payload) => {
    if (kind === "live" && payload.schema === SCHEMA && payload.gen !== live()?.gen) setLive(payload);
  };

  let polled = 0;
  const poll = (): void => {
    polled = Date.now();
    const script = document.createElement("script");
    script.src = `data/live.js?t=${polled}`;
    script.onload = script.onerror = () => script.remove();
    document.head.append(script);
  };
  const resume = (): void => {
    if (!document.hidden && Date.now() - polled >= POLL_MS) poll();
  };
  const timer = setInterval(() => {
    if (!document.hidden) poll();
  }, POLL_MS);
  document.addEventListener("visibilitychange", resume);
  onCleanup(() => {
    clearInterval(timer);
    document.removeEventListener("visibilitychange", resume);
  });
  poll();

  const choose = (next: Layout): void => {
    setLayout(next);
    storeLayout(next);
  };

  return (
    <>
      <AppBar>
        <nav>
          <Icon>
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M4 20V10h4v10zm6 0V4h4v16zm6 0v-7h4v7z" />
            </svg>
          </Icon>
          <h6 class="max">Quota report</h6>
        </nav>
      </AppBar>
      <main class="responsive">
        <Tabs>
          <For each={LAYOUTS}>
            {(name) => (
              <Tab active={layout() === name} data-layout={name} onClick={() => choose(name)}>
                {name}
              </Tab>
            )}
          </For>
        </Tabs>
        <Card border round>
          <h6>{layout()}</h6>
          <Show when={live()} fallback={<p>No data yet</p>}>
            {(data) => (
              <>
                <p data-field="account">{data().account}</p>
                <p data-field="used5">5 h: {data().used5}%</p>
                <Progress value={data().used5} max={100} />
                <p data-field="used7">7 d: {data().used7}%</p>
                <Progress value={data().used7} max={100} />
              </>
            )}
          </Show>
        </Card>
      </main>
    </>
  );
}

render(() => <App />, document.body);
