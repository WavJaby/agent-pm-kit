// SPDX-License-Identifier: MIT
// quota_report_check --selftest: a synthetic report whose drawn charts are held to hand-worked values, then pages and a browser that are broken on purpose. No file of the user is read but the config keys.
import { POOL_DEFAULTS, poolOf, type Pool } from "../pool.ts";
import type { Sample } from "../lib.ts";
import { look, problems, workingBrowser, type TabNote } from "./check.ts";
import { reportHtml } from "./items.ts";
import { textsOf } from "./text.ts";

const H = 3600,
  START = 1794682800,
  END = START + 12 * H; // a whole UTC hour, 2026-11-14 19:00

/** Codex, 12 h from START, a reading a minute, the last one read an hour before END. Per half hour k: used5 +2 for gpt-6.1-sol's $4 (0.4 MTok), so 0.5 %/$;
 *  in k = 0, 1, 2 also +1 for gpt-6-luna's $0.50 (1 MTok), so 2 %/$; a free review in k = 3, 7, 10. used7 = k // 2. Resets: 5 h at END + 2 h, 7 d at START + 6 d. used5 ends at 51, used7 at 12.
 *  Claude: readings only. Antigravity: two readings and one unpriced response. */
function pools(): Pool[] {
  const session = (id: string, scope: string, task: string | null = null): any => ({ project: "proj", machine: "local", child: false, parent: null, title: id, prompt: null, first: null, delegated: scope === "delegated", scope, id, acct: null, task, phase: null, task_kind: null });
  const pool = (platform: Pool["platform"], plan: string, rows: object[], recs: object[], sessions: [string, any][]): Pool => poolOf({ platform, plan, since: START, rows: rows as Sample[], recs: recs as Pool["recs"], sessions: new Map(sessions), left: {}, unread: null }, { ...POOL_DEFAULTS, levels: false }, {}, END);
  const minutes = Array.from({ length: 721 }, (_, i) => START + 60 * i),
    half = (t: number): number => Math.floor((t - START) / 1800);
  const spend = (fam: string, path: string, ks: number[], out: number, usd: number): object[] => ks.map((k) => ({ t: START + 1800 * k + 900, fam, path, tokens: [0, out, 0, 0, 0], usd, acct: "codex" }));
  const codex = [...spend("gpt-6.1-sol", "main", [...Array(24).keys()], 4e5, 4), ...spend("gpt-6-luna", "main", [0, 1, 2], 1e6, 0.5), ...spend("codex-auto-review", "review", [3, 7, 10], 500, 0)] as { t: number }[];
  return [
    pool(
      "claude",
      "max5x",
      minutes.map((t, i) => ({ t, acct: "A", used5: 1 + Math.floor(i / 60), reset5: END + H, used7: 5, reset: START + 120 * H })),
      [],
      [],
    ),
    pool(
      "codex",
      "codex",
      minutes.map((t) => ({ t, acct: "codex", read_t: t === END ? t - H : t, used5: 2 * half(t) + Math.min(half(t), 3), reset5: END + 2 * H, used7: Math.floor(half(t) / 2), reset: START + 144 * H })),
      codex.sort((a, b) => a.t - b.t),
      [
        ["main", session("main", "delegated", "syn-task")],
        ["review", session("review", "guardian")],
      ],
    ),
    pool(
      "antigravity",
      "antigravity",
      [0, 1].map((k) => ({ t: END - H + H * k, acct: "Gemini Models", used5: 10 + k, reset5: END + H, used7: 1, reset: END + 100 * H })),
      [{ t: END - 1200, fam: "gemini-4-neon", path: "own", tokens: [1500, 100, 3000, 500, 0], usd: null, acct: "Gemini Models" }],
      [["own", session("own", "main")]],
    ),
  ];
}

const BARS = `pane=>({conv:[...pane.querySelectorAll('[data-bar="conv"]')].map(b=>+b.dataset.usd),tod:[...pane.querySelectorAll('figure.slot[data-slot="tod-5h"]')].map(b=>[b.querySelectorAll('path.trend').length,b.querySelectorAll('path.tband').length])})`;

/** Every check, one line each -> how many failed. */
export function selftest(exe: string, say: (line: string) => void): number {
  let bad = 0;
  const check = (name: string, got: unknown, want: unknown): void => {
    const [a, b] = [JSON.stringify(got), JSON.stringify(want)];
    if (a !== b) bad++;
    say(a === b ? `PASS ${name}` : `FAIL ${name}: got ${a}, want ${b}`);
  };
  const run = pools(),
    pageIn = (lang: string): string => reportHtml(textsOf(lang), run, { now: END, pol: {}, machines: ["local"], icons: "" })!,
    page = pageIn("en");
  const codex = (hash: string): TabNote => look(exe, page, { hash, extra: BARS }).tabs.find((t) => t.key === "codex")!;
  const near = (v: number[] | undefined): number[] => (v ?? []).map((x) => Number(x.toFixed(2)));
  const tab = codex("r5=all&r7=all&tz=utc"),
    stamp = (slot: string, acct = "codex"): Record<string, any> => tab.charts.find((c) => c.slot === slot && c.acct === acct)?.stamp ?? {};

  // 51 % read right at a step: a whole-number meter is at its lower edge, 50.5; 4 % an hour for the 2 h to the reset
  let s = stamp("quota-used5");
  check("quota line 5 h: one window, axis 100, forecast", [s.wins, s.ymax, near(s.fc), s.end_label, s.marks?.includes("runout")], [1, 100, [END, 50.5, END + 2 * H, 58.5], "59% at the reset", false]);
  // 12 % read at a step: 11.5 in 12 h, so the other 88.5 take 332452 s, less than the 132 h to the reset: run-out mark, line capped at 100
  s = stamp("quota-used7");
  check("quota line 7 d: run-out before the reset", [near(s.fc), Math.round((s.out ?? 0) - END), s.marks?.includes("runout")], [[END, 11.5, END + 132 * H, 100], 332452, true]);
  // 12 hours less the 3 with a free response = 9 dots at $8 / 4 % = 2.00 (hour 0: 9 / 6 = 1.50); 95 % rank 2.00 x 1.1 -> axis 2.5
  s = stamp("over-5h");
  check("hourly 5 h: dots, axis, trend, flags", [s.n, s.ymax, s.trend != null, s.flags], [9, 2.5, true, { other: 0, outlier: 0 }]);
  check("time of day 5 h: one trend, one band", tab.extra.tod, [[1, 1]]);
  // tallest = hour 0: 2 x 0.4 + 2 x 1 = 2.8 MTok (x 1.1 -> 5), $9 (-> 10), 8 x 0.5 + 1 x 2 = 6 % (-> 10); no % in the 3 hours of the free model
  check(
    "hourly stacks: hours, unknown hours, axis",
    ["spend-mtok", "spend-usd", "spend-est"].map((k) => {
      const x = stamp(k, "");
      return [x.bars, x.gaps, x.ymax];
    }),
    [
      [12, 0, 5],
      [12, 0, 10],
      [12, 3, 10],
    ],
  );
  s = tab.charts.find((c) => c.slot === "model-bars 5h")?.stamp ?? {}; // $96 x 0.5 %/$, $1.50 x 2 %/$
  check(
    "model bars 5 h: names, values",
    [s.names, near(s.vals)],
    [
      ["gpt-6.1-sol", "gpt-6-luna"],
      [48, 3],
    ],
  );
  check("conversation bars: $", tab.extra.conv, [97.5, 0]);
  // 2026-11-14 holds hours 0-4 in UTC: 5 x $8 + $1.50; all 12 in Pacific time, where START is 11:00
  check(
    "conversation bars: one day, in UTC and Pacific time",
    ["utc", "pt"].map((tz) => codex(`tz=${tz}&cd=2026-11-14..2026-11-14`).extra.conv[0]),
    [41.5, 97.5],
  );
  for (const [lang, html] of [
    ["en", page],
    ["zh-TW", pageIn("zh-TW")],
  ] as const)
    check(`every tab of the ${lang} page`, problems(look(exe, html)), []);

  const broken = (html: string): string[] => problems(look(exe, html)),
    swap = (from: string, to: string): string => {
      if (!page.includes(from)) throw new Error(`selftest: the page has no ${from}`);
      return page.replace(from, () => to);
    };
  const finds = (name: string, lines: string[], ...wants: RegExp[]): void => check(`broken page found: ${name}`, wants.filter((w) => !lines.some((l) => w.test(l))).map(String), []);
  finds("the page script stops", broken(swap('id="qdata">', 'id="qdata">!')), /^script error, load: /, /^tab codex: the page shows no tab$/, /^tab codex: chart quota-used5 codex is neither drawn nor explained$/);
  finds("one chart stays blank", broken(swap('data-slot="quota-used5" data-acct="codex" data-kind="line"', 'data-slot="quota-used5" data-acct="codex" data-kind="blank"')), /chart quota-used5 codex is neither drawn nor explained$/);
  finds("a tab without its button", broken(swap('value="codex"', 'value="gone"')), /^tab codex: the page shows no tab$/);
  finds("no report", broken("<!doctype html><html><head></head><body>x</body></html>"), /^no tab on the page/);
  const fake = process.execPath,
    only = workingBrowser([fake]); // not a browser: refuses the options with a line on stderr
  check("browser that cannot start: skipped, named", [workingBrowser([fake, exe]).exe === exe, only.exe, only.tried.length === 1 && only.tried[0]!.includes("bad option")], [true, null, true]);
  let thrown = "";
  try {
    look(fake, page);
  } catch (e) {
    thrown = (e as Error).message;
  }
  check("browser that cannot start: a render with it is an error", thrown.includes("bad option"), true);
  return bad;
}
