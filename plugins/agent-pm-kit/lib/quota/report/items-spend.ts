// SPDX-License-Identifier: MIT
// Sections on where the spend went: by model, by owner, by session, by task.
import { CODEX_FREE } from "../../platform/codex-usage.ts";
import { modelSpend, spendGroups, type ModelSpend, type SpendGroup, type Term } from "../pool.ts";
import { TOKEN_TYPES } from "../parse.ts";
import type { Session } from "../lib.ts";
import { modelBars, perPct, type View } from "./data.ts";
import { NONE, barLegend, dual, estimateBar, hbar, hueClass, isClaude, legend, mega, modelLabel, muted, pooled, raw, share, spendCell, sum, table, when, type Bar, type Cell } from "./html.ts";
import { PLATFORM_MARK, escapeHtml as esc, modelMarks } from "./icons.ts";
import { STATE_SHOWN, few, noPrice, ok, type Env, type Item } from "./item.ts";
import { groupCells, ofModel, paidRecords, policyName, usedText } from "./items-use.ts";

const money = (v: number): string => `$${v.toFixed(2)}`;

// ---- by model

/** 5 h and 7 d estimate per model, drawn by the page script on one category order. */
export function modelBarsItem(view: View, { texts: { t } }: Env): Item {
  const e = noPrice(view),
    { key, pool, hues } = view,
    bars = e ? [] : modelBars(pool),
    css = new Map(hues);
  if (e) return e;
  if (!bars.length) return few("u_records");
  const box = (q: string, title: string): string => `<div class="mbar"><h3>${title}</h3><div class="mbox" data-win="${q}" data-pool="${esc(key)}"></div></div>`;
  return ok(
    pooled(
      "model-bars",
      `<div class="mbars">${box("5h", t("mb_5h"))}${box("7d", t("mb_7d"))}${muted(t("mb_cap"), "cap")}</div>${legend(
        bars.map((m) => [m.fam, css.get(m.fam) ?? "--mu"]),
        (m) => modelLabel(pool.platform, m).html,
      )}`,
    ),
  );
}

/** One row per model; a free model shows its tokens and "free", an unpriced one its tokens: neither enters the $ total. */
export function modelTableItem({ hues, pool: { platform: p, recs, ctx, terms } }: View, { texts, now }: Env): Item {
  if (!recs.length) return few("u_records");
  const { t, list } = texts,
    all = modelSpend(recs, now),
    isFree = (m: ModelSpend): boolean => m.model in CODEX_FREE && m.usd !== null,
    tokens = (m: ModelSpend): number => sum(m.tok);
  const priced = all.filter((m) => m.usd !== null && !isFree(m)),
    unpriced = all.filter((m) => m.usd === null),
    models = [...priced, ...all.filter(isFree), ...unpriced],
    usd = sum(priced.map((m) => m.usd!));
  const kinds = (["input", "cache_read", "output"] as const).map((k) => TOKEN_TYPES.indexOf(k)),
    est = (x: Term[]): Cell => (x.length ? dual(texts, ctx, x, "") : "");
  const line = (m: ModelSpend): Cell[] => {
    const spend = m.usd === null ? [t("ps_unpriced"), NONE, NONE, NONE] : isFree(m) ? [t("ps_free"), NONE, NONE, NONE] : [m.usd.toFixed(2), usd ? share(m.usd / usd) : NONE, m.d1.toFixed(2), m.d7.toFixed(2)];
    return [modelLabel(p, m.model), m.n, ...kinds.map((i) => mega(m.tok[i]!)), ...spend, est(ofModel(terms.total, m.model))];
  };
  const total: Cell[] = priced.length
    ? [t("ps_total"), sum(priced.map((m) => m.n)), ...kinds.map((i) => mega(sum(priced.map((m) => m.tok[i]!)))), usd.toFixed(2), usd ? "100%" : NONE, sum(priced.map((m) => m.d1)).toFixed(2), sum(priced.map((m) => m.d7)).toFixed(2), est(terms.total)]
    : [t("ps_total"), 0, ...Array<string>(8).fill(NONE)];
  const bar = (m: ModelSpend, value: number, tip: string): Bar => ({ name: m.model, value, cls: hueClass(hues, m.model), tip, marks: modelMarks(p, m.model) });
  const bars = priced.length
    ? hbar(
        priced.map((m) => bar(m, m.usd!, t("ps_tip", { m: m.model, c: m.usd!, n: m.n }))),
        t("aria_ps"),
        money,
      )
    : hbar(
        models.map((m) => bar(m, tokens(m) / 1e6, t("ps_tip_tok", { m: m.model, mt: tokens(m) / 1e6, n: m.n }))),
        t("aria_ps_tok"),
        (v) => v.toFixed(2),
      );
  const open = unpriced.length ? `<p class="unpriced" data-n="${sum(unpriced.map((m) => m.n))}"><b>&#9888;</b> ${t("ps_unp", { items: unpriced.map((m) => t("ps_unp_item", { m: esc(m.model), n: m.n, mt: tokens(m) / 1e6 })).join(t("lsep")) })}</p>` : "";
  const first = recs.reduce((a, r) => Math.min(a, r.t), Infinity),
    last = recs.reduce((a, r) => Math.max(a, r.t), 0);
  return ok(pooled("permodel-table", `<div class="q-usd">${bars}</div>${table([...list.th_ps, raw(`<span class="q-est">${t("qm_th")}</span>`)], [...models.map(line), total], { cls: "pspend" })}${open}${muted(t("ps_cap", { a: when(first, "d"), b: when(last, "y") }))}`));
}

/** $ per hour and model; their estimate is the stack chart's. */
export function modelHoursItem({ hues, pool: { platform: p, recs, terms } }: View, { texts: { t } }: Env): Item {
  const hours = [...terms.hour.keys()].sort((a, b) => a - b),
    usd = new Map<string, number>();
  if (!hours.length) return few("u_hours");
  for (const r of paidRecords(recs)) {
    const k = `${Math.floor(r.t / 3600) * 3600} ${r.fam}`;
    usd.set(k, (usd.get(k) ?? 0) + r.usd!);
  }
  const rows = hours.map((h) => [`${when(h).slice(0, 8)}:00`, ...hues.map(([m]) => usd.get(`${h} ${m}`)?.toFixed(2) ?? NONE)]);
  return ok(pooled("permodel-hourly", table([t("th_hour"), ...hues.map(([m]) => modelLabel(p, m))], rows, { summary: t("tbl_hour", { n: rows.length }) })));
}

// ---- by owner

/** Only $ in the total: a % of several quotas has no meaning. */
export function ownersItem({ pool: { platform: p, rows, recs, accts, ctx, terms, fits } }: View, env: Env): Item {
  const { texts, pol } = env,
    { t, list } = texts,
    spend = spendGroups(recs, (r) => String(r.acct)),
    owners = [...new Set([...accts, ...recs.map((r) => r.acct)])],
    claude = isClaude(p);
  if (!owners.length) return few("u_readings");
  const all = sum([...spend.values()].map((g) => g.usd));
  const out = owners.map((ac): Cell[] => {
    const usd = spend.get(String(ac))?.usd ?? 0,
      last = rows.findLast((r) => (r.acct ?? null) === ac),
      own = fits["5h"].own.get(ac)?.fit.res[ctx.ref ?? ""],
      used = (v: number | null | undefined): string => (v == null ? NONE : usedText(v));
    return [
      String(ac),
      claude ? String(pol[ac ?? ""]?.cfg ?? "") : "",
      claude ? policyName(env, ac) : NONE,
      spendCell(
        texts,
        ctx,
        terms.total.filter((x) => x.acct === ac),
        usd.toFixed(2),
      ),
      share(usd / (all || 1)),
      used(last?.used5),
      used(last?.used7),
      own ? perPct(own)[0].toFixed(2) : NONE,
    ];
  });
  out.push([t("acct_total"), "", "", spendCell(texts, ctx, terms.total, all.toFixed(2)), "100%", "", "", ""]);
  const [first, ...more] = list.th_accts,
    head: Cell[] = [p === "antigravity" ? t("th_group") : first!, ...more.slice(0, 2), raw(`<span class="q-usd">$</span><span class="q-est">${t("qm_th")}</span>`), ...more.slice(3)];
  return ok(pooled("accts-table", table(head, out, { cls: "accts" }) + (claude ? muted(t("accts_cap", { state: STATE_SHOWN })) : "")));
}

// ---- by session and task

const named = (s: Session): string => (s.title || s.prompt || s.id).trim().split(/\s+/).join(" ");
const cut = (s: string, n: number): string => [...s].slice(0, n).join("");
type Ranked = { usd: number; tok: number };
/** Most $, then most tokens, then by key. */
const ranked = <K, T extends Ranked>(by: ReadonlyMap<K, T>): [K, T][] => [...by].sort(([a, x], [b, y]) => y.usd - x.usd || y.tok - x.tok || (String(a) < String(b) ? -1 : 1));

/** Top sessions by $, or by their 5 h estimate in the estimate mode; the rest as one bar. */
export function sessionBarsItem({ pool: { platform: p, sessions, totals, terms, ctx } }: View, { texts, top }: Env): Item {
  const { t, list } = texts,
    marks = [PLATFORM_MARK[p]],
    all = ranked(totals.session),
    rest = all.slice(top);
  if (!all.length) return few("u_records");
  const usd = sum(all.map(([, x]) => x.usd)) || 1,
    tok = sum(all.map(([, x]) => x.tok)) || 1,
    bars: Bar[] = [],
    ests: Bar[] = [];
  for (const [file, x] of all.slice(0, top)) {
    const s = sessions.get(file)!,
      name = `${cut(named(s), 40)} · ${cut(s.project.split("-").at(-1)!, 18)}`,
      cls = { main: "s1", subagent: "s2", delegated: "s3", guardian: "s4", probe: "s4" }[s.scope];
    bars.push({ name, value: x.usd, cls, marks, tip: t("sess_tip", { kind: list.kind[s.scope], lab: name, c: x.usd, pc: x.usd / usd, pt: x.tok / tok }) });
    ests.push(estimateBar(texts, ctx, terms.session.get(file) ?? [], name, cls, marks));
  }
  const folded = new Map<string, Term>();
  for (const x of rest.flatMap(([file]) => terms.session.get(file) ?? [])) {
    const k = `${x.acct} ${x.fam}`,
      sofar = folded.get(k);
    folded.set(k, { ...x, amount: x.amount + (sofar?.amount ?? 0) });
  }
  if (rest.length) {
    const name = t("sess_other", { n: rest.length }),
      value = sum(rest.map(([, x]) => x.usd));
    bars.push({ name, value, cls: "s4", marks, tip: t("sess_other_tip", { c: value }) });
    ests.push(estimateBar(texts, ctx, [...folded.values()], name, "s4", marks));
  }
  const highest = Math.max(...bars.map((b) => b.value)),
    paid = highest > 0 ? hbar(bars, t("aria_sess"), highest >= 4 ? (v) => `$${v.toFixed(0)}` : money) : muted(t("no_spend"), "nochart");
  const note = new Set([...folded.values()].map((x) => x.acct)).size > 1 ? muted(t("sum_note"), "sumnote") : ""; // only that bar can hold two owners
  return ok(
    pooled(
      "sess-bars",
      `<div class="q-usd">${paid}</div><div class="q-est">${hbar(ests, t("aria_sess_est"), (v) => `${v.toFixed(2)} %`)}${note}</div>${barLegend([
        ["s1", marks, t("leg_main")],
        ["s2", marks, t("leg_subagent")],
        ["s3", marks, t("leg_delegated")],
        ["s4", marks, t("leg_other_sess")],
      ])}`,
    ),
  );
}

const added = (gs: readonly SpendGroup[]): SpendGroup => {
  const of = (k: keyof SpendGroup): number => sum(gs.map((g) => g[k]));
  return { n: of("n"), usd: of("usd"), tok: of("tok"), unpriced: of("unpriced"), free: of("free") };
};
const tokensIn = (by: ReadonlyMap<unknown, SpendGroup>): number => sum([...by.values()].map((g) => g.tok));
export function sessionTableItem({ pool: { recs, sessions } }: View, { texts, top }: Env): Item {
  const by = spendGroups(recs, (r) => r.path),
    all = ranked(by),
    rest = all.slice(top),
    tok = tokensIn(by),
    { t, list } = texts;
  if (!recs.length) return few("u_records");
  const rows = all.slice(0, top).map(([file, g]): Cell[] => {
    const s = sessions.get(file)!;
    return [list.kind[s.scope], s.project, cut(named(s), 60), s.id.slice(0, 13), ...groupCells(texts, g, tok)];
  });
  if (rest.length) rows.push(["", "", t("sess_other", { n: rest.length }), "", ...groupCells(texts, added(rest.map(([, g]) => g)), tok)]);
  return ok(pooled("sess-table", table(list.th_psess, rows, { cls: "psess", summary: t("tbl", { n: rows.length }) })));
}

/** By the Task: line of the worker's brief; the caption names the share that has one. */
export function tasksItem({ pool: { recs, sessions } }: View, { texts }: Env): Item {
  const { t, list } = texts,
    taskOf = (file: string): string | null => sessions.get(file)!.task,
    by = spendGroups(recs, (r) => taskOf(r.path)),
    tok = sum(recs.map((r) => sum(r.tokens))),
    files = [...new Set(recs.map((r) => r.path))].map(taskOf);
  if (!by.size) return few("u_tagged");
  const rows = ranked(by).map(([k, g]): Cell[] => [k!, files.filter((f) => f === k).length, ...groupCells(texts, g, tok)]);
  return ok(pooled("task", table(list.th_ptask, rows, { cls: "ptask", summary: t("ptask_open", { n: rows.length }) }) + muted(t("pt_cap", { a: tok ? tokensIn(by) / tok : 0 }))));
}
