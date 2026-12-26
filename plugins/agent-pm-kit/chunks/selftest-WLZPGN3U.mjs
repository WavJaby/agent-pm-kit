import {
  reportHtml,
  textsOf
} from "./chunk-KLCW4ZKU.mjs";
import "./chunk-LGT6IOU6.mjs";
import {
  POOL_DEFAULTS,
  poolOf
} from "./chunk-DOMKS5HW.mjs";
import {
  look,
  problems,
  workingBrowser
} from "./chunk-KHVOXFDL.mjs";
import "./chunk-E4ME4FE5.mjs";
import "./chunk-GJKXQI6D.mjs";
import "./chunk-HGRCO6YZ.mjs";
import "./chunk-6X2TY3PW.mjs";
import "./chunk-GU7OSSWG.mjs";
import "./chunk-BNF2776E.mjs";
import "./chunk-I3RYAIOW.mjs";
import "./chunk-XSZ73KCW.mjs";
import "./chunk-ENPIDIIG.mjs";
import "./chunk-G4PVGOS6.mjs";
import "./chunk-NZAMWIVQ.mjs";
import "./chunk-MSMOFQSU.mjs";
import "./chunk-5IZVCS4I.mjs";
import "./chunk-2PWBDHSI.mjs";
import "./chunk-FLGC65SR.mjs";

// plugins/agent-pm-kit/lib/quota/report/selftest.ts
var H = 3600;
var START = 1794682800;
var END = START + 12 * H;
function pools() {
  const session = (id, scope, task = null) => ({ project: "proj", machine: "local", child: false, parent: null, title: id, prompt: null, first: null, delegated: scope === "delegated", scope, id, acct: null, task, phase: null, task_kind: null });
  const pool = (platform, plan, rows, recs, sessions) => poolOf({ platform, plan, since: START, rows, recs, sessions: new Map(sessions), left: {}, unread: null }, { ...POOL_DEFAULTS, levels: false }, {}, END);
  const minutes = Array.from({ length: 721 }, (_, i) => START + 60 * i), half = (t) => Math.floor((t - START) / 1800);
  const spend = (fam, path, ks, out, usd) => ks.map((k) => ({ t: START + 1800 * k + 900, fam, path, tokens: [0, out, 0, 0, 0], usd, acct: "codex" }));
  const codex = [...spend("gpt-6.1-sol", "main", [...Array(24).keys()], 4e5, 4), ...spend("gpt-6-luna", "main", [0, 1, 2], 1e6, 0.5), ...spend("codex-auto-review", "review", [3, 7, 10], 500, 0)];
  return [
    pool(
      "claude",
      "max5x",
      minutes.map((t, i) => ({ t, acct: "A", used5: 1 + Math.floor(i / 60), reset5: END + H, used7: 5, reset: START + 120 * H })),
      [],
      []
    ),
    pool(
      "codex",
      "codex",
      minutes.map((t) => ({ t, acct: "codex", read_t: t === END ? t - H : t, used5: 2 * half(t) + Math.min(half(t), 3), reset5: END + 2 * H, used7: Math.floor(half(t) / 2), reset: START + 144 * H })),
      codex.sort((a, b) => a.t - b.t),
      [
        ["main", session("main", "delegated", "syn-task")],
        ["review", session("review", "guardian")]
      ]
    ),
    pool(
      "antigravity",
      "antigravity",
      [0, 1].map((k) => ({ t: END - H + H * k, acct: "Gemini Models", used5: 10 + k, reset5: END + H, used7: 1, reset: END + 100 * H })),
      [{ t: END - 1200, fam: "gemini-4-neon", path: "own", tokens: [1500, 100, 3e3, 500, 0], usd: null, acct: "Gemini Models" }],
      [["own", session("own", "main")]]
    )
  ];
}
var BARS = `pane=>({conv:[...pane.querySelectorAll('[data-bar="conv"]')].map(b=>+b.dataset.usd),tod:[...pane.querySelectorAll('figure.slot[data-slot="tod-5h"]')].map(b=>[b.querySelectorAll('path.trend').length,b.querySelectorAll('path.tband').length])})`;
function selftest(exe, say) {
  let bad = 0;
  const check = (name, got, want) => {
    const [a, b] = [JSON.stringify(got), JSON.stringify(want)];
    if (a !== b) bad++;
    say(a === b ? `PASS ${name}` : `FAIL ${name}: got ${a}, want ${b}`);
  };
  const run = pools(), pageIn = (lang) => reportHtml(textsOf(lang), run, { now: END, pol: {}, machines: ["local"], icons: "" }), page = pageIn("en");
  const codex = (hash) => look(exe, page, { hash, extra: BARS }).tabs.find((t) => t.key === "codex");
  const near = (v) => (v ?? []).map((x) => Number(x.toFixed(2)));
  const tab = codex("r5=all&r7=all&tz=utc"), stamp = (slot, acct = "codex") => tab.charts.find((c) => c.slot === slot && c.acct === acct)?.stamp ?? {};
  let s = stamp("quota-used5");
  check("quota line 5 h: one window, axis 100, forecast", [s.wins, s.ymax, near(s.fc), s.end_label, s.marks?.includes("runout")], [1, 100, [END, 50.5, END + 2 * H, 58.5], "59% at the reset", false]);
  s = stamp("quota-used7");
  check("quota line 7 d: run-out before the reset", [near(s.fc), Math.round((s.out ?? 0) - END), s.marks?.includes("runout")], [[END, 11.5, END + 132 * H, 100], 332452, true]);
  s = stamp("over-5h");
  check("hourly 5 h: dots, axis, trend, flags", [s.n, s.ymax, s.trend != null, s.flags], [9, 2.5, true, { other: 0, outlier: 0 }]);
  check("time of day 5 h: one trend, one band", tab.extra.tod, [[1, 1]]);
  check(
    "hourly stacks: hours, unknown hours, axis",
    ["spend-mtok", "spend-usd", "spend-est"].map((k) => {
      const x = stamp(k, "");
      return [x.bars, x.gaps, x.ymax];
    }),
    [
      [12, 0, 5],
      [12, 0, 10],
      [12, 3, 10]
    ]
  );
  s = tab.charts.find((c) => c.slot === "model-bars 5h")?.stamp ?? {};
  check(
    "model bars 5 h: names, values",
    [s.names, near(s.vals)],
    [
      ["gpt-6.1-sol", "gpt-6-luna"],
      [48, 3]
    ]
  );
  check("conversation bars: $", tab.extra.conv, [97.5, 0]);
  check(
    "conversation bars: one day, in UTC and Pacific time",
    ["utc", "pt"].map((tz) => codex(`tz=${tz}&cd=2026-11-14..2026-11-14`).extra.conv[0]),
    [41.5, 97.5]
  );
  for (const [lang, html] of [
    ["en", page],
    ["zh-TW", pageIn("zh-TW")]
  ])
    check(`every tab of the ${lang} page`, problems(look(exe, html)), []);
  const broken = (html) => problems(look(exe, html)), swap = (from, to) => {
    if (!page.includes(from)) throw new Error(`selftest: the page has no ${from}`);
    return page.replace(from, () => to);
  };
  const finds = (name, lines, ...wants) => check(`broken page found: ${name}`, wants.filter((w) => !lines.some((l) => w.test(l))).map(String), []);
  finds("the page script stops", broken(swap('id="qdata">', 'id="qdata">!')), /^script error, load: /, /^tab codex: the page shows no tab$/, /^tab codex: chart quota-used5 codex is neither drawn nor explained$/);
  finds("one chart stays blank", broken(swap('data-slot="quota-used5" data-acct="codex" data-kind="line"', 'data-slot="quota-used5" data-acct="codex" data-kind="blank"')), /chart quota-used5 codex is neither drawn nor explained$/);
  finds("a tab without its button", broken(swap('value="codex"', 'value="gone"')), /^tab codex: the page shows no tab$/);
  finds("no report", broken("<!doctype html><html><head></head><body>x</body></html>"), /^no tab on the page/);
  const fake = process.execPath, only = workingBrowser([fake]);
  check("browser that cannot start: skipped, named", [workingBrowser([fake, exe]).exe === exe, only.exe, only.tried.length === 1 && only.tried[0].includes("bad option")], [true, null, true]);
  let thrown = "";
  try {
    look(fake, page);
  } catch (e) {
    thrown = e.message;
  }
  check("browser that cannot start: a render with it is an error", thrown.includes("bad option"), true);
  return bad;
}
export {
  selftest
};
//# sourceMappingURL=selftest-WLZPGN3U.mjs.map
