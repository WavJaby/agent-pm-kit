# req295 F-a state (task req295-fa-toolchain), partial

Status: stopped at context soft cap. Deleted when F-a lands.

## Done (verified this session)
- Merged t3/fix-notes-stop-stall (thin entries, F-a0).
- Toolchain: package.json (scripts typecheck/build/build:test; devDependencies exact: typescript 7.0.2, @types/node 22.20.8, esbuild 0.28.2), package-lock.json via `bunx npm@11 install --save-exact --ignore-scripts`. esbuild runs with scripts off (`--version` ok).
- tsconfig.json: `tsc --noEmit` exit 0.
- lib/node-guard.ts (NODE_MIN = 22), lib/plugin-root.ts (pluginRoot, wasmPath; no unit test yet).
- tools/build_plugin.ts: release build `.build/plugin`: 197 files, 3.61 MB, 18 entries, 1 path-loaded (lib/run-tool.mjs), 15 chunks, 34 maps. Checks all PASS: entries produced; no node_modules path; B1.11 no entry imported; B1.3 .mjs literals name entries; B1.10 ratchet (baseline 7); N1 NODE_MIN = target; N1 guard first in ESM order; release has no .ts/tests.
- .gitignore: /node_modules/, /.build/.
- Source tests (22 files, `node --test tests/*.mjs`): exit 0, log .tmp/req295-fa-toolchain/source-tests.log.

## Next (in order)
1. `node tools/build_plugin.ts --test` (built-tree gate, ~270 s): record pass/fail counts; target = the source result.
2. tests/test_entries.mjs: add lib/launch.mjs to ENTRIES; close the dynamic-import gap: every non-literal `import(` must be allowlisted with its target (launch.mjs -> lib/run-tool.mjs, path load; test_notes_stop.mjs -> notes-stop-core.mjs, library).
3. tests/test_plugin_root.mjs: pluginRoot/wasmPath on hooks/, lib/, skills/project-docs/hooks/ and an outside dir (throws).
4. Break each build check once on purpose, confirm FAIL, revert: guard order, B1.11 (static import of an entry), B1.10 (import.meta.url in a new non-entry module), hooks.json target missing, NODE_MIN vs target, B1.3 literal.
5. tools/ci_local.py: typecheck, build, built-tree steps; `skipped: <reason>` when node_modules absent. Conflicts with the single-source-of-steps rule (ci.yml): PM decision.
6. DEVELOPMENT.md: Node >= 22.18; `bunx npm@11 ci --ignore-scripts` (or `npm ci --ignore-scripts`); `npm run check` (not yet defined: add once the test gate exists).
7. Merge main; `uv run tools/ci_local.py` in foreground, output to a file (timeout 600 s).

## Traps
- esbuild lists a module's cross-chunk imports out of source order; build_plugin.ts moves the guard import to the head (`guardImportFirst`); the ESM depth-first check verifies it.
- config-links.mjs starts with `#!`: the guard import goes after the shebang line, on the first code line (line numbers kept).
- lib/run-tool.mjs is loaded by path by lib/launch.mjs (copied to the state root, self-contained): built as a standalone bundle, not an entry (7 modules import it).
- import.meta.url in 7 non-entry modules (baseline in build_plugin.ts) = the A2.2 port; they are chunked.
- No npm on this host: `bunx npm@11 ...`.

## Decisions for the PM
- B1.10 baseline of 7 modules (ratchet) vs porting them now (A2.2, out of F-a scope).
- ci_local.py steps outside ci.yml (second list) vs adding them to ci.yml in F-b.
- Guard placement by import reorder (build) vs per-entry non-split bundles (one file per entry: guard exec order guaranteed, ~closure duplicated per entry on disk).
