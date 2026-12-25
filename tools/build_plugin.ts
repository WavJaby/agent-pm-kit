// Builds .build/plugin: entries, chunks, path-loaded files and assets.
// --test also runs the hook and CLI tests against these files.
// Default: mutating
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build, type OutputFile, type Plugin } from "esbuild";
import { PLATFORM_SESSION_ENV } from "../plugins/agent-pm-kit/lib/platform/types.ts";
import { WASM_PACKAGES } from "../plugins/agent-pm-kit/lib/plugin-root.ts";
import { limitLoad, takeTurn } from "./run_limits.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PLUGIN = path.join(ROOT, "plugins", "agent-pm-kit");
const OUT_RELEASE = path.join(ROOT, ".build", "plugin");
const GUARD = path.join(PLUGIN, "lib", "node-guard.ts");
const TOOL_NAMES = "lib/platform/tools.json";
const TARGET = "node22";
// Entries not named by hooks.json: the stable launcher (settings/snippets.json, copied to the state root), the CLIs Python or a detached child runs by path.
const CLI_ENTRIES = ["lib/launch.mjs", "lib/account.mjs", "lib/detach.mjs", "lib/transcripts.mjs", "skills/delegation-orchestrator/scripts/worker_run.mjs", "skills/delegation-orchestrator/scripts/lease.mjs", "skills/delegation-orchestrator/scripts/quota_status.mjs", "skills/delegation-orchestrator/scripts/quota_series.mjs", "skills/delegation-orchestrator/scripts/export_usage.mjs", "skills/doctor/scripts/doctor.mjs", "skills/project-docs/tools/tool_inventory.mjs", "skills/project-docs/tools/paper.mjs", "tools/config.mjs", "tools/schedule.mjs", "tools/worktree_set.mjs", "tools/migrate.mjs", "tools/project_rules.mjs"];
// Path-loaded: lib/launch.mjs starts lib/run-tool.mjs of the current plugin root by a computed path, so the file must exist as a standalone bundle.
// A library (7 modules import it), so it is built alone with no splitting and never imported through the graph.
const PATH_LOADED = ["lib/run-tool.mjs"];
// Standalone entries: one file with no chunks: launch.mjs is copied alone to <state>/launch.mjs (bootstrap); export_usage.mjs is piped to a remote node on stdin (its help text).
const STANDALONE = ["lib/launch.mjs", "skills/delegation-orchestrator/scripts/export_usage.mjs"];
// Libraries built as files of their own: no entry imports them yet, so without this line the release would lack them and the built-tree tests could not reach them.
const LIBRARIES = ["lib/project-docs/lang/index.ts"];
// B1.10: the one non-entry module that may read import.meta.url (its marker walk holds from any location). Elsewhere the code sits in a chunk, so the URL is the chunk's.
const ROOT_MODULE = "plugins/agent-pm-kit/lib/plugin-root.ts";
const WASM_DIR = "vendor/tree-sitter";

const rel = (p: string): string => path.relative(ROOT, p).split(path.sep).join("/");
const exists = (p: string): boolean => fs.existsSync(p);

function entryList(): string[] {
  type Hooks = { hooks: Record<string, { hooks: { args: string[] }[] }[]> };
  const hooks = JSON.parse(fs.readFileSync(path.join(PLUGIN, "hooks", "hooks.json"), "utf8")) as Hooks;
  const fromHooks = Object.values(hooks.hooks).flatMap((groups) => groups.flatMap((g) => g.hooks.map((h) => h.args[0]!.replace("${CLAUDE_PLUGIN_ROOT}/", ""))));
  const launch = [...fs.readFileSync(path.join(PLUGIN, "lib", "launch.mjs"), "utf8").matchAll(/\["node", "([^"]+)"\]/g)].map((m) => m[1]!);
  return [...new Set([...fromHooks, ...launch, ...CLI_ENTRIES])].sort();
}

// Copy filter: only bundles replace source .mjs and TypeScript. Tests and Python caches stay outside the artifact.
function keep(src: string): boolean {
  const parts = path.relative(PLUGIN, src).split(path.sep);
  if (parts.includes("__pycache__")) return false;
  if (parts[0] === "tests") return false;
  return !/\.(ts|mjs)$/.test(src);
}

function walk(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? walk(path.join(dir, d.name)) : [path.join(dir, d.name)]));
}

// Modules a worker thread loads by path (lib/run-tool-core.ts runInWorker): each needs its own built file beside the chunks. Read from the call sites, so there is no second list; a first argument that is no literal cannot be built.
function workerModules(): { modules: string[]; bad: string[] } {
  const modules = new Set<string>(), bad: string[] = [];
  for (const f of walk(PLUGIN).filter((f) => f.endsWith(".ts"))) {
    for (const m of codeOnly(fs.readFileSync(f, "utf8")).matchAll(/(?<!function )\brunInWorker\s*(?:<[^()]*>)?\(\s*(?:"([^"]+)")?/g)) {
      if (m[1]?.endsWith(".ts") && exists(path.join(PLUGIN, m[1]))) modules.add(m[1]);
      else bad.push(`${rel(f)} -> ${m[1] ?? "no string literal"}`);
    }
  }
  return { modules: [...modules].sort(), bad };
}

// Vendored WASM: the pinned dev dependencies' own files, each package's licence beside them (MIT: the notice travels with every copy).
// The runtime also compiles in three ICU headers (tree-sitter lib/src/unicode/) whose licence asks the same; the npm package leaves that notice out -> tools/licenses/icu.LICENSE: the parts of that directory's LICENSE that cover ICU code, without its word-break, time-zone and double-conversion parts.
function copyWasm(out: string): void {
  const dir = path.join(out, WASM_DIR);
  fs.mkdirSync(dir, { recursive: true });
  for (const [file, pkg] of Object.entries(WASM_PACKAGES)) {
    fs.copyFileSync(path.join(ROOT, "node_modules", pkg, file), path.join(dir, file));
    fs.copyFileSync(path.join(ROOT, "node_modules", pkg, "LICENSE"), path.join(dir, `${pkg}.LICENSE`));
  }
  fs.copyFileSync(path.join(ROOT, "tools", "licenses", "icu.LICENSE"), path.join(dir, "icu.LICENSE"));
}

// Whole-line and block comments removed: a comment naming a call or import.meta.url is no use of it.
const codeOnly = (text: string): string => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

// The one node_modules mention a bundle may hold: the comment esbuild heads each bundled package module with. It loads nothing; the same path in code would, and no user has that directory.
const withoutPackageHeaders = (text: string): string => text.replace(/^\/\/ node_modules\/\S+$/gm, "");
// npm package of a metafile input, null for the plugin's own source.
const packageOf = (input: string): string | null => /^node_modules\/((?:@[^/]+\/)?[^/]+)\//.exec(input)?.[1] ?? null;

const regionOf = (text: string): string | undefined => /^\/\/ (\S.*)$/m.exec(text)?.[1];
const firstRegion = (file: string): string | undefined => regionOf(fs.readFileSync(file, "utf8"));

// esbuild lists a module's cross-chunk imports in its own order, not in source order; ESM runs imports in listed order.
// The guard's import moves to the head (imports are hoisted: bindings unchanged); the depth-first check below verifies the result.
function guardImportFirst(text: string, file: string, guardFile: string): string {
  const stmts = [...text.matchAll(/^import\s*(?:[^;"]*\sfrom\s*)?"[^"]+";\n?/gm)];
  const hit = stmts.findIndex((m) => path.resolve(path.dirname(file), /"([^"]+)"/.exec(m[0])![1]!) === guardFile);
  if (hit <= 0) return text;
  const g = stmts[hit]!;
  const head = stmts[0]!.index!;
  return text.slice(0, head) + g[0] + text.slice(head, g.index!) + text.slice(g.index! + g[0].length);
}

function emit(files: OutputFile[], guardFile: string | undefined): void {
  for (const f of files) {
    const text = guardFile && f.path.endsWith(".mjs") ? guardImportFirst(f.text, f.path, guardFile) : f.text;
    fs.mkdirSync(path.dirname(f.path), { recursive: true });
    fs.writeFileSync(f.path, text);
  }
}

// ESM runs a module's imports depth-first in order, then its body: the first module with a body in that walk is the first code run.
function firstWithBody(entry: string): string | undefined {
  const seen = new Set<string>();
  const visit = (file: string): string | undefined => {
    if (seen.has(file)) return undefined;
    seen.add(file);
    const text = fs.readFileSync(file, "utf8");
    for (const m of text.matchAll(/^import\s+(?:[^;]*?\sfrom\s+)?"([^"]+)";/gm)) {
      if (!m[1]!.startsWith(".")) continue; // node:* builtins have no file in the tree
      const hit = visit(path.resolve(path.dirname(file), m[1]!));
      if (hit) return hit;
    }
    const body = text
      .replace(/^import\s+(?:[^;]*?\sfrom\s+)?"[^"]+";/gm, "")
      .replace(/^export\s*\{[^}]*\};?/gm, "")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .split("\n").filter((l) => l.trim() !== "" && !l.trim().startsWith("//")).join("");
    return body.length > 0 ? file : undefined;
  };
  return visit(entry);
}

// A `.mjs` path literal outside an import statement names a file a process runs by path: it must be an entry or path-loaded (B1.3).
function pathRefs(allowed: Set<string>): string[] {
  const offenders: string[] = [];
  const files = walk(PLUGIN).filter((f) => /\.(mjs|py|json)$/.test(f) && !path.relative(PLUGIN, f).startsWith("tests" + path.sep));
  for (const f of files) {
    const text = fs.readFileSync(f, "utf8");
    for (const m of text.matchAll(/["'`]([^"'`\n]*?\.mjs)["'`]/g)) {
      const lit = m[1]!.replace("${CLAUDE_PLUGIN_ROOT}/", "");
      const before = text.slice(Math.max(0, m.index! - 12), m.index!);
      if (/(\bfrom\s*|\bimport\s*\(?\s*)$/.test(before)) continue; // import statement: bundled
      const target = [path.resolve(path.dirname(f), lit), path.resolve(PLUGIN, lit)].find((t) => exists(t) && t.endsWith(".mjs"));
      if (target && !allowed.has(path.normalize(target))) offenders.push(`${rel(f)} -> ${lit}`);
    }
  }
  return offenders;
}

// N1: every built module that runs first in its group imports the guard first (on the first code line, after a #! line).
function guardPlugin(guardFor: Set<string>): Plugin {
  return {
    name: "guard-first",
    setup(b) {
      b.onLoad({ filter: /\.(mjs|ts)$/ }, async ({ path: file }) => {
        const abs = path.resolve(file);
        if (!guardFor.has(abs)) return undefined;
        const spec = path.relative(path.dirname(abs), GUARD).split(path.sep).join("/");
        const src = await fs.promises.readFile(abs, "utf8");
        const at = src.startsWith("#!") ? src.indexOf("\n") + 1 : 0; // stack lines keep their source numbers
        const imp = `import ${JSON.stringify(spec.startsWith(".") ? spec : "./" + spec)}; `;
        return { contents: src.slice(0, at) + imp + src.slice(at), loader: abs.endsWith(".ts") ? "ts" : "js", resolveDir: path.dirname(abs) };
      });
    },
  };
}

const failed: string[] = [];
function verdict(name: string, ok: boolean, detail = ""): void {
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` -- ${detail}` : ""}`);
  if (!ok) failed.push(name);
}
const listed = (xs: string[]): string => (xs.length > 8 ? `${xs.slice(0, 8).join(", ")} (+${xs.length - 8})` : xs.join(", "));
const summary = (): number => {
  console.log(failed.length ? `build: FAILED (${failed.length}): ${failed.join("; ")}` : "build: ok");
  return failed.length ? 1 : 0;
};

function testBuiltTree(): void {
  takeTurn(ROOT); // here, not only in the child: its waiting line would go into the captured output
  const r = spawnSync(process.execPath, [path.join(ROOT, "tools", "test_plugin.mjs"), "--built"], {
    cwd: ROOT,
    encoding: "utf8",
    maxBuffer: 1 << 28,
  });
  const log = path.join(ROOT, ".build", "plugin-test.log");
  fs.writeFileSync(log, `${r.stdout ?? ""}${r.stderr ?? ""}`);
  if (r.status !== 0) process.stderr.write(r.stderr || r.stdout || r.error?.message || "");
  const counts = [...(r.stdout ?? "").matchAll(/^(?:#|ℹ) (tests|pass|fail|skipped) (\d+)/gmu)].map((m) => `${m[1]} ${m[2]}`).join(", ");
  verdict("built-tree tests", r.status === 0, `${counts}; log ${rel(log)}`);
}

async function main(): Promise<number> {
  if (process.argv.includes("--test")) limitLoad();
  const out = OUT_RELEASE;
  const entries = entryList();
  // Before esbuild: a missing target otherwise crashes the build with "Could not resolve" and no verdict.
  const absent = [...entries, ...PATH_LOADED].filter((e) => !exists(path.join(PLUGIN, e)));
  if (absent.length) {
    verdict(`hooks.json, launcher and path-loaded sources exist (${entries.length} + ${PATH_LOADED.length})`, false, listed(absent));
    return summary();
  }
  const workers = workerModules();
  verdict(`runInWorker modules are string literals naming plugin sources (${workers.modules.length})`, workers.bad.length === 0, listed(workers.bad));
  const entryAbs = new Set(entries.map((e) => path.normalize(path.join(PLUGIN, e))));
  const entryKeys = new Set([...entryAbs].map(rel));
  const pathAbs = new Set(PATH_LOADED.map((e) => path.normalize(path.join(PLUGIN, e))));
  const standaloneAbs = new Set(STANDALONE.map((e) => path.normalize(path.join(PLUGIN, e))));
  // Modules built as files beside the entries. They get the guard too: a graph without it splits what it shares with the entries into a chunk that the guard's chunk then imports, so it would run before the guard.
  const modules = [...workers.modules, ...LIBRARIES];
  const guardFor = new Set([...entryAbs, ...pathAbs, ...modules.map((m) => path.normalize(path.join(PLUGIN, m)))]);

  fs.rmSync(out, { recursive: true, force: true });
  fs.cpSync(PLUGIN, out, { recursive: true, filter: keep });
  copyWasm(out);

  const common = {
    absWorkingDir: ROOT,
    outbase: PLUGIN,
    outdir: out,
    format: "esm" as const,
    platform: "node" as const,
    target: TARGET,
    outExtension: { ".js": ".mjs" },
    sourcemap: "linked" as const,
    legalComments: "inline" as const,
    minify: false,
    write: false as const,
    logLevel: "silent" as const,
    plugins: [guardPlugin(guardFor)],
  };
  const res = await build({
    ...common,
    entryPoints: [...[...entryAbs].filter((e) => !standaloneAbs.has(e)), ...modules.map((m) => path.join(PLUGIN, m))],
    bundle: true,
    splitting: true,
    chunkNames: "chunks/[name]-[hash]",
    metafile: true,
  });
  const guardOut = res.outputFiles.find((f) => f.path.endsWith(".mjs") && regionOf(f.text) === rel(GUARD))?.path;
  emit(res.outputFiles, guardOut);
  // Path-loaded and standalone files: one bundle each (no splitting); the guard is inlined, so no cross-file order to fix.
  const pathRes = await build({ ...common, entryPoints: [...pathAbs, ...standaloneAbs], bundle: true, splitting: false });
  emit(pathRes.outputFiles, undefined);

  const meta = res.metafile;
  const outputs = Object.keys(meta.outputs);
  const entryOuts = entries.map((e) => rel(path.join(out, e)));
  const pathOuts = PATH_LOADED.map((e) => rel(path.join(out, e)));
  const chunkOuts = outputs.filter((k) => /\/chunks\/[^/]+\.mjs$/.test(k));

  // B1.3 / B1.10: every hooks.json, launcher, CLI and path-loaded entry produced; the bundle's code names no node_modules path (the bare directory name is a word: the tool inventory skips it; source maps name their sources and are never loaded).
  const missing = [...entries, ...PATH_LOADED, ...modules.map((m) => m.replace(/\.ts$/, ".mjs"))].filter((e) => !exists(path.join(out, e)));
  verdict(`entries produced (${entries.length} + ${PATH_LOADED.length} path-loaded)`, missing.length === 0, listed(missing));
  const nm = [...outputs, ...pathOuts].filter((k) => k.endsWith(".mjs") && /node_modules[\\/]/.test(withoutPackageHeaders(fs.readFileSync(path.join(ROOT, k), "utf8"))));
  verdict("no node_modules path in bundle code", nm.length === 0, listed(nm));

  // B1.11: no module imports a command-line entry; metafile = every bundled input of the graph.
  const entryImported = Object.entries(meta.inputs).flatMap(([from, info]) => info.imports.filter((i) => entryKeys.has(i.path)).map((i) => `${from} -> ${i.path}`));
  verdict("B1.11 no entry imported by another module", entryImported.length === 0, listed(entryImported));
  const pref = pathRefs(new Set([...entryAbs, ...pathAbs]));
  verdict("B1.3 .mjs path literals name entries or path-loaded files", pref.length === 0, listed(pref));

  // B1.10: import.meta.url only in entry files and ROOT_MODULE. A bundled package reads its own URL to find files it ships, which are not beside the chunk:
  // allowed only for a package whose files WASM_PACKAGES vendors, since its loader then gets them from wasmPath (tests/test_lang.mjs parses through it in the built tree).
  const vendored = new Set<string>(Object.values(WASM_PACKAGES));
  const metaBad = Object.keys(meta.inputs).filter((k) => !entryKeys.has(k) && k !== ROOT_MODULE && !vendored.has(packageOf(k) ?? "") && codeOnly(fs.readFileSync(path.join(ROOT, k), "utf8")).includes("import.meta.url"));
  verdict("B1.10 import.meta.url only in entries, lib/plugin-root.ts and packages with vendored files", metaBad.length === 0, listed(metaBad));

  // N1: the guard is the first code every entry and path-loaded file runs; NODE_MIN matches the bundle target.
  const guardSrc = fs.readFileSync(GUARD, "utf8");
  const nodeMin = Number(/export const NODE_MIN = (\d+);/.exec(guardSrc)?.[1]);
  verdict(`N1 NODE_MIN ${nodeMin} = target ${TARGET}`, TARGET === `node${nodeMin}`);
  const guardKey = rel(GUARD);
  const moduleOuts = modules.map((m) => rel(path.join(out, m.replace(/\.ts$/, ".mjs"))));
  const notFirst = [...entryOuts, ...pathOuts, ...moduleOuts].filter((k) => {
    const first = firstWithBody(path.join(ROOT, k));
    return first === undefined || firstRegion(first) !== guardKey;
  });
  verdict("N1 guard is the first code run in every entry (ESM order)", notFirst.length === 0, listed(notFirst.map((k) => `${k} -> ${firstWithBody(path.join(ROOT, k)) ?? "none"}`)));

  // B1.3: release carries no TypeScript and no tests.
  const files = walk(out);
  const tsLeft = files.filter((f) => f.endsWith(".ts"));
  verdict("release: no .ts, no tests", tsLeft.length === 0 && !exists(path.join(out, "tests")), listed(tsLeft.map((f) => rel(f))));

  // setup.py reads the tool names from this data file, the adapters from their bundled copy: a tree without it breaks only `own-rules scan`.
  const namesFile = path.join(out, TOOL_NAMES);
  const names = exists(namesFile) ? (JSON.parse(fs.readFileSync(namesFile, "utf8")) as Record<string, Record<string, string[]>>) : {};
  const nameless = Object.keys(PLATFORM_SESSION_ENV).filter((p) => Object.values(names[p] ?? {}).flat().length === 0);
  verdict(`release: ${TOOL_NAMES} names every platform's tools`, nameless.length === 0, listed(nameless));

  const wasmBytes = Object.keys(WASM_PACKAGES).reduce((n, f) => n + fs.statSync(path.join(out, WASM_DIR, f)).size, 0);
  console.log(`info ${WASM_DIR}: ${Object.keys(WASM_PACKAGES).length} .wasm files, ${(wasmBytes / 1e6).toFixed(2)} MB`);
  const bytes = files.reduce((n, f) => n + fs.statSync(f).size, 0);
  console.log(`info ${path.relative(ROOT, out)}: ${files.length} files, ${(bytes / 1e6).toFixed(2)} MB; ${entryOuts.length} entries, ${pathOuts.length} path-loaded, ${chunkOuts.length} chunks, ${files.filter((f) => f.endsWith(".map")).length} maps`);

  if (process.argv.includes("--test") && failed.length === 0) testBuiltTree();

  return summary();
}

process.exitCode = await main();
