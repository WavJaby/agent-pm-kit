// SPDX-License-Identifier: MIT
// Browser check of a report page. A probe script goes in ahead of the page's own ones, opens every tab as a click would and notes what each holds; the DOM dump then carries only that note.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { stateRoot } from "../../paths.ts";
import { findExecutable } from "../../which.ts";

const BROWSERS = [
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
  "/usr/bin/chromium",
  "/usr/bin/google-chrome",
  "/opt/google/chrome/chrome",
  "/opt/microsoft/msedge/msedge",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
];
const BROWSER_NAMES = ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "microsoft-edge", "msedge", "chrome"]; // on PATH, after BROWSERS
const WIDTH = 1280; // px, the narrower of the two widths the layout is made for
const BUDGET_MS = 8000; // virtual time of the page's scripts; they draw on load, this only bounds a hang
const TIMEOUT_MS = 120_000;

/** drawn: holds an SVG or a uPlot canvas; blank: neither that nor any text. stamp: what the page script says it drew. */
export type Chart = { slot: string; acct: string; drawn: boolean; blank: boolean; stamp: Record<string, any> | null };
/** shown: the tab the page says it is on after the click. extra: result of the caller's own look at the pane. */
export type TabNote = { key: string; shown: string | null; charts: Chart[]; extra: any };
export type Note = { tabs: TabNote[]; errors: string[] };

/** Runs in the page. An error counts from the first script on; `at` names the tab being opened. */
const PROBE = (extra: string): string => `(()=>{const note={tabs:[],errors:[]};let at='load';
addEventListener('error',e=>note.errors.push(at+': '+(e.message||'error')+(e.lineno?' @'+e.lineno:'')));addEventListener('unhandledrejection',e=>note.errors.push(at+': '+e.reason));
const chart=b=>{const drawn=!!b.querySelector('svg,.uplot');return {slot:b.dataset.slot||'model-bars '+b.dataset.win,acct:b.dataset.acct||'',drawn,blank:!drawn&&!b.textContent.trim(),stamp:b.dataset.stamp?JSON.parse(b.dataset.stamp):null}};
addEventListener('load',()=>{for(const pane of document.querySelectorAll('.tabp')){const key=pane.dataset.tab;at='tab '+key;
 const radio=[...document.querySelectorAll('.tab-in')].find(r=>r.value===key);if(radio){radio.checked=true;radio.dispatchEvent(new Event('change'))}
 note.tabs.push({key,shown:radio&&pane.offsetWidth?document.documentElement.dataset.tab||null:null,charts:[...pane.querySelectorAll('figure.slot,.mbox')].map(chart),extra:(${extra})(pane)})}
at='after the last tab';setTimeout(()=>{const p=document.createElement('pre');p.id='report-check';p.textContent=encodeURIComponent(JSON.stringify(note));document.documentElement.replaceChildren(p)},500)})})();`;

/** Page HTML -> stdout of one headless --dump-dom with its own profile, and why it holds nothing when the browser failed. */
function dump(exe: string, page: string, hash = ""): { dom: string; why: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "report-check-"));
  try {
    const file = path.join(dir, "page.html");
    fs.writeFileSync(file, `\ufeff${page}`); // BOM: the probe pushes <meta charset> past the bytes a browser searches for it
    const r = spawnSync(exe, ["--headless=new", "--disable-gpu", `--user-data-dir=${path.join(dir, "profile")}`, `--window-size=${WIDTH},2000`, `--virtual-time-budget=${BUDGET_MS}`, "--dump-dom", `file:///${file.replaceAll("\\", "/").replace(/^\//, "")}${hash && `#${hash}`}`], {
      encoding: "utf8",
      timeout: TIMEOUT_MS,
      maxBuffer: 1 << 28,
      windowsHide: true,
    });
    const last = (r.stderr ?? "")
      .split(/\r?\n/)
      .filter((l) => l.trim())
      .at(-1)
      ?.trim(); // Chrome names its reason there, e.g. "No usable sandbox!"
    return { dom: r.stdout ?? "", why: r.error ? r.error.message : `exit ${r.status ?? r.signal}${last ? `: ${last}` : ""}` };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  } // Windows: the browser's helpers hold the profile for a moment
}

/** Opens every tab of a page. hash: the page's own URL hash, e.g. "r5=all&tz=utc". extra: source of a function pane -> JSON value, run in each tab. Throws when the browser gives no note. */
export function look(exe: string, page: string, { hash = "", extra = "()=>null" }: { hash?: string; extra?: string } = {}): Note {
  const probe = `<script>${PROBE(extra)}</script>`,
    head = /<head[^>]*>/i.exec(page),
    at = head ? head.index + head[0].length : 0;
  const { dom, why } = dump(exe, page.slice(0, at) + probe + page.slice(at), hash),
    note = /<pre id="report-check">([^<]*)</.exec(dom);
  if (!note) throw new Error(`no result from ${exe}: ${why}`);
  return JSON.parse(decodeURIComponent(note[1]!)) as Note;
}

/** What is wrong with a page, one line each. */
export function problems({ tabs, errors }: Note): string[] {
  return [
    ...(tabs.length ? [] : ["no tab on the page: not a quota report"]),
    ...errors.map((e) => `script error, ${e}`),
    ...tabs.flatMap((t) => [...(t.shown === t.key ? [] : [`tab ${t.key}: the page shows ${t.shown ?? "no tab"}`]), ...t.charts.filter((c) => c.blank).map((c) => `tab ${t.key}: chart ${c.slot} ${c.acct} is neither drawn nor explained`)]),
  ];
}

/** First of `found` that runs a script headless, and a line per one that does not. Installed is not enough: Ubuntu's AppArmor stops a Chromium without a profile of its own. */
export function workingBrowser(found: readonly string[]): { exe: string | null; tried: string[] } {
  const tried: string[] = [],
    seen = new Set<string>();
  for (const exe of found) {
    const real = fs.realpathSync(exe);
    if (seen.has(real)) continue;
    seen.add(real);
    const { dom, why } = dump(exe, '<!doctype html><html><body><script>document.body.dataset.probe="ran"</script></body></html>');
    if (dom.includes('data-probe="ran"')) return { exe, tried };
    tried.push(`${exe}: ${why}`);
  }
  return { exe: null, tried };
}
export const installed = (): string[] => [...BROWSERS.filter((f) => fs.existsSync(f)), ...BROWSER_NAMES.flatMap((n) => findExecutable(n).exe ?? [])];

const HELP = `usage: quota_report_check [REPORT] [--browser PATH]
       quota_report_check --selftest [--browser PATH]

Opens every tab of a quota report in headless Chrome or Edge at ${WIDTH} px. FAIL: a script error, a tab that does not open, a chart neither drawn nor explained. The figures are not compared with the log.
  REPORT          the page (default: the newest <state>/reports/quota-*.html)
  --selftest      instead: a synthetic report in both languages, its charts against hand-worked values; then broken pages and a browser that cannot start, which must be found
  --browser PATH  a path or a name on PATH (default: the first installed Chrome, Chromium or Edge that works)
Exit: 0 = pass; 1 = any FAIL; 2 = usage error or no working browser
Reads: REPORT
Writes: temp files only, removed at the end
Default: read-only
`;
const OPTIONS = { selftest: { type: "boolean" }, browser: { type: "string" }, help: { type: "boolean", short: "h" } } as const;

/** Newest report of the default directory. */
function newestReport(): string {
  const dir = path.join(stateRoot(), "reports"),
    files = (fs.existsSync(dir) ? fs.readdirSync(dir) : []).filter((f) => /^quota-.*\.html$/.test(f)).map((f) => path.join(dir, f));
  if (!files.length) throw new Error(`no REPORT given and no ${path.join(dir, "quota-*.html")}`);
  return files.map((f) => ({ f, t: fs.statSync(f).mtimeMs })).reduce((a, b) => (b.t > a.t ? b : a)).f;
}

/** CLI body: argv after the script -> exit code. */
export async function main(argv: readonly string[]): Promise<number> {
  const say = (s: string): void => {
    process.stdout.write(`${s}\n`);
  };
  let report = "",
    found: string[],
    selftest: boolean;
  try {
    const { values: v, positionals } = parseArgs({ args: [...argv], options: OPTIONS, allowPositionals: true });
    if (v.help) {
      process.stdout.write(HELP);
      return 0;
    }
    selftest = v.selftest ?? false;
    if (positionals.length > (selftest ? 0 : 1)) throw new Error(selftest ? "--selftest takes no REPORT" : "one REPORT at a time");
    if (!selftest) {
      report = positionals[0] ?? newestReport();
      if (!fs.statSync(report, { throwIfNoEntry: false })?.isFile()) throw new Error(`no such report: ${report}`);
    }
    const named = v.browser === undefined ? null : fs.existsSync(v.browser) ? path.resolve(v.browser) : findExecutable(v.browser).exe;
    if (v.browser !== undefined && !named) throw new Error(`--browser: no executable ${v.browser}`);
    found = named ? [named] : installed();
  } catch (e) {
    process.stderr.write(`quota_report_check: ${(e as Error).message}\n`);
    return 2;
  }
  const { exe, tried } = workingBrowser(found);
  if (!exe) {
    say("FAIL no working headless browser (--browser PATH, or an installed Chrome, Chromium or Edge)");
    for (const l of tried) say(`  ${l}`);
    return 2;
  }
  if (selftest) {
    const bad = (await import("./selftest.ts")).selftest(exe, say);
    say(bad ? `FAIL selftest: ${bad}` : "PASS selftest");
    return bad ? 1 : 0;
  }
  let bad: string[];
  try {
    const note = look(exe, fs.readFileSync(report, "utf8"));
    for (const t of note.tabs) say(`tab ${t.key}: ${t.charts.length} charts, ${t.charts.filter((c) => c.drawn).length} drawn`);
    bad = problems(note);
  } catch (e) {
    bad = [(e as Error).message];
  }
  for (const l of bad) say(`FAIL ${l}`);
  say(`${bad.length ? "FAIL" : "PASS"} ${report}`);
  return bad.length ? 1 : 0;
}
