// SPDX-License-Identifier: MIT
// quota_report: from a temp home's usage log, rollouts and accounts to the page file; options, exit codes, printed path. Black-box through tests/tool.mjs; expected values are worked by hand from the fixture beside them.
// The page's pieces: tests/test_quota_report_{data,items}.mjs. The drawn charts: quota_report_check --selftest (CI job test-linux).
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { withHome } from "../harness.mjs";
import { tool } from "../tool.mjs";

const H = 3600,
  ST = ".agent-pm-kit",
  START = (Math.floor(Date.now() / 1000 / H) - 12) * H; // 12 whole hours that end within the last one
const jsonl = (rows) => rows.map((r) => `${JSON.stringify(r)}\n`).join("");
const report = (h, args = [], opts = {}) => {
  const [cmd, ...pre] = tool("quota_report");
  return h.exec(cmd, [...pre, ...args], { cwd: h.home, ...opts });
};
/** {tab: html} of the page a run wrote. */
const panes = (page) =>
  Object.fromEntries(
    page
      .slice(page.indexOf("<main>"), page.indexOf("</main>"))
      .split('<div class="tabp" data-tab="')
      .slice(1)
      .map((p) => [p.slice(0, p.indexOf('"')), p]),
  );
const item = (pane, name) => pane.split(`data-item="${name}">`)[1].split('<div class="item"')[0];
const plain = (s) => s.replace(/<[^>]*>/g, "").trim();
const cells = (html) => [...html.matchAll(/<tr[^>]*>(.*?)<\/tr>/gs)].map((m) => [...m[1].matchAll(/<td[^>]*>(.*?)<\/td>/gs)].map((c) => plain(c[1]))).filter((r) => r.length);
const page = (h, args = []) => {
  const r = report(h, args);
  assert.equal(r.rc, 0, r.err);
  return fs.readFileSync(r.out.trim(), "utf8");
};

/** Codex, a reading a minute over 12 h. Per half hour k: used5 +2 with gpt-6.1-sol's 400000 output tokens = $4, in k = 0, 1, 2 also +1 with gpt-6-luna's 1000000 = $0.50; a free review in k = 3, 7, 10, in a guardian's rollout that quotes a Task: line. used7 = k // 2. */
function codexHome(h) {
  const iso = (t) => new Date(t * 1000).toISOString(),
    half = (t) => Math.floor((t - START) / 1800);
  h.write(`${ST}/usage-log.jsonl`, jsonl(Array.from({ length: 721 }, (_, i) => START + 60 * i).map((t) => ({ t, platform: "codex", acct: "codex", used5: 2 * half(t) + Math.min(half(t), 3), reset5: START + 14 * H, used7: Math.floor(half(t) / 2), reset: START + 144 * H }))));
  const meta = (id, source, more = {}) => ({ type: "session_meta", timestamp: iso(START), payload: { id, source, cwd: "/w/proj", ...more } }),
    user = (text) => ({ type: "response_item", timestamp: iso(START), payload: { type: "message", role: "user", content: [{ type: "input_text", text }] } });
  const spend = (n, model, ks, out) => [
    { type: "turn_context", timestamp: iso(START), payload: { turn_id: `t${n}`, model } },
    ...ks.map((k) => ({ type: "token_usage_record", timestamp: iso(START + 1800 * k + 900), payload: { response_id: `r-${n}-${k}`, turn_id: `t${n}`, usage: { input_tokens: 0, cached_input_tokens: 0, output_tokens: out } } })),
  ];
  h.write(".codex/sessions/rollout-main.jsonl", jsonl([meta("s-main", "vscode"), user("Act as the test sub-agent for this task.\n\nRole: tester\nTask: syn-task\nPhase: x\n"), ...spend(0, "gpt-6.1-sol", [...Array(24).keys()], 4e5), ...spend(1, "gpt-6-luna", [0, 1, 2], 1e6)]));
  h.write(".codex/sessions/rollout-review.jsonl", jsonl([meta("s-rev", { subagent: { other: "guardian" } }, { thread_source: "guardian_review" }), user("Act as\nTask: quoted"), ...spend(2, "codex-auto-review", [3, 7, 10], 500)]));
  h.write(".codex/auth.json", { auth_mode: "chatgpt" });
}

test("from log and rollouts to the figures: fits, spend, kinds, tasks, the free model", () =>
  withHome((h) => {
    codexHome(h);
    const tabs = panes(page(h)),
      cx = tabs.codex;
    assert.deepEqual(Object.keys(tabs), ["all", "codex"]);
    const fits = Object.fromEntries(cells(item(cx, "fit-table")).map((r) => [`${r[0]} ${r[1]}`, r.slice(2)]));
    // $/% = 1 / weight, 100 % = 100 x that. 24 half hours, 3 with a free response: 21 kept; an hour is $8 for 1 % of 7 d, 9 of 12 kept
    assert.deepEqual(fits["5h gpt-6.1-sol"], ["2.00", "2.00", "2.00", "200", "0.500", "0.500..0.500", "21", "0.00", "21"]);
    assert.deepEqual(fits["5h gpt-6-luna"], ["0.50", "0.50", "0.50", "50", "2.000", "2.000..2.000", "21", "0.00", "3"]);
    assert.deepEqual(fits["7d gpt-6.1-sol"], ["8.00", "8.00", "8.00", "800", "0.125", "0.125..0.125", "9", "0.00", "9"]);
    const spend = Object.fromEntries(cells(item(cx, "model-table")).map((r) => [r[0], r.slice(1)]));
    assert.deepEqual(spend["gpt-6.1-sol"].slice(0, 6), ["24", "0.00", "0.00", "9.60", "96.00", "98.5%"]);
    assert.deepEqual(spend["gpt-6-luna"].slice(0, 6), ["3", "0.00", "0.00", "3.00", "1.50", "1.5%"]);
    assert.deepEqual(spend["codex-auto-review"].slice(0, 5), ["3", "0.00", "0.00", "0.00", "free"]);
    assert.deepEqual(
      cells(item(cx, "tasks")).map((r) => [r[0], r[2], r[3]]),
      [["syn-task", "27", "97.50"]],
    ); // the guardian's quoted line is no task
    assert.deepEqual(
      cells(item(cx, "split"))
        .filter((r) => ["delegated", "guardian"].includes(r[0]))
        .map((r) => r.slice(0, 4)),
      [
        ["delegated", "1", "27", "97.50"],
        ["guardian", "1", "3", "free"],
      ],
    );
  }));

test("Claude plans keep their own pool: accounts.json names it, an account without one stands alone", () =>
  withHome((h) => {
    // used5 +1 point every n minutes for 6 h, whole hours apart; no spend
    const plans = { aaaa00000001: "max5x", bbbb00000002: "Max 5x", cccc00000003: "pro" },
      from = START + 6 * H;
    h.write(`${ST}/usage-log.jsonl`, jsonl(Array.from({ length: 25 }, (_, i) => from + 900 * i).flatMap((t, i) => [...Object.keys(plans), "eeee00000005"].map((acct, k) => ({ t: t + k, acct, used5: i, reset5: from + 8 * H, used7: 1, reset: from + 80 * H })))));
    h.write(`${ST}/accounts.json`, { accounts: Object.fromEntries(Object.entries(plans).map(([a, plan]) => [a, { plan }])) });
    const owners = Object.fromEntries(Object.entries(panes(page(h))).map(([k, p]) => [k, [...new Set([...item(p, "meters").matchAll(/data-acct="([^"]*)"/g)].map((m) => m[1]))]]));
    assert.deepEqual(owners, { all: [...Object.keys(plans), "eeee00000005"], "claude:max5x": ["aaaa00000001", "bbbb00000002"], "claude:pro": ["cccc00000003"], "claude:unknown-eeee00000005": ["eeee00000005"] });
  }));

test("page: complete without a network, its marks defined, growing tables folded", () =>
  withHome((h) => {
    codexHome(h);
    const html = page(h);
    assert.doesNotMatch(html, /<iframe|srcdoc=|<(?:script|img|link|image)[^>]*(?:src|href)=["']?(?:https?:)?\/\//);
    const defined = new Set([...html.matchAll(/<symbol id="(ic-\w+)"/g)].map((m) => m[1]));
    assert.deepEqual(
      [...html.replace(/<script.*?<\/script>/gs, "").matchAll(/<use href="#(ic-\w+)"/g)].map((m) => m[1]).filter((m) => !defined.has(m)),
      [],
    );
    const open = [],
      seen = new Set();
    for (const [tag, details, tableTag] of html.replace(/<script.*?<\/script>/gs, "").matchAll(/<details([^>]*)>|<\/details>|<table([^>]*)>/g)) {
      const kind = /data-class="(\w+)"/.exec(details ?? tableTag ?? "")?.[1];
      if (tag === "</details>") open.pop();
      else if (details !== undefined) {
        open.push(kind);
        assert.equal(/ open/.test(details), kind === "chart", tag);
      } else {
        seen.add(kind);
        assert.equal(open.at(-1) === "growing", kind === "growing", tag);
      }
    }
    assert.deepEqual([...seen].sort(), ["bounded", "growing"]);
  }));

test("options: path, language, start, ledger", () =>
  withHome((h) => {
    codexHome(h);
    const day = new Date(),
      two = (v) => String(v).padStart(2, "0"),
      dated = `quota-${day.getFullYear()}-${two(day.getMonth() + 1)}-${two(day.getDate())}.html`;
    const first = report(h);
    assert.deepEqual([first.rc, first.out.trim()], [0, path.join(h.state, "reports", dated)]);
    const out = path.join(h.home, "new", "dir", "r.html"),
      r = report(h, ["--out", out, "--lang", "zh-TW", "--window5", "900", "--top", "3"]);
    assert.deepEqual([r.rc, r.out.trim(), /<html lang="([^"]*)"/.exec(fs.readFileSync(out, "utf8"))[1]], [0, out, "zh-Hant-TW"], r.err);
    assert.match(page(h, ["--lang", "fr"]), /<html lang="en">.*class="gen">[^<]*fr/s); // no table of its own: English, and named
    assert.equal(cells(item(panes(page(h, ["--since", String(START + 6 * H)])).codex, "model-table")).find((x) => x[0] === "gpt-6.1-sol")[1], "12"); // the last 12 half hours
  }));

test("errors: usage 2, nothing to report 1, and no file written", () =>
  withHome((h) => {
    const last = (r) => [r.rc, r.out, r.err.trim().split(/\r?\n/).at(-1)];
    let r = last(report(h));
    assert.deepEqual(r.slice(0, 2), [1, ""]);
    assert.match(r[2], /^quota_report: no usage log at /);
    codexHome(h);
    for (const args of [["--sinc", "1"], ["--no-cache"], ["--window5", "0"], ["--top", "x"], ["--since", "yesterday"], ["stray"]]) {
      r = last(report(h, args));
      assert.deepEqual(r.slice(0, 2), [2, ""], args.join(" "));
      assert.match(r[2], /^quota_report: /);
    }
    r = last(report(h, ["--since", "2099-01-01"]));
    assert.deepEqual(r, [1, "", "quota_report: no reading or record since --since: nothing written"]);
    assert.equal(fs.existsSync(path.join(h.state, "reports")), false);
    assert.match(report(h, ["--help"]).out, /^usage: quota_report /);
  }));
