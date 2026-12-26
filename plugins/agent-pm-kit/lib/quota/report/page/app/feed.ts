// SPDX-License-Identifier: MIT
// The page's data: polls data/live.js and loads the other files when a view asks for them. Classic scripts, as fetch is blocked on file://.
import { batch, createSignal, untrack } from "solid-js";
import { createStore, reconcile } from "solid-js/store";
import type { ConvMonth, ConvRecent, DataFile, History, Lang, Live, Schema } from "../../data-files.ts";
import { modelOf, type Model } from "./model.ts";

declare global {
  interface Window {
    __quotaData: (kind: string, payload: DataFile) => void;
  }
}

const SCHEMA: Schema = 1;
const POLL_MS = 60_000;
const CLOCK_MS = 10_000; // ages and the late banner move without new data
const RETRY_MS = 5_000;

/** Files a view asks for, by path under data/. */
export type LazyFile = "history" | "conv-recent" | `conv/${string}`;
type FileOf<N extends LazyFile> = N extends "history" ? History : N extends "conv-recent" ? ConvRecent : ConvMonth;
/** unwritten: the history job has not run yet. failed: it has, and the file could not be read. */
export type FileState = "unwritten" | "loading" | "failed" | "ready";

const nowS = (): number => Date.now() / 1000;
const [live, setLive] = createSignal<Live>();
const [missing, setMissing] = createSignal(false);
const [mismatch, setMismatch] = createSignal(false);
const [view, setView] = createStore<{ model: Model }>({ model: { accounts: [], best: null, usd: 0, read: null, late: null, top_hour: 1, now: nowS() } });
// a plain signal: a store would wrap each of some thousand conversations
const [files, setFiles] = createSignal<Readonly<Partial<Record<LazyFile, Exclude<DataFile, Live> | "loading" | "failed">>>>({});

/** missing: live.js was never read. mismatch: a file of another schema; polling has stopped. */
export { live, missing, mismatch };
export const model = (): Model => view.model;
export function file<N extends LazyFile>(name: N): FileOf<N> | undefined {
  const got = files()[name];
  return typeof got === "object" ? (got as FileOf<N>) : undefined;
}
export function fileState(name: LazyFile): FileState {
  const got = files()[name];
  return typeof got === "object" ? "ready" : live()?.history_gen === null ? "unwritten" : (got ?? "loading");
}
export const lang = (): Lang => live()?.lang ?? (navigator.language.toLowerCase().startsWith("zh") ? "zh-TW" : "en");

// A script runs right before its own load event, so what the call left here belongs to that script.
let arrived: DataFile | undefined;
window.__quotaData = (_kind, payload) => {
  arrived = payload;
};

/** done gets the payload; undefined = no file, no payload in it, or another schema. */
function load(name: string, done: (payload: DataFile | undefined) => void): void {
  const script = document.createElement("script");
  script.src = `data/${name}.js?t=${Date.now()}`;
  script.onload = script.onerror = () => {
    const payload = arrived;
    arrived = undefined;
    script.remove();
    batch(() => {
      if (payload && payload.schema !== SCHEMA) setMismatch(true);
      done(payload?.schema === SCHEMA ? payload : undefined);
    });
  };
  document.head.append(script);
}

/** Recomputes the first view. reconcile writes only what differs, so an unchanged value touches no DOM node and a row keeps its element. */
function refresh(): void {
  const data = live();
  if (data) setView("model", reconcile(modelOf(data, nowS()), { key: "id" }));
}

let polled = 0;
function poll(retry = true): void {
  polled = Date.now();
  load("live", (payload) => {
    if (payload) {
      const next = payload as Live,
        before = live();
      setMissing(false);
      if (next.gen !== before?.gen) setLive(next);
      if (before && next.history_gen !== before.history_gen) for (const name of Object.keys(untrack(files)) as LazyFile[]) read(name);
    } else if (!mismatch()) {
      if (!live()) setMissing(true);
      if (retry) setTimeout(() => poll(false), RETRY_MS);
    }
    refresh();
  });
}

function read(name: LazyFile): void {
  load(name, (payload) => {
    // a failed reload keeps what is shown
    setFiles((all) => (payload || typeof all[name] !== "object" ? { ...all, [name]: (payload as Exclude<DataFile, Live> | undefined) ?? "failed" } : all));
  });
}
export function retry(name: LazyFile): void {
  setFiles((all) => ({ ...all, [name]: "loading" }));
  read(name);
}
/** Loads a file once it is written; poll() reads it again when a newer one is. Call it inside an effect. */
export function want(name: LazyFile): void {
  if (live()?.history_gen !== null && untrack(files)[name] === undefined) retry(name);
}

export function start(): void {
  setInterval(() => {
    if (!document.hidden && !mismatch()) poll();
  }, POLL_MS);
  setInterval(() => {
    if (!document.hidden) refresh();
  }, CLOCK_MS);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) return;
    // a due poll refreshes when it ends: refreshing first would flash the late banner
    if (!mismatch() && Date.now() - polled >= POLL_MS) poll();
    else refresh();
  });
  poll();
}
