import {
  findExecutable
} from "./chunk-E4ME4FE5.mjs";
import {
  stateRoot
} from "./chunk-2PWBDHSI.mjs";

// plugins/agent-pm-kit/lib/quota/report/check.ts
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
var BROWSERS = [
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
  "/usr/bin/chromium",
  "/usr/bin/google-chrome",
  "/opt/google/chrome/chrome",
  "/opt/microsoft/msedge/msedge",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"
];
var BROWSER_NAMES = ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "microsoft-edge", "msedge", "chrome"];
var WIDTH = 1280;
var BUDGET_MS = 8e3;
var TIMEOUT_MS = 12e4;
var PROBE = (extra) => `(()=>{const note={tabs:[],errors:[]};let at='load';
addEventListener('error',e=>note.errors.push(at+': '+(e.message||'error')+(e.lineno?' @'+e.lineno:'')));addEventListener('unhandledrejection',e=>note.errors.push(at+': '+e.reason));
const chart=b=>{const drawn=!!b.querySelector('svg,.uplot');return {slot:b.dataset.slot||'model-bars '+b.dataset.win,acct:b.dataset.acct||'',drawn,blank:!drawn&&!b.textContent.trim(),stamp:b.dataset.stamp?JSON.parse(b.dataset.stamp):null}};
addEventListener('load',()=>{for(const pane of document.querySelectorAll('.tabp')){const key=pane.dataset.tab;at='tab '+key;
 const radio=[...document.querySelectorAll('.tab-in')].find(r=>r.value===key);if(radio){radio.checked=true;radio.dispatchEvent(new Event('change'))}
 note.tabs.push({key,shown:radio&&pane.offsetWidth?document.documentElement.dataset.tab||null:null,charts:[...pane.querySelectorAll('figure.slot,.mbox')].map(chart),extra:(${extra})(pane)})}
at='after the last tab';setTimeout(()=>{const p=document.createElement('pre');p.id='report-check';p.textContent=encodeURIComponent(JSON.stringify(note));document.documentElement.replaceChildren(p)},500)})})();`;
function dump(exe, page, hash = "") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "report-check-"));
  try {
    const file = path.join(dir, "page.html");
    fs.writeFileSync(file, `\uFEFF${page}`);
    const r = spawnSync(exe, ["--headless=new", "--disable-gpu", `--user-data-dir=${path.join(dir, "profile")}`, `--window-size=${WIDTH},2000`, `--virtual-time-budget=${BUDGET_MS}`, "--dump-dom", `file:///${file.replaceAll("\\", "/").replace(/^\//, "")}${hash && `#${hash}`}`], {
      encoding: "utf8",
      timeout: TIMEOUT_MS,
      maxBuffer: 1 << 28,
      windowsHide: true
    });
    const last = (r.stderr ?? "").split(/\r?\n/).filter((l) => l.trim()).at(-1)?.trim();
    return { dom: r.stdout ?? "", why: r.error ? r.error.message : `exit ${r.status ?? r.signal}${last ? `: ${last}` : ""}` };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
}
function look(exe, page, { hash = "", extra = "()=>null" } = {}) {
  const probe = `<script>${PROBE(extra)}</script>`, head = /<head[^>]*>/i.exec(page), at = head ? head.index + head[0].length : 0;
  const { dom, why } = dump(exe, page.slice(0, at) + probe + page.slice(at), hash), note = /<pre id="report-check">([^<]*)</.exec(dom);
  if (!note) throw new Error(`no result from ${exe}: ${why}`);
  return JSON.parse(decodeURIComponent(note[1]));
}
function problems({ tabs, errors }) {
  return [
    ...tabs.length ? [] : ["no tab on the page: not a quota report"],
    ...errors.map((e) => `script error, ${e}`),
    ...tabs.flatMap((t) => [...t.shown === t.key ? [] : [`tab ${t.key}: the page shows ${t.shown ?? "no tab"}`], ...t.charts.filter((c) => c.blank).map((c) => `tab ${t.key}: chart ${c.slot} ${c.acct} is neither drawn nor explained`)])
  ];
}
function workingBrowser(found) {
  const tried = [], seen = /* @__PURE__ */ new Set();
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
var installed = () => [...BROWSERS.filter((f) => fs.existsSync(f)), ...BROWSER_NAMES.flatMap((n) => findExecutable(n).exe ?? [])];
var HELP = `usage: quota_report_check [REPORT] [--browser PATH]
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
var OPTIONS = { selftest: { type: "boolean" }, browser: { type: "string" }, help: { type: "boolean", short: "h" } };
function newestReport() {
  const dir = path.join(stateRoot(), "reports"), files = (fs.existsSync(dir) ? fs.readdirSync(dir) : []).filter((f) => /^quota-.*\.html$/.test(f)).map((f) => path.join(dir, f));
  if (!files.length) throw new Error(`no REPORT given and no ${path.join(dir, "quota-*.html")}`);
  return files.map((f) => ({ f, t: fs.statSync(f).mtimeMs })).reduce((a, b) => b.t > a.t ? b : a).f;
}
async function main(argv) {
  const say = (s) => {
    process.stdout.write(`${s}
`);
  };
  let report = "", found, selftest;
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
    const named = v.browser === void 0 ? null : fs.existsSync(v.browser) ? path.resolve(v.browser) : findExecutable(v.browser).exe;
    if (v.browser !== void 0 && !named) throw new Error(`--browser: no executable ${v.browser}`);
    found = named ? [named] : installed();
  } catch (e) {
    process.stderr.write(`quota_report_check: ${e.message}
`);
    return 2;
  }
  const { exe, tried } = workingBrowser(found);
  if (!exe) {
    say("FAIL no working headless browser (--browser PATH, or an installed Chrome, Chromium or Edge)");
    for (const l of tried) say(`  ${l}`);
    return 2;
  }
  if (selftest) {
    const bad2 = (await import("./selftest-GPJK5I2K.mjs")).selftest(exe, say);
    say(bad2 ? `FAIL selftest: ${bad2}` : "PASS selftest");
    return bad2 ? 1 : 0;
  }
  let bad;
  try {
    const note = look(exe, fs.readFileSync(report, "utf8"));
    for (const t of note.tabs) say(`tab ${t.key}: ${t.charts.length} charts, ${t.charts.filter((c) => c.drawn).length} drawn`);
    bad = problems(note);
  } catch (e) {
    bad = [e.message];
  }
  for (const l of bad) say(`FAIL ${l}`);
  say(`${bad.length ? "FAIL" : "PASS"} ${report}`);
  return bad.length ? 1 : 0;
}

export {
  look,
  problems,
  workingBrowser,
  main
};
//# sourceMappingURL=chunk-EKQQIPYY.mjs.map
