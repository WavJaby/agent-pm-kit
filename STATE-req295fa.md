# req295 F-a continuation (task req295-fa-toolchain), stopped at context cap

Status: handback to PM, not finished. Delete this file when F-a lands.

## Done (commits on t3/typescript-plugin-toolchain-1, merged F-a 13a63d5 first)
- 4a91b4d built-tree fixes: lib/launch.mjs standalone bundle (chunk import broke copy to state root, 14 tests); detach-core lib/detach.mjs via pluginRoot(import.meta.url); B1.10 scan ignores comment-only mentions; config-links stderr test dedupes names.
- afad49e tests: test_entries lib/launch.mjs entry + COMPUTED_IMPORTS allowlist (launch -> run-tool.mjs, test_notes_stop -> notes-stop-core.mjs); test_plugin_root.mjs (3 tests).
- 2e1ee30 ci_local LOCAL_STEPS (typecheck, build, built-tree), skipped line without node_modules; package.json check; DEVELOPMENT.md.
- Step 3 breaks (all reverted): N1 guard order FAIL; B1.11 FAIL; B1.10 FAIL on non-baseline module; B1.3 FAIL; NODE_MIN FAIL; hooks.json missing target: esbuild "Could not resolve" crash, no named verdict.
- Built tree (before 2e1ee30 / last check change): 355 tests, 354 pass, 0 fail, 1 skipped (run before the B1.10 comment fix; that fix re-ran release build only).
- Source suite (after 4a91b4d + afad49e): 355 tests, 353 pass, 1 fail (migrations "check past its bound", 13.2 s vs 10 s bound under full load), 1 skipped. Alone: test_update.mjs 22/22 pass.

## Next (in order)
1. Built-tree gate on final code: `node tools/build_plugin.ts --test` (~5 min, background, log to .tmp/req295-fa-toolchain/).
2. Fix B1.10 ratchet gap: baseline is per file, so a 2nd import.meta.url in lib/hook-errors.mjs passes. Count per file (or per line-pattern) in IMPORT_META_BASELINE.
3. Fix hooks.json missing-target: pre-check entries exist and print a named FAIL before esbuild runs.
4. Test the skipped path: `uv run tools/ci_local.py --list` with node_modules absent (rename it only after the build is done).
5. Full source suite rerun: `node --test tests/*.mjs` in plugins/agent-pm-kit; confirm migrations flake is load-only.
6. Merge main; `uv run tools/ci_local.py` foreground (timeout 600000 or background), output to file; report verdicts and build time.
7. Delete this file, commit.

## Traps
- Haiku worker: context cap 250K; 70% soft = 175K.
- core.autocrlf=true: working copy CRLF, commits LF. Expect "LF will be replaced by CRLF" warnings; harmless.
- esbuild splitting: any shared module (node-guard) lands in chunks/; standalone entries must build with splitting off.
- import.meta.url users are baseline 7; detach-core now uses pluginRoot(import.meta.url) (chunks/ lies under plugin root). A2.2 port passes the entry URL instead: PM decision recorded in the commit message.
- Timeouts: ci_local STEP_TIMEOUT_S = 132 * TEST_LOAD_FACTOR (15) = 1980 s.

## Decisions for the PM
- detach-core via pluginRoot(import.meta.url) in a chunk (instead of the A2.2 entry-URL port) — accepted here? Alternative: port now (2 callers: hooks/bootstrap.mjs, lib/personal.mjs).
- Gap list above (B1.10 per-file ratchet; hooks.json missing-target verdict) — fix in this slice or in F-b?
- ci_local LOCAL_STEPS stays outside ci.yml until F-b.
