// Validate the routing benchmark data: shipped file, local download, price coverage, staleness. Fetches nothing.
// usage: node tools/bench_refresh.ts check [--file F] [--state DIR] [--today YYYY-MM-DD]
// --file: the shipped file (default data/benchmarks.json); --state: root holding routing/benchmarks.local.json (default ~/.agent-pm-kit); --today: day of the staleness warning.
// Coverage and staleness are asked only of a download (setup step 7: bench_fetch refresh): the shipped file has declarations and no rows.
// Reads: the two files
// Default: read-only
import fs from "node:fs";
import { parseArgs } from "node:util";
import { stateRoot } from "../plugins/agent-pm-kit/lib/paths.ts";
import { ANTIGRAVITY_PRICE } from "../plugins/agent-pm-kit/lib/platform/antigravity-usage.ts";
import { CODEX_PRICE } from "../plugins/agent-pm-kit/lib/platform/codex-usage.ts";
import { FAMILIES } from "../plugins/agent-pm-kit/lib/quota/parse.ts";
import { SHIPPED, coverage, isDate, localPath, localProblems, merge, problems, readDoc, stale, type Doc } from "../plugins/agent-pm-kit/lib/routing/bench.ts";
import { localDate } from "../plugins/agent-pm-kit/lib/routing/bench-fetch.ts";
import { isMain } from "./repo_cli.ts";

type Checked = { errors: string[]; warnings: string[]; base?: Doc; rows?: number };
/** The shipped file; with a download, that against it and the merged view's coverage of every priced model. Claude's prices are keyed by family. */
export function check(file: string, state: string, today: string): Checked {
  const read = (f: string, at: string): { doc?: any; errors: string[] } => {
    try {
      return { doc: readDoc(f), errors: [] };
    } catch (e) {
      return { errors: [`${at}${f}: ${(e as Error).message}`] };
    }
  };
  const { doc: base, errors } = read(file, ""),
    bad = base ? problems(base, true) : errors,
    local = localPath(state);
  if (bad.length || !fs.existsSync(local)) return { errors: bad, warnings: [], ...(base && { base }) };
  const got = read(local, "local "),
    wrong = got.doc ? localProblems(got.doc, base).map((e) => `local ${local}: ${e}`) : got.errors;
  if (wrong.length) return { errors: wrong, warnings: [], base };
  const doc = merge(base, got.doc);
  return { errors: coverage(doc, [...Object.keys(ANTIGRAVITY_PRICE), ...Object.keys(CODEX_PRICE)], FAMILIES), warnings: stale(doc, today), base, rows: got.doc.rows.length };
}

export function main(argv: readonly string[]): number {
  const { values: v, positionals } = parseArgs({ args: [...argv], allowPositionals: true, options: { file: { type: "string", default: SHIPPED }, state: { type: "string", default: stateRoot() }, today: { type: "string", default: localDate() } } });
  if (positionals.join() !== "check" || !isDate(v.today)) throw new Error("usage: node tools/bench_refresh.ts check [--file F] [--state DIR] [--today YYYY-MM-DD]");
  const { errors, warnings, base, rows } = check(v.file, v.state, v.today);
  for (const w of warnings) console.log(`warn: ${w}`);
  for (const e of errors) console.log(`error: ${e}`);
  if (errors.length) {
    console.log(`verdict: FAIL (${errors.length} problem(s))`);
    return 1;
  }
  if (rows === undefined) console.log("note: no download: no benchmark rows; rank runs on own outcomes + seeds (setup step 7 downloads them)");
  console.log(`verdict: PASS (shipped ${base!.sources.length} sources, ${Object.keys(base!.unscored).length} unscored; local download ${rows === undefined ? "absent" : `merged, ${rows} rows`})`);
  return 0;
}

if (isMain(import.meta.url)) process.exitCode = main(process.argv.slice(2));
