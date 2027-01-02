// SPDX-License-Identifier: MIT
// The routing CLI: brings the log, config, benchmarks, fits, accounts and offered list to the pick, prints it, and records what the manager and the PM answer.
// The PM session note calls sessionNotices in-process (lib/session-note.ts); the weekly job runs `refresh` (lib/schedule.ts).
import fs from "node:fs";
import path from "node:path";
import { parseArgs, type ParseArgsConfig } from "node:util";
import { UsageError, finishTempSub, setTemp } from "../config-tool.ts";
import { effective, localDate } from "../config.ts";
import { writeFileAtomic } from "../lockfile.ts";
import { nodeRun, stateNotePath, stateRoot } from "../paths.ts";
import { PLUGIN_ROOT } from "../plugin-root.ts";
import { Refusal } from "../project-docs/project.ts";
import { windowLabel } from "../quota/lib.ts";
import { HOST, JOBS, osKind, probe, type Host } from "../schedule.ts";
import { NO_RUN, PLATFORMS, doneTasks, fitLine, fitState, readAccounts, readFits, running, type Account, type FitState, type Running } from "./accounts.ts";
import { refresh as refreshBench } from "./bench-fetch.ts";
import { BenchError, cellStr, load, localPath, readDoc, stale, type Doc } from "./bench.ts";
import { CAUSES, HARNESSES, KINDS, LEGACY, OUTCOMES, append, budgetId, callerProject, currentAttempts, currentVersions, liveTasks, logFile, main as logMain, modelKey, pickRow, readLog, readRows, type Row } from "./log.ts";
import { CLI_OFFER_HARNESSES, OfferError, discover, offerCache, offerCached, offerInstalled, readNotices, refreshOffer, refreshStaleOffer, withNew, writeNotices, type CliOfferHarness } from "./offer.ts";
import { LEVELS, OWN_MIN_N, accountRuns, benchView, buildTable, g4, ownResults, pick, place, unfitted, wallKey, type KindTable, type Picked, type PickRow, type TableRow, type Walls } from "./pick.ts";
import { ANSWERS, PASS_LIMIT, SKILL, TRIAL_S, boardState, listing, minute, parseParts, partCells, scoresOf, trialLine, trialStates, writeTrial, type TrialInput, type TrialLine, type Trials } from "./trials.ts";

const script = (name: string): string => path.join(PLUGIN_ROOT, "skills", SKILL, "scripts", name);
const OFFER_REFRESH = nodeRun(script("route.mjs"), "offer --refresh"),
  BENCH_REFRESH = nodeRun(script("bench_fetch.mjs"), "refresh");
const nowS = (): number => Date.now() / 1000;
const say = (line: string): void => {
  process.stdout.write(`${line}\n`);
};
const complain = (line: string): void => {
  process.stderr.write(`${line}\n`);
};

// ---- inputs

type Inputs = TrialInput & { now: number; rows: Row[]; bad: number; doc: Doc; bench_local: boolean; missing: string[]; trials: Trials };
/** Everything but the accounts. */
function inputs(now: number): Inputs {
  const { rows, bad } = readLog(),
    { doc, local } = load(),
    { offer, missing } = discover(),
    base = { cfg: effective(SKILL, now) as TrialInput["cfg"], own: ownResults(rows), bench: benchView(doc), fits: readFits(), offer };
  return { ...base, now, rows, bad, doc, bench_local: local !== null, missing, trials: trialStates(rows, now, base) };
}
/** Wall minutes of the done tasks of the current versions. */
function wallsOf(rows: readonly Row[]): Walls {
  const own = new Map<string, number[]>();
  for (const a of currentAttempts(rows))
    if (a.outcome === "done" && a.kind && a.wall > 0) {
      const key = wallKey([modelKey(a.candidate.model), a.candidate.effort, a.candidate.harness], a.kind);
      own.set(key, [...(own.get(key) ?? []), Math.log(a.wall / 60)]);
    }
  const all = [...own.values()].flat();
  return { prior: all.length ? Math.exp(all.reduce((s, v) => s + v, 0) / all.length) : null, own };
}
const tables = (i: Inputs): ((kind: string) => KindTable) => {
  const done = doneTasks(i.rows),
    walls = wallsOf(i.rows);
  return (kind) => buildTable({ ...i, kind, done, walls });
};

/** First text line of <state>/workers/models/<key>.md that is no heading. */
function modelNote(model: string): { model: string; summary: string; path: string } | null {
  const file = path.join(stateRoot(), "workers", "models", `${model}.md`);
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(fs.readFileSync(file));
  } catch {
    return null;
  } // absent or unreadable: no note
  const summary = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l && !l.startsWith("#"));
  return summary === undefined ? null : { model, summary, path: file };
}

// ---- rank

export type Rank = Omit<Picked, "try"> & { try: Picked["try"]; trial: TrialLine | null; notes: { model: string; summary: string; path: string }[]; fit: FitState; bench_local: boolean; bench_stale: string[]; offer_missing: string[]; bad_rows: number };
/** The pick of one kind from what was read. */
export function rank(kind: string, providers: readonly string[] | null, i: Inputs, table: KindTable, accounts: readonly Account[], run: ReadonlyMap<string, Running>): Rank {
  const { spread } = i.fits,
    res = pick({ kind, cfg: i.cfg, table, spread, accounts, running: run, providers, offer: i.offer });
  const runnable = (r: TableRow): boolean => (!providers || providers.includes(r.harness)) && (!accounts.length || accounts.some((a) => accountRuns(a, r.cell) && !place(a, r, (c) => unfitted(c, a.five !== null), run.get(a.acct) ?? NO_RUN, spread).closed));
  const trial = trialLine(kind, table, i.trials, runnable),
    tried = trial ? null : res.try;
  const models = [res.pick?.cell?.[0], trial?.model, tried?.cell[0]].filter((m) => m !== undefined);
  return { ...res, try: tried, trial, notes: [...new Set(models)].flatMap((m) => modelNote(m) ?? []), fit: fitState(i.now, i.fits.written), bench_local: i.bench_local, bench_stale: stale(i.doc, localDate()), offer_missing: i.missing, bad_rows: i.bad };
}

/** Inputs missing or stale, each with its repair: the pick is then uncosted or the fallback. */
function repairs(r: Rank): string[] {
  const fit = fitLine(r.fit);
  return [
    ...(r.quota_unknown ? ["no quota readings (quota unknown); repair: /agent-pm-kit:setup step 7"] : []),
    ...(fit ? [fit] : []),
    ...(r.bench_local ? [] : [`no benchmark download (no prior): repair: ${BENCH_REFRESH}`]),
    ...r.bench_stale.map((w) => `benchmark ${w}; repair: ${BENCH_REFRESH}`),
    ...r.offer_missing.map((m) => `no offered list from ${m}; repair: ${m.startsWith("antigravity") ? OFFER_REFRESH : "open codex once (writes its models_cache.json)"}`),
  ];
}
const fixed = (v: number | null | undefined, digits = 0): string => (v == null ? "-" : v.toFixed(digits));
const wallText = ({ wall_min: w, wall_n: n }: { wall_min: number | null; wall_n: number }): string => (w === null ? "-" : n >= OWN_MIN_N ? `t ${w.toFixed(0)} m (${n})` : `~t ${w.toFixed(0)} m (${n || "prior"})`);
const label = (r: Pick<PickRow, "name" | "budget">): string => r.name || r.budget;

function surplusLine(p: PickRow, s: NonNullable<Rank["surplus"]>, cell: string): string {
  const left = p.left_pct === null ? null : p.cap7 === null ? p.left_pct : Math.min(p.left_pct, p.cap7);
  const time = s.basis === "prior" ? `~${fixed(s.wall_min)} min (${s.wall_n ? `n ${s.wall_n} + prior` : "prior"})` : `${fixed(s.wall_min)} min (n ${s.wall_n})`;
  const how = s.basis === "no timed cell" ? "(no timed cell)" : `${time} vs cheapest ${cellStr(s.cheapest_cell)} ${s.cheapest_wall_min === null ? "-" : `${s.cheapest_wall_min.toFixed(0)} min`}`;
  return `SURPLUS ${label(p)}: at reset ${fixed(s.pace_added7)} % of ${fixed(left)} % (now7 ${fixed(p.now7, 2)} %/h < clamp7 ${fixed(p.clamp7, 2)} %/h): ${cell} ${how}`;
}
/** What rank prints. */
export function rankText(r: Rank): string[] {
  const out = repairs(r),
    p = r.pick;
  if (!p) out.push(`PICK none (${r.kind}): no open account`);
  else {
    const cell = cellStr(p.cell!),
      passes = `passes ${p.P!.toFixed(2)} (own ${p.pass_weight.toFixed(1)}/${(p.pass_weight + p.fail_weight).toFixed(1)}, bar ${r.bar.toFixed(2)})`;
    if (p.quota_unknown) out.push(`PICK ${cell} @quota unknown: ${passes}; quota unknown${p.uncosted ? "; uncosted" : ""}`);
    else {
      const a = p as PickRow,
        s = r.surplus,
        win = windowLabel(a.window7_s),
        why = `${r.fallback_used ? " [fallback]" : ""}${a.replaces ? ` [${a.replaces} is off or not trusted: first trusted model on this account]` : ""}`;
      const fivePart = a.used5 === null ? "" : `; 5h ${a.c5_p80 === null ? "-" : [a.used5, a.run5, a.c5_p80].map((v) => fixed(v)).join("+")} of 100`;
      const cost = a.c7 === null ? "uncosted (no fit)" : `${s && s.basis !== "no timed cell" ? "fastest there" : "cheapest there"} ${a.c7.toFixed(2)}${a.band7 ? ` (${a.band7.map((v) => v.toFixed(2)).join("-")})` : ""} %${win}${fivePart}`;
      out.push(`PICK ${cell} @${label(a)}${why}: ${passes}; most room ${fixed(a.room, 2)} (${fixed(a.left_pct)} % left, ${fixed(a.time_left_pct)} % ${win === "7d" ? "of the week left" : `of ${win} left`}); ${cost}`);
      if (s) out.push(surplusLine(a, s, cell));
    }
  }
  for (const row of r.accounts) {
    const cell = (row.cell ? cellStr(row.cell) : "-").padEnd(34),
      wall = wallText(row).padStart(14);
    if (row.quota_unknown) {
      out.push(`  ${row.harness.padEnd(18)} ${cell} ${wall}  quota unknown`);
      continue;
    }
    const a = row as PickRow;
    out.push(`  ${label(a).padEnd(18)} ${cell} room ${fixed(a.room, 2).padStart(6)}  5h ${fixed(a.fit5).padStart(4)}  ${wall}  ${a.closed ? `closed: ${a.closed}` : a.first ? "first" : "open"}`);
  }
  return [...out, ...(r.trial ? [r.trial.line] : []), ...(r.try ? [r.try.line] : []), ...r.notes.map((n) => `NOTE ${n.model}: ${n.summary} (${n.path})`)];
}
/** What rank --json prints: cells as text. */
function rankJson(r: Rank): object {
  const row = <T extends { cell: readonly string[] | null }>(x: T | null) => x && { ...x, cell: x.cell?.join(" ") ?? null };
  return {
    kind: r.kind,
    bar: r.bar,
    fallback_used: r.fallback_used,
    fallback: cellStr(r.fallback),
    pick: row(r.pick),
    accounts: r.accounts.map((a) => row(a)),
    ...(r.surplus ? { surplus: { ...r.surplus, cheapest_cell: cellStr(r.surplus.cheapest_cell) } } : {}),
    ...(r.trial ? { trial: r.trial } : {}),
    try: r.try,
    notes: r.notes,
    quota_unknown: r.quota_unknown,
    fits_age_h: r.fit.age_h,
    fits_stale: r.fit.stale,
    fit_failure: r.fit.failure,
    bench_local: r.bench_local,
    offer_missing: r.offer_missing,
    bench_stale: r.bench_stale,
    bad_rows: r.bad_rows,
    quota_known: !r.quota_unknown,
  };
}

/** Stale CLI lists (antigravity, grok) are read again; a failed read keeps the old one and says so. */
async function freshOffer(): Promise<void> {
  for (const h of CLI_OFFER_HARNESSES) {
    try {
      await refreshStaleOffer(h);
    } catch (e) {
      if (!(e instanceof OfferError)) throw e;
      complain(`${h} refresh failed, cache kept: ${e.message}`);
    }
  }
}
/** Live pick for one kind from cached inputs (never starts agy): reads inputs + accounts, ranks, appends the pick row. */
export async function rankNow(kind: string, providers: readonly string[] | null = null, onLogError: (err: Error) => void = (e) => complain(`routing log append failed; the PICK output is still available: ${e.message}`)): Promise<Rank> {
  const i = inputs(nowS()),
    { accounts, meters, spend } = await readAccounts(PLATFORMS, i.now, i.fits),
    run = running(accounts, i.rows, meters, i.fits, i.bench.costs, i.now, spend);
  const r = rank(kind, providers, i, tables(i)(kind), accounts, run),
    p = r.pick;
  try {
    const cand = p && { model: p.cell![0], effort: p.cell![1], harness: p.cell![2], budget: budgetId(p.budget) };
    append([pickRow(i.now, kind, callerProject(), cand, p?.P, p && !p.quota_unknown ? (p as PickRow).room : null, r.surplus && { basis: r.surplus.basis, n: r.surplus.wall_n }, r.fallback_used)]);
  } catch (e) {
    onLogError(e as Error);
  }
  return r;
}

async function rankCommand([kind]: string[], o: Options): Promise<void> {
  await freshOffer();
  const r = await rankNow(kind!, o.providers ?? null);
  if (o.json) return say(JSON.stringify(rankJson(r), null, 1));
  for (const line of rankText(r)) say(line);
  if (r.bad_rows) complain(`${r.bad_rows} log line(s) not a v1 routing row, skipped`);
}

// ---- board

function board([only]: string[], o: Options): void {
  const i = inputs(nowS()),
    build = tables(i),
    versions = currentVersions(i.rows),
    all = (only ? [only] : KINDS).map(build);
  if (o.json) {
    const row = ({ cell, model, effort, harness, P, pass_weight, fail_weight, benchmark_usd, usd, usd_src, costs, own_cost_n, wall_min, wall_n, wall_src, prior, source_scores, trusted, effort_measured }: TableRow) => ({
      cell: cellStr(cell),
      model,
      effort,
      harness,
      P,
      pass_weight,
      fail_weight,
      benchmark_usd,
      usd,
      cost: usd_src ?? "cost unknown",
      costs,
      own_cost_n,
      wall_min,
      wall_n,
      wall_src,
      prior,
      source_scores,
      trusted,
      effort_measured,
    });
    return say(JSON.stringify(Object.fromEntries(all.map((t) => [t.kind, { bar: t.bar, fallback: cellStr(t.fallback), rows: t.rows.map((r) => ({ ...row(r), state: boardState(r) })) }])), null, 1));
  }
  const usd = (v: number | null, none: string): string => (v === null ? none : `$${v.toFixed(4)}`);
  const line = (c: readonly string[], rest: string): string => `  ${c[0]!.padEnd(28)} ${c[1]!.padEnd(8)} ${c[2]!.padEnd(13)} ${c[3]!.padStart(5)} ${c[4]!.padStart(11)} ${c[5]!.padStart(10)} ${c[6]!.padStart(11)} ${c[7]!.padStart(5)} ${c[8]!.padStart(14)}  ${rest}`;
  for (const t of all) {
    say(`${t.kind} (bar ${t.bar.toFixed(2)}; fallback ${cellStr(t.fallback)})`);
    say(line(["MODEL", "EFFORT", "HARNESS", "P", "OWN P/F", "BENCH $", "STD $", "OWN N", "TIME"], "%7D by plan / scores / prior / state"));
    for (const r of t.rows) {
      const plans =
          Object.entries(r.costs)
            .filter(([, c]) => c.pct7d !== null)
            .map(([plan, c]) => `${plan} ${c.pct7d!.toFixed(2)}`)
            .join(", ") || "no plan fit",
        scores =
          Object.entries(r.source_scores)
            .map(([s, v]) => `${s} ${g4(v)}`)
            .join(", ") || "no benchmark score",
        version = versions.get(modelKey(r.model));
      say(
        line(
          [r.model, r.effort, r.harness, r.P.toFixed(2), `${r.pass_weight.toFixed(1)}/${r.fail_weight.toFixed(1)}`, usd(r.benchmark_usd, "-"), usd(r.usd, "cost unknown"), String(r.own_cost_n), wallText(r)],
          `${plans}; ${scores}; ${r.prior}; ${boardState(r)}${r.effort_measured ? "" : "; effort not measured"}${version ? `; own ${version.join("-")}` : ""}`,
        ),
      );
    }
  }
}

// ---- trial

function trial([given, answer]: string[], o: Options): void {
  const now = nowS(),
    i = inputs(now);
  if (given === undefined) {
    if (o.cap !== undefined || o.part) throw new Refusal("trial list takes no answer, --cap, or --part");
    return listing(i.trials).forEach(say);
  }
  if (answer === undefined) throw new Refusal("trial MODEL needs an answer");
  choice("answer", answer, ANSWERS);
  if (answer !== "yes" && o.part) throw new Refusal("--part is only for continuing a trial with yes");
  if (answer !== "yes" && o.cap !== undefined) throw new Refusal("--cap is only for yes");
  if (o.cap !== undefined && o.part) throw new Refusal("--cap cannot change the effort cap when continuing a trial");
  const model = modelKey(given),
    t = Object.hasOwn(i.trials, model) ? i.trials[model] : undefined,
    trust = `route.trust.${model}`,
    cap = t?.cap || i.cfg["route.trust"][model];
  let record: Record<string, unknown> = { answer, at: now };
  if (answer === "keep" || answer === "drop") {
    if (t?.state !== "ended") throw new Refusal(`${model}: no ended trial to ${answer}`);
    finishTempSub(trust, answer === "keep" ? (cap ?? null) : null, SKILL, now);
    if (answer === "drop") record.scores = scoresOf(i.bench, model);
  } else if (o.part) {
    if (t?.state !== "ended") throw new Refusal(`${model}: --part needs an ended trial`);
    if (t.passes! >= PASS_LIMIT) throw new Refusal(`${model}: trial already has ${PASS_LIMIT} passes`);
    const parts = parseParts(o.part);
    if (cap === undefined || !LEVELS.includes(cap)) throw new Refusal(`${model}: no trial effort cap to continue`);
    const cells = partCells(model, parts, { ...i, cfg: { ...i.cfg, "route.trust": { ...i.cfg["route.trust"], [model]: cap } } }),
      closed = parts.filter((p) => cells[p] === null);
    if (closed.length) throw new Refusal(`${model}: trial part under route.bar already: ${closed.join(", ")}`);
    setTemp(trust, cap, now + TRIAL_S, SKILL, now);
    record = { ...record, started: t.started, until: now + TRIAL_S, cap, parts };
  } else {
    if (t?.state === "running" || t?.state === "ended") throw new Refusal(`${model}: trial is ${t.state}; answer keep or drop first`);
    if (answer === "never") record.scores = scoresOf(i.bench, model);
    if (answer === "yes") {
      const top = o.cap ?? "max";
      setTemp(trust, top, now + TRIAL_S, SKILL, now);
      record = { ...record, started: now, until: now + TRIAL_S, cap: top };
    }
  }
  writeTrial(model, record);
  say(`trial ${model}: ${answer}${o.part ? `; continued on ${o.part.join(", ")}` : ""}`);
}

// ---- offered list, weekly refresh, session note

const refreshed = async (h: CliOfferHarness): Promise<void> => say(`${h}: ${await refreshOffer(h)} id(s) cached in ${offerCache(h)}`);
async function offer(_: string[], o: Options): Promise<number> {
  const failed: string[] = [];
  if (o.refresh) {
    const installed = CLI_OFFER_HARNESSES.filter((h) => offerInstalled(h));
    const targets: readonly CliOfferHarness[] = installed.length ? installed : ["antigravity"];
    for (const h of targets) {
      try {
        await refreshed(h);
      } catch (e) {
        if (!(e instanceof OfferError)) throw e;
        failed.push(`${h} refresh failed, cache unchanged: ${e.message}`);
      }
    }
  } else if (!o.cached) await freshOffer();
  const { offer, missing } = discover();
  for (const h of CLI_OFFER_HARNESSES) {
    const { fetched } = offerCached(h);
    if (fetched) say(`${h} list fetched ${minute(fetched)}`);
  }
  for (const m of missing) say(`no list from ${m}`);
  for (const f of Object.keys(offer.ids).sort()) say(`${f}: ${offer.ids[f]!.join(" ")}`);
  if (!Object.keys(offer.ids).length) say("discovered: nothing (no filter)");
  for (const msg of failed) complain(msg);
  return failed.length ? 1 : 0;
}

const REFRESH_MSG_CHARS = 200; // bounded weekly refresh result text (matches sample.ts FIT_REASON_CHARS)
export const refreshLog = (state = stateRoot()): string => path.join(state, "routing", "refresh.log");

function writeRefreshLog(rc: number, errors: readonly string[]): void {
  const file = refreshLog();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const msg = (rc && errors.length ? `rc ${rc}; ${errors.join("; ")}` : `rc ${rc}`).slice(0, REFRESH_MSG_CHARS);
  writeFileAtomic(file, `${JSON.stringify({ t: Math.trunc(nowS()), rc, msg }, null, 2)}\n`);
}

/** The weekly job: no download is started here that setup did not make first. */
async function refresh(): Promise<number> {
  let rc = 0;
  const errors: string[] = [];
  for (const h of CLI_OFFER_HARNESSES) {
    if (!offerInstalled(h)) {
      if (h === "antigravity") say("offer refresh skipped: agy not found");
      continue;
    }
    try {
      await refreshed(h);
    } catch (e) {
      if (!(e instanceof OfferError)) throw e;
      complain(`error: ${h} refresh failed, cache unchanged: ${e.message}`);
      errors.push(`${h}: ${e.message}`);
      rc = 1;
    }
  }
  if (!fs.existsSync(localPath())) {
    say("benchmark refresh skipped: no benchmark download");
    writeRefreshLog(rc, errors);
    return rc;
  }
  try {
    const { file, lines } = await refreshBench();
    [...lines, `written ${file}`].forEach(say);
    writeRefreshLog(rc, errors);
    return rc;
  } catch (e) {
    if (!(e instanceof BenchError) && !(e as NodeJS.ErrnoException).code) throw e;
    complain(`error: ${(e as Error).message}`);
    say("verdict: FAIL (nothing written)");
    errors.push(`benchmark: ${(e as Error).message}`);
    writeRefreshLog(1, errors);
    return 1;
  }
}

/** PM session-note lines, and the notices file with what was shown: each newly offered model once; a cached CLI list or the benchmark download older than the weekly job's interval while that job is not installed, once per stale period (its key = the stale dates). */
export function sessionNotices(now = nowS(), host: Host = HOST): string[] {
  const n = withNew(readNotices()),
    days = JOBS.weekly.intervalS / 86400,
    old: { what: string; key: string }[] = [];
  const lines = n.new_models.map((m) => `new model offered: ${m}; trial with route.mjs trial`);
  for (const h of CLI_OFFER_HARNESSES) {
    const { fetched } = offerCached(h);
    if (fetched !== null && (now - fetched) / 86400 > days) old.push({ what: `offered list ${localDate(fetched)}`, key: `${h === "antigravity" ? "agy" : h}:${fetched}` });
  }
  let sources: unknown;
  if (fs.existsSync(localPath()))
    try {
      sources = readDoc(localPath()).sources;
    } catch (e) {
      if (!(e instanceof BenchError) && !(e as NodeJS.ErrnoException).code) throw e;
    } // unreadable: the refresh reports it
  if (Array.isArray(sources) && stale({ sources }, localDate(now), days).length) {
    const oldest = sources
      .map((s) => s.fetched)
      .filter(Boolean)
      .sort()[0];
    old.push({ what: `benchmark download ${oldest}`, key: `bench:${oldest}` });
  }
  const key = old.length && !probe(osKind(), "weekly", undefined, host).installed ? old.map((x) => x.key).join("|") : null; // null: fresh, or the job runs; the next stale period reminds again
  if (key !== null && key !== n.reminded)
    lines.push(
      `routing inputs stale (${old.map((x) => x.what).join(", ")}) and the weekly refresh job is not installed. Tell the Manager once, in this turn's closing message: ` +
        `refresh now with \`${OFFER_REFRESH}\` and \`${BENCH_REFRESH}\`, or install the job with \`${nodeRun(path.join(PLUGIN_ROOT, "tools", "schedule.mjs"), "install --job weekly")}\` (the Manager decides). Do not run them yourself.`,
    );
  writeNotices({ ...n, new_models: [], reminded: key });
  return lines;
}

// ---- record, audit, note

function note(tasks: string[], o: Options): void {
  const root = callerProject(o.project);
  if (root === LEGACY) throw new Refusal("note: --project wants a repo dir");
  const files = tasks.map((t) => {
    try {
      return stateNotePath(root, t);
    } catch (e) {
      throw new Refusal((e as Error).message);
    }
  }); // a task that is no file name
  if (o.remove) {
    const live = liveTasks(root, readRows(logFile())),
      busy = [...new Set(tasks)].filter((t) => live.has(t)).sort();
    if (busy.length) throw new Refusal(`note --remove: open attempt or running dispatch of ${busy.join(", ")}; nothing deleted`);
    for (const f of files) fs.rmSync(f, { force: true });
  }
  for (const f of files) say(f.split(path.sep).join("/"));
}
/** An option handed on to the routing-log CLI. */
const pass = (o: Options, ...names: ("outcome" | "cause" | "candidate" | "project")[]): string[] => names.flatMap((n) => (o[n] === undefined ? [] : [`--${n}`, o[n]]));

// ---- CLI

const HELP = `usage: route rank KIND | board [KIND] | trial [MODEL ANSWER] | offer | refresh | notice | record TASK --outcome done|fail|abandoned | audit | note TASK...

Pick a worker model and account, show the model table, record outcomes and audit.
  rank      pick model, effort and account for a kind and append the pick row: PICK, one row per account, at most one TRIAL or TRY line, model notes
              [--providers H...] harnesses this session offers (${HARNESSES.join(", ")}; default all) [--json]
  board     every offered model and effort with P, cost (STD $ = at the standard rate, no long-prompt tier: what the weights take), quota share per plan and state (default: every kind); read-only: [--json]
  trial     list the trials, or record the manager's answer ${ANSWERS.join("|")}; yes starts ${TRIAL_S / 86400} days of temporary trust
              [--cap EFFORT] highest effort for yes (default max) [--part KIND[:EFFORT]]... continue an ended trial on these parts
  offer     the offered models; a cached agy or grok list older than an hour is read again: [--refresh] read now [--cached] never run agy or grok
  refresh   body of the weekly job: offer --refresh when agy or grok is installed, the benchmark download when there is one (its BenchLM answer kept); a skip is one line, a failure exits 1
  notice    PM session-note lines: each newly offered model once; routing inputs older than the weekly job's interval while that job is not installed, once per stale period
  record    append an outcome (route_log outcome): [--cause ${CAUSES.join("|")}] required for fail [--candidate 'model effort harness @budget'] [--project DIR|'?']
  audit     the project's open attempts (route_log audit): [--all] [--project DIR|'?']
  note      print each task's state-note path for the brief: [--project DIR] [--remove] delete a leftover; refused while a named task has an open attempt or a running dispatch
Kinds: ${KINDS.join(", ")}
Reads: <state>/routing/, <state>/usage-log.jsonl, <state>/accounts.json, <state>/cache/quota-sample/fit.log, <state>/workers/models/<key>.md, the ${SKILL} config (route.*), T3 and Codex model caches; rank and audit also transcripts
Writes: <state>/routing/log.jsonl (rank, record); trials.json and the ${SKILL} config (trial answer); agy-models*.json, grok-models*.json (rank, offer, refresh); benchmarks.local.json (refresh); notices.json (notice); state notes (record, note --remove); parses in <state>/cache/quota-report/v3
Default: mutating
`;
const TEXT = { type: "string" } as const,
  FLAG = { type: "boolean" } as const,
  LIST = { type: "string", multiple: true } as const;
type Options = { json?: boolean; providers?: string[]; cap?: string; part?: string[]; refresh?: boolean; cached?: boolean; outcome?: string; cause?: string; candidate?: string; project?: string; all?: boolean; remove?: boolean };
type Command = { options: NonNullable<ParseArgsConfig["options"]>; words: [min: number, max: number]; run: (words: string[], o: Options) => void | number | Promise<void | number> };
const COMMANDS: Record<string, Command> = {
  rank: { options: { json: FLAG, providers: LIST }, words: [1, 1], run: rankCommand },
  board: { options: { json: FLAG }, words: [0, 1], run: board },
  trial: { options: { cap: TEXT, part: LIST }, words: [0, 2], run: trial },
  offer: { options: { refresh: FLAG, cached: FLAG }, words: [0, 0], run: offer },
  refresh: { options: {}, words: [0, 0], run: refresh },
  notice: { options: {}, words: [0, 0], run: () => sessionNotices().forEach(say) },
  record: { options: { outcome: TEXT, cause: TEXT, candidate: TEXT, project: TEXT }, words: [1, 1], run: ([task], o) => logMain(["outcome", ...pass(o, "outcome", "cause", "candidate", "project"), "--", task!]) },
  audit: { options: { all: FLAG, project: TEXT }, words: [0, 0], run: (_, o) => logMain(["audit", ...(o.all ? ["--all"] : []), ...pass(o, "project")]) },
  note: { options: { remove: FLAG, project: TEXT }, words: [1, Infinity], run: note },
};
function choice(name: string, v: string | undefined, allowed: readonly string[]): void {
  if (v !== undefined && !allowed.includes(v)) throw new Refusal(`${name} '${v}': want one of ${allowed.join(", ")}`);
}

/** CLI body: argv after the script -> exit code; a refused input or bad usage is 2. */
export async function main(argv: readonly string[]): Promise<number> {
  const known = Object.assign({}, ...Object.values(COMMANDS).map((c) => c.options)) as Command["options"];
  try {
    const { tokens, values } = parseArgs({ args: [...argv], options: { ...known, help: { ...FLAG, short: "h" } }, allowPositionals: true, tokens: true });
    if (values.help) {
      process.stdout.write(HELP);
      return 0;
    }
    const words: string[] = [],
      providers: string[] = [];
    let into = words; // --providers takes every word up to the next option
    for (const t of tokens) {
      if (t.kind === "positional") {
        into.push(t.value);
        continue;
      }
      into = t.kind === "option" && (t.name as string) === "providers" ? providers : words;
      if (into === providers && t.kind === "option") providers.push(String(t.value));
    }
    const cmd = words.shift(),
      c = cmd !== undefined && Object.hasOwn(COMMANDS, cmd) ? COMMANDS[cmd]! : null,
      o: Options = { ...values, ...(providers.length ? { providers } : {}) };
    if (!c) throw new Refusal(cmd === undefined ? "a command is required" : `invalid command '${cmd}'`);
    const foreign = Object.keys(values).find((k) => !(k in c.options));
    if (foreign) throw new Refusal(`${cmd} takes no --${foreign}`);
    if (words.length < c.words[0] || words.length > c.words[1]) throw new Refusal(`${cmd}: ${words.length < c.words[0] ? "missing argument" : `unrecognized arguments: ${words.slice(c.words[1]).join(" ")}`}`);
    if (cmd === "rank" || cmd === "board") choice("kind", words[0], KINDS);
    if (cmd === "record") {
      if (o.outcome === undefined) throw new Refusal("record needs --outcome");
      choice("--outcome", o.outcome, OUTCOMES);
      choice("--cause", o.cause, CAUSES);
    }
    choice("--cap", o.cap, LEVELS);
    for (const p of providers) choice("--providers", p, HARNESSES);
    return (await c.run(words, o)) ?? 0;
  } catch (e) {
    if (!(e instanceof Refusal || e instanceof UsageError || e instanceof BenchError) && !String((e as NodeJS.ErrnoException).code).startsWith("ERR_PARSE_ARGS")) throw e;
    complain(`route: error: ${(e as Error).message}`);
    return 2;
  }
}
